const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createRunner } = require('../delivery/runner.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { revisionFor, evidence } = require('../delivery/protocol.cjs');
const { selectTasks } = require('../delivery/scheduling.cjs');
const { validateBaseline } = require('../delivery/requirements.cjs');
const { passingCase, traceFixture } = require('./delivery-trace-fixture.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');

const manual = { mode: 'manual' }, skip = { mode: 'skip' };
const scheduled = notBefore => ({ mode: 'scheduled', notBefore });
function request(...executions) {
  const { original } = drafts('a'.repeat(40));
  return {
    ...original,
    tasks: executions.map((execution, i) => ({ id: 'unit' + i, title: 'task ' + i, execution, behaviors: ['behavior' + i],
      paths: ['file' + i], dependsOn: [] })),
    behaviors: executions.map((_, i) => ({ ...original.behaviors[0], id: 'behavior' + i, cases: ['case' + i] })),
    cases: executions.map((_, i) => ({ ...original.cases[0], id: 'case' + i, owner: 'unit' + i }))
  };
}

test('selection filters the complete acceptance graph without editing the signed draft, including incomplete deferred work', () => {
  const draft = request(manual, skip);
  draft.tasks[1].title = '';
  draft.cases[1].expected = '';
  draft.behaviors[1].ui = { kind: 'component', bindings: [{ instance: 'skipped' }] };
  draft.components = [{ id: 'skipped' }];
  const revision = revisionFor(draft);
  const selected = selectTasks(draft);
  assert.deepEqual(selected.excluded, ['unit1']);
  assert.deepEqual(selected.draft.tasks, [draft.tasks[0]]);
  assert.deepEqual(selected.draft.behaviors, [draft.behaviors[0]]);
  assert.deepEqual(selected.draft.cases, [draft.cases[0]]);
  assert.deepEqual(selected.draft.components, []);
  assert.deepEqual(validateBaseline(draft), { revision, order: ['unit0'] });
  assert.equal(revisionFor(draft), revision);
  draft.tasks[1].title = 'later';
  assert.notEqual(validateBaseline(draft).revision, revision);
});

test('selection refuses a split dependency, shared behavior, cross-boundary case, or ambiguous start time', () => {
  assert.throws(() => selectTasks(request(skip)), /至少/);
  const draft = request(undefined, skip);
  draft.tasks[0].dependsOn = ['unit1'];
  assert.throws(() => selectTasks(draft), /前置任务 unit1/);
  draft.tasks[0].dependsOn = [];
  draft.tasks[1].behaviors.push('behavior0');
  assert.throws(() => selectTasks(draft), /同一行为/);
  draft.tasks[1].behaviors.pop();
  draft.behaviors[1].cases.push('case0');
  assert.throws(() => selectTasks(draft), /跨越/);
  draft.behaviors[1].cases.pop();
  draft.cases[0].owner = 'unit1';
  assert.throws(() => selectTasks(draft), /所属任务/);
  for (const execution of [null, { mode: 'later' }, { ...manual, notBefore: '2030-01-01T00:00Z' },
    scheduled('2030-01-01T00:00'), scheduled('2030-02-30T00:00Z'), scheduled('2030-01-01')]) {
    assert.throws(() => selectTasks(request(execution)), /execution mode|notBefore/);
  }
  assert.doesNotThrow(() => selectTasks(request(scheduled('2030-01-01T00:00+08:00'))));
});

async function simulate(t, draft, options = {}, answer = () => {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const agents = { dev: { command: 'mock' }, backup: { command: 'mock' }, qa: { command: 'mock', role: 'qa', readOnly: true }, qaBackup: { command: 'mock', role: 'qa', readOnly: true },
    reviewer: { command: 'mock', readOnly: true }, alternative: { command: 'mock', readOnly: true } };
  const config = { project: draft.project, platform: 'web', profile: 'local', stages: {
    requirements: 'requirements', implement: 'implement', test: 'test', review: 'review'
  }, defaultAgent: 'dev', reviewAgent: 'reviewer', agents, maxMinutes: 1, requiredChecks: ['functional', 'review'],
  checks: { functional: { mode: 'web', origin: 'http://127.0.0.1:12345', start: ['unused'] } }, ...options };
  const clients = new Map([['requirements', { call: () => ({ baseline: draft, revision: revisionFor(draft) }) }]]);
  const calls = [];
  for (const stage of ['implement', 'test', 'review']) clients.set(stage, {
    call(name, { request } = {}) {
      if (name === 'describe_stage') return { stage, project: draft.project, platform: 'web', version: draft.version,
        contract: stage, checks: ['functional', 'qa'] };
      assert.equal(name, 'start');
      calls.push({ stage, request });
      const result = answer(stage, request, calls, store);
      if (result) return { state: 'FINISHED', result };
      if (stage === 'implement') return { state: 'FINISHED', result: {
        status: 'PASS', candidateSha: 'b'.repeat(40), inputSha: draft.baseSha,
        ...(request.task ? receipt(request.agent, 'developer') : {})
      } };
      if (stage === 'review') return { state: 'FINISHED', result: { status: 'PASS',
        check: evidence(request, 'review', 'PASS', receipt(request.agent, 'review')) } };
      const checks = [evidence(request, 'functional', 'PASS', { cases: request.cases.map(test => passingCase(test, store)) })];
      if (request.includeQA) checks.push(evidence(request, 'qa', 'PASS', receipt(request.qaAgent, 'qa')));
      return { state: 'FINISHED', result: { status: 'PASS', checks } };
    }
  });
  const store = traceFixture(t);
  const init = () => createRunner(db, config, store, clients);
  let runner = init();
  const plan = await runner.tools.validate_draft.call({ draft });
  const { id: runId } = await runner.tools.approve_and_start.call({
    draftId: 'draft', version: 1, approval: plan.revision, planHash: plan.planHash
  });
  const call = (name, args) => runner.tools[name].call({ runId, ...args });
  const status = () => call('run_status');
  async function ticks(n = 1) {
    for (let i = 0; i < n; i++) await runner.tick();
    return status();
  }
  return { ticks, calls, status, call, restart() { runner = init(); } };
}

test('manual and scheduled waits survive restart without charging idle time or blocking independent work', async t => {
  let now = Date.parse('2030-01-01T00:00Z');
  t.mock.method(Date, 'now', () => now);
  const at = '2030-01-01T09:00+08:00';
  const draft = request(manual, scheduled(at), undefined, undefined, skip);
  draft.tasks[3].dependsOn = ['unit0'];
  const s = await simulate(t, draft);
  const idle = await s.ticks(3);
  assert.deepEqual(idle.waiting, { manual: ['unit0'], scheduled: ['unit1'], nextAt: at });
  assert.deepEqual(s.call('list_runs').runs[0].waiting, idle.waiting);
  assert.deepEqual(s.calls.map(item => item.request.task.id), ['unit2']);
  assert.equal(idle.attempts, 1);
  s.restart();
  now += 3599999;
  assert.equal((await s.ticks(2)).attempts, 1);
  now++;
  const manualOnly = await s.ticks(2);
  assert.deepEqual(manualOnly.waiting, { manual: ['unit0'], scheduled: [] });
  assert.equal(manualOnly.attempts, 2);
  assert.equal(manualOnly.deadline, now + 60000);
  s.call('pause_run');
  s.call('schedule_task', { unitId: 'unit0', mode: 'auto' });
  now += 3600000;
  assert.equal((await s.ticks(2)).attempts, 2);
  s.call('resume_run');
  const done = await s.ticks(10);
  assert.equal(done.phase, 'awaiting_acceptance');
  assert.deepEqual(done.acceptance.cases.map(row => row.id), ['case0', 'case1', 'case2', 'case3']);
  assert.deepEqual(s.calls.filter(item => item.request.task).map(item => item.request.task.id),
    ['unit2', 'unit1', 'unit0', 'unit3']);
  assert.throws(() => s.call('schedule_task', { unitId: 'unit0', mode: 'auto' }), /development schedule/);
});

test('a queued task can be deferred before dispatch, rescheduled, and released exactly once', async t => {
  let now = Date.parse('2030-01-01T00:00Z');
  t.mock.method(Date, 'now', () => now);
  const s = await simulate(t, request(undefined));
  await s.ticks();
  const change = execution => s.call('schedule_task', { unitId: 'unit0', ...execution });
  assert.throws(() => change(skip), /execution mode/);
  assert.throws(() => change(scheduled('2030-01-01T01:00')), /timezone/);
  assert.deepEqual(change(manual).jobs, {});
  assert.equal((await s.ticks(3)).attempts, 0);
  change(scheduled('2030-01-01T02:00Z'));
  change(scheduled('2030-01-01T01:00Z'));
  s.restart();
  now += 3600000;
  await s.ticks(2);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].request.task.execution.notBefore, '2030-01-01T01:00Z');
  assert.throws(() => change(manual), /development schedule|unstarted/);
  assert.equal((await s.ticks(6)).phase, 'awaiting_acceptance');
});

const quota = agent => ({ status: 'UNAVAILABLE', code: 'QUOTA', agent });
test('quota freezes other unsent tasks and explicit handoffs stay paused across restarts', async t => {
  const s = await simulate(t, request(undefined, undefined), {}, (_, req) => req.task && req.agent === 'dev' && quota('dev'));
  const held = await s.ticks(6);
  assert.equal(held.hold.code, 'QUOTA');
  assert.deepEqual(held.hold.units, ['unit0', 'unit1']);
  assert.equal(held.attempts, 1);
  assert.deepEqual(held.jobs, {});
  assert.equal(s.calls.length, 1);
  const info = await s.call('project_info');
  assert.deepEqual(info.developmentAgents, ['dev', 'backup']);
  assert.deepEqual(info.reviewAgents, ['reviewer', 'alternative']);
  assert.throws(() => s.call('reassign', { unitId: 'unit0', agent: 'qa' }), /development agent/);
  assert.equal(s.call('reassign', { unitId: 'unit0', agent: 'backup' }).paused, true);
  assert.throws(() => s.call('resume_run'), /unit1/);
  assert.equal(s.call('reassign', { unitId: 'unit1', agent: 'backup' }).paused, true);
  s.restart();
  assert.equal((await s.ticks(3)).attempts, 1);
  s.call('resume_run');
  assert.equal((await s.ticks(8)).phase, 'awaiting_acceptance');
  assert.deepEqual(s.calls.filter(row => row.request.task).map(row => row.request.agent), ['dev', 'backup', 'backup']);
});

test('approved fallback is reused for other work without retrying an exhausted profile', async t => {
  const s = await simulate(t, request(undefined, undefined, undefined), { fallbackAgents: ['dev', 'backup'] },
    (_, req) => req.task && req.agent === 'dev' && quota('dev'));
  assert.equal((await s.ticks(10)).phase, 'awaiting_acceptance');
  assert.deepEqual(s.calls.filter(row => row.request.task).map(row => row.request.agent),
    ['dev', 'backup', 'backup', 'backup']);
});

test('QA and review quota never trigger infrastructure retry and each require a read-only replacement and resume', async t => {
  const s = await simulate(t, request(undefined), { qaAgent: 'qa', requiredChecks: ['functional', 'qa', 'review'] },
    (stage, req) => (stage === 'test' && req.qaAgent === 'qa' && quota('qa')) ||
      (stage === 'review' && req.agent === 'reviewer' && quota('reviewer')));
  for (const [stage, unitId] of [['test', 'qa'], ['review', 'review']]) {
    const held = await s.ticks(10);
    assert.equal(held.hold.code, 'QUOTA');
    assert.equal(held.hold.stage, stage);
    assert.equal(s.calls.filter(row => row.stage === stage).length, 1);
    assert.throws(() => s.call('reassign', { unitId, agent: 'dev' }), /read-only/);
    assert.equal(s.call('reassign', { unitId, agent: unitId === 'qa' ? 'qaBackup' : 'alternative' }).paused, true);
    s.restart();
    assert.equal((await s.ticks(2)).paused, true);
    s.call('resume_run');
  }
  assert.equal((await s.ticks(5)).phase, 'awaiting_acceptance');
  assert.equal(s.calls.filter(row => row.stage === 'test').at(-1).request.qaAgent, 'qaBackup');
  assert.equal(s.calls.at(-1).request.agent, 'alternative');
  assert.equal(s.calls.at(-1).request.qaAgent, 'qaBackup');
});

test('a replacement QA job cannot present the exhausted profile’s old receipt', async t => {
  const s = await simulate(t, request(undefined), { qaAgent: 'qa', requiredChecks: ['functional', 'qa', 'review'] },
    (stage, req, calls, store) => {
      if (stage !== 'test') return;
      if (req.qaAgent === 'qa') return quota('qa');
      return { status: 'PASS', checks: [
        evidence(req, 'functional', 'PASS', { cases: req.cases.map(test => passingCase(test, store)) }),
        evidence(req, 'qa', 'PASS', receipt('qa', 'qa'))
      ] };
    });
  assert.equal((await s.ticks(8)).hold.code, 'QUOTA');
  s.call('reassign', { unitId: 'qa', agent: 'qaBackup' });
  s.call('resume_run');
  const held = await s.ticks(5);
  assert.equal(held.paused, true);
  assert.equal(held.hold.status, 'NOT_RUN');
  assert.deepEqual(held.hold.result.missing, ['qa']);
  assert.equal(s.calls.at(-1).request.qaAgent, 'qaBackup');
  assert.equal(s.calls.some(row => row.stage === 'review'), false);
});

test('selected developers run independent tasks first, then the assembly owner takes over',async t=>{
  const draft=request(undefined,undefined,undefined);
  draft.tasks[0].agent='backup';
  draft.tasks[2].kind='assembly';
  draft.tasks[2].dependsOn=['unit0','unit1'];
  const s=await simulate(t,draft);
  await s.ticks(15);
  const units=s.calls.filter(row=>row.request.task);
  assert.deepEqual(units.slice(0,2).map(row=>[row.request.task.id,row.request.agent]).sort(),
    [['unit0','backup'],['unit1','dev']]);
  assert.equal(units.length,3);
  assert.equal(units[2].request.task.id,'unit2');
  assert.equal(units[2].request.agent,'dev');
  assert.equal(units[2].request.dependencies.length,2);
  assert.equal(s.status().phase,'awaiting_acceptance');
});

test('component checks precede integration and proved blocks need a case-bound waiver on each retest',async t=>{
  const draft=request(undefined,undefined);
  draft.tasks[0].stage='component';
  Object.assign(draft.tasks[1],{stage:'integration',componentsFrom:['unit0'],dependsOn:['unit0']});
  const v3=require('../delivery/workflow-config.cjs').resolve({testing:{visual:{enabled:false}}});
  const {blockCase}=require('../delivery/verify/steps.cjs');
  const s=await simulate(t,draft,{v3},(stage,req,calls,store)=>{
    if(stage!=='test')return;
    return {status:'BLOCK',checks:[evidence(req,'functional','BLOCK',{cases:req.cases.map(test=>
      blockCase(store,req.candidateSha,test.id,'TEST_ENVIRONMENT','Required test service is offline'))})]};
  });
  const done=await s.ticks(12);
  assert.equal(done.phase,'awaiting_acceptance',JSON.stringify(done.hold));
  assert.equal(s.calls[1].request.componentTask,'unit0');
  assert.equal(s.calls[2].request.task.id,'unit1');
  assert.equal(done.units.unit0.componentCheck.status,'BLOCK');
  assert.equal(done.acceptance.blocks.length,2);
  const args={candidateSha:done.candidateSha,acceptanceKey:done.acceptance.acceptanceKey,action:'local'};
  assert.throws(()=>s.call('accept_candidate',args),/豁免/);
  const accepted=s.call('accept_candidate',{...args,waiveBlocks:true});
  assert.equal(accepted.canRetest,true);
  const retest=s.call('retest_candidate',{candidateSha:done.candidateSha});
  assert.equal(retest.decision,undefined);
  const again=await s.ticks(7);
  assert.equal(again.phase,'awaiting_acceptance');
  assert.notEqual(again.acceptance.acceptanceKey,args.acceptanceKey);
  assert.throws(()=>s.call('accept_candidate',{...args,waiveBlocks:true}),/Stale/);
});

test('board releases approved manual units exactly once and rechecks the graph at click time',async t=>{
  const draft=request(manual,manual,scheduled('2099-01-01T00:00Z'),skip);
  draft.tasks[1].dependsOn=['unit0'];
  const s=await simulate(t,draft);
  const list=()=>s.call('task_board',{action:'list'}).cards;
  const start=card=>s.call('task_board',{action:'start',unitId:card.id,revision:card.revision});
  const [first,next,future]=list();
  assert.deepEqual(list().map(c=>c.ready),[true,false,false]);
  for(const card of [next,future,{...first,revision:'stale'}])assert.throws(()=>start(card),/任务状态/);
  s.call('pause_run');
  assert.throws(()=>start(first),/任务状态/);
  s.call('resume_run');
  s.call('schedule_task',{unitId:'unit0',mode:'auto'});
  s.call('schedule_task',{unitId:'unit0',mode:'manual'});
  assert.throws(()=>start(first),/任务状态/);
  assert.deepEqual(start(list()[0]).units,['unit0']);
  assert.throws(()=>start(first),/任务状态/);
  s.restart();
  await s.ticks(4);
  assert.deepEqual(s.calls.map(c=>c.request.task.id),['unit0']);
  assert.equal(list()[1].ready,true);
  start(list()[1]);
  await s.ticks(4);
  assert.deepEqual(s.calls.map(c=>c.request.task.id),['unit0','unit1']);
});
