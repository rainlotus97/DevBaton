'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {priorReceipt,evidenceContext}=require('../delivery/review-context.cjs');
const {VERSION}=require('../delivery/protocol.cjs');
const sha='1'.repeat(40);
const sample=file=>({sha,sourceId:file,digest:'b'.repeat(64),caseId:'save',rows:[
  {id:'persists',file,status:'PASS',assertions:['actual === expected'],observations:['after restart']}]});
function scenario(){
  const previousNotes=[{path:'cited.js',summary:'verify persisted state',severity:'blocking'}];
  const request={runId:'sample',candidateSha:sha,revision:'a'.repeat(64),agent:'audit',platform:'web',
    requiredChecks:['qa'],evidence:[{check:'qa',status:'PASS'}],
    deliveryHistory:{previousNotes,supplements:[sample('old.js'),sample('cited.js')]}};
  const context={...evidenceContext(request).receipt,role:'review',mode:'fresh',reviewMode:'evidence',
    packetOnly:true,resumeRequested:false,resumed:false};
  const check={context,candidateSha:sha,revision:request.revision,version:VERSION,platform:'web',check:'review',
    agent:'audit',status:'REVIEW',findings:previousNotes,evidenceGaps:[],log:{version:VERSION,type:'review/log',sha256:'d'.repeat(64)}};
  const attempt={status:'REVIEW',stage:'review',candidateSha:sha,result:{status:'REVIEW',check}};
  const run={...request,stageAttempts:[attempt],previousReviewNotes:previousNotes,reviewSupplements:request.deliveryHistory.supplements};
  request.deliveryHistory.supplements.push(sample('new.js'));
  const prior=()=>priorReceipt(run,'audit',{get:()=>Buffer.from('checked log')});
  request.deliveryHistory.priorProofs=prior();
  return {request,check,run,prior};
}
test('unchanged re-review indexes only previously reviewed passes and keeps cited, new and unresolved details',()=>{
  const {request}=scenario(),snapshot=structuredClone(request);
  const {receipt,request:projected}=evidenceContext(request);
  assert.equal(receipt.indexedRows,1);
  const [old,cited,fresh]=projected.deliveryHistory.supplements;
  assert.ok(old.rows[0].previouslyReviewed);
  assert.deepEqual(cited.rows,snapshot.deliveryHistory.supplements[1].rows);
  assert.deepEqual(fresh.rows,snapshot.deliveryHistory.supplements[2].rows);
  assert.deepEqual(projected.deliveryHistory.previousNotes,snapshot.deliveryHistory.previousNotes);
  assert.deepEqual(snapshot,request);
});
test('a changed candidate, model, gate, assertion or replaced proof invalidates reuse',()=>{
  for(const edit of [
    r=>r.candidateSha='2'.repeat(40),r=>r.modelRoles={review:{model:'other'}},r=>r.evidence[0].status='FAIL',
    r=>r.deliveryHistory.supplements[0].rows[0].observations.push('different'),
    r=>r.deliveryHistory.supplements.splice(1,1),r=>delete r.deliveryHistory.priorProofs
  ]){
    const {request}=scenario();edit(request);
    assert.equal(evidenceContext(request).receipt.indexedRows,0);
  }
});
test('incomplete log, changed findings, failed or resumed attempts cannot acknowledge evidence',()=>{
  for(const edit of [
    c=>delete c.log,c=>c.context.resumed=true,c=>c.findings=[],c=>c.status='FAIL',
    c=>c.context.packetOnly=false,c=>c.agent='other',c=>c.evidenceGaps=['qa']
  ]){
    const {prior,check}=scenario();assert.ok(prior());edit(check);assert.equal(prior(),undefined);
  }
});
test('review transport retains the complete changed lines and exact per-client test actions',()=>{
  const {compactPatch}=require('../delivery/review.cjs');
  const patch='diff --git a/src/x.js b/src/x.js\nindex 1111111..2222222 100644\n--- a/src/x.js\n+++ b/src/x.js\n@@ -1 +1 @@\n-return false;\n+return true;\n';
  assert.equal(compactPatch(patch),patch.split('\n').filter((_,i)=>i===0||i>=4).join('\n'));
  const rename=patch.replace('b/src/x.js','b/src/y.js');
  assert.equal(compactPatch(rename),rename);
  const {reviewInput}=require('../delivery/context.cjs');
  const steps=Array.from({length:12},(_,i)=>({action:'text',testId:'label',value:'checked '+i}));
  const request={candidateSha:sha,cases:[{id:'first',steps},{id:'retry',steps:[...steps,{action:'visible',client:'secondary',testId:'done'}]}],
    evidence:[{check:'functional',candidateSha:sha}]};
  const encode=short=>reviewInput(request,'',[],null,null,short);
  const [a,b]=JSON.parse(encode(true)).cases;
  assert.deepEqual(b.sameFirstActionsAs,{caseId:'first',count:12});
  assert.deepEqual([...a.actions,...b.actions],JSON.parse(encode(false)).cases[1].actions);
  assert.ok(encode(true).length<encode(false).length);
});
