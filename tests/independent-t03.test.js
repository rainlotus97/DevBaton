'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldAdvanceModel } = require('../delivery/runner.cjs');
const { modelUnavailable, classifyModelError } = require('../delivery/model-policy.cjs');
const { desktopStatus } = require('../delivery/dispatch-info.cjs');
const { holdForSchedule } = require('../delivery/scheduling.cjs');
const { isBlackbox } = require('../delivery/blackbox.cjs');

test('model failures advance once in configured order, business failures and exhaustion stop', () => {
  const choices = ['A', 'B', 'C', 'D'];
  const failures = ['QUOTA', 'NETWORK'];
  const attempts = [];
  for (let i = 0; i < choices.length; i++) {
    attempts.push(choices[i]);
    if (!shouldAdvanceModel({ next: choices[i + 1] }, modelUnavailable(failures[i]))) break;
  }
  assert.deepEqual(attempts, ['A', 'B', 'C']);
  assert.equal(shouldAdvanceModel({ next: 'B' }, modelUnavailable('AGENT_EXIT')), false);
  assert.equal(shouldAdvanceModel({}, modelUnavailable('QUOTA')), false);
  assert.equal(classifyModelError('connection reset').retryable, true);
  assert.equal(shouldAdvanceModel({ next: 'B' }, modelUnavailable('NETWORK')), true);
});

test('offline desktop is detected without starting an executor', () => {
  const path = require('node:path');
  const relay = path.resolve(__dirname, '../.delivery-state/self/relay.cjs');
  assert.equal(desktopStatus({ args: [relay] }, 100000, () => { throw new Error('missing'); }), false);
  assert.equal(desktopStatus({ args: [relay] }, 100000, () => ({ mtimeMs: 99999 })), true);
});

test('manual and scheduled tasks wait without rerunning completed dependencies', () => {
  const run = { phase: 'develop', jobs: {}, deadline: 1000,
    baseline: { tasks: [{ id: 'done' }, { id: 'next', dependsOn: ['done'] }] },
    units: { done: { state: 'PASS' }, next: { state: 'READY', execution: { mode: 'manual' } } } };
  assert.equal(holdForSchedule(run, 100), true);
  assert.deepEqual(run.waiting.manual, ['next']);
  run.units.next.execution = { mode: 'auto' };
  assert.equal(holdForSchedule(run, 200), false);
  assert.equal(run.deadline, 1100);
  assert.equal(run.units.done.state, 'PASS');
});

test('functional UI evidence requires an actual browser or device executor', () => {
  assert.equal(isBlackbox({ mode: 'web' }, 'web'), true);
  assert.equal(isBlackbox({ mode: 'visual' }, 'web'), false);
  assert.equal(isBlackbox({ mode: 'command' }, 'web'), false);
});

test('merge conflict returns a uniquely owned change to its original developer and preserves history', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { DatabaseSync } = require('node:sqlite');
  const { git } = require('../delivery/git.cjs');
  const { settingsFor } = require('../delivery/plan.cjs');
  const { createRunner } = require('../delivery/runner.cjs');
  const publish = require('../delivery/publish.cjs');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-handoff-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  await git(repo, ['init', '-q']);
  fs.writeFileSync(path.join(repo, 'feature'), 'old');
  await git(repo, ['add', 'feature']);
  await git(repo, ['commit', '-qm', 'base']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo, 'feature'), 'new');
  await git(repo, ['commit', '-qam', 'change']);
  const candidateSha = await git(repo, ['rev-parse', 'HEAD']);
  const config = { repo, profile: 'delivery', project: 'fixture', platform: 'web', defaultAgent: 'dev',
    agents: { dev: { provider: 'codex' } }, github: { repository: 'demo/repo', target: 'main', autoMerge: true, tokenEnv: 'T03_FIXTURE_TOKEN' } };
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const runner = createRunner(db, config, {});
  t.after(() => runner.close());
  const savedMerge = publish.mergeGitHub, savedFetch = global.fetch, savedToken = process.env.T03_FIXTURE_TOKEN;
  t.after(() => { publish.mergeGitHub = savedMerge; global.fetch = savedFetch;
    if (savedToken === undefined) delete process.env.T03_FIXTURE_TOKEN; else process.env.T03_FIXTURE_TOKEN = savedToken; });
  publish.mergeGitHub = async () => ({ status: 'return-to-developer' });
  process.env.T03_FIXTURE_TOKEN = 'fixture';
  let remoteBase = baseSha;
  global.fetch = async () => ({ ok: true, json: async () => ({ number: 7, state: 'open', merged: false, mergeable: false,
    head: { sha: candidateSha, ref: 'codex/run-test', repo: { full_name: 'demo/repo' } },
    base: { sha: remoteBase, ref: 'main', repo: { full_name: 'demo/repo' } } }) });
  const decision = { action: 'draft_pr', acceptanceKey: 'old-key', candidateSha };
  const pr = { status: 'PASS', number: 7, branch: 'codex/run-test', candidateSha };
  const run = { id: 'run-test', settings: settingsFor(config), phase: 'complete', profile: 'delivery', paused: false,
    project: 'fixture', platform: 'web', candidateSha, repository: 'demo/repo', target: 'main', round: 1,
    baseline: { baseSha, title: 'fixture', tasks: [{ id: 'one', paths: ['feature'] }], cases: [] },
    order: ['one'], units: { one: { state: 'PASS', commit: candidateSha, inputSha: baseSha, previous: { agent: 'dev' } } },
    jobs: {}, evidence: [{ check: 'review' }], decisions: [decision], decision, pr, autoDraftPR: true,
    prAuthorization: { planHash: 'old' }, remainingMs: 10000 };
  const args = { runId: run.id, number: 7, repository: run.repository, target: run.target, sha: candidateSha,
    baseSha, acceptanceKey: decision.acceptanceKey, confirm: true };
  const save = value => db.prepare('INSERT OR REPLACE INTO runs VALUES (?,?)').run(value.id, JSON.stringify(value));
  const read = () => JSON.parse(db.prepare('SELECT data FROM runs WHERE id=?').get(run.id).data);
  save(run);
  const lookup=global.fetch;
  global.fetch=async()=>{throw Error('timeout')};
  await assert.rejects(runner.tools.github_merge.call(args),/请重试/);
  assert.deepEqual(read().pr,pr);
  assert.deepEqual(read().decision,decision);
  global.fetch=lookup;
  await runner.tools.github_merge.call(args);
  let result = read();
  assert.equal(result.phase, 'develop');
  assert.equal(result.units.one.state, 'READY');
  assert.equal(result.units.one.previous.agent, 'dev');
  assert.equal(result.units.one.repairContext.code, 'MERGE_CONFLICT');
  assert.equal(result.round, 2);
  assert.equal(result.candidateSha, undefined);
  assert.deepEqual(result.evidence, []);
  assert.deepEqual(result.prHistory, [pr]);
  assert.deepEqual(result.decisions, [decision]);
  assert.equal(result.decision, undefined);
  assert.equal(result.prAuthorization, undefined);
  assert.equal(result.autoDraftPR, false);
  remoteBase = 'f'.repeat(40);
  save(run);
  await runner.tools.github_merge.call(args);
  result = read();
  assert.equal(result.paused, true);
  assert.equal(result.hold.code, 'MERGE_CONFLICT_TAKEOVER');
  assert.match(result.hold.message, /变化/);
  assert.equal(result.decision, undefined);
  remoteBase = baseSha;
  const ambiguous = structuredClone(run);
  ambiguous.baseline.tasks.push({ id: 'two', paths: ['feature'] });
  save(ambiguous);
  await runner.tools.github_merge.call(args);
  result = read();
  assert.equal(result.paused, true);
  assert.match(result.hold.message, /归属/);
  publish.mergeGitHub = async () => ({ status: 'base-changed' });
  save(run);
  await runner.tools.github_merge.call(args);
  result = read();
  assert.equal(result.paused, true);
  assert.equal(result.hold.code, 'MERGE_CONFLICT_TAKEOVER');
  assert.equal(result.autoDraftPR, false);
});
