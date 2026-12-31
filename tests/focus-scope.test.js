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
 assert.equal(result.visual.status,'NOT_APPLICABLE');
 run.baseline.behaviors[0].ui={kind:'modify_page',route:'/'};
 assert.equal(evaluate(cfg,run,store).eligible,false);
});
