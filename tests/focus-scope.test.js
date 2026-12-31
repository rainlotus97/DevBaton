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
test('C31 native claims require native evidence, device claims require a physical device',async t=>{
 for(const actual of ['browser','emulation','native',undefined])assert.equal(verifyDevice({actual,required:'physical'}).status,'UNVERIFIED');
 assert.equal(verifyDevice({actual:'browser',required:'native'}).status,'UNVERIFIED');
 assert.equal(verifyDevice({actual:'physical',required:'physical'}).status,'PASS');

 // A green browser trace and two independent receipts would otherwise admit the candidate.
 const {evaluate}=require('../delivery/merge-checks.cjs');
 const {createService}=require('../delivery/studio/service.cjs');
 const {evidence}=require('../delivery/protocol.cjs');
 const {receipt}=require('./delivery-agent-fixture.cjs');
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'device-scope-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const run={id:'R31',project:'A',baseline:{baseSha:'a'.repeat(40)},candidateSha:'b'.repeat(40),
   mergeBase:'a'.repeat(40),agentRoles:{qa:'qa',review:'review'}};
 const {checks,store}=installEvidence(t,run);
 const cfg={checks};
 for(const role of ['qa','review'])run.evidence.push(evidence(run,role,'PASS',receipt(role,role)));
 const inspect=createService({repo:state,state,project:run.project,preview:false,access:{canRun:true},
   config:cfg,client:{},getRun:async()=>structuredClone(run)});
 const audit=()=>inspect('evidence.audit',{runId:run.id,deviceEvidence:{actual:'physical',status:'PASS'}});
 for(const required of [undefined,'browser']){
   checks.functional.requiredDevice=required;
   run.mergeChecks=evaluate(cfg,run,store);
   assert.equal(run.mergeChecks.eligible,true);
   const view=await audit();
   assert.equal(view.canApprove,true);
   assert.equal(view.canMerge,true);
   assert.equal(view.device.actual,'browser');
   assert.equal(view.device.status,'PASS');
 }
 const prior=run.mergeChecks;
 for(const required of ['native','physical']){
   checks.functional.requiredDevice=required;
   run.deviceEvidence={actual:'physical',required:'browser',status:'PASS'};
   run.mergeChecks=evaluate(cfg,run,store);
   assert.equal(run.mergeChecks.eligible,false);
   // Even a stale cached PASS from before the requirement changed must not unlock controls.
   run.mergeChecks=prior;
   const view=await audit();
   assert.equal(view.device.actual,'emulation');
   assert.equal(view.device.status,'UNVERIFIED');
   assert.equal(view.canApprove,false);
   assert.equal(view.canMerge,false);
   assert.equal(view.checks.eligible,false);
 }
 checks.functional.requiredDevice='browser';
 delete run.deviceEvidence;
 run.evidence.find(r=>r.check==='functional').cases[0].trace.sha256='0'.repeat(64);
 assert.equal((await audit()).canApprove,false);
 assert.equal(evaluate(cfg,run,store).eligible,false);
});
test('C31 an isolated UI Test receipt for an emulator cannot attest physical hardware',t=>{
 const {evaluate,proof}=require('../delivery/merge-checks.cjs');
 const run={id:'emulator',baseline:{baseSha:'a'.repeat(40)},candidateSha:'b'.repeat(40)};
 const {checks,store,requests}=installEvidence(t,run);
 const arkui={device:'emulator-01',system:'openharmony'};
 run.platform='arkui';
 checks.functional={mode:'arkui',uiTest:true,requiredDevice:'physical'};
 for(const [i,attempt] of run.stageAttempts.entries()){
   const row=attempt.result.checks[0];
   const item=row.cases[0];
   const steps=JSON.parse(store.get(item.trace));
   steps[0].control.snapshotId='isolated-snapshot-'+i;
   item.trace=store.put('uitest/steps',steps);
   Object.assign(row,arkui,{platform:'arkui',hap:store.put('application/vnd.openharmony.hap',Buffer.from('fixture'))});
   attempt.result.mergeProof=proof({...requests[i],platform:'arkui'},attempt.result.checks);
   if(i===1)run.evidence=structuredClone(attempt.result.checks);
 }
 const cfg={checks,arkui};
 const measured=evaluate(cfg,run,store);
 assert.equal(measured.tdd.status,'PASS');
 assert.equal(measured.device.actual,'native');
 assert.equal(measured.device.status,'UNVERIFIED');
 assert.equal(measured.eligible,false);
 checks.functional.requiredDevice='native';
 assert.equal(evaluate(cfg,run,store).device.status,'PASS');
 arkui.device='other';
 assert.equal(evaluate(cfg,run,store).device.status,'UNVERIFIED');
});
test('C33 actual impact may only add requirements and unknown changes cannot exempt visual checks',()=>{
 for(const paths of [['api/tasks.js','shared/theme.css'],['apps/ui.css'],['shared/lib.js'],['api/../api/a.js'],[],['api/tasks.js','unknown']]){
   const v=verificationScope({config,draft:service,changedPaths:paths});
   if(v.impact==='unknown'){
     assert.equal(v.visual,'UNVERIFIED');
     assert.deepEqual(v.themes,[]);
     assert.match(v.blockers.join(),/待核对/);
     assert.deepEqual(applicable(config,service,config.requiredChecks,paths),config.requiredChecks);
     continue;
   }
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

test('C46 explicit service-only contract: real GET with typed red/green, no page, replay against approved scope',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {git}=require('../delivery/git.cjs');
 const {testing}=require('../delivery/testing.cjs');
 const {VERSION,artifacts}=require('../delivery/protocol.cjs');
 const {evaluate}=require('../delivery/merge-checks.cjs');
 const {plan}=require('../delivery/plan.cjs');
 const {validateWeb,validBlackboxEvidence}=require('../delivery/blackbox.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'contract-only-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const repo=path.join(root,'repo'), store=artifacts(path.join(root,'artifacts'));
 fs.mkdirSync(path.join(repo,'api'),{recursive:true});
 await git(repo,['init','-q']);
 async function commit(value) {
   fs.writeFileSync(path.join(repo,'api/tasks.js'),`
     require('node:http').createServer((req,res)=>{
       if(req.url!=='/tasks'){res.statusCode=404;return res.end();}
       res.setHeader('Content-Type','application/json');
       res.end(JSON.stringify({count:${JSON.stringify(value)},secret:'NEVER COPY BODY'}));
     }).listen(Number(process.argv[2]),'127.0.0.1');`);
   await git(repo,['add','api/tasks.js']);await git(repo,['commit','-qm','set count']);
   return git(repo,['rev-parse','HEAD']);
 }
 const baseSha=await commit('1'), candidateSha=await commit(1);
 const project='contract',platform='web';
 const spec={mode:'web',origin:'http://127.0.0.1:0',start:['node','api/tasks.js','{port}'],browserExecutable:'/missing'};
 const cfg={...config,project,platform,repo,profile:'delivery',target:'dev',
   defaultAgent:'dev',reviewAgent:'review',agents:{dev:{provider:'codex'},review:{provider:'codex'}},
   release:{autoMerge:true,repository:'isolated/example',target:'dev'},checks:{...config.checks,functional:spec}};
 const test={...service.cases[0],contractOnly:true,id:'C',owner:'T',expected:'count is numeric 1'};
 const baseline={project,platform,version:VERSION,baseSha,openapi:{paths:{'/tasks':{get:{operationId:'tasks'}}}},
   tasks:[{id:'T',title:'Return typed count',paths:['api/tasks.js'],behaviors:['B']}],
   behaviors:[{id:'B',requirement:'Read typed count',flow:'GET tasks',api:{decision:'change',operations:['tasks']},
     ui:{kind:'none'},cases:['C']}],cases:[test]};
 const compile=draft=>plan(cfg,draft,undefined,s=>s,stage=>({call:async()=>({version:VERSION,stage,project,platform,checks:['functional'],contract:stage})}));
 assert.throws(()=>validateWeb(test),/页面断言/);
 const {revision,planHash,requiredChecks}=await compile(baseline);
 assert.deepEqual(requiredChecks,['functional','review']);
 for(const change of [{contractOnly:false},{steps:[{...test.steps[0],method:'PATCH'}]},
   {steps:[{...test.steps[0],field:undefined}]},{steps:[{...test.steps[0],path:'/unapproved'}]}]){
   await assert.rejects(compile({...baseline,cases:[{...test,...change}]}));
 }
 await assert.rejects(compile({...baseline,tasks:[{...baseline.tasks[0],paths:['web/page.tsx']}]}));
 const run={id:'contract-test',platform,baseline,planHash,revision,requiredChecks,mergeVerification:true,candidateSha,round:1,stageAttempts:[]};
 const execute=testing(cfg,path.join(root,'state'),store);
 for(const red of [true,false]){
   const jobId=red?'base':'candidate',sha=red?baseSha:candidateSha;
   const request={project,platform,version:VERSION,baseSha,candidateSha:sha,revision,runId:run.id,jobKey:jobId,
     checks:['functional'],cases:[test],includeQA:false,operation:red?'tdd-red':'test',
     mergeVerification:{planHash,round:1,stage:red?'red':'green'}};
   const result=await execute(request,{key:jobId,signal:AbortSignal.timeout(16000)});
   assert.equal(result.status,red?'FAIL':'PASS',JSON.stringify(result));
   const row=result.checks[0].cases[0];
   assert.equal(row.capture.status,'contract');
   assert.equal(row.frames,undefined);
   assert.equal(row.trace.type,'api/steps');
   assert.doesNotMatch(store.get(row.trace).toString(),/NEVER COPY BODY/);
   assert.equal(checkedTrace(test,row,platform,store,sha,red)[0].action,'response');
   assert.throws(()=>checkedTrace(test,row,platform,store,red?candidateSha:baseSha,red));
   assert.throws(()=>checkedTrace({...test,steps:[{...test.steps[0],path:'/different'}]},row,platform,store,sha,red));
   assert.equal(validBlackboxEvidence({...test,contractOnly:false},row,platform),false);
   run.stageAttempts.push({jobId,candidateSha:sha,round:1,status:result.status,stage:request.operation,result});
   if(!red)run.evidence=structuredClone(result.checks);
 }
 const invalid=await execute({project,platform,version:VERSION,baseSha,candidateSha:baseSha,revision,runId:run.id,jobKey:'invalid',
   checks:['functional'],cases:[{...test,steps:[{...test.steps[0],field:'missing'}]}],includeQA:false,operation:'tdd-red',
   mergeVerification:{planHash,round:1,stage:'red'}},{key:'invalid',signal:AbortSignal.timeout(16000)});
 assert.equal(invalid.status,'UNAVAILABLE','a missing field cannot serve as an observed red value');
 const result=evaluate(cfg,run,store);
 assert.equal(result.eligible,true,JSON.stringify(result));
 assert.equal(result.contract.status,'PASS');
 assert.equal(result.device,undefined);
 assert.equal(evaluate({...cfg,requiredDevice:'browser'},run,store).eligible,false);
 assert.equal(result.visual.status,'NOT_APPLICABLE');
 run.baseline.behaviors[0].ui={kind:'modify_page',route:'/'};
 assert.equal(evaluate(cfg,run,store).eligible,false);
});

test('a UI change cannot mask API contract requirements in the approved or measured scope',()=>{
 const mixed=['web/board.tsx','api/tasks.js'];
 const ui=['web/board.tsx'];
 for(const [approved,changedPaths] of [[mixed,ui],[ui,mixed],[mixed,mixed],[ui,[...mixed,'shared/tool.js']]]){
   const draft={behaviors:[{ui:{kind:'modify_page'}}],tasks:[{paths:approved}],
     cases:[{id:'C1',check:'functional',steps:[{action:'text',testId:'tasks',value:'ready'}]}]};
   const missing=verificationScope({config,draft,changedPaths});
   assert.equal(missing.visual,changedPaths.includes('shared/tool.js')?'UNVERIFIED':'REQUIRED');
   assert.equal(missing.contract,'REQUIRED');
   assert.match(missing.blockers.join(),/接口契约/);
   draft.cases[0].steps.unshift(service.cases[0].steps[0]);
   const covered=verificationScope({config,draft,changedPaths});
   assert.deepEqual(covered.contractCases,['C1']);
   if(changedPaths.includes('shared/tool.js')){assert.match(covered.blockers.join(),/待核对/);continue;}
   assert.deepEqual(covered.blockers,[]);
   assert.deepEqual(covered.themes,['light','dark']);
 }
});

test('auth, redirect, timeout and rate-limit responses cannot provide TDD red evidence',t=>{
 const run={id:'R',baseline:{baseSha:'a'.repeat(40)},candidateSha:'b'.repeat(40)};
 const {store}=installEvidence(t,run,{service:true});
 const test=run.baseline.cases[0],red=run.stageAttempts[0].result.checks[0].cases[0];
 const [entry]=JSON.parse(store.get(red.trace));
 const replay=observed=>checkedTrace(test,{...red,observed,
   trace:store.put('web/steps',[{...entry,observed}])},'web',store,run.baseline.baseSha,true);
 assert.equal(replay('HTTP 200 · state=pending')[0].status,'FAIL');
 for(const status of [301,302,307,400,401,403,404,407,408,429,500,504]){
   assert.throws(()=>replay('HTTP '+status),/实际值差异/,String(status));
 }
});

test('mixed API and UI changes cannot merge on valid TDD and paired pixels alone',t=>{
  const run={id:'mixed',baseline:{baseSha:'a'.repeat(40)},candidateSha:'b'.repeat(40)};
  const {store,checks,requests}=installEvidence(t,run);
  const {proof,evaluate}=require('../delivery/merge-checks.cjs');
  assert.equal(evaluate({checks},run,store).eligible,true);
  const candidate=run.stageAttempts[1].result;
  candidate.checks[0].changedPaths=['api/tasks.js','web/button.css'];
  candidate.mergeProof=proof(requests[1],candidate.checks);
  run.evidence=structuredClone(candidate.checks);
  const result=evaluate({checks},run,store);
  assert.equal(result.tdd.status,'PASS');
  assert.equal(result.visual.status,'PASS');
  assert.equal(result.contract.status,'FAIL');
  assert.equal(result.eligible,false);
});

test('P02 selects script, docs, tests and behavior checks without visual fallbacks',()=>{
 const cfg={...config,verification:{paths:{'web/keys.ts':'interaction'}},
   requiredChecks:[...config.requiredChecks,'proofs'],checks:{...config.checks,
     proofs:{command:['node','check'],report:'report.json',observes:{sideEffect:'effect',examples:'example',links:'links',suite:'tests'}}}};
 const draft={behaviors:[{ui:{kind:'modify_page'}}],
   tasks:[{id:'T1',paths:['cli/export.js','docs/guide.md']},{id:'T2',dependsOn:['T1'],paths:['web/keys.ts','tests/export.js']}],
   cases:[{id:'keys',check:'functional',owner:'T2',steps:[{action:'text',testId:'result',value:'saved'}]},
     ...['effect','example','links','tests'].map(id=>({id,check:'proofs',owner:id==='tests'?'T2':'T1'}))]};
 const scope=verificationScope({draft,config:cfg});
 assert.deepEqual(scope.blockers,[]);
 assert.deepEqual(scope.tasks[1].dependsOn,['T1']);
 assert.equal(scope.probes.length,4);
 assert.deepEqual(applicable(cfg,draft,cfg.requiredChecks),['functional','review','proofs']);
 draft.cases.pop();
 assert.match(verificationScope({draft,config:cfg}).blockers.join(),/suite/);
});
test('P02 shared CSS restores affected scenes and API mutations require readback',()=>{
 const cfg={...config,verification:{scenes:{'shared/theme.css':['light','dark']}}};
 const draft=structuredClone(service);
 const step=draft.cases[0].steps[0];
 step.method='PATCH';
 const changedPaths=['shared/theme.css'];
 const inspect=()=>verificationScope({draft,config:cfg,changedPaths});
 assert.match(inspect().blockers.join(),/持久化/);
 draft.cases[0].steps.push({...step,method:'GET'});
 assert.deepEqual(inspect().blockers,[]);
 assert.deepEqual(inspect().visualChecks,['light','dark']);
 changedPaths.push('shared/other.css');
 assert.match(inspect().blockers.join(),/other.css/);
});
