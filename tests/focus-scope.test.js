'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {applicable}=require('../delivery/applicability.cjs');
const {verificationScope,verifyDevice,acceptReceipt,changedFiles}=require('../delivery/verification-scope.cjs');
const {checkedTrace}=require('../delivery/blackbox.cjs');
const {installEvidence}=require('./merge-evidence-fixture.cjs');
const config={platform:'web',release:{autoMerge:true},requiredChecks:['functional','light','dark','review'],
 checks:{functional:{mode:'web'},light:{mode:'visual',theme:'light'},dark:{mode:'visual',theme:'dark'}}};
const service={behaviors:[{ui:{kind:'none'}}],tasks:[{paths:['api/tasks.js']}],
 cases:[{check:'functional',steps:[{action:'response',path:'/tasks',status:200,field:'count',value:1}]}]};
test('C29 service-only impact needs real contract coverage and retains TDD',()=>{
 const scope=verificationScope({draft:service,config,changedPaths:['api/tasks.js']});
 assert.equal(scope.reason,'无界面影响');
 assert.equal(scope.visual,'NOT_APPLICABLE');
 assert.equal(scope.contract,'REQUIRED');
 assert.equal(scope.tdd,'REQUIRED');
 assert.deepEqual(scope.blockers,[]);
 assert.deepEqual(applicable(config,service,config.requiredChecks),['functional','review']);
 const missing={...service,cases:[{check:'functional',steps:[{action:'text',testId:'title',value:'ok'}]}]};
 assert.match(verificationScope({draft:missing,config}).blockers.join(),/契约/);
});
test('C31 native claims require native evidence, device claims require a physical device',()=>{
 for(const actual of ['browser','emulation','native',undefined])assert.equal(verifyDevice({actual,required:'physical'}).status,'UNVERIFIED');
 assert.equal(verifyDevice({actual:'browser',required:'native'}).status,'UNVERIFIED');
 assert.equal(verifyDevice({actual:'physical',required:'physical'}).status,'PASS');
});
test('C33 actual impact may only add requirements and unknown changes cannot exempt visual checks',()=>{
 for(const paths of [['api/tasks.js','shared/theme.css'],['apps/ui.css'],['shared/lib.js'],['api/../api/a.js'],[],['api/tasks.js','unknown']]){
   const v=verificationScope({config,draft:service,changedPaths:paths});
   assert.equal(v.visual,'REQUIRED');
   assert.deepEqual(applicable(config,service,config.requiredChecks,paths),config.requiredChecks);
   assert.deepEqual(v.themes,['light','dark']);
 }
 const ui={...service,behaviors:[{ui:{kind:'modify_page'}}]};
 assert.deepEqual(applicable(config,ui,config.requiredChecks),config.requiredChecks);
 assert.equal(verificationScope({config,draft:ui,changedPaths:['api/tasks.js']}).visual,'REQUIRED');
 const unpaired=verificationScope({config:{...config,requiredChecks:['light','functional']},draft:ui});
 assert.match(unpaired.blockers.join(),/深色/);
});
test('C70 late receipt for A cannot write over B or its revision',()=>{
 const current={candidateSha:'b'.repeat(40),revision:'c'.repeat(64),round:2,planHash:'d'.repeat(64),state:'待重验'};
 for(const field of ['candidateSha','revision','round','planHash']) {
   assert.throws(()=>acceptReceipt(current,{...current,[field]:null,status:'PASS'}),/版本冲突/);
   assert.equal(current.state,'待重验');
 }
 assert.equal(acceptReceipt(current,{...current,status:'PASS'}).status,'PASS');
});
test('C30 C32 replay old and new traces, reject infrastructure failures or changed assertion',t=>{
 const run={id:'R',baseline:{baseSha:'a'.repeat(40)},candidateSha:'b'.repeat(40)};
 const {store}=installEvidence(t,run);
 const [red,green]=run.stageAttempts.map(a=>a.result.checks[0].cases[0]);
 const check=(test,item,failed)=>checkedTrace(test,item,'web',store,failed?run.baseline.baseSha:run.candidateSha,failed);
 const test=run.baseline.cases[0];
 assert.equal(check(test,red,true).at(-1).observed,'pending');
 assert.equal(check(test,green,false).at(-1).observed,'ready');
 assert.throws(()=>check(test,{...red,status:'UNAVAILABLE'},true));
 assert.throws(()=>check({...test,steps:[{...test.steps[0],value:'other'}]},green,false));
});
test('read actual names from pinned git objects including removed and renamed paths',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {git}=require('../delivery/git.cjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'impact-'));
 try {
   await git(dir,['init','-q']);
   fs.writeFileSync(path.join(dir,'theme.css'),'a{}');
   await git(dir,['add','theme.css']);await git(dir,['commit','-qm','before']);
   const from=await git(dir,['rev-parse','HEAD']);
   await git(dir,['mv','theme.css','server.js']);await git(dir,['commit','-qm','after']);
   assert.deepEqual(await changedFiles(dir,from,await git(dir,['rev-parse','HEAD'])),['server.js','theme.css']);
 } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
