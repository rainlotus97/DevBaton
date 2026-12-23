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

test('review keeps previous real observations, named assertions and uncut output in the fresh model context',()=>{
  const {request}=scenario();
  const {request:next}=evidenceContext(request);
  const first=next.deliveryHistory.supplements[0].rows[0];
  assert.equal(first.previouslyReviewed,true);
  assert.deepEqual(first.assertions,['actual === expected']);
  assert.deepEqual(first.observations,['after restart']);
  const {proofDetails}=require('../delivery/local-proof.cjs');
  const observed='告警'.repeat(310);
  const details=proofDetails("for(const part of ['title','amount'])\n  assert.ok(text.includes(part));", '# observation '+observed);
  assert.match(details.assertions[0],/amount.*assert.ok/);
  assert.equal(details.observations[0],observed);
  console.log('observation referenced list and 620-character output retained, with prior assertion and observation');
});

test('review deduplicates identical facts across report IDs and stops unresolved follow-ups on the same SHA',()=>{
  const {attach,proofState,manage}=require('../delivery/review-evidence.cjs');
  const {request}=scenario();
  const run={id:'r',phase:'review',paused:true,settings:'s',candidateSha:sha,requiredChecks:['review'],jobs:{},
    hold:{stage:'review',result:{status:'REVIEW'}},stageAttempts:[]};
  const item=request.deliveryHistory.supplements[0];
  assert.equal(attach(run,item),true);
  const repeat=structuredClone(item);
  repeat.digest='c'.repeat(64);repeat.sourceId='fresh';repeat.rows[0].report='another TAP duration';
  repeat.rows[0].external=true;
  item.rows[0].external=true;
  repeat.rows[0].source='f'.repeat(64);
  item.rows[0].source='b'.repeat(64);
  assert.notEqual(item.rows[0].source,repeat.rows[0].source);
  assert.deepEqual(item.rows[0].assertions,repeat.rows[0].assertions);
  assert.deepEqual(item.rows[0].observations,repeat.rows[0].observations);
  assert.equal(attach(run,repeat),false);
  run.reviewedFacts={sha,keys:proofState(run).keys};
  assert.equal(proofState(run).added,0);
  repeat.rows[0].observations.push('actual second client');
  assert.equal(attach(run,repeat),true);
  assert.equal(proofState(run).added,1);
  for(let i=0;i<2;i++)run.stageAttempts.push({stage:'review',candidateSha:sha,result:{check:{context:{reviewMode:'evidence'}}}});
  assert.equal(proofState(run).remaining,0);
  assert.throws(()=>manage({load:()=>run,settingsFor:()=>run.settings},
    {action:'review',candidateSha:sha,confirmed:true,revision:require('../delivery/protocol.cjs').revisionFor(run.reviewSupplements)}),/已复核两次/);
  assert.equal(run.paused,true);
  assert.equal(run.hold.result.status,'REVIEW');
  assert.equal(proofState({...run,candidateSha:'5'.repeat(40)}).remaining,2);
  console.log('observation same facts with changed report and external source hash rejected, second observation recognized, third review denied, unresolved verdict unchanged');
});

test('record each invalidation input and result on the current candidate',()=>{
  const control=scenario().request;
  assert.equal(evidenceContext(control).receipt.indexedRows,1);
  console.log('observation Baseline scenario with intact prior review and inputs indexedRows=1');
  const mutations=[
    r=>r.candidateSha='2'.repeat(40),r=>r.modelRoles={review:{model:'other'}},r=>r.evidence[0].status='FAIL',
    r=>r.deliveryHistory.supplements[0].rows[0].observations.push('different'),
    r=>r.deliveryHistory.supplements.splice(1,1),r=>delete r.deliveryHistory.priorProofs,
    r=>r.deliveryHistory.supplements[0].rows[0].assertions[0]='changed assertion',
    r=>r.deliveryHistory.supplements[0].rows[0].status='FAIL',
    r=>r.deliveryHistory.supplements[0].rows[0].file='alternate.js'
  ];
  let count=0;
  for(const change of mutations){
    const {request}=scenario();
    change(request);
    const observed=evidenceContext(request).receipt;
    assert.equal(observed.indexedRows,0);
    count++;
    console.log('observation '+change.toString()+' expected indexedRows=0 actual indexedRows='+observed.indexedRows);
  }
  assert.equal(count,9);
  console.log('observation Same scenario and 6 mutations as tests/review-context.test.js plus changed assertion, result and file, against delivery/review-context.cjs in candidate archive');
});

test('review receives independent PASS rationale and trace identity for the same executed case',()=>{
  const {assessments,accounted}=require('../delivery/qa-report.cjs');
  const row={id:'nav',status:'PASS',trace:{sha256:'c'.repeat(64)},lastAssertion:{testId:'panel'}};
  const decision={id:'nav',status:'PASS',lastControl:'panel',reason:'Before reload and after reload the panel was visible'};
  const report={cases:[decision],status:'PASS'};
  assert.equal(accounted(report,[row]),true);
  assert.equal(accounted({...report,cases:[{...decision,lastControl:'wrong'}]},[row]),false);
  const qa={check:'qa',candidateSha:sha,status:'PASS',agent:'audit',context:{mode:'fresh'},assessments:assessments(report,[row])};
  const packet=JSON.parse(require('../delivery/context.cjs').reviewInput({candidateSha:sha,evidence:[qa]},'',[]));
  assert.equal(packet.evidence[0].audit.agent,'audit');
  assert.equal(packet.evidence[0].assessments[0].reason,decision.reason);
  assert.equal(packet.evidence[0].assessments[0].traceSha,row.trace.sha256);
  assert.equal(packet.evidence[0].assessments[0].lastControl,row.lastAssertion.testId);
  console.log('observation PASS rationale, trace digest and lastControl preserved in reviewer payload. Wrong last control rejected.');
});
