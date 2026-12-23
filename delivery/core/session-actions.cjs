'use strict';
// Only an authenticated interactive inspection creates a form. The client
// never supplies a workflow operation, run id, candidate, or acceptance key.
const keys={
  preset:'项目预设','workflow.concurrency':'最大并发','workflow.execution':'执行方式',
  'workflow.componentFirst':'组件优先','workflow.developer':'开发执行器','workflow.reviewer':'评审执行器',
  'documents.story':'Story 设计','documents.cases':'测试用例','documents.storyTemplate':'Story 模板',
  'repair.enabled':'自动返修','repair.maxRounds':'返修上限','testing.evidence.screenshots':'截图',
  'testing.visual.enabled':'视觉验证','testing.functional.enabled':'功能验证','review.enabled':'独立评审',
  'release.mode':'交付方式','release.target':'目标分支','release.autoMerge':'自动合入',
  'usage.warnAtPercent':'用量提醒百分比','usage.runTokens':'Token 预算',rules:'项目规范'
};
const pick=(obj,key)=>key.split('.').reduce((v,k)=>v?.[k],obj);
function check(ok){if(!ok)throw Error('请重新核对项目、输入与版本')}
function values(settings,info){
  const out={};
  for(const key of Object.keys(keys)){
    let v=key==='rules'?settings.rules:pick(settings.effective,key);
    if(key==='workflow.developer')v??=info.defaultAgent;
    if(key==='workflow.reviewer')v??=info.reviewAgent;
    if(key==='release.target')v??=info.target;
    if(key==='release.mode')v??=info.git?.prMode;
    if(key==='release.autoMerge')v??=info.git?.autoMerge??false;
    if(v!=null)out[key]=v;
  }
  return out;
}
async function settings(wf,issue){
  const [state,info]=await Promise.all([wf('workflow_settings'),wf('project_info')]);
  const current=values(state,info);
  const options={developer:info.developmentAgents||[],reviewer:info.reviewAgents||[],delivery:info.profile==='delivery'};
  return {settings:{current,options,labels:keys,repository:info.repository,restart:state.restartRequired,
    ticket:issue('settings',{revision:state.revision,options})}};
}
function settingsArgs(input,form){
  const {revision,options}=input;
  const args={revision,patch:{}};
  for(const [key,value] of Object.entries(form)){
    check(Object.hasOwn(keys,key)&&['string','boolean','number'].includes(typeof value));
    if(key==='rules'){args.rules=value;continue}
    if(key.startsWith('release.'))check(options.delivery);
    if(key==='workflow.developer')check(options.developer.includes(value));
    if(key==='workflow.reviewer')check(options.reviewer.includes(value));
    const parts=key.split('.'),last=parts.pop();
    const group=parts.reduce((v,k)=>v[k]??={},args.patch);
    group[last]=value;
  }
  return args;
}
async function acceptance(wf,runId,sha,issue){
  const p=await wf('acceptance_packet',{runId});
  check(p.candidateSha===sha&&p.acceptanceKey&&p.runId===runId);
  const key={runId,candidateSha:sha,acceptanceKey:p.acceptanceKey};
  const scope={actions:p.actions,blocked:!!p.blocks.length,cases:p.cases.map(c=>c.id)};
  return {cases:p.cases,behaviors:p.behaviors,files:p.changedFiles,blocks:p.blocks.length,
    decision:{actions:p.actions,target:p.target,repo:p.repository,mode:p.prMode,
      blocked:p.blocks.map(b=>b.summary||b.reason||b.check||b.id||'环境受限'),
      ticket:issue('decide',{key,scope})}};
}
async function act(wf,intent,form,issue){
  const {action,input}=intent;
  check(form&&typeof form==='object'&&!Array.isArray(form));
  if(action==='settings'){
    const args=settingsArgs(input,form);
    const preview=await wf('workflow_settings',args);
    check(preview.revision===input.revision);
    const changes=preview.changes.map(({key,before,after,updated})=>({
      label:keys[key]||key,...(updated||key==='documents.storyTemplate'?{updated:true}:{before,after})}));
    if(!changes.length&&!preview.changed)return {unchanged:true};
    return {changes,confirm:issue('saveSettings',args)};
  }
  if(action==='saveSettings'){
    check(!Object.keys(form).length);
    const saved=await wf('workflow_settings',{...input,apply:true});
    check(saved.applied);
    return {saved:true,restart:saved.restartRequired};
  }
  const {key,scope}=input;
  const packet=await wf('acceptance_packet',{runId:key.runId});
  check(packet.acceptanceKey===key.acceptanceKey&&packet.candidateSha===key.candidateSha&&
    !!packet.blocks.length===scope.blocked);
  let operation,args;
  if(form.action==='return'){
    const feedback=typeof form.feedback==='string'?form.feedback.trim():'';
    check(scope.cases.includes(form.caseId)&&feedback&&feedback.length<=3000);
    operation='request_changes';args={...key,caseId:form.caseId,feedback};
  }else if(form.action==='retest'){
    operation='retest_candidate';args=key;
  }else{
    check(['local','draft_pr'].includes(form.action)&&scope.actions.includes(form.action)&&packet.actions.includes(form.action));
    check(!scope.blocked||form.waive===true);
    operation='accept_candidate';args={...key,action:form.action,...(scope.blocked&&{waiveBlocks:true})};
  }
  const result=await wf(operation,args);
  return {decision:form.action,phase:result.phase};
}
module.exports={settings,acceptance,act};
