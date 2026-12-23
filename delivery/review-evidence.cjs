'use strict';
const {requireThat,revisionFor,SHA}=require('./protocol.cjs');
const {checkedTrace}=require('./blackbox.cjs');

// Attachments can inform a reviewer but can never replace a required gate.
function validateSource(run,source){
  requireThat(SHA.test(run.candidateSha) && source.candidateSha===run.candidateSha,'提交不匹配');
  requireThat(source.project===run.project && source.platform===run.platform &&
    source.testOnly && source.profile==='candidate' && source.phase==='complete' &&
    !source.decision && !source.simulation && !source.paused &&
    !Object.keys(source.jobs||{}).length,'请选择本项目已完成的独立测试');
}
// Resolve verified traces in the runner. A separate review worker may not
// have access to the test service's artifacts. Only project public assertions.
function observations(trace){
  const {controls}=require('./blackbox.cjs');
  return trace.map(s=>{
    if(!controls.includes(s.action)&&!['response','click'].includes(s.action))
      return [s.step,s.client||'main',s.action,s.testId,s.status];
    const value=x=>s.action==='response'?String(x).split(' · ')[0]:x;
    return [s.step,s.client||'main',s.action,s.testId,value(s.expected),value(s.observed)];
  });
}
function verifiedSteps(run,store){
  const rows=run.evidence.find(e=>e.check==='functional')?.cases||[];
  return rows.filter(r=>r.status==='PASS').map(r=>{
    const test=run.baseline.cases.find(c=>c.id===r.id&&c.check==='functional');
    return {id:r.id,traceSha:r.trace.sha256,steps:observations(checkedTrace(test,r,run.platform,store,run.candidateSha))};
  });
}
function receipt(run,source,caseId,store){
  validateSource(run,source);
  requireThat(!run.simulation && run.settings===source.settings && source.requiredChecks.includes('functional'),
    '执行配置已变更，请在同一环境重新测试');
  const original=run.baseline.cases.find(c=>c.id===caseId);
  requireThat(original,'找不到原始验收用例');
  const check=source.evidence.find(e=>e.check==='functional');
  requireThat(check?.candidateSha===run.candidateSha && check.revision===source.revision &&
    check.status==='PASS' && check.cases?.length,'缺少通过的功能证据');
  requireThat(check.cases.length<=32,'每次最多补充 32 条，请按功能拆分');
  const rows=check.cases.map(row=>{
    const test=source.baseline.cases.find(c=>c.id===row.id&&c.check==='functional');
    requireThat(test && row.status==='PASS' && row.capture?.candidateSha===run.candidateSha,'缺少与提交绑定的真实操作记录');
    const trace=checkedTrace(test,row,source.platform,store,run.candidateSha);
    // Include actual intermediate checks, including a second client or
    // relaunch. Do not include user input, paths, request bodies or screenshots.
    const observations=trace.map(({step,action,client,testId,expected,observed,status})=>({
      step,action,client:client||'main',testId,status,
      ...(action==='response'?{expected:expected.split(' · ')[0],observed:observed.split(' · ')[0]}:
        !['fill','select'].includes(action)&&{expected,observed})
    }));
    return {id:row.id,expected:test.expected,steps:trace.length,assertions:row.assertions,
      lastAssertion:row.lastAssertion,trace:row.trace.sha256,traceRef:row.trace,observations,
      artifacts:revisionFor([row.log,row.frames,row.capture])};
  });
  return {caseId,sourceId:source.id,sourceRound:source.round,sha:source.candidateSha,rows,
    digest:revisionFor([caseId,source.candidateSha,source.revision,rows])};
}
// Compare content, not TAP timestamps, source run IDs or storage handles.
// A new execution with identical observations must not buy another review.
function facts(item){
  return item.rows.map(({traceRef,trace,report,artifacts,source,...row})=>revisionFor([item.caseId,item.sha,row]));
}
function candidateReceipts(config,run,candidateSha,proofs){
  if(!proofs?.length)return {};
  const target={...run,candidateSha,reviewSupplements:[]};
  for(const {caseId,sourceId} of proofs)
    attach(target,require('./local-proof.cjs').readProof(config,target,sourceId,caseId));
  return {reviewSupplements:target.reviewSupplements,reviewedFacts:{sha:candidateSha,keys:proofState(target).keys}};
}
function proofState(run){
  const completed=(run.stageAttempts||[]).filter(s=>s.stage==='review'&&s.candidateSha===run.candidateSha&&
    s.result?.check?.context?.reviewMode==='evidence').length;
  const attempts=Math.max(completed,run.evidenceRequests?.[run.candidateSha]||0);
  const previous=new Set(run.reviewedFacts?.sha===run.candidateSha?run.reviewedFacts.keys:[]);
  const keys=[...new Set((run.reviewSupplements||[]).flatMap(facts))];
  return {attempts,remaining:Math.max(0,2-attempts),keys,added:keys.filter(k=>!previous.has(k)).length};
}
function attach(run,item){
  const items=run.reviewSupplements??=[];
  const present=new Set(items.flatMap(facts));
  if(items.some(e=>e.digest===item.digest)||facts(item).every(key=>present.has(key)))return false;
  const others=items.filter(e=>e.caseId!==item.caseId||e.sourceId!==item.sourceId);
  requireThat(others.length<12,'本次补充证据已达上限');
  // A newer execution of the same source supersedes its old reference.
  const next=others.concat(item);
  requireThat(Buffer.byteLength(JSON.stringify(next))<=192*1024,'补证内容过大，请按争议用例选择少量相关步骤');
  run.reviewSupplements=next;
  return true;
}
function eligible(run){
  return run.phase==='review' && run.paused &&
    run.hold?.stage==='review' && run.hold?.result?.status==='REVIEW' && !run.decision && !run.pr &&
    !run.testOnly && !run.simulation && !run.autoDraftPR && !Object.keys(run.jobs).length &&
    run.requiredChecks.includes('review');
}
function manage({config,load,save,gaps,store,syncBudget,settingsFor},args){
  const {runId,candidateSha,action,caseId,sourceId}=args;
  const run=load(runId);
  requireThat(candidateSha===run.candidateSha && eligible(run) && run.settings===settingsFor(config),'只允许对当前暂停待核证的本地评审补证');
  const build=(id,key)=>{
    if(/^local-[a-f0-9]{64}$/.test(id))return require('./local-proof.cjs').readProof(config,run,id,key);
    const source=load(id);
    validateSource(run,source);
    requireThat(!gaps(source,source.requiredChecks).length,'补充测试有未通过的检查');
    return receipt(run,source,key,store);
  };
  if(action==='attach'){
    const item=build(sourceId,caseId);
    const added=attach(run,item);
    if(added)save(run,'REVIEW_EVIDENCE_ATTACHED',{caseId,sourceId,digest:item.digest});
    const state=proofState(run);
    return {count:run.reviewSupplements.length,added,revision:revisionFor(run.reviewSupplements),
      remaining:state.remaining,newObservations:state.added};
  }
  const items=run.reviewSupplements||[];
  const revision=revisionFor(items);
  requireThat(action==='review' && args.confirmed===true && args.revision===revision && items.length &&
    revision!==run.lastSupplementRevision,'请核对新证据并明确确认复审');
  const state=proofState(run);
  requireThat(state.remaining>0,'同一提交已复核两次，请核对仍有争议的证据。不会继续派发或自动放行。');
  requireThat(state.added>0,'没有新的断言或实际观测，请合并缺失证据后再复核');
  for(const item of items)requireThat(build(item.sourceId,item.caseId).digest===item.digest,'补测证据已变化，请重新关联');
  requireThat(!gaps(run,run.requiredChecks.filter(k=>k!=='review')).length,'原始测试或 QA 证据不完整');
  requireThat(run.attempts<run.policy.maxAttempts,'评审预算已用完');
  // Keep the entire last verdict. The review packet already spills oversized
  // input to a scoped file. Clipping here can hide a blocker or its conclusion.
  run.previousReviewNotes=run.hold.result.findings?.map(({severity,behavior,path,line,summary})=>
    ({severity,behavior,path,line,summary}));
  (run.evidenceRequests??={})[candidateSha]=state.attempts+1;
  run.reviewedFacts={sha:candidateSha,keys:state.keys};
  run.lastSupplementRevision=revision;
  run.round++;run.paused=false;run.hold=null;
  run.evidence=run.evidence.filter(row=>row.check!=='review');
  syncBudget(run);
  requireThat(run.deadline>Date.now(),'评审时间预算已耗尽');
  save(run,'REVIEW_EVIDENCE_REQUESTED',{revision});
  return {queued:true};
}
module.exports={candidateReceipts,verifiedSteps,proofState,manage,eligible,validateSource,receipt,attach};
