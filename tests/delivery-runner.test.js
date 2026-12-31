const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createRunner } = require('../delivery/runner.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { evidence, revisionFor } = require('../delivery/protocol.cjs');
const { passingCase, traceFixture } = require('./delivery-trace-fixture.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');

async function scenario(t, options = {}, respond = () => null, base = 'a'.repeat(40), prepare = () => {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { original: draft } = drafts(base);
  prepare(draft);
  const config = {
    profile: 'local', project: draft.project, platform: draft.platform,
    agents: { first: { provider: 'codex' }, second: { provider: 'claude' }, reviewer: { provider: 'codex' } },
    defaultAgent: 'first', reviewAgent: 'reviewer', requiredChecks: ['functional', 'review'],
    checks: { functional: { mode: 'web', start: ['node', 'server.cjs', '{port}'], origin: 'http://127.0.0.1:49000' } },
    stages: { requirements: 'req', implement: 'impl', review: 'review', test: 'test' },
    ...options
  };
  const calls = [];
  const clients = new Map([['req', { call: async () => ({ baseline: draft, revision: revisionFor(draft) }) }]]);
  for (const stage of ['implement', 'review', 'test', ...(config.stages.publish ? ['publish'] : [])]) {
    clients.set(config.stages[stage], { async call(tool, { request } = {}) {
      if (tool === 'describe_stage') return { version: draft.version, stage, platform: 'web', project: draft.project,
        checks: [...Object.keys(config.checks), ...(config.qaAgent ? ['qa'] : [])], contract: stage };
      assert.equal(tool, 'start');
      calls.push({ stage, request });
      const result = respond(stage, request, calls, store) || {
        implement: { status: 'PASS', candidateSha: 'b'.repeat(40), inputSha: draft.baseSha,
          ...(request.task ? receipt(request.agent, 'developer') : {}) },
        test: { status: 'PASS', checks: [evidence(request, 'functional', 'PASS',
          { cases: draft.cases.map(test => passingCase(test, store)) })] },
        review: { status: 'PASS', check: evidence(request, 'review', 'PASS', receipt(request.agent, 'review')) }
      }[stage];
      return { state: 'FINISHED', result };
    } });
  }
  const store = traceFixture(t);
  const init = () => createRunner(db, config, store, clients);
  let runner = init();
  const plan = await runner.tools.validate_draft.call({ draft });
  const { id: runId } = await runner.tools.approve_and_start.call({
    draftId: 'pilot', version: 1, planHash: plan.planHash, approval: plan.revision
  });
  const call = (name, args = {}) => runner.tools[name].call({ runId, ...args });
  const status = () => call('run_status');
  async function settle() {
    for (let i = 0; i < 20; i++) {
      await runner.tick();
      const state = status();
      if (state.paused || ['complete', 'awaiting_acceptance'].includes(state.phase)) return state;
    }
    assert.fail('did not settle');
  }
  return { db, runId, calls, call, settle, status, config, store, restart() { runner = init(); } };
}

function decision(state) {
  return { candidateSha: state.candidateSha, acceptanceKey: state.acceptance.acceptanceKey };
}

test('local delivery survives restart, denies premature publication and invalidates a rejected round even for the same SHA', async t => {
  const s = await scenario(t);
  assert.throws(() => s.call('accept_candidate', { action: 'local' }), /not awaiting/);
  const first = await s.settle();
  assert.equal(first.phase, 'awaiting_acceptance');
  assert.deepEqual(first.acceptance.actions, ['local']);
  s.restart();
  assert.equal(s.call('acceptance_packet').acceptanceKey, first.acceptance.acceptanceKey);
  assert.throws(() => s.call('resume_run'), /paused/);
  assert.throws(() => s.call('accept_candidate', { ...decision(first), action: 'draft_pr' }), /not available/);
  assert.throws(() => s.call('request_changes', { ...decision(first), caseId: 'other', feedback: 'fix' }), /approved case/);
  const returned = s.call('request_changes', { ...decision(first), caseId: 'save-and-reopen', feedback: 'fix' });
  assert.equal(returned.phase, 'develop');
  assert.equal(returned.candidateSha, undefined);
  assert.deepEqual(returned.evidence, []);
  assert.equal(returned.units.settings.failure.source, 'human');
  const next = await s.settle();
  assert.equal(next.candidateSha, first.candidateSha);
  assert.notEqual(next.acceptance.acceptanceKey, first.acceptance.acceptanceKey);
  assert.throws(() => s.call('accept_candidate', { ...decision(first), action: 'local' }), /Stale/);
  const done = s.call('accept_candidate', { ...decision(next), action: 'local' });
  assert.equal(done.phase, 'complete');
  assert.equal(s.calls.filter(item => item.stage === 'review').length, 2);
  assert.deepEqual(done.decisions.map(item => item.action), ['changes', 'local']);
  assert.equal(s.calls.some(item => item.stage === 'publish'), false);
});

test('a transient timeout retests the same candidate before any code changes', async t => {
  let tests = 0;
  const s = await scenario(t, {}, (stage, request) => {
    if (stage === 'test' && ++tests === 1) return { status: 'FAIL', checks: [
      evidence(request, 'functional', 'FAIL', { cases: [{ id: 'save-and-reopen', status: 'FAIL', timeout: true }] })] };
  });
  const result = await s.settle();
  assert.equal(result.phase, 'awaiting_acceptance');
  assert.equal(result.units.settings.repairs, 0);
  assert.deepEqual(s.calls.filter(item => item.stage === 'test').map(item => item.request.candidateSha),
    [result.candidateSha, result.candidateSha]);
});

test('a linked QA rejection sends its explanation only to the responsible developer', async t => {
  let first = true;
  const s = await scenario(t, {
    agents: { first: { provider: 'codex' }, reviewer: { provider: 'codex' }, audit: { provider: 'claude' } },
    qaAgent: 'audit', requiredChecks: ['functional', 'qa', 'review']
  }, (stage, request, calls, store) => {
    if (stage !== 'test') return;
    const reject = first;
    first = false;
    const summary = 'Reopen the page and verify persistence';
    return { status: reject ? 'FAIL' : 'PASS', checks: [
      evidence(request, 'functional', 'PASS', { cases: request.cases.map(row => passingCase(row, store)) }),
      evidence(request, 'qa', reject ? 'FAIL' : 'PASS', reject ? { ...receipt('audit', 'qa'), summary,
        cases: [{ id: 'save-and-reopen', status: 'FAIL' }] } : receipt('audit', 'qa'))
    ] };
  });
  assert.equal((await s.settle()).phase, 'awaiting_acceptance');
  const dev = s.calls.filter(row => row.request.task);
  assert.equal(dev.length, 2);
  assert.equal(dev[1].request.failure.cases[0].summary, 'Reopen the page and verify persistence');
  assert.equal(dev[1].request.agent, dev[0].request.agent);
});

test('stale developer and review identities cannot advance an otherwise successful result', async t => {
  const dev = await scenario(t, {}, (stage, request) => request.task && {
    status: 'PASS', candidateSha: 'b'.repeat(40), inputSha: request.baseSha, ...receipt('second', 'developer')
  });
  const held = await dev.settle();
  assert.equal(held.units.settings.failure.code, 'INVALID_AGENT_RECEIPT');
  assert.equal(dev.calls.length, 1);

  const review = await scenario(t, {}, (stage, request) => stage === 'review' && {
    status: 'PASS', check: evidence(request, 'review', 'PASS', receipt('first', 'review'))
  });
  const failed = await review.settle();
  assert.equal(failed.paused, true);
  assert.equal(failed.hold.status, 'NOT_RUN');
  assert.deepEqual(failed.hold.result.missing, ['review']);
  assert.equal(failed.acceptance, undefined);
});

test('developer handoff refuses a resume even when the replacement profile supports repair sessions', async t => {
  const s = await scenario(t, { fallbackAgents: ['second'] }, (stage, request) => {
    if (!request.task) return;
    if (request.agent === 'first') return { status: 'UNAVAILABLE', code: 'QUOTA', agent: 'first' };
    const details = receipt('second', 'developer');
    Object.assign(details.context, { mode: 'repair', resumeRequested: true, resumed: true });
    return { status: 'PASS', candidateSha: 'b'.repeat(40), inputSha: request.baseSha, ...details };
  });
  const held = await s.settle();
  assert.equal(held.units.settings.failure.code, 'INVALID_AGENT_RECEIPT');
  assert.deepEqual(s.calls.map(job => job.request.agent), ['first', 'second']);
});

test('missing case evidence cannot advance on a green check summary', async t => {
  const s = await scenario(t, {}, (stage, request) => stage === 'test' &&
    { status: 'PASS', checks: [evidence(request, 'functional', 'PASS')] });
  const state = await s.settle();
  assert.equal(state.paused, true);
  assert.ok(state.hold.result.missing.includes('save-and-reopen'));
  assert.equal(s.calls.some(item => item.stage === 'review'), false);
});

test('a green functional row cannot replace a matching black-box observation', async t => {
  const s = await scenario(t, {}, (stage, request) => {
    if (stage !== 'test') return;
    const row = passingCase(request.cases[0], traceFixture(t));
    row.lastAssertion.testId = 'unrelated-control';
    return { status: 'PASS', checks: [evidence(request, 'functional', 'PASS', { cases: [row] })] };
  });
  const state = await s.settle();
  assert.equal(state.paused, true);
  assert.ok(state.hold.result.missing.includes('save-and-reopen'));
  assert.equal(s.calls.some(item => item.stage === 'review'), false);
});

test('a different page or missing steps cannot pass review with the same visible IDs', async t => {
  for (const wrongPage of [true, false]) {
    const s = await scenario(t, {}, (stage, request, calls, store) => {
      if (stage !== 'test') return;
      const row = passingCase(request.cases[0], store, wrongPage ? '/other' : '/');
      if (!wrongPage) row.trace.sha256 = 'a'.repeat(64);
      return { status: 'PASS', checks: [evidence(request, 'functional', 'PASS', { cases: [row] })] };
    });
    const state = await s.settle();
    assert.equal(state.paused, true);
    assert.match(state.hold.result.missing.join(','), wrongPage ? /指定页面/ : /save-and-reopen/);
    assert.equal(s.calls.some(item => item.stage === 'review'), false);
  }
});

test('run_brief omits raw attempts and history while counting human repair sessions once', async t => {
  const s = await scenario(t);
  const first = await s.settle();
  s.call('request_changes', { ...decision(first), caseId: 'save-and-reopen', feedback: 'private feedback' });
  const state = await s.settle();
  const brief = s.call('run_brief');
  assert.equal(brief.next, 'acceptance_packet');
  assert.equal(brief.prompts.count, 4);
  assert.equal(brief.tasks[0].attempts, 2);
  assert.equal(state.promptHistory.length, brief.prompts.count);
  assert.doesNotMatch(JSON.stringify(brief), /private feedback|jobId|sha256|events|worktree|stageAttempts/);
  assert.ok(JSON.stringify(brief).length < JSON.stringify(state).length / 4);
});

test('budget exhaustion blocks dispatch until explicitly extended, then honors a permitted fallback', async t => {
  const s = await scenario(t, { maxAttempts: 1, fallbackAgents: ['second'] }, (stage, request, calls) =>
    calls.length === 1 && { status: 'UNAVAILABLE', code: 'QUOTA', agent: 'first', sessionId: 'session1' });
  const held = await s.settle();
  assert.equal(held.hold.code, 'BUDGET');
  assert.throws(() => s.call('resume_run'), /budget/);
  s.call('extend_budget', { minutes: 10, attempts: 5 });
  const ready = await s.settle();
  assert.equal(s.calls[1].request.agent, 'second');
  assert.equal(ready.phase, 'awaiting_acceptance');
  assert.equal(ready.agentRoles.first, 'developer');
  assert.equal(ready.agentRoles.second, 'developer');
  assert.equal(ready.agentRoles.reviewer, 'review');
  assert.equal(s.calls.filter(item => item.stage === 'review').length, 1);
});

test('disconnected service reaches a visible hold and resumes with the same job key', async t => {
  const s = await scenario(t, { serviceRetries: 1 }, (stage, request, calls) => {
    if (calls.length === 1) throw new Error('offline');
  });
  assert.equal((await s.settle()).hold.code, 'SERVICE_UNAVAILABLE');
  s.restart();
  s.call('resume_run');
  assert.equal((await s.settle()).phase, 'awaiting_acceptance');
  assert.equal(s.calls[0].request.jobKey, s.calls[1].request.jobKey);
});

test('a pending pause survives a failing gate, and handoff keeps repair evidence', async t => {
  let tests = 0;
  let quota = true;
  const s = await scenario(t, { fallbackAgents: ['second'] }, (stage, request) => {
    if (stage === 'test' && ++tests === 1) {
      s.call('pause_run');
      return { status: 'FAIL', checks: [evidence(request, 'functional', 'FAIL',
        { cases: [{ id: 'save-and-reopen', status: 'FAIL', summary: 'unexpected mode' }] })] };
    }
    if (stage === 'implement' && request.task && tests && quota) {
      quota = false;
      return { status: 'UNAVAILABLE', code: 'QUOTA', agent: 'first' };
    }
  });
  const paused = await s.settle();
  assert.equal(paused.paused, true);
  assert.equal(paused.phase, 'develop');
  assert.deepEqual(paused.jobs, {});
  s.call('resume_run');
  assert.equal((await s.settle()).phase, 'awaiting_acceptance');
  const second = s.calls.find(item => item.request.agent === 'second');
  assert.equal(second.request.failure.cases[0].summary, 'unexpected mode');
});

test('agent adapters preserve sessions, isolate review and reject failed envelopes', { skip: process.platform === 'win32' }, async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { invokeAgent } = require('../delivery/worker.cjs');
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'delivery-providers-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const command = path.join(cwd, 'fixture');
  fs.writeFileSync(command, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2);',
    'require("node:fs").writeFileSync("args",JSON.stringify(args));',
    'if (args[0] === "exec") {',
    '  console.log(JSON.stringify({thread_id:"codex-id"}));',
    '  console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:require("node:fs").readFileSync(0,"utf8")}}));',
    '} else console.log(JSON.stringify({type:"result",session_id:"claude-id",is_error:args.at(-1)==="fail",',
    '  structured_output:{status:"PASS",findings:[]}}));'
  ].join('\n'), { mode: 0o755 });
  const config = { agents: { codex: { provider: 'codex', command }, claude: { provider: 'claude', command } } };
  const args = () => JSON.parse(fs.readFileSync(path.join(cwd, 'args')));
  const codex = await invokeAgent(config, 'codex', 'hello', { cwd, sessionId: 'prev' });
  assert.equal(codex.message, 'hello');
  assert.equal(codex.sessionId, 'codex-id');
  assert.deepEqual(args().slice(-3), ['resume', 'prev', '-']);
  await assert.rejects(invokeAgent(config, 'claude', 'review', { cwd, readOnly: true, sessionId: 'known' }), /Only development/);
  const claude = await invokeAgent(config, 'claude', 'review', { cwd, readOnly: true, role: 'review', schema: 'schema.json' });
  assert.equal(claude.sessionId, 'claude-id');
  assert.deepEqual(JSON.parse(claude.message), { status: 'PASS', findings: [] });
  assert.ok(args().includes('plan') && args().includes('--permission-mode') && args().includes('--output-format'));
  assert.equal(args().includes('--resume'), false);
  assert.equal(claude.context.resumeRequested, false);
  assert.notEqual((await invokeAgent(config, 'claude', 'fail', { cwd })).code, 0);
});

test('manual retests revoke acceptance, preserve history and never repair or publish without a new choice', async t => {
  let tests = 0;
  const s = await scenario(t, {}, (stage, request) => {
    if (stage === 'test' && ++tests === 2) return { status: 'FAIL', checks: [
      evidence(request, 'functional', 'FAIL', { cases: [{ id: 'save-and-reopen', status: 'FAIL' }] })] };
  });
  const first = await s.settle();
  assert.equal(first.canRetest, true);
  assert.throws(() => s.call('retest_candidate', { candidateSha: first.candidateSha }), /Stale/);
  assert.throws(() => s.call('retest_candidate', { ...decision(first), candidateSha: 'f'.repeat(40) }), /Stale/);
  const pending = s.call('retest_candidate', decision(first));
  assert.equal(pending.round, 2);
  assert.equal(pending.canRetest, false);
  assert.equal(pending.acceptance, undefined);
  assert.deepEqual(pending.evidence, []);
  assert.throws(() => s.call('retest_candidate', decision(first)), /idle/);
  assert.throws(() => s.call('accept_candidate', { ...decision(first), action: 'local' }), /not awaiting/);
  s.restart();
  const failed = await s.settle();
  assert.equal(failed.canRetest, true);
  assert.equal(failed.paused, true);
  assert.equal(failed.phase, 'test');
  assert.equal(failed.units.settings.repairs, 0);
  assert.throws(() => s.call('retest_candidate', decision(first)), /Stale/);
  s.call('retest_candidate', { candidateSha: first.candidateSha });
  const last = await s.settle();
  assert.equal(last.phase, 'awaiting_acceptance');
  assert.equal(last.candidateSha, first.candidateSha);
  assert.notEqual(last.acceptance.acceptanceKey, first.acceptance.acceptanceKey);
  assert.throws(() => s.call('accept_candidate', { ...decision(first), action: 'local' }), /Stale/);
  assert.deepEqual(last.stageAttempts.filter(item => item.stage === 'test').map(item => [item.round, item.status]),
    [[1, 'PASS'], [2, 'FAIL'], [3, 'PASS']]);
  assert.deepEqual(s.calls.map(call => call.stage), ['implement', 'implement', 'test', 'review', 'test', 'test', 'review']);
  assert.equal(s.call('accept_candidate', { ...decision(last), action: 'local' }).canRetest, false);
  assert.throws(() => s.call('retest_candidate', decision(last)), /idle/);
});

test('retesting a held review starts at testing and replaces the failed review', async t => {
  let reviews = 0;
  const s = await scenario(t, {}, (stage, request) => {
    if (stage === 'review' && ++reviews === 1) return { status: 'REVIEW', check: evidence(request, 'review', 'REVIEW') };
  });
  const failed = await s.settle();
  assert.equal(failed.phase, 'review');
  assert.equal(failed.paused, true);
  assert.equal(failed.canRetest, true);
  s.call('retest_candidate', { candidateSha: failed.candidateSha });
  const last = await s.settle();
  assert.equal(last.phase, 'awaiting_acceptance');
  assert.deepEqual(last.evidence.map(row => row.status), ['PASS', 'PASS']);
  assert.deepEqual(s.calls.slice(-2).map(call => call.stage), ['test', 'review']);
  assert.deepEqual(s.calls.at(-1).request.evidence.map(row => row.check), ['functional']);
});

test('saved drafts can be tested on HEAD under a delivery project without development, QA Agent, review or PR', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { git } = require('../delivery/git.cjs');
  const { requirementTools } = require('../delivery/requirements.cjs');
  const { artifacts } = require('../delivery/protocol.cjs');
  const db = new DatabaseSync(':memory:');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'delivery-draft-test-'));
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const repo = path.join(root, 'repo');
  await git(root, ['init', '-b', 'main', repo]);
  await git(repo, ['commit', '--allow-empty', '-m', 'seed']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);
  const { original: draft } = drafts(baseSha);
  const config = {
    project: draft.project, platform: draft.platform, repo, profile: 'delivery', target: 'main',
    github: { repository: 'local/example', target: 'main' }, requiredChecks: ['build', 'functional', 'qa', 'review'],
    defaultAgent: 'codex', qaAgent: 'qa', reviewAgent: 'reviewer',
    agents: { codex: { provider: 'codex' }, qa: { provider: 'codex' }, reviewer: { provider: 'codex' } },
    checks: { build: { command: ['node', '--version'] },
      functional: { mode: 'web', start: ['node', 'host.cjs', '{port}'], origin: 'http://127.0.0.1:49000' } },
    stages: { requirements: 'req', test: 'test', ui: 'ui' }
  };
  const store = artifacts(path.join(root, 'artifacts'));
  const requirements = requirementTools(db, store);
  const ir = store.put('ir2/document', { root: { id: 'page-root' } });
  const manifest = { files: { ir, code: {}, assets: [] }, checks: [] };
  const ref = store.put('ui-forge/component', manifest);
  const calls = [];
  const clients = new Map([
    ['req', { call: async (name, args) => requirements[name].call(args) }],
    ['ui', { call: async (name, args) => {
      if (name === 'export_component_snapshot') return { ref, manifest };
      const bytes = store.get(args.sha256 === ir.sha256 ? ir : ref);
      return { offset: 0, size: bytes.length, nextOffset: null, base64: bytes.toString('base64') };
    } }],
    ['test', { call: async (name, { request } = {}) => {
      if (name === 'describe_stage') return { stage: 'test', version: draft.version, project: draft.project,
        platform: draft.platform, checks: ['build', 'functional', 'qa'], contract: 'test' };
      calls.push(request);
      return { state: 'FINISHED', result: { status: 'PASS', checks: [evidence(request, 'build', 'PASS'),
        evidence(request, 'functional', 'PASS', { cases: draft.cases.map(test => passingCase(test, store, request.checks.length===1 ? '/settings' : '/')) })] } };
    } }]
  ]);
  const runner = createRunner(db, config, store, clients);
  const call = (name, args = {}) => runner.tools[name].call(args);
  const { draftId } = await call('create_draft', { draft });
  const saved = await call('update_draft', { draftId, version: 1, draft });
  assert.equal(saved.draftVersion, 2);
  const listedDrafts = (await call('list_drafts')).drafts;
  assert.equal(listedDrafts.length, 1);
  assert.ok(Number.isFinite(Date.parse(listedDrafts[0].createdAt)));
  assert.ok(Number.isFinite(Date.parse(listedDrafts[0].updatedAt)));
  assert.ok(listedDrafts[0].updatedAt >= listedDrafts[0].createdAt);
  const { createdAt: _c, updatedAt: _u, ...draftMeta } = listedDrafts[0];
  assert.deepEqual(draftMeta, { id: draftId, version: 2, title: draft.title, baseSha, project: draft.project, platform: draft.platform });
  assert.equal((await call('import_component', { bundleId: 'one', itemId: 'two' })).rootId, 'page-root');
  await assert.rejects(call('test_draft', { draftId, version: 1, baseSha }), /Draft changed/);
  await git(repo, ['commit', '--allow-empty', '-m', 'later']);
  const info = await call('project_info');
  assert.deepEqual(info.checkModes, { build: 'command', functional: 'web' });
  assert.deepEqual(info.caseChecks, ['functional']);
  assert.notEqual(info.baseSha, baseSha);
  await assert.rejects(call('test_draft', { draftId, version: 2, baseSha }), /HEAD changed/);
  const args = { draftId, version: 2, baseSha: info.baseSha };
  const [first, second] = await Promise.all([call('test_draft', args), call('test_draft', args)]);
  assert.equal(first.id, second.id);
  assert.equal(first.profile, 'candidate');
  assert.equal(first.testOnly, true);
  assert.equal(first.target, undefined);
  assert.equal(first.candidateSha, info.baseSha);
  assert.deepEqual(first.requiredChecks, ['build', 'functional']);
  assert.equal(config.profile, 'delivery');
  assert.deepEqual(config.requiredChecks, ['build', 'functional', 'qa', 'review']);
  await runner.tick();
  await runner.tick();
  const runId = first.id;
  const done = call('run_status', { runId });
  assert.equal(done.phase, 'complete');
  assert.equal(done.canRetest, true);
  assert.equal(done.acceptance, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].includeQA, false);
  assert.equal(calls[0].baseSha, baseSha);
  assert.equal(calls[0].candidateSha, info.baseSha);
  assert.throws(() => call('accept_candidate', { runId, action: 'draft_pr', candidateSha: info.baseSha }), /not awaiting/);
  const repeat = call('retest_candidate', { runId, candidateSha: info.baseSha });
  assert.equal(repeat.round, 2);
  await runner.tick();
  await runner.tick();
  assert.equal(call('run_status', { runId }).phase, 'complete');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].includeQA, false);
  assert.notEqual(calls[1].jobKey, calls[0].jobKey);

  const suite = {version:'uiforge/page-cases/v1',platform:'web',cases:draft.cases};
  const data = call('test_assets',{action:'save',revision:0,suite});
  const isolated = {action:'run',revision:data.revision,ids:suite.cases.map(row=>row.id),baseSha:info.baseSha};
  await assert.rejects(call('test_assets',{...isolated,baseSha}),/提交已变化/);
  const check = await call('test_assets',isolated);
  assert.equal(check.testOnly,true);
  assert.equal(check.draftId,null);
  assert.deepEqual(check.requiredChecks,['functional']);
  assert.equal((await call('list_drafts')).drafts.length,1);
  await runner.tick();
  await runner.tick();
  assert.equal(calls.length,3);
  assert.equal(calls[2].includeQA,false);
  assert.deepEqual(calls[2].checks,['functional']);
  assert.equal(call('run_status',{runId:check.id}).phase,'complete');
  const again = await call('test_assets',isolated);
  assert.equal(again.round,2);
  // A paused diagnostic can be rerun days later. Its prior time and attempt
  // budget must not turn a new machine-only execution into an instant hold.
  const key = {runId:check.id};
  const row = JSON.parse(db.prepare('SELECT data FROM runs WHERE id=?').get(key.runId).data);
  Object.assign(row,{paused:true,hold:{stage:'test',code:'FAIL'},deadline:Date.now()-86400000,
    budgetPausedAt:Date.now()-86400000,attempts:row.policy.maxAttempts});
  db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(row),key.runId);
  await call('test_assets',isolated);
  await runner.tick(); await runner.tick();
  assert.equal(call('run_status',key).phase,'complete');
  assert.equal(calls.length,4);
  assert.equal(calls[3].includeQA,false);

  await call('test_assets',isolated);
  call('pause_run',key);
  call('close_run',{...key,confirmed:true,reason:'cancelled',note:'测试已过期'});
  const [newRun,concurrent] = await Promise.all([call('test_assets',isolated),call('test_assets',isolated)]);
  assert.notEqual(newRun.id,check.id);
  assert.equal(concurrent.id,newRun.id);
  assert.equal(call('run_status',key).decision.action,'closed');
  await runner.tick(); await runner.tick();
  assert.equal(calls.length,5);
  assert.equal(call('run_status',{runId:newRun.id}).phase,'complete');
});

test('a paused run can resume a stopped task once, while preserving an explicit handoff', async t => {
  for (const handoff of [false, true]) {
    const s = await scenario(t, {}, (stage, request, calls) => {
      if (stage === 'implement' && calls.length === 1) {
        s.call('pause_run');
        s.call('stop_attempt', { jobId: request.jobKey });
        return { status: 'CANCELED', agent: 'first', worktree: '/tmp/settings' };
      }
    });
    const paused = await s.settle();
    assert.equal(paused.paused, true);
    assert.equal(paused.units.settings.state, 'HELD');
    assert.equal(paused.units.settings.attempts[0].result.worktree, '/tmp/settings');
    s.restart();
    if (handoff) {
      const reassigned = s.call('reassign', { unitId: 'settings', agent: 'second' });
      assert.equal(reassigned.paused, true);
    }
    const resumed = s.call('resume_run');
    assert.equal(resumed.units.settings.state, 'READY');
    assert.equal((await s.settle()).phase, 'awaiting_acceptance');
    const development = s.calls.filter(call => call.request.task);
    assert.equal(development.length, 2);
    assert.equal(development[1].request.agent || s.config.defaultAgent, handoff ? 'second' : 'first');
    assert.notEqual(development[1].request.jobKey, development[0].request.jobKey);
  }
});

test('a missing measurement blocks all development before an agent is called, even on a reported PASS', async t => {
  const s = await scenario(t, { requiredChecks: ['memory', 'functional', 'review'], checks: {
    memory: { mode: 'quality', kind: 'memory', command: ['node', 'measure.cjs', '{output}'], report: 'result.json', maxRssMiB: 128 },
    functional: { mode: 'web', start: ['node', 'server.cjs', '{port}'], origin: 'http://127.0.0.1:49000' }
  } }, (stage, request) => ({ status: 'PASS', checks: [evidence(request, 'memory', 'PASS')] }));
  const result = await s.settle();
  assert.equal(result.paused, true);
  assert.equal(result.hold.code, 'BASELINE_FAILED');
  assert.deepEqual(s.calls.map(row => row.stage), ['test']);
  assert.deepEqual(s.calls[0].request.checks, ['memory']);
  assert.equal(s.calls[0].request.candidateSha, 'a'.repeat(40));
  assert.equal(s.calls[0].request.includeQA, false);
});

test('automatic publication requires separate matching approval and is unavailable to local profiles', async t => {
  const s = await scenario(t);
  const { original: draft } = drafts('a'.repeat(40));
  await assert.rejects(s.call('validate_draft', { draft, autoDraftPR: true }), /未启用自动/);
  const plan = await s.call('validate_draft', { draft });
  await assert.rejects(s.call('approve_and_start', { draftId: 'pilot', version: 1,
    planHash: plan.planHash, approval: plan.revision, autoDraftPR: 'unrelated' }), /单独确认/);
  assert.equal(s.calls.length, 0);
});

test('an independent assertion dispute holds the tested commit without starting a development loop',async t=>{
  const s=await scenario(t,{
    agents:{first:{provider:'codex'},reviewer:{provider:'codex'},audit:{provider:'codex'}},
    qaAgent:'audit',requiredChecks:['functional','qa','review']
  },(stage,request,calls,store)=>{
    if(stage!=='test')return;
    const rejection={id:'save-and-reopen',status:'FAIL'};
    return {status:'FAIL',checks:[
      evidence(request,'functional','PASS',{cases:request.cases.map(row=>passingCase(row,store))}),
      evidence(request,'qa','FAIL',{...receipt('audit','qa'),cases:[rejection],assessments:[rejection],summary:'missing evidence'})
    ]};
  });
  const run=await s.settle();
  assert.equal(run.hold.code,'QA_DISAGREEMENT');
  assert.equal(run.paused,true);
  assert.equal(run.canRetest,true);
  assert.equal(s.calls.filter(row=>row.request.task).length,1);
});

test('E04 real target conflict routes once to original developer and rechecks the repaired candidate', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const repo = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'target-gate-'));
  t.after(() => fs.rmSync(repo, { recursive:true, force:true }));
  const git = (...args) => require('../delivery/git.cjs').git(repo,args);
  async function commit(text) {
    fs.writeFileSync(path.join(repo,'delivery-options.json'),text+'\n');
    await git('add','delivery-options.json');
    await git('commit','-m','fix: '+text);
    return git('rev-parse','HEAD');
  }
  await git('init','-b','main');
  const base = await commit('initial');
  const first = await commit('first');
  await git('checkout','-b','release',base);
  const target = await commit('release version');
  await git('update-ref','refs/remotes/origin/main',base);
  await git('update-ref','refs/remotes/origin/release',target);
  await git('checkout','main');
  const fixed = await commit('release version');
  for (const unresolved of [false,true]) {
    let current = first;
    const s = await scenario(t, {repo,profile:'delivery',target:'main',
      github:{repository:'example/app',target:'main',cherryPick:{targets:['release']}},
      stages:{requirements:'req',implement:'impl',review:'review',test:'test',publish:'pub'}
    },(stage,req)=>{
      if(stage!=='implement') return;
      if(req.failure && !unresolved) current=fixed;
      return { status:'PASS',candidateSha:current,inputSha:base,...(req.task ? receipt(req.agent,'developer') : {}) };
    },base);
    const result = await s.settle();
    const repairs = s.calls.filter(c => c.request.failure);
    assert.equal(repairs.length,1,JSON.stringify(result.hold)?.slice(0,200));
    assert.equal(repairs[0].request.agent,'first');
    assert.match(repairs[0].request.failure.message,/release@.*delivery-options.json/);
    assert.deepEqual(s.calls.filter(c=>c.stage==='test').map(c=>c.request.candidateSha),[first,unresolved?first:fixed]);
    assert.equal(s.calls.filter(c=>c.stage==='review').length,2);
    if(unresolved) assert.equal(result.hold.code,'PICK_TAKEOVER');
    else assert.equal(result.phase,'awaiting_acceptance');
    assert.equal(await git('rev-parse','refs/remotes/origin/release'),target);
  }
});

function rejection(request,paths) {
  const findings=paths.map(path=>({severity:'blocking',path,summary:'repair '+path}));
  return {status:'FAIL',findings,check:evidence(request,'review','FAIL',{...receipt('reviewer','review'),findings})};
}

test('one persistent batch routes both owners, preserves an unaffected join and rechecks the integration',async t=>{
  let reviews=0;
  const s=await scenario(t,{
    agents:{first:{provider:'codex'},reviewer:{provider:'codex'},audit:{provider:'claude'}},
    qaAgent:'audit',requiredChecks:['functional','qa','review']
  },(stage,req,calls,store)=>{
    if(stage==='review' && ++reviews===1) return rejection(req,['delivery-options.json','other.js']);
    if(stage==='test')return {status:'PASS',checks:[
      evidence(req,'functional','PASS',{cases:req.cases.map(c=>passingCase(c,store))}),
      evidence(req,'qa','PASS',receipt('audit','qa'))]};
    if(stage==='implement'){
      const key=req.task?.id;
      const sha=({settings:reviews?'c':'b',other:reviews?'e':'d',join:'f'})[key] || (reviews?'2':'1');
      return {status:'PASS',candidateSha:sha.repeat(40),inputSha:req.baseSha,...(key?receipt('first','developer'):{})};
    }
  },undefined,draft=>{
    draft.tasks.push({...draft.tasks[0],id:'other',paths:['other.js']},
      {...draft.tasks[0],id:'join',paths:['join.js'],dependsOn:['settings','other']});
  });
  const run=await s.settle();
  assert.equal(run.phase,'awaiting_acceptance',JSON.stringify(run.hold));
  assert.equal(run.round,2);
  assert.equal(run.repairBatches.length,1);
  assert.deepEqual(run.repairBatches[0].reused,['join']);
  assert.equal(run.units.join.attempts.length,1);
  assert.equal(run.repairBatches[0].needed,5);
  for (const id of ['settings','other']) {
    const jobs=s.calls.filter(c=>c.request.task?.id===id);
    assert.equal(jobs.length,2);
    assert.deepEqual(jobs[1].request.failure.findings.map(f=>f.path),jobs[1].request.task.paths);
  }
  assert.deepEqual(s.calls.filter(c=>c.request.operation==='integrate').at(-1).request.commits,
    ['c','e','f'].map(x=>x.repeat(40)));
  assert.deepEqual(s.calls.filter(c=>c.stage==='test').map(c=>c.request.candidateSha),['1'.repeat(40),'2'.repeat(40)]);
  assert.equal(reviews,2);
});

test('an identical defect stops after one automatic return even after service restart',async t=>{
  const s=await scenario(t,{},(stage,req)=>stage==='review'?rejection(req,['delivery-options.json']):null);
  const held=await s.settle();
  assert.equal(held.hold.code,'REPEATED_DEFECT');
  assert.equal(held.units.settings.repairs,1);
  s.restart();
  assert.throws(()=>s.call('resume_run'),/不能直接重复派发/);
  assert.equal((await s.settle()).attempts,held.attempts);
});

test('repair budget reserves integration, testing and review before development, then uses the original failure',async t=>{
  let reviews=0;
  const s=await scenario(t,{maxAttempts:6},(stage,req)=>stage==='review' && ++reviews===1?rejection(req,['delivery-options.json']):null);
  const held=await s.settle();
  assert.equal(held.hold.code,'REPAIR_BUDGET');
  assert.equal(held.hold.needed,4);
  assert.equal(held.hold.remaining,2);
  assert.equal(held.units.settings.repairs,0);
  assert.equal(held.candidateSha,'b'.repeat(40));
  s.restart();
  assert.throws(()=>s.call('extend_budget',{minutes:1,attempts:1}),/预算/);
  s.call('extend_budget',{minutes:1,attempts:2});
  const final=await s.settle();
  assert.equal(final.phase,'awaiting_acceptance');
  assert.equal(final.attempts,8);
  assert.equal(reviews,2);
});

test('two timeouts hold the candidate without a developer loop',async t=>{
  const s=await scenario(t,{},(stage,req)=>stage==='test'?{status:'FAIL',checks:[
    evidence(req,'functional','FAIL',{cases:[{id:'save-and-reopen',status:'FAIL',timeout:true}]})]}:null);
  const run=await s.settle();
  assert.equal(run.hold.code,'TEST_TIMEOUT');
  assert.equal(run.units.settings.repairs,0);
  assert.equal(s.calls.filter(c=>c.stage==='test').length,2);
});

test('ambiguous review never partially dispatches the known owners',async t=>{
  const s=await scenario(t,{},(stage,req)=>stage==='review'?rejection(req,['delivery-options.json','unknown.js']):null);
  const run=await s.settle();
  assert.equal(run.hold.code,'REPAIR_UNASSIGNED');
  assert.equal(run.units.settings.repairs,0);
});

test('a reused intermediate contribution still waits for its upstream repair',()=>{
  const {eligible}=require('../delivery/scheduling.cjs');
  const tasks=[{id:'up'},{id:'mid',dependsOn:['up']},{id:'down',dependsOn:['mid']}];
  const run={baseline:{tasks},units:{up:{state:'RUNNING'},mid:{state:'PASS',rebase:true},down:{state:'READY'}}};
  assert.equal(eligible(run,tasks[2]),false);
  run.units.up.state='PASS';
  assert.equal(eligible(run,tasks[2]),true);
});

test('local-only handoff skips remote preflight and only recovers a matching independent receipt',async t=>{
  const s=await scenario(t,{profile:'delivery',target:'main',
    // Freeze an interaction-only fixture. The demo JSON has unknown impact
    // and cannot qualify for an auto-merge run without a visual baseline.
    verification:{paths:{'settings/save.js':'interaction'}},
    github:{repository:'example/app',target:'main',autoMerge:true},
    stages:{requirements:'req',implement:'impl',review:'review',test:'test',publish:'pub'}},undefined,undefined,draft=>{draft.tasks[0].paths=['settings/save.js']});
  const read=()=>JSON.parse(s.db.prepare('SELECT data FROM runs WHERE id=?').get(s.runId).data);
  const save=state=>s.db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(state),s.runId);
  save({...read(),legacyLocalOnly:true,sessionMode:false});
  const before=await s.settle();
  assert.equal(before.phase,'awaiting_acceptance');
  assert.deepEqual(before.acceptance.actions,['local']);
  assert.equal(before.acceptance.releasePreview,undefined);
  const stuck={...read(),paused:true,phase:'review',hold:{stage:'review',code:'PICK_TAKEOVER'}};
  const count=s.calls.length;
  for(const patch of [{legacyLocalOnly:false},{autoDraftPR:true},{prAuthorization:{}},{round:stuck.round+1},
      {evidence:stuck.evidence.filter(e=>e.check!=='functional')},{evidence:stuck.evidence.filter(e=>e.check!=='review')}]){
    save({...stuck,...patch});
    assert.throws(()=>s.call('resume_run'));
  }
  save(stuck);
  const restored=s.call('resume_run');
  assert.equal(restored.phase,'awaiting_acceptance');
  assert.equal(restored.paused,false);
  assert.deepEqual(restored.acceptance.actions,['local']);
  assert.equal(restored.candidateSha,before.candidateSha);
  assert.equal(s.calls.length,count);
  assert.throws(()=>s.call('accept_candidate',{...decision(restored),action:'draft_pr'}));
});

test('local archive checks an older session against the original review output, and missing proof can be retested',async t=>{
  const s=await scenario(t);
  await s.settle();
  const raw=JSON.parse(s.db.prepare('SELECT data FROM runs WHERE id=?').get(s.runId).data);
  const write=()=>s.db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(raw),s.runId);
  const store=traceFixture(t);
  const review=raw.evidence.find(e=>e.check==='review');
  const attempt=raw.stageAttempts.at(-1);
  const stale=decision(s.status());
  raw.legacyLocalOnly=true;
  delete raw.workflowSnapshot;
  delete review.context.coverage;
  Object.assign(review.context,{provider:'codex',reviewMode:'full'});
  review.findings=['behavior','standards','performance','memory'].map(tag=>({severity:'note',summary:'['+tag+'] verified with local evidence'}));
  review.log=store.put('review/log',Buffer.from(JSON.stringify({type:'item.completed',item:{type:'agent_message',
    text:JSON.stringify({status:'PASS',findings:review.findings})}})));
  attempt.result.check=review;
  write();
  const key=decision(s.status());
  assert.throws(()=>s.call('retest_candidate',stale),/Stale/);
  const deny=()=>assert.throws(()=>s.call('accept_candidate',{...decision(s.status()),action:'local'}),/独立评审/);
  deny(); // The log reference alone cannot certify a missing artifact.
  assert.equal(s.call('retest_candidate',key).phase,'test');
  const runner=createRunner(s.db,s.config,{get:ref=>ref.type==='review/log'?store.get(ref):s.store.get(ref)});
  write();
  const local=()=>runner.tools.accept_candidate.call({runId:s.runId,...decision(s.status()),action:'local'});
  raw.legacyLocalOnly=false;write();
  assert.throws(local,/独立评审/);
  raw.legacyLocalOnly=true;
  review.context.coverage={complete:false};write();
  assert.throws(local,/独立评审/);
  delete review.context.coverage;
  review.findings[0].summary+=' altered';write();
  assert.throws(local,/独立评审/);
  review.findings[0].summary=review.findings[0].summary.replace(' altered','');write();
  assert.equal(local().phase,'complete');
});
