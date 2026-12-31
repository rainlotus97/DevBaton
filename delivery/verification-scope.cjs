'use strict';

// UI declarations, approved write scope and the full candidate delta are additive.
// A declaration alone is never enough to exempt a candidate from a visual gate.
const {SHA,HASH,requireThat}=require('./protocol.cjs');
const {git}=require('./git.cjs');

async function changedFiles(repo,base,candidate,signal) {
  requireThat(SHA.test(base)&&SHA.test(candidate),'检查版本不完整');
  const raw=await git(repo,['diff','--no-ext-diff','--no-textconv','--name-only','-z','--no-renames',base,candidate,'--'],signal,true);
  // git.cjs captures at most 1 MiB. A suffix must never masquerade as a complete diff.
  requireThat(raw.length<2**20 && (!raw||raw.endsWith('\0')),'候选差异清单不完整');
  return raw.split('\0').filter(Boolean);
}
const source=/\.(?:[cm]?[jt]s|py|go|java|rs|rb|php|cs|sh|swift)$/i;
const visualFile=/\.(css|s[ac]ss|less|svg|png|jpg|avif|jpeg|webp|gif|ico|woff2?|ttf|html?|vue|svelte|[jt]sx|ets)$/i;
function pathImpact(file,policy={}) {
  if(typeof file!=='string'||file.split('/').some(p=>!p||p==='.'||p==='..')||/[\\\x00-\x1f]/.test(file))return 'unknown';
  if(file==='macos/Packaging/Info.plist'||visualFile.test(file))return 'ui';
  if(/^(?:src\/)?(?:api|backend|server|services|database|db)\//i.test(file)&&(source.test(file)||/\.sql$/i.test(file)))return 'service';
  if(/^(tests?|spec)\//i.test(file)&&source.test(file))return 'test';
  // Only trusted project settings may identify a renderer-adjacent script as
  // interaction-only. Neither a task label nor the candidate controls this map.
  const explicit=policy.paths?.[file];
  if(source.test(file)&&['interaction','command','ui','service'].includes(explicit))return explicit;
  if(/(^|\/)(web|desktop|ui|app|theme|themes|components|styles|templates|views|assets|public|frontend|pages|client|locales|widgets|screens)(\/|$)/i.test(file))return 'ui';
  if(/^(?:src\/)?(?:cli|bin|commands?)\//i.test(file)&&source.test(file))return 'command';
  if(/\.(?:md|rst|adoc)$/i.test(file))return 'docs';
  return 'unknown';
}
function classify(files,policy={}) {
  if(!Array.isArray(files)||!files.length)return 'unknown';
  const kinds=new Set(files.map(file=>pathImpact(file,policy)));
  if(kinds.has('unknown'))return 'unknown';
  if(kinds.has('ui'))return 'ui';
  if(kinds.size>1)kinds.delete('test');
  return kinds.size===1?[...kinds][0]:'mixed';
}
function verificationScope({draft,changedPaths,config={},platform=config.platform||draft?.platform}) {
  const behaviors=draft?.behaviors||[], cases=draft?.cases||[], policy=config.verification||{};
  const tasks=(draft?.tasks||[]).map(t=>({id:t.id,dependsOn:t.dependsOn||[],paths:t.paths||[],
    impact:classify(t.paths,policy),cases:cases.filter(c=>c.owner===t.id).map(c=>c.id)}));
  const paths=tasks.flatMap(t=>t.paths);
  const measured=changedPaths!==undefined;
  const delta=Array.isArray(changedPaths)?changedPaths:[];
  const all=[...new Set([...paths,...delta])];
  const kinds=new Set(all.map(file=>pathImpact(file,policy)));
  const unresolved=all.filter(file=>pathImpact(file,policy)==='unknown');
  const checks=config.requiredChecks||[];
  const visuals=checks.filter(name=>config.checks?.[name]?.mode==='visual');
  const explicit=cases.filter(c=>config.checks?.[c.check]?.mode==='visual').map(c=>c.check);
  const uiFiles=all.filter(file=>pathImpact(file,policy)==='ui');
  const ui=uiFiles.length||draft?.components?.length||explicit.length||behaviors.some(b=>
    b.ui?.bindings?.length||['new_page','component'].includes(b.ui?.kind)||
    (b.ui?.kind==='modify_page'&&!kinds.has('interaction')));
  const blockers=[];
  const unknown=unresolved.length>0||(measured&&!delta.length)||(!all.length&&!ui);
  if(unknown)blockers.push('影响范围待核对'+(unresolved.length?'：'+unresolved.join('、'):''));
  const impact=unknown?'unknown':ui?'ui':classify(all,policy);
  const themes=impact!=='ui'?[]:platform==='web'?['light','dark']:['default'];
  // Each map entry names complete check pairs. Shared styles may fan out to
  // multiple scenes. Never substitute a default screenshot for a missing map.
  const referenced=new Set(explicit);
  if(policy.scenes&&themes.length){
    for(const file of uiFiles){
      const refs=policy.scenes[file];
      if(!Array.isArray(refs)||!refs.length||refs.some(name=>!visuals.includes(name)))
        blockers.push('缺少关联视觉场景：'+file);
      else refs.forEach(name=>referenced.add(name));
    }
  }
  const visualChecks=!themes.length?[]:visuals.filter(name=>!policy.scenes||referenced.has(name));
  const groups=new Map();
  for(const name of visualChecks){
    const spec=config.checks[name];
    const state=JSON.stringify([spec.themeBaseline?.digest,spec.testId,spec.html||'',spec.state||'default',spec.viewport||null]);
    if(!groups.has(state))groups.set(state,new Set());
    groups.get(state).add(platform==='web'?(spec.theme||'light'):'default');
  }
  if(!groups.size)groups.set('default',new Set());
  for(const name of themes)if([...groups.values()].some(set=>!set.has(name)))
    blockers.push('缺少'+({light:'浅色',dark:'深色',default:''})[name]+'视觉基准');
  const contract=kinds.has('service');
  const contractCases=cases.filter(c=>c.check==='functional'&&c.steps?.some(s=>
    s.action==='response'&&s.status>=200&&s.status<300&&s.field&&Object.hasOwn(s,'value'))).map(c=>c.id);
  if(contract&&!contractCases.length)blockers.push('缺少接口契约的实际响应断言');
  for(const c of cases.filter(c=>c.check==='functional')){
    const steps=c.steps||[];
    for(const [i,s] of steps.entries())if(s.action==='response'&&s.method==='PATCH'&&s.status>=200&&s.status<300&&
      !steps.slice(i+1).some(r=>r.action==='response'&&(r.method??'GET')==='GET'&&r.path===s.path&&
        r.status>=200&&r.status<300&&r.field&&Object.hasOwn(r,'value')&&
        (!s.field||r.field===s.field&&r.value===s.value)))blockers.push(c.id+' 缺少写入后的持久化回读');
  }
  // Command reports are independent checks. A successful exit alone cannot
  // attest to side effects, example execution or documentation links.
  const probes=[];
  for(const [kind,needs] of Object.entries({command:['sideEffect'],docs:['examples','links'],test:['suite']})){
    if(!kinds.has(kind))continue;
    for(const need of needs){
      const matches=cases.filter(c=>checks.includes(c.check)&&config.checks?.[c.check]?.observes?.[need]===c.id&&
        config.checks[c.check].command?.length&&config.checks[c.check].report);
      if(!matches.length)blockers.push('缺少实测用例：'+need);
      for(const c of matches)probes.push({need,check:c.check,id:c.id});
    }
  }
  if(!cases.some(c=>c.check==='functional')&&(ui||contract||kinds.has('interaction')||!probes.length))
    blockers.push('缺少可执行的行为用例');
  return {impact,tasks,changedPaths:measured?delta:undefined,unresolved,probes,visualChecks,
    visual:unknown?'UNVERIFIED':ui?'REQUIRED':'NOT_APPLICABLE',themes,
    reason:unknown?'影响范围待核对':ui?'涉及界面':'无界面影响',
    tdd:'REQUIRED',contract:contract?'REQUIRED':'NOT_APPLICABLE',contractCases,blockers};
}
function verifyDevice({required,actual}) {
  const match=required==='physical'?actual==='physical':
    required==='native'?['native','physical'].includes(actual):
    required==='browser'?['browser','emulation'].includes(actual):false;
  return {actual,required,status:match?'PASS':'UNVERIFIED'};
}
function acceptReceipt(state,row) {
  requireThat(SHA.test(state?.candidateSha)&&HASH.test(state.revision)&&HASH.test(state.planHash)&&
    Number.isSafeInteger(state.round)&&state.round>=1&&
    ['candidateSha','revision','planHash','round'].every(k=>state[k]===row?.[k]),'版本冲突');
  return row;
}
module.exports={classify,verificationScope,verifyDevice,acceptReceipt,changedFiles};
