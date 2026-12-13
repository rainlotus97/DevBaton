const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {spawnSync}=require('node:child_process');
const {createRunner}=require('../delivery/runner.cjs');
const {drafts}=require('../delivery/examples/demo/draft.cjs');
const {revisionFor}=require('../delivery/protocol.cjs');
const {modelCenter,snapshot,policyPath}=require('../delivery/model-store.cjs');
const {receipt}=require('./delivery-agent-fixture.cjs');

test('model policy is bound to approval, pinned on dispatch and non-retryable QA failures pause',async t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'model-run-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const {original:draft}=drafts('a'.repeat(40));
  const config={profile:'local',project:draft.project,platform:'web',state,modelCenter:true,
    agents:{dev:{provider:'codex'},qa:{provider:'claude'},reviewer:{provider:'codex'}},
    defaultAgent:'dev',reviewAgent:'reviewer',qaAgent:'qa',requiredChecks:['functional','qa','review'],
    checks:{functional:{mode:'web',start:['node','app.cjs','{port}'],origin:'http://127.0.0.1:49000'}},
    stages:{requirements:'req',implement:'impl',test:'test',review:'review'}};
  const registry={resolve:async()=>({info:{modelPolicyFile:policyPath(config)}})};
  const calls=[];
  const clients=new Map([['req',{call:async()=>({baseline:draft,revision:revisionFor(draft)})}]]);
  for(const stage of ['implement','test','review']){
    clients.set(config.stages[stage],{async call(name,{request}={}){
      if(name==='describe_stage')return {stage,version:draft.version,project:draft.project,platform:'web',contract:stage,checks:['functional','qa']};
      assert.equal(name,'start');
      calls.push({stage,request});
      return {state:'FINISHED',result:stage==='implement'?{
        status:'PASS',inputSha:draft.baseSha,candidateSha:'b'.repeat(40),
        ...(request.task?receipt(request.agent,'developer'):{})
      }:{status:'UNAVAILABLE',code:'AUTH',failure:{retryable:false},checks:[]}};
    }});
  }
  const runner=createRunner(db,config,{},clients);
  t.after(()=>runner.close());
  const validate=()=>runner.tools.validate_draft.call({draft});
  const start=p=>runner.tools.approve_and_start.call({draftId:'pilot',version:1,planHash:p.planHash,approval:p.revision});
  const first=await validate();
  const roles=snapshot(config);
  assert.equal(roles.qa.provider,'claude');
  roles.developer.model='model-A';
  const a=await modelCenter(registry,{projectId:'pilot',roles,version:'initial'});
  await assert.rejects(start(first),/plan changed/i);
  const second=await validate();
  assert.notEqual(first.planHash,second.planHash);
  const {id}=await start(second);
  roles.developer.model='model-B';
  await modelCenter(registry,{projectId:'pilot',roles,version:a.version});
  for(let i=0;i<14;i++)await runner.tick();
  const run=runner.tools.run_status.call({runId:id});
  assert.equal(run.paused,true);
  assert.equal(calls.filter(c=>c.stage==='test').length,1);
  assert.ok(calls.some(c=>c.request.task));
  assert.ok(calls.every(c=>c.request.modelRoles.developer.model==='model-A'));
  assert.equal((await validate()).modelRoles.developer.model,'model-B');
});

test('client installation rejects disabled providers before any discovery or CLI launch',()=>{
  // Deliberately use an empty PATH. No provider binaries can be launched.
  const result=spawnSync(process.execPath,[require.resolve('../delivery/desktop/setup.cjs'),'agy'],{
    env:{...process.env,PATH:''},encoding:'utf8',timeout:5000
  });
  assert.equal(result.status,1);
  assert.match(result.stderr,/仅支持 Codex/);
});

async function modelRun(t,backups,failures,qaBackups=[]){
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'model-order-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const {original:draft}=drafts('a'.repeat(40));
  const config={profile:'local',project:draft.project,platform:'web',state,modelCenter:true,
    agents:{dev:{provider:'codex'},manual:{provider:'claude',role:'developer'},qa:{provider:'codex'},reviewer:{provider:'codex'}},
    defaultAgent:'dev',reviewAgent:'reviewer',qaAgent:'qa',requiredChecks:['functional','qa','review'],
    checks:{functional:{mode:'web',start:['node','app.cjs','{port}'],origin:'http://127.0.0.1:49000'}},
    stages:{requirements:'req',implement:'impl',test:'test',review:'review'}};
  const models=snapshot(config);
  const choice=model=>({provider:'codex',model,effort:'low'});
  models.developer={...choice('A'),fallbacks:backups.map(choice)};
  models.qa={...choice('QA'),fallbacks:qaBackups.map(choice)};
  fs.writeFileSync(policyPath(config),JSON.stringify({version:'1',roles:models}));
  const calls=[];
  const clients=new Map([['req',{call:async()=>({baseline:draft,revision:revisionFor(draft)})}]]);
  for(const stage of ['implement','test','review']){
    clients.set(config.stages[stage],{async call(name,{request}={}){
      if(name==='describe_stage')return {stage,version:draft.version,project:draft.project,platform:'web',contract:stage,checks:['functional','qa']};
      assert.equal(name,'start');
      const model=request.agent==='manual'?'manual':request.task?request.modelRoles.developer.model:request.includeQA?request.modelRoles.qa.model:undefined;
      if(model)calls.push(model);
      const code=failures[model];
      if(code)return {state:'FINISHED',result:{status:'UNAVAILABLE',code,failure:{code,retryable:false},checks:[]}};
      return {state:'FINISHED',result:stage==='implement'?{
        status:'PASS',inputSha:draft.baseSha,candidateSha:'b'.repeat(40),
        ...(request.task?receipt(request.agent,'developer'):{})
      }:{status:'NOT_RUN',checks:[]}};
    }});
  }
  const runner=createRunner(db,config,{},clients);
  t.after(()=>runner.close());
  const plan=await runner.tools.validate_draft.call({draft});
  const {id}=await runner.tools.approve_and_start.call({draftId:'pilot',version:1,planHash:plan.planHash,approval:plan.revision});
  async function run(){
    for(let i=0;i<16;i++)await runner.tick();
    return runner.tools.run_status.call({runId:id});
  }
  return {run,calls,id,tools:runner.tools};
}

test('C01 role model fallbacks are ordered, scoped and immutable; stop at first success',async t=>{
  const {run,calls}=await modelRun(t,['B','C','D'],{A:'QUOTA',B:'MODEL_UNAVAILABLE',QA:'AUTH'},['QA2']);
  const result=await run();
  assert.deepEqual(calls,['A','B','C','QA','QA2']);
  assert.equal(result.modelRoles.developer.model,'A');
  assert.equal(result.units.settings.state,'PASS');
  assert.deepEqual(result.modelAttempts.filter(row=>row.role==='developer').map(row=>row.model),['A','B','C']);
});
test('C02 unconfigured provider failure pauses without changing providers',async t=>{
  const {run,calls}=await modelRun(t,[],{A:'MODEL_UNAVAILABLE'});
  const result=await run();
  assert.deepEqual(calls,['A']);
  assert.equal(result.paused,true);
  assert.equal(result.hold.reason,'MODEL_UNAVAILABLE');
});
test('C03 exhausted queue resumes only after operator chooses another profile',async t=>{
  const {run,calls,tools,id}=await modelRun(t,['B'],{A:'QUOTA',B:'AUTH'});
  assert.equal((await run()).paused,true);
  assert.deepEqual(calls,['A','B']);
  await tools.reassign.call({runId:id,unitId:'settings',agent:'manual'});
  await tools.resume_run.call({runId:id});
  assert.equal((await run()).units.settings.state,'PASS');
  assert.deepEqual(calls,['A','B','manual','QA']);
});

test('exhausted QA quota can be resumed without looping through earlier models',async t=>{
  const {run,calls,tools,id}=await modelRun(t,[],{QA:'AUTH',QA2:'QUOTA'},['QA2']);
  assert.equal((await run()).hold.code,'QUOTA');
  await tools.resume_run.call({runId:id});
  assert.equal((await run()).paused,true);
  assert.deepEqual(calls,['A','QA','QA2','QA2']);
});
