const test=require('node:test');
const assert=require('node:assert/strict');
const {accounted}=require('../delivery/qa-report.cjs');
test('an independent QA receipt accounts for all measured controls and the first failure',()=>{
  const rows=['a','b'].map(id=>({id,lastAssertion:{testId:id+'-result'}}));
  const cases=rows.map(r=>({id:r.id,status:'PASS',lastControl:r.lastAssertion.testId,reason:'observed'}));
  const report={cases,status:'PASS',caseId:null};
  assert.ok(accounted(report,rows));
  assert.equal(require('../delivery/qa-report.cjs').summary({...report,summary:'24 passed'}),'独立 QA · 2/2 条通过');
  assert.ok(!accounted({...report,cases:[cases[1],cases[1]]},rows));
  cases[0].status='FAIL';
  assert.ok(!accounted(report,rows));
  assert.ok(accounted({...report,status:'FAIL',caseId:'a'},rows));
  cases[0].lastControl='other';
  assert.ok(!accounted({...report,status:'FAIL',caseId:'a'},rows));
});
test('a QA evidence dispute cannot manufacture a waivable environment block or trigger an unavailable retry',()=>{
  const {gateStatus}=require('../delivery/qa-report.cjs');
  const rows=[{id:'bin',status:'PASS',lastAssertion:{testId:'confirm'}}];
  const report={cases:[{id:'bin',status:'BLOCK',reason:'missing negative control',lastControl:'confirm'}],
    status:'FAIL',caseId:'bin'};
  assert.equal(accounted(report,rows),true);
  assert.equal(gateStatus(report,rows),'FAIL');
  assert.equal(accounted({...report,caseId:'other'},rows),false);
  assert.equal(gateStatus({...report,status:'PASS',caseId:null},rows),'FAIL');
  assert.equal(gateStatus({...report,status:'PASS',caseId:null},[{id:'bin',status:'BLOCK'}]),'PASS');
});
test('incomplete QA receipts identify omitted cases without exposing model text',()=>{
  const rows=['save','retry'].map(id=>({id,lastAssertion:{testId:'mode'}}));
  const report={cases:[{id:'save',lastControl:'mode',reason:'private'}]};
  assert.equal(accounted(report,rows),false);
  assert.match(require('../delivery/qa-report.cjs').invalidReason(report,rows),/ · retry$/);
});
