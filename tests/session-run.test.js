'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const { createRunner } = require('../delivery/runner.cjs');
const { VERSION, artifacts } = require('../delivery/protocol.cjs');

function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-session-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@devbaton.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), 'init\n');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
  const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  return { dir, baseSha };
}

function makeRunnerFixture(t, v3) {
  const { dir, baseSha } = makeRepo(t);
  const stateDir = path.join(dir, '.state');
  fs.mkdirSync(stateDir, { recursive: true });
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());

  const draft = {
    version: VERSION,
    project: 'session-demo',
    platform: 'web',
    baseSha,
    title: '当前会话执行演练',
    behaviors: [
      {
        id: 'b1',
        requirement: '支持当前会话追踪进度',
        flow: '开始 -> 更新任务 -> 提交验收',
        api: { decision: 'none', operations: [], enums: [] },
        ui: { kind: 'none' },
        cases: ['c1', 'c2']
      }
    ],
    tasks: [
      { id: 't1', title: '实现核心逻辑', behaviors: ['b1'], paths: ['src'], dependsOn: [] }
    ],
    cases: [
      { id: 'c1', owner: 't1', check: 'build', expected: '主流程通过' },
      { id: 'c2', owner: 't1', check: 'build', expected: '第三方异常受限可标 BLOCK' }
    ]
  };

  const config = {
    ...(v3 && {v3}),
    project: 'session-demo',
    platform: 'web',
    profile: 'local',
    repo: dir,
    state: stateDir,
    defaultAgent: 'dev',
    reviewAgent: 'rev',
    agents: {
      dev: { provider: 'codex', role: 'developer' },
      rev: { provider: 'codex', role: 'review' }
    },
    requiredChecks: ['build', 'review'],
    reviewNeeds: ['build'],
    checks: {
      build: { command: ['node', '-v'] }
    },
    stages: {
      requirements: 'local:req',
      implement: 'local:implement',
      test: 'local:test',
      review: 'local:review'
    }
  };

  const describe = (stage, extra = {}) => ({
    call: async (name) => {
      if (name === 'describe_stage') {
        return { stage, version: VERSION, project: 'session-demo', platform: 'web', contract: 'c-' + stage, ...extra };
      }
      throw new Error('Unexpected stage call: ' + stage + '.' + name);
    }
  });

  const clients = new Map([
    [
      'local:req',
      {
        call: async (name) => {
          if (name === 'get_draft') return { draftId: 'd1', draftVersion: 1, draft };
          if (name === 'list_drafts') return { drafts: [{ id: 'd1', version: 1, title: draft.title }] };
          throw new Error('Unexpected requirements call: ' + name);
        }
      }
    ],
    ['local:implement', describe('implement')],
    ['local:test', describe('test', { checks: ['build'] })],
    ['local:review', describe('review')]
  ]);

  const runner = createRunner(db, config, artifacts(path.join(stateDir, 'artifacts')), clients);
  return { runner, dir, baseSha, clients, config };
}

test('legacy PASS and BLOCK reports queue real checks and cannot impersonate independent review', async (t) => {
  const { runner, dir, baseSha, clients } = makeRunnerFixture(t);

  const started = await runner.tools.start_session_run.call({ draftId: 'd1', version: 1 });
  assert.equal(started.sessionMode, true);
  assert.equal(started.phase, 'develop');
  assert.equal(started.units.t1.state, 'READY');
  assert.ok(started.events.some(e => e.kind === 'SESSION_STARTED'));

  const updated = await runner.tools.record_session_task.call({
    runId: started.id,
    taskId: 't1',
    status: 'PASS',
    summary: '完成核心实现',
    files: ['src/index.js'],
    commit: baseSha
  });
  assert.equal(updated.units.t1.state, 'PASS');
  assert.equal(updated.attempts, 1);
  assert.ok(updated.events.some(e => e.kind === 'SESSION_TASK_UPDATED'));

  fs.mkdirSync(path.join(dir,'src'));
  fs.writeFileSync(path.join(dir, 'src/index.js'), 'changed\n');
  execFileSync('git', ['add', 'src/index.js'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'impl'], { cwd: dir });
  const candidateSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  const submitted = await runner.tools.submit_session_candidate.call({
    runId: started.id,
    candidateSha,
    caseResults: [
      { id: 'c1', status: 'PASS', summary: '主流程验证通过' },
      { id: 'c2', status: 'BLOCK', summary: '外部接口恒定成功，无法触发异常' }
    ],
    reviewSummary: '当前会话完成核验，PASS+BLOCK 放行'
  });
  assert.equal(submitted.phase, 'test');
  assert.equal(submitted.sessionMode,false);
  assert.equal(submitted.legacyLocalOnly,true);
  assert.equal(submitted.candidateSha,candidateSha);
  assert.deepEqual(submitted.evidence,[]);
  assert.ok(submitted.events.some(e=>e.kind==='SESSION_CHECKS_QUEUED'));
  assert.throws(()=>runner.tools.accept_candidate.call({runId:started.id,candidateSha,action:'local'}), /not awaiting/);
  const {evidence}=require('../delivery/protocol.cjs');
  const dispatched=[];
  clients.set('local:test',{async call(action,{request}){
    dispatched.push(action);
    const cases=request.cases.map(c=>({id:c.id,status:'PASS'}));
    return {state:'FINISHED',result:{status:'PASS',checks:[evidence(request,'build','PASS',{cases})]}};
  }});
  clients.set('local:review',{async call(action,{request}){
    dispatched.push(request.agent);
    return {state:'FINISHED',result:{status:'PASS',check:evidence(request,'review','PASS',{summary:'自检不能代替评审'})}};
  }});
  for(let n=0;n<3;n++)await runner.tick();
  const checked=await runner.tools.run_status.call({runId:started.id});
  assert.deepEqual(dispatched,['start','rev']);
  assert.notEqual(checked.phase,'awaiting_acceptance');
  assert.ok(checked.paused || checked.phase==='develop');

});

test('session run halts before dispatch when any case is FAIL', async (t) => {
  const { runner, baseSha } = makeRunnerFixture(t);
  const started = await runner.tools.start_session_run.call({ draftId: 'd1', version: 1 });
  await runner.tools.record_session_task.call({
    runId: started.id,
    taskId: 't1',
    status: 'PASS',
    summary: 'done'
  });
  const failed = await runner.tools.submit_session_candidate.call({
    runId: started.id,
    candidateSha: baseSha,
    caseResults: [
      { id: 'c1', status: 'FAIL', summary: '按钮无响应' },
      { id: 'c2', status: 'BLOCK', summary: '无法构造异常' }
    ]
  });
  assert.equal(failed.phase, 'develop');
  assert.equal(failed.paused, true);
  assert.match(failed.hold.message, /按钮无响应/);
  assert.ok(failed.events.some(e => e.kind === 'SESSION_TEST_FAILED'));
});

test('desktop v3 records only claimed in-scope work and distinguishes pending candidate from acceptance', async t=>{
  const {runner}=makeRunnerFixture(t,require('../delivery/workflow-config.cjs').resolve());
  const run=await runner.tools.start_session_run.call({draftId:'d1',version:1});
  const record=async(status,files=[])=>runner.tools.record_session_task.call({runId:run.id,taskId:'t1',status,files});
  await assert.rejects(record('PASS'),/领取/);
  await record('RUNNING');
  for(const name of ['src-mirror/a','src/../a','src/./a','src/abc\\..\\x'])
    await assert.rejects(record('PASS',[name]),/越过任务/);
  const updated=await record('PASS',['src/index.js']);
  assert.equal(updated.waitingForCandidate,true);
  assert.equal(updated.phase,'develop');
  assert.equal((await runner.tools.list_runs.call({})).runs[0].waitingForCandidate,true);
  const pending=await runner.tools.pending_work.call();
  assert.equal(pending.awaitingCandidate[0].id,run.id);
  assert.equal(pending.active.length,0);
  assert.equal((await runner.tools.run_brief.call({runId:run.id})).next,'submit_session_candidate');
  await assert.rejects(record('RUNNING'),/已完成/);
});

test('legacy local checkpoint pins a recorded commit without conferring test or review approval',async t=>{
  const {runner,dir,baseSha,clients,config}=makeRunnerFixture(t);
  config.release={prMode:'draft_pr'};
  const tools=runner.tools;
  const {id:runId}=await tools.start_session_run.call({draftId:'d1',version:1});
  const note='已在本地验证，待人工核验';
  await assert.rejects(tools.stage_session_local.call({runId,candidateSha:baseSha,note}),/桌面任务/);
  fs.appendFileSync(path.join(dir,'README.md'),'candidate\n');
  execFileSync('git',['commit','-am','candidate'],{cwd:dir});
  const candidateSha=execFileSync('git',['rev-parse','HEAD'],{cwd:dir,encoding:'utf8'}).trim();
  await tools.record_session_task.call({runId,taskId:'t1',status:'PASS',commit:candidateSha,summary:note,files:['src/index.js']});
  let pass=false;
  const {evidence}=require('../delivery/protocol.cjs');
  clients.set('local:test',{async call(action,{request}){
    assert.equal(action,'start');
    assert.deepEqual(request.checks,['build']);
    assert.equal(request.includeQA,false);
    assert.equal(request.candidateSha,candidateSha);
    const cases=request.cases.map(c=>({id:c.id,status:'PASS'}));
    return {state:'FINISHED',result:{status:'PASS',checks:[evidence(request,'build','PASS',{cases:pass?cases:[]})]}};
  }});
  const queued=await tools.stage_session_local.call({runId,candidateSha,note});
  assert.equal(queued.phase,'test');
  assert.equal(queued.manual.checkStatus,'RUNNING');
  assert.equal(Object.values(queued.jobs)[0].stage,'test');
  await runner.tick();
  const incomplete=await tools.run_status.call({runId});
  assert.equal(incomplete.manual.checkStatus,'INVALID');
  const key={runId,candidateSha,acceptanceKey:incomplete.manual.key};
  assert.throws(()=>tools.manual_record.call({...key,action:'accept',confirmed:true,checked:['b1'],note}),/自动检查/);
  pass=true;
  config.release.prMode='ready_pr';
  await tools.check_session_local.call(key);
  assert.throws(()=>tools.check_session_local.call(key),/已变化/);
  await runner.tick();
  const r=await tools.run_status.call({runId});
  assert.equal(r.phase,'manual');
  assert.equal(r.manual.checkStatus,'PASS');
  assert.deepEqual(r.evidence.map(c=>c.check),['build']);
  assert.equal(r.manual.localOnly,true);
  assert.deepEqual(r.manual.checked,[]);
  assert.equal(Object.keys(r.jobs).length,0);
  assert.ok(!r.decision);
  const save={runId,candidateSha,acceptanceKey:r.manual.key,action:'save',checked:['b1'],note};
  const original=config.checks.build.command;
  config.checks.build.command=['node','--help'];
  assert.throws(()=>tools.manual_record.call(save),/项目配置/);
  config.checks.build.command=original;
  assert.throws(()=>tools.manual_record.call({...save,candidateSha:baseSha}),/记录已变化/);
  const saved=tools.manual_record.call(save);
  assert.equal(saved.manual.note,note);
  assert.throws(()=>tools.manual_record.call(save),/记录已变化/);
  config.release.prMode='draft_pr';
  const exited=await tools.manual_record.call({runId,candidateSha,acceptanceKey:saved.manual.key,action:'exit'});
  assert.equal(exited.phase,'develop');
  assert.equal(exited.candidateSha,null);
});

test('a pre-upgrade local-only record accepts a PR mode change without relaxing publish or test checks',t=>{
  const {settingsFor}=require('../delivery/plan.cjs');
  const {tools,settingsMatch}=require('../delivery/manual-acceptance.cjs');
  const {config}=makeRunnerFixture(t);
  config.profile='delivery';
  config.target='dev';
  config.github={repository:'team/example',target:'dev',autoMerge:true,autoDraftPR:false};
  config.release={...config.github};
  const settings=settingsFor(config);
  const run={settings,profile:'delivery',phase:'manual',sessionMode:true,paused:true,jobs:{},decisions:[],
    candidateSha:'a'.repeat(40),manual:{localOnly:true,checkStatus:'PASS',key:'key',steps:[{id:'b1'}]}};
  for(const part of [config.github,config.release])Object.assign(part,{
    prMode:'ready_pr',mergeMethod:'merge',branchTemplate:'codex/{runId}'
  });
  assert.notEqual(settingsFor(config),settings);
  assert.equal(settingsMatch(config,{...run,manual:undefined}),false);
  assert.equal(settingsMatch(config,{...run,pr:{number:1}}),false);
  assert.equal(settingsMatch({...config,target:'main'},run),false);
  assert.equal(settingsMatch({...config,checks:{}},run),false);
  const api=tools({config,load:()=>structuredClone(run),save(){},preview:{stop(){}},display:r=>r,localGaps:()=>[]});
  const result=api.manual_record.call({action:'accept',candidateSha:run.candidateSha,acceptanceKey:'key',
    checked:['b1'],note:'verified fixture',confirmed:true});
  assert.equal(result.phase,'complete');
  assert.equal(result.settings,settings);
  assert.equal(result.decision.action,'local');
  assert.equal(result.pr,undefined);
  assert.equal(config.release.prMode,'ready_pr');
});

test('digest reports missing checks and does not count historical self-approval',()=>{
  const digest=require('../delivery/runners/digest.cjs').buildRunDigest({
    id:'old',sessionMode:true,requiredChecks:['qa','review','build'],
    evidence:[{check:'build',status:'PASS'},{check:'review',status:'PASS',summary:'本地自检'}]
  });
  assert.equal(digest.checksPassed,0);
  assert.equal(digest.checksTotal,3);
});

test('desktop token reports are single-use and never double count cache reads', async t=>{
  const {runner}=makeRunnerFixture(t);
  const run=await runner.tools.start_session_run.call({draftId:'d1',version:1});
  const record=(status,usage)=>runner.tools.record_session_task.call({runId:run.id,taskId:'t1',status,usage});
  const usage={input:1000,cacheRead:700,output:250,model:'test-client'};
  assert.throws(()=>record('PASS',usage),/桌面实报/);
  record('RUNNING');
  assert.throws(()=>record('PASS',{...usage,cacheRead:1001}),/桌面实报/);
  const report=record('PASS',usage);
  assert.equal(report.tokenSummary.total.total,1250);
  assert.equal(report.tokenSummary.byUnit.t1.total,1250);
  assert.equal(report.promptHistory[0].source,'desktop');
  assert.equal(report.tokenSummary.byModel['test-client'].cacheRead,700);
  assert.throws(()=>record('PASS',usage),/桌面实报/);
  assert.equal(runner.tools.list_runs.call({}).runs[0].tokens.total,1250);
});

test('mixed tasks lock overlapping paths and reject duplicate or stale handoffs',async t=>{
  const {MixedRun}=require('../delivery/studio/task-routing.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mixed-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const opts={root,directory:path.join(root,'copies')},run=new MixedRun(opts);
  assert.throws(()=>run.add({text:'no implicit CLI',engine:'codex'}));
  const a=run.add({text:'first',paths:['a.txt']}),b=run.add({text:'second',paths:['A.txt']});
  const lease=run.claim(a.id);
  assert.throws(()=>run.claim(a.id));
  assert.throws(()=>run.claim(b.id));
  await run.drain();
  const recovered=new MixedRun({...opts,items:JSON.parse(fs.readFileSync(path.join(opts.directory,'queue.json')))});
  assert.equal(recovered.get(a.id).state,'paused');
  recovered.retry(a.id);
  const current=recovered.claim(a.id);
  assert.throws(()=>recovered.finish(a.id,lease.key,{}));
  recovered.finish(a.id,current.key,{message:'ok'});
  assert.throws(()=>recovered.finish(a.id,current.key,{}));
  assert.throws(()=>run.add({text:'reject',paths:['../bad']}));
});

test('two-file handoff fails closed and recovers from storage errors',t=>{
  const {MixedRun}=require('../delivery/studio/task-routing.cjs');
  const {integrate}=require('../delivery/studio/local-result.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'handoff-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const root=fs.realpathSync(dir),directory=path.join(root,'copies');
  fs.writeFileSync(path.join(root,'a.txt'),'before');
  let full=false;
  const q=new MixedRun({root,directory,save(){if(full)throw Error('disk full')}});
  const task=q.add({text:'update files',paths:['a.txt','b.txt']});
  full=true;
  assert.throws(()=>q.claim(task.id),/disk full/);
  assert.equal(task.state,'queued');assert.equal(task.round,0);
  assert.deepEqual(fs.readdirSync(directory),[]);
  full=false;
  const lease=q.claim(task.id);
  const changes=task.paths.map((file,i)=>({file,before:i?null:'before',after:'new'}));
  for(const c of changes)fs.writeFileSync(path.join(lease.dir,c.file),c.after);
  full=true;assert.throws(()=>q.finish(task.id,lease.key,{}));assert.equal(task.state,'running');
  full=false;q.finish(task.id,lease.key,{});
  const project={id:'project',directory:root};
  assert.throws(()=>integrate(project,task,changes.slice(0,1)));
  assert.throws(()=>integrate(project,task,[changes[0],changes[0]]));
  assert.throws(()=>integrate(project,task,changes,()=>{throw Error('disk full')}),/disk full/);
  assert.equal(fs.readFileSync(path.join(root,'a.txt'),'utf8'),'before');
  assert(!fs.existsSync(path.join(root,'b.txt')));
  assert(!fs.existsSync(path.join(directory,lease.key+'.result.json')));
  let persisted;
  integrate(project,task,changes,()=>{persisted=JSON.parse(JSON.stringify(task))});
  assert.equal(persisted.result.tree,task.result.tree);
  assert.equal(persisted.result.publication,'local');
  assert.equal(fs.readFileSync(path.join(root,'b.txt'),'utf8'),'new');
  assert.throws(()=>integrate(project,task,changes));
});

test('a stopped CLI retains its seat and paths until the process exits',async t=>{
  const {MixedRun}=require('../delivery/studio/task-routing.cjs');
  const worker=require('../delivery/worker.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'exit-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const q=new MixedRun({root,directory:path.join(root,'runs'),mode:'mixed',limit:1});
  let release;
  t.mock.method(worker,'invokeAgent',()=>new Promise(resolve=>{release=resolve}));
  const first=q.add({text:'run',engine:'codex'});
  const second=q.add({text:'next'});
  const execution=q.execute(first.id);
  q.stop(first.id);
  assert.throws(()=>q.claim(second.id),/席位/);
  q.retry(first.id);
  assert.throws(()=>q.claim(first.id,'codex'),/退出/);
  release({code:0,message:'late'});
  await execution;
  assert.equal(first.state,'queued');
  assert.equal(q.claim(second.id).round,1);
});

test('closing a mixed queue cannot pick up a second job during termination',async t=>{
  const {MixedRun}=require('../delivery/studio/task-routing.cjs');
  const worker=require('../delivery/worker.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shutdown-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const q=new MixedRun({root,directory:path.join(root,'runs'),mode:'mixed',limit:1});
  let release;
  const invoke=t.mock.method(worker,'invokeAgent',()=>new Promise(resolve=>{release=resolve}));
  const one=q.add({text:'run',engine:'codex'}),two=q.add({text:'next',engine:'agy'});
  const running=q.drain();
  q.stop(one.id);q.close();q.close();
  release({code:0,message:'late'});
  await running;
  assert.equal(invoke.mock.callCount(),1);
  assert.equal(two.state,'queued');
  assert.equal(q.controllers.size,0);
});
