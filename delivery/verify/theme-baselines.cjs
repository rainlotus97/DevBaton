'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {id,artifacts,requireThat,revisionFor}=require('../protocol.cjs');
const {commitExists}=require('../git.cjs');
const {decodePng}=require('../../packages/verifier/png-diff.js');

const themes=['dark','light'];
const labels={dark:'深色',light:'浅色'};
const empty=()=>({revision:0,versions:[],history:[]});
const isActor=a=>typeof a.actor==='string'&&a.actor.trim()&&a.actor.length<=128;
function capture(args,store) {
  const {route,scene,sourceSha,images}=args;
  requireThat(typeof route==='string'&&/^\/(?!\/)[^#\\\s]{0,500}$/.test(route)&&
    typeof scene==='string'&&scene.trim()&&scene.length<=140,'无效的页面或场景');
  requireThat(Array.isArray(images)&&images.length>0&&images.length<=2,'需要原始截图');
  const pair={},problems=[];
  let width,height;
  for(const image of images) {
    const {png,theme,observedTheme}=image;
    requireThat(themes.includes(theme)&&Buffer.isBuffer(png)&&png.length>=33&&png.length<=12*1024*1024&&
      png.readUInt32BE(16)*png.readUInt32BE(20)<=16777216,'截图格式或尺寸无效');
    const frame=decodePng(png);
    width??=frame.width;height??=frame.height;
    if(width!==frame.width||height!==frame.height)problems.push('视口不一致');
    if(theme!==observedTheme||pair[theme])continue;
    pair[theme]=store.put('image/png',png);
  }
  for(const theme of themes)if(!pair[theme])problems.unshift('缺少'+labels[theme]);
  if(pair.dark&&pair.dark.sha256===pair.light?.sha256)problems.push('深浅截图重复');
  const group=revisionFor([route,scene,width,height]);
  return {route,scene,width,height,group,sourceSha,pair,hostPlatform:process.platform,issue:problems[0]||null};
}

function compare(doc,args,store,config){
  const {active,selected,history}=describe(doc,args.id,{},store,false);
  requireThat(selected&&selected.id===active&&args.digest===history.at(-1)?.digest&&
    args.digest===revisionFor(selected),'参照版本冲突');
  requireThat(selected.sourceSha!==args.sourceSha,'不能用同一提交作为候选和参照');
  const actual=capture(args,store);
  requireThat(!actual.issue&&actual.group===selected.group,actual.issue||'参照与候选视口或场景不同');
  // Preview and release use the same trusted limits for this approved pair.
  // A request can supply frames but cannot change the comparison policy.
  const specs=config?.requiredChecks?.map(k=>config.checks?.[k]).filter(s=>s?.themeBaseline?.id===active)||[];
  const limits=new Map(specs.map(spec=>[spec.theme,themePin(config,spec,args.sourceSha).maxDiffPercent]));
  const comparisons=themes.map(theme=>require('./visual-gate.cjs').runBuiltinVisualGate({
    maxDiffPercent:limits.get(theme),
    truthPng:store.get(selected.pair[theme]),actualPng:store.get(actual.pair[theme]),
    snapshot:{platform:'web',theme,stateName:actual.scene},
    state:actual.scene,kind:'regression',artifacts:store
  }));
  const result={version:active,digest:args.digest,baselineSha:selected.sourceSha,candidateSha:actual.sourceSha,
    status:comparisons.every(c=>c.status==='PASS')?'PASS':'FAIL',comparisons};
  return {...result,receipt:store.put('visual/theme-comparison',result)};
}
function read(db,project) {
  const doc=db.prepare('SELECT body FROM theme_registry WHERE project=?').get(project);
  return doc?JSON.parse(doc.body):empty();
}
function describe(doc,key,access,store,preview){
  const selected=key?doc.versions.find(v=>v.id===key):doc.versions.at(-1);
  requireThat(!key||selected,'没有该项目的基准版本');
  const history=doc.history.filter(h=>h.group===selected?.group);
  const active=history.at(-1)?.id??null,previous=history.at(-2)?.id??null;
  const result={...doc,selected,active,previous,history,canManage:access.canManage===true&&!!isActor(access)};
  // Only the currently inspected image pair is sent to the local preview.
  if(preview&&selected)result.preview=Object.fromEntries(Object.entries(selected.pair).map(([theme,ref])=>
    [theme,'data:image/png;base64,'+store.get(ref).toString('base64')]));
  return result;
}

// Access is supplied by the trusted host, never read from a browser request.
// A capturer can stage frames but promotion is a separate, revision-locked operation.
function createBaselines(context) {
  const {project,repo,state,config=context}=context;
  id(project,'project');
  const root=path.join(state,'theme-baselines',project);
  const store=artifacts(path.join(root,'images'));
  return async (action,args={},access={})=>{
    requireThat(['baseline.list','baseline.preview','baseline.stage','baseline.confirm','baseline.restore','baseline.verify','baseline.compare'].includes(action),
      '未知的基准操作');
    const stage=action==='baseline.stage';
    const approve=action==='baseline.confirm'||action==='baseline.restore';
    const worker=stage||action==='baseline.compare';
    if(worker||approve)requireThat(isActor(access)&&(worker?access.canStage===true:access.canManage===true),'没有基准管理权限');
    if(worker)await commitExists(repo,args.sourceSha);
    fs.mkdirSync(root,{recursive:true,mode:0o700});
    const db=new DatabaseSync(path.join(root,'registry.sqlite'));
    try{
      db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS theme_registry(project TEXT PRIMARY KEY,body TEXT NOT NULL)');
      if(stage||approve)db.exec('BEGIN IMMEDIATE');
      const doc=read(db,project),at=new Date().toISOString();
      if(action==='baseline.compare')return compare(doc,args,store,{...config,project,state});
      let key=args.id;
      if(stage){
        key='B'+(doc.versions.length+1);
        doc.versions.push({...capture(args,store),id:key,actor:access.actor,at});
      }
      if(approve){
        requireThat(args.revision===doc.revision,'版本冲突，请重新查看参照');
        requireThat(typeof key==='string'&&key,'请选择参照版本');
        const {selected,previous,active}=describe(doc,key,access,store,false);
        requireThat(!selected.issue,selected.issue);
        requireThat(key!==active,'此版本已生效');
        if(action==='baseline.restore')requireThat(key===previous,'只能回退到上一历史版本');
        for(const theme of themes)store.get(selected.pair[theme]);
        doc.history.push({id:key,group:selected.group,previous:active,actor:access.actor,at,action,
          sourceSha:selected.sourceSha,digest:revisionFor(selected)});
      }
      if(stage||approve){
        doc.revision++;
        db.prepare('INSERT OR REPLACE INTO theme_registry(project,body) VALUES(?,?)').run(project,JSON.stringify(doc));
        db.exec('COMMIT');
      }
      return describe(doc,key,access,store,action==='baseline.preview'||action==='baseline.verify');
    } finally {db.close();}
  };
}
// This is a separate, opt-in full-page regression source. The check config
// selects an existing approval; neither a request nor an observed PNG may pin it.
function themePin(config,spec,candidateSha,checks=config.requiredChecks){
  const {HASH,SHA,artifactRef}=require('../protocol.cjs');
  const {project,state}=config;
  const {theme,themeBaseline:ref,testId}=spec;
  requireThat(config.platform==='web'&&checks?.includes('functional')&&config.checks.functional?.mode==='web'&&
    spec.mode==='visual'&&themes.includes(theme)&&typeof testId==='string'&&testId.trim()&&
    /^B[1-9]\d*$/.test(ref?.id)&&HASH.test(ref.digest),'需要已确认的网页双主题基准');
  const pair=checks.map(k=>config.checks[k]).filter(s=>s?.themeBaseline?.id===ref.id);
  // A temporary exception is local to this exact approved pair. It is part of
  // config.checks (frozen in settingsFor), outside repository YAML overrides.
  const debug=ref.debugMaxDiffPercent;
  requireThat(debug===undefined||debug===10,'调试阶段仅允许 10% 的双主题全局差异');
  const limit=debug??0.5;
  requireThat(pair.length===2&&themes.every(t=>pair.some(s=>s.theme===t))&&pair.every(s=>
    s.mode==='visual'&&s.testId===testId&&s.themeBaseline.digest===ref.digest&&s.themeBaseline.debugMaxDiffPercent===debug&&
    s.kind==='regression'&&(s.engine??'pixelmatch')==='pixelmatch'&&
    (s.pixelThreshold??0.1)===0.1&&(s.maxDiffPercent??limit)<=limit&&(s.criticalDiffPercent??0.2)<=0.2&&
    Object.keys(s).every(k=>['mode','kind','theme','testId','themeBaseline','engine','maxDiffPercent','criticalDiffPercent','pixelThreshold'].includes(k))),
    '需要同一审批版本的深浅回归检查，不可替换截图或放宽阈值');
  const {validateComparison}=require('./visual-gate.cjs');
  for(const s of pair)validateComparison(s);
  requireThat(pair.some(s=>revisionFor(s)===revisionFor(spec)),'视觉检查与项目配置不符');
  const root=path.join(state,'theme-baselines',id(project));
  const db=new DatabaseSync(path.join(root,'registry.sqlite'),{readOnly:true});
  let selected,history;
  try{({selected,history}=describe(read(db,project),ref.id,{},null,false))}finally{db.close()}
  const approval=history.at(-1);
  requireThat(!selected.issue&&approval?.id===ref.id&&approval.digest===ref.digest&&isActor(approval)&&
    ['baseline.confirm','baseline.restore'].includes(approval.action)&&approval.sourceSha===selected.sourceSha&&
    revisionFor(selected)===ref.digest&&SHA.test(selected.sourceSha),'主题基准未获确认、审批过期或记录已损坏');
  requireThat(!selected.hostPlatform||selected.hostPlatform===process.platform,'基准平台与采集平台不匹配');
  requireThat(selected.sourceSha!==candidateSha,'不能使用本次候选作为主题基准');
  const {width,height,group,sourceSha,route,scene}=selected;
  requireThat(group===revisionFor([route,scene,width,height])&&width>0&&height>0&&width*height<=16777216&&
    selected.pair.light.sha256!==selected.pair.dark.sha256,'双主题基准无效');
  const store=artifacts(path.join(root,'images'));
  for(const t of themes){
    const image=selected.pair[t];
    requireThat(artifactRef(image).type==='image/png','主题基准格式不符');
    store.get(image);
  }
  return {project,id:ref.id,digest:ref.digest,hostPlatform:process.platform,approval:revisionFor(approval),sourceSha,route,scene,width,height,
    theme,testId,truth:selected.pair[theme],maxDiffPercent:spec.maxDiffPercent??limit,criticalDiffPercent:spec.criticalDiffPercent??0.2};
}

function themeComparison(pin,truthPng,actualPng,snapshot,cases,store){
  const {route,scene,theme,width,height,testId,maxDiffPercent,criticalDiffPercent}=pin;
  requireThat(snapshot.platform==='web'&&snapshot.hostPlatform===pin.hostPlatform&&snapshot.theme===theme&&snapshot.observedTheme===theme&&
    snapshot.scheme===theme&&snapshot.route===route&&snapshot.stateName===scene&&snapshot.testId===testId&&
    snapshot.width===width&&snapshot.height===height&&snapshot.overflow===false,'实测主题、场景或视口不符');
  return require('./visual-gate.cjs').runBuiltinVisualGate({kind:'regression',state:scene,
    maxDiffPercent,criticalDiffPercent,truthPng,actualPng,snapshot,cases,artifacts:store});
}
// A delivery runner may reassemble a reviewed source under new commit
// subjects. Accept that lineage only when the *entire* Git tree matches.
async function verifyThemeHistory(repo,reference,candidate,source,signal) {
  const {git,commitExists}=require('../git.cjs');
  await commitExists(repo,candidate,signal);
  await commitExists(repo,reference,signal);
  const tree=sha=>git(repo,['rev-parse',sha+'^{tree}'],signal);
  if(source!==undefined){
    await commitExists(repo,source,signal);
    requireThat(await tree(source)===await tree(candidate),'重组候选与固定来源的完整文件树不一致');
  }
  requireThat(await tree(candidate)!==await tree(reference),'不能用同一文件树自比');
  await git(repo,['merge-base','--is-ancestor',reference,source??candidate],signal);
}
module.exports={createBaselines,themePin,themeComparison,verifyThemeHistory};
