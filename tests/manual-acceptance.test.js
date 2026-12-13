const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createRunner } = require('../delivery/runner.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { git } = require('../delivery/git.cjs');
const { evidence, revisionFor } = require('../delivery/protocol.cjs');
const { traceFixture } = require('./delivery-trace-fixture.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');

async function setupManualScenario(t, profile = 'local') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-accept-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const state = path.join(root, 'state');
  fs.mkdirSync(repo, { recursive: true });
  const g = (...args) => git(repo, args);
  await g('init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'preview.cjs'), `
    const http = require('node:http');
    const port = Number(process.argv[2]);
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('ok:' + req.url);
    });
    srv.listen(port, '127.0.0.1');
  `);
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>base</h1>\n');
  fs.writeFileSync(path.join(repo, 'unrelated.txt'), 'base\n');
  await g('add', '.');
  await g('commit', '-m', 'base');
  const baseSha = await g('rev-parse', 'HEAD');

  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>candidate</h1>\n');
  await g('add', 'index.html');
  await g('commit', '-m', 'candidate');
  const candidateSha = await g('rev-parse', 'HEAD');

  // Direct scoped correction branch
  await g('checkout', '-b', 'fix/scoped', candidateSha);
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>fixed</h1>\n');
  await g('add', 'index.html');
  await g('commit', '-m', 'scoped fix');
  const fixSha = await g('rev-parse', 'HEAD');

  // Out-of-scope branch (must be excluded by manual_candidates)
  await g('checkout', '-b', 'fix/out-of-scope', candidateSha);
  fs.writeFileSync(path.join(repo, 'unrelated.txt'), 'bad\n');
  await g('add', 'unrelated.txt');
  await g('commit', '-m', 'out of scope');

  await g('checkout', 'main');

  const { original: draft } = drafts(baseSha);
  if (profile === 'delivery') draft.target = 'main';
  draft.tasks = [{
    id: 'settings', title: 'Update index', paths: ['index.html'],
    behaviors: draft.behaviors.map(b => b.id), dependsOn: []
  }];
  draft.cases = draft.cases.map(c => ({ ...c, owner: 'settings' }));

  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let dispatched = 0;
  const config = {
    profile, project: draft.project, platform: draft.platform, repo, state,
    maxAttempts: 4,
    ...(profile === 'delivery' ? { target: 'main', github: { repository: 'example/app', target: 'main' } } : {}),
    agents: { first: { provider: 'codex' }, reviewer: { provider: 'codex' } },
    defaultAgent: 'first', reviewAgent: 'reviewer', requiredChecks: ['functional', 'review'],
    checks: { functional: { mode: 'web', start: ['node', 'preview.cjs', '{port}'], origin: 'http://127.0.0.1:49000' } },
    stages: { requirements: 'req', implement: 'impl', review: 'review', test: 'test', ...(profile === 'delivery' ? { publish: 'pub' } : {}) }
  };
  const store = traceFixture(t);
  const { passingCase } = require('./delivery-trace-fixture.cjs');
  const clients = new Map([['req', { call: async () => ({ baseline: draft, revision: revisionFor(draft) }) }]]);
  for (const stage of ['implement', 'review', 'test', ...(profile === 'delivery' ? ['publish'] : [])]) {
    clients.set(config.stages[stage], {
      async call(tool, { request } = {}) {
        if (tool === 'describe_stage') {
          return { version: draft.version, stage, platform: 'web', project: draft.project,
            checks: Object.keys(config.checks), contract: stage };
        }
        dispatched++;
        if (stage === 'implement') {
          return { state: 'FINISHED', result: { status: 'PASS', candidateSha, inputSha: baseSha, ...(request.task ? receipt(request.agent, 'developer') : {}) } };
        }
        if (stage === 'test') {
          return { state: 'FINISHED', result: { status: 'PASS', checks: [evidence(request, 'functional', 'PASS',
            { cases: draft.cases.map(row => passingCase(row, store)) })] } };
        }
        return { state: 'FINISHED', result: { status: 'FAIL',
          findings: [{ severity: 'blocking', path: 'index.html', line: 1, summary: 'needs manual review', behavior: draft.behaviors[0].id }],
          check: evidence(request, 'review', 'FAIL', receipt(request.agent, 'review')) } };
      }
    });
  }
  const runner = createRunner(db, config, store, clients);
  const plan = await runner.tools.validate_draft.call({ draft });
  const { id: runId } = await runner.tools.approve_and_start.call({
    draftId: 'pilot', version: 1, planHash: plan.planHash, approval: plan.revision
  });
  for (let i = 0; i < 15; i++) {
    await runner.tick();
    const cur = runner.tools.run_status.call({ runId });
    if (cur.paused) break;
  }
  const call = (name, args = {}) => runner.tools[name].call({ runId, ...args });
  return { runId, candidateSha, fixSha, call, runner, getDispatched: () => dispatched, draft };
}

test('manual takeover works when budget is exhausted, previews scoped correction, saves/exits/accepts with zero dispatches', async t => {
  const s = await setupManualScenario(t, 'local');
  const paused = s.call('run_status');
  assert.equal(paused.paused, true);
  assert.equal(paused.phase, 'review');
  assert.equal(paused.attempts, paused.policy.maxAttempts);
  assert.equal(paused.canTakeover, true);

  const candidates = await s.call('manual_candidates');
  assert.equal(candidates.previous, s.candidateSha);
  assert.deepEqual(candidates.choices.map(c => c.sha).sort(), [s.candidateSha, s.fixSha].sort());
  const fixChoice = candidates.choices.find(c => c.sha === s.fixSha);
  assert.deepEqual(fixChoice.files, ['index.html']);

  const dispatchesBefore = s.getDispatched();
  const taken = await s.call('manual_takeover', { previous: s.candidateSha, candidateSha: s.fixSha });
  assert.equal(taken.phase, 'manual');
  assert.equal(taken.candidateSha, s.fixSha);
  assert.deepEqual(taken.manual.files, ['index.html']);
  assert.deepEqual(taken.manual.blockers, ['needs manual review']);

  const preview = await s.call('start_preview', { candidateSha: s.fixSha, acceptanceKey: taken.manual.key });
  const res = await fetch(preview.url);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /^ok:\//);
  await s.call('stop_preview');

  const stepIds = taken.manual.steps.map(step => step.id);
  const saved = s.call('manual_record', {
    candidateSha: s.fixSha, acceptanceKey: taken.manual.key, action: 'save',
    checked: [stepIds[0]], note: 'checked first step'
  });
  assert.equal(saved.phase, 'manual');
  assert.notEqual(saved.manual.key, taken.manual.key);

  // Exit restores previous paused state without dispatching
  const exited = s.call('manual_record', {
    candidateSha: s.fixSha, acceptanceKey: saved.manual.key, action: 'exit'
  });
  assert.equal(exited.phase, 'review');
  assert.equal(exited.paused, true);
  assert.equal(exited.candidateSha, s.candidateSha);
  assert.equal(exited.manual, undefined);
  await s.runner.tick();
  assert.equal(s.getDispatched(), dispatchesBefore);

  // Re-enter and accept
  const retaken = await s.call('manual_takeover', { previous: s.candidateSha, candidateSha: s.fixSha });
  assert.throws(() => s.call('manual_record', {
    candidateSha: s.fixSha, acceptanceKey: retaken.manual.key, action: 'accept',
    checked: stepIds, note: 'all good', confirmed: false
  }), /确认本地归档/);

  const done = s.call('manual_record', {
    candidateSha: s.fixSha, acceptanceKey: retaken.manual.key, action: 'accept',
    checked: stepIds, note: 'Verified local build and preview', confirmed: true
  });
  assert.equal(done.phase, 'complete');
  assert.equal(done.paused, false);
  assert.equal(done.decision.action, 'local');
  assert.equal(done.decision.manual, true);
  assert.equal(done.decision.automaticChecksPassed, false);
  assert.equal(done.decision.candidateSha, s.fixSha);
  assert.equal(s.getDispatched(), dispatchesBefore);
});

test('manual takeover rejects delivery profile', async t => {
  const s = await setupManualScenario(t, 'delivery');
  const paused = s.call('run_status');
  assert.equal(paused.canTakeover, undefined);
  await assert.rejects(s.call('manual_candidates'), /没有可接管/);
});
