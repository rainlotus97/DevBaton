'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {id,artifacts,requireThat,revisionFor,json,hash,HASH}=require('../protocol.cjs');
const {commitExists}=require('../git.cjs');
const {decodePng}=require('../../packages/verifier/png-diff.js');

const themes=['dark','light'];
const labels={dark:'深色',light:'浅色'};
const empty=()=>({revision:0,versions:[],history:[]});
const isActor=a=>typeof a.actor==='string'&&a.actor.trim()&&a.actor.length<=128;
const historical='历史参考缺少实测场景，请重新采集';
function sceneMismatch(pin,snapshot,png){
  const {before,after,recipe,browser}=snapshot||{};
  if(!before||!after||!recipe||!browser||!before.state||!HASH.test(before.data)||
    !Array.isArray(before.dialogs)||!Array.isArray(before.selected))return historical;
  if(json(before)!==json(after))return '截图前后状态发生变化';
  if(snapshot.stateName!==before.state)return '场景记录不符';
  if(snapshot.platform!=='web'||snapshot.hostPlatform!==process.platform||snapshot.sha256!==hash(png))
    return '截图来源或原图摘要不符';
  if(before.route!==pin.route||before.testId!==pin.testId||!pin.testId||before.visible!==true)return '页面或目标组件不符';
  if(before.observedTheme!==pin.theme||before.scheme!==pin.theme||snapshot.theme!==pin.theme)return '实测主题不符';
  if(before.loading!==false||before.overflow!==false)return '加载未完成或页面溢出';
  const {width,height,dpr,locale,fixedTime,component,regions,actions}=recipe;
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||!Number.isFinite(dpr)||dpr<=0||
    !locale||!Number.isFinite(Date.parse(fixedTime))||!Array.isArray(actions)||typeof component!=='boolean'||
    before.width!==width||before.height!==height||before.dpr!==dpr||before.locale!==locale||
    before.fixedTime!==new Date(fixedTime).toISOString())return '视口、像素倍率、语言或时钟不符';
  const box=before.box;
  if(!box||!['x','y','width','height'].every(k=>Number.isSafeInteger(box[k]))||
    box.width<=0||box.height<=0||box.x<0||box.y<0||box.x+box.width>width*dpr||box.y+box.height>height*dpr)
    return '目标超出可视区域';
  const w=component?box.width:Math.round(width*dpr),h=component?box.height:Math.round(height*dpr);
  if(png.readUInt32BE(16)!==w||png.readUInt32BE(20)!==h)return '原图尺寸与定位框不一致';
  if(!Array.isArray(regions)||regions.some(r=>!r||r.x+r.width>w||r.y+r.height>h||(r.maxDiffPercent??0.2)>0.2))
    return '关键区域或阈值无效';
  try{require('./visual-gate.cjs').validateComparison({regions})}catch{return '关键区域格式无效'}
  const base=pin.reference;
  if(base){
    if(snapshot.browser!==base.browser||json(recipe)!==json(base.recipe))return '浏览器版本、视口、操作或采集参数不一致';
    for(const [key,label] of Object.entries({state:'场景',selected:'选中项',dialogs:'弹层',data:'响应数据',
      fixture:'固定数据',project:'项目',box:'目标位置或尺寸'})){
      if(json(before[key])!==json(base.before[key]))return label+'不一致';
    }
  }
}
function capture(args,store) {
  const {route,scene,sourceSha,images}=args;
  requireThat(typeof route==='string'&&/^\/(?!\/)[^#\\\s]{0,500}$/.test(route)&&
    typeof scene==='string'&&scene.trim()&&scene.length<=140,'无效的页面或场景');
  requireThat(Array.isArray(images)&&images.length>0&&images.length<=2,'需要原始截图');
  const pair={},snapshots={},problems=[];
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
    const snapshot=image.snapshot;
    const issue=sceneMismatch({route,theme,testId:snapshot?.before?.testId},snapshot,png);
    if(issue)problems.push(issue);
    else snapshots[theme]=snapshot;
  }
  for(const theme of themes)if(!pair[theme])problems.unshift('缺少'+labels[theme]);
  if(pair.dark&&pair.dark.sha256===pair.light?.sha256)problems.push('深浅截图重复');
  if(snapshots.dark&&snapshots.light){
    const common=s=>[s.recipe,s.browser,s.before.testId,s.before.fixture,s.before.data,s.before.project,s.before.state,s.before.dialogs,
      s.before.selected.filter(([id])=>!/(^|[.-])(theme|appearance)([.-]|$)/i.test(id))];
    if(json(common(snapshots.dark))!==json(common(snapshots.light)))problems.push('深浅场景、采集参数或数据不符');
  }
  const group=revisionFor([route,scene,width,height]);
  return {route,scene,width,height,group,sourceSha,pair,snapshots,hostPlatform:process.platform,issue:problems[0]||null};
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
  const pins=new Map(specs.map(spec=>[spec.theme,themePin(config,spec,args.sourceSha)]));
  const comparisons=themes.map(theme=>{
    const reference=selected.snapshots?.[theme];
    const pin=pins.get(theme)??{...selected,theme,reference,testId:reference?.before?.testId,
      truth:selected.pair[theme],maxDiffPercent:0.5,criticalDiffPercent:0.2};
    return themeComparison(pin,store.get(selected.pair[theme]),store.get(actual.pair[theme]),
      actual.snapshots[theme],[],store);
  });
  const result={version:active,digest:args.digest,baselineSha:selected.sourceSha,candidateSha:actual.sourceSha,
    status:comparisons.every(c=>c.status==='PASS')?'PASS':'FAIL',comparisons};
  return {...result,receipt:store.put('visual/theme-comparison',result)};
}
function read(db,project) {
  const doc=db.prepare('SELECT body FROM theme_registry WHERE project=?').get(project);
  return doc?JSON.parse(doc.body):empty();
}
function describe(doc,key,access,store,preview){
  const versions=doc.versions.map(item=>item.snapshots?item:{...item,issue:item.issue||historical});
  const selected=key?versions.find(v=>v.id===key):versions.at(-1);
  requireThat(!key||selected,'没有该项目的基准版本');
  const history=doc.history.filter(h=>h.group===selected?.group);
  const active=history.at(-1)?.id??null,previous=history.at(-2)?.id??null;
  const result={...doc,versions,selected,active,previous,history,canManage:access.canManage===true&&!!isActor(access)};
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
  requireThat(!selected.issue,selected.issue);
  requireThat(approval?.id===ref.id&&approval.digest===ref.digest&&isActor(approval)&&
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
    const issue=sceneMismatch({route,testId,theme:t},selected.snapshots?.[t],store.get(image));
    requireThat(!issue,issue);
  }
  return {project,id:ref.id,digest:ref.digest,hostPlatform:process.platform,approval:revisionFor(approval),sourceSha,route,scene,width,height,
    theme,testId,reference:selected.snapshots[theme],truth:selected.pair[theme],maxDiffPercent:spec.maxDiffPercent??limit,criticalDiffPercent:spec.criticalDiffPercent??0.2};
}

function themeComparison(pin,truthPng,actualPng,snapshot,cases,store){
  const {reference,theme,scene,sourceSha,testId,maxDiffPercent,criticalDiffPercent}=pin;
  const issue=!reference?historical:sceneMismatch(pin,reference,truthPng)||sceneMismatch(pin,snapshot,actualPng);
  const scope={scene,testId,sourceSha,theme,component:reference?.recipe.component,
    expected:reference?.before,observed:snapshot?.before,attempt:snapshot?.attempt};
  if(issue){
    const images={truth:store.put('image/png',truthPng),actual:store.put('image/png',actualPng)};
    const ref=store.put('visual/snapshot',snapshot||{});
    const summary='不可比 · '+issue;
    return {status:'REVIEW',failureKind:'capture',summary,images,snapshot:ref,
      cases:cases.map(({id})=>({id,status:'REVIEW',summary})),
      visualDiff:{status:'REVIEW',summary,images,snapshot:ref,scope}};
  }
  const result=require('./visual-gate.cjs').runBuiltinVisualGate({kind:'regression',state:snapshot.before.state,
    fixedTime:reference.recipe.fixedTime,regions:reference.recipe.regions,
    maxDiffPercent,criticalDiffPercent,truthPng,actualPng,snapshot,cases,artifacts:store});
  result.visualDiff.scope=scope;
  return result;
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
module.exports={sceneMismatch,createBaselines,themePin,themeComparison,verifyThemeHistory};
