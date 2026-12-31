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
function pathImpact(file) {
  if(typeof file!=='string'||file.split('/').some(p=>!p||p==='.'||p==='..')||/[\\\x00-\x1f]/.test(file))return 'unknown';
  if(/\.(css|s[ac]ss|less|svg|png|jpg|avif|jpeg|webp|gif|ico|woff2?|ttf|html?|vue|svelte|[jt]sx|ets)$/i.test(file)||
     /(^|\/)(web|desktop|ui|app|theme|themes|components|styles|templates|views|assets|public|frontend|pages|client|locales|widgets|screens)(\/|$)/i.test(file))return 'ui';
  if(/^(?:src\/)?(?:api|backend|server|services|database|db)\/.+\.(?:[cm]?[jt]s|py|go|java|rs|sql|rb|php|cs)$/i.test(file))return 'service';
  if(/^(tests?|spec)\/.+\.(?:[cm]?[jt]s|py|go|java|rs|rb|php|cs)$/i.test(file))return 'test';
  return 'unknown';
}
function classify(files) {
  if(!Array.isArray(files)||!files.length)return 'unknown';
  const kinds=new Set(files.map(pathImpact));
  return kinds.has('ui')?'ui':kinds.has('service')&&!kinds.has('unknown')?'service':'unknown';
}
function verificationScope({draft,changedPaths,config={},platform=config.platform||draft?.platform}) {
  const behaviors=draft?.behaviors||[], cases=draft?.cases||[];
  const paths=draft?.tasks?.flatMap(t=>t.paths||[])||[];
  const approved=classify(paths);
  const actual=changedPaths===undefined?approved:classify(changedPaths);
  const visualCase=cases.some(c=>config.checks?.[c.check]?.mode==='visual');
  const ui=draft?.components?.length||visualCase||behaviors.some(b=>b.ui?.bindings?.length||['new_page','modify_page','component'].includes(b.ui?.kind));
  const service=behaviors.length>0&&behaviors.every(b=>b.ui?.kind==='none')&&!ui;
  const impact=ui||approved==='ui'||actual==='ui'?'ui':
    service&&approved==='service'&&actual==='service'?'service':'unknown';
  const themes=impact==='service'?[]:platform==='web'?['light','dark']:['default'];
  const blockers=[];
  const selected=(config.requiredChecks||[]).map(key=>config.checks?.[key]);
  const visuals=selected.filter(spec=>spec?.mode==='visual');
  const groups=new Map();
  for(const spec of visuals){
    const state=JSON.stringify([spec.html||'',spec.state||'default',spec.viewport||null]);
    if(!groups.has(state))groups.set(state,new Set());
    groups.get(state).add(platform==='web'?(spec.theme||'light'):'default');
  }
  if(!groups.size)groups.set('default',new Set());
  for(const name of themes)if([...groups.values()].some(set=>!set.has(name)))
    blockers.push('缺少'+({light:'浅色',dark:'深色',default:''})[name]+'视觉基准');
  // classify prioritizes UI for visual coverage, but a mixed delta still
  // needs its service assertions, even if one side of the diff is unknown.
  const hasService=files=>Array.isArray(files)&&files.some(file=>pathImpact(file)==='service');
  const contract=service||hasService(paths)||hasService(changedPaths);
  const contractCases=cases.filter(c=>c.check==='functional'&&c.steps?.some(s=>
    s.action==='response'&&s.status>=200&&s.status<300&&s.field&&Object.hasOwn(s,'value'))).map(c=>c.id);
  if(contract&&!contractCases.length)blockers.push('缺少接口契约的实际响应断言');
  if(!cases.some(c=>c.check==='functional'))blockers.push('缺少可执行的行为用例');
  if(impact==='unknown')blockers.push('影响范围待核对');
  return {impact,visual:impact==='service'?'NOT_APPLICABLE':'REQUIRED',themes,
    reason:impact==='service'?'无界面影响':impact==='ui'?'涉及界面':'影响范围待核对',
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
