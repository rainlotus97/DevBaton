const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { validateBaseline } = require('../delivery/requirements.cjs');
const { plan } = require('../delivery/plan.cjs');
const { testing } = require('../delivery/testing.cjs');
const { git } = require('../delivery/git.cjs');
const { artifacts, revisionFor } = require('../delivery/protocol.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');

function setup() {
  const draft = drafts('a'.repeat(40)).evolved;
  const config = {
    project: draft.project, platform: draft.platform, profile: 'local',
    requiredChecks: ['functional', 'review'], agents: { dev: { provider: 'codex' }, reviewer: { provider: 'codex' } },
    defaultAgent: 'dev', reviewAgent: 'reviewer',
    checks: { functional: { mode: 'web', origin: 'http://127.0.0.1:8081', start: ['node', 'host.cjs', '{port}'] } }
  };
  const validate = () => plan(config, draft, undefined, stage => stage, stage => ({
    async call() {
      return { project: draft.project, platform: draft.platform, version: draft.version, stage,
        checks: Object.keys(config.checks), contract: revisionFor(stage) };
    }
  }));
  return { config, draft, validate };
}

test('case coverage requires a real owner for each behavior, including shared cases', () => {
  const { draft } = setup();
  const second = draft.behaviors[1];
  draft.tasks[0].behaviors.pop();
  draft.tasks.push({ id: 'api', behaviors: [second.id], paths: ['server'], title: 'API change' });
  assert.throws(() => validateBaseline(draft), /owner/);
  draft.cases[1].owner = 'api';
  assert.deepEqual(validateBaseline(draft).order, ['settings', 'api']);
  second.cases.push(draft.cases[0].id);
  assert.throws(() => validateBaseline(draft), /owner/);
  second.cases.pop();
  draft.cases.push({ ...draft.cases[0], id: 'orphan' });
  assert.throws(() => validateBaseline(draft), /orphan/);
});

test('a local UI plan cannot replace browser interactions with a command report', async () => {
  const { config, draft, validate } = setup();
  config.requiredChecks = ['script', 'review'];
  config.checks.script = { command: ['node', 'test.cjs'], report: 'output.json' };
  for (const row of draft.cases) row.check = 'script';
  await assert.rejects(validate(), /页面功能用例/);
});

test('malformed references cannot pass draft validation', () => {
  const { draft } = setup();
  draft.tasks[0].paths = 'server';
  assert.throws(() => validateBaseline(draft), /paths/);
  draft.tasks[0].paths = ['server'];
  draft.behaviors[0].cases.push(draft.cases[0].id);
  assert.throws(() => validateBaseline(draft), /duplicates/);
  draft.behaviors[0].cases.pop();
  const operations = draft.openapi.paths['/api/settings'];
  operations.metadata = operations.patch;
  delete operations.patch;
  assert.throws(() => validateBaseline(draft), /OpenAPI/);
});

test('workflow preflight binds executable steps, config and immutable plan to the draft', async () => {
  const { draft, config, validate } = setup();
  const first = await validate();
  assert.equal(first.coverage[1].cases[0].id, 'stale-save-protected');
  config.maxMinutes = 25;
  assert.notEqual((await validate()).planHash, first.planHash);
  const spec = config.checks.functional;
  spec.start = 'node host.cjs';
  await assert.rejects(validate(), /command array/);
  spec.start = ['node','host.cjs'];
  spec.origin = 'https://example.com';
  await assert.rejects(validate(), /Invalid Web/);
  spec.origin = 'http://127.0.0.1:8081';
  for (const steps of [
    [], [{ action: 'click', testId: 'button' }], [{ action: 'text', value: 'ok' }],
    [{ action: 'response', path: '//example.com', status: 200 }],
    [{ action: 'response', path: '/api', method: 'DELETE', status: 204 }],
    [{ action: 'response', path: '/api', field: 'mode', status: 200 }]
  ]) {
    draft.cases[0].steps = steps;
    await assert.rejects(validate(), /save-and-reopen/);
  }
  draft.cases[0].check = 'forgotten-check';
  await assert.rejects(validate(), /not scheduled/);
});

test('visual baseline is approved at baseSha and preserved separately from the candidate', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-baseline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { draft, config, validate } = setup();
  const repo = config.repo = path.join(root, 'project');
  fs.mkdirSync(repo);
  await git(repo, ['init', '-b', 'main']);
  fs.mkdirSync(path.join(repo, 'design'));
  const truth = path.join(repo, 'design/ref.png');
  fs.writeFileSync(truth, Buffer.from([0, 128, 255, 10]));
  fs.writeFileSync(path.join(repo, 'design/ir.json'), '{}');
  fs.writeFileSync(path.join(repo, 'index.html'), '<main/>');
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-m', 'Design']);
  const baseSha = draft.baseSha = await git(repo, ['rev-parse', 'HEAD']);
  const verifier = path.join(root, 'verify.cjs');
  fs.writeFileSync(verifier, "require('fs').writeFileSync(process.argv[process.argv.indexOf('--out')+1]+'/report.json', JSON.stringify({status:'PASS'}));");
  config.checks.visual = { mode: 'visual', verifier, ir: 'design/ir.json', truth: 'design/ref.png', html: 'index.html' };
  config.requiredChecks = ['visual', 'review'];
  draft.behaviors.pop();
  draft.cases.pop();
  draft.tasks[0].behaviors.pop();
  draft.cases[0].check = 'visual';
  draft.tasks[0].paths = ['Design'];
  await assert.rejects(validate(), /outside development scope/);
  draft.tasks[0].paths = ['index.html'];
  const approved = await validate();
  assert.ok(approved.visualBaselines.visual.truth);
  const blobs = artifacts(path.join(root, 'artifacts'));
  const verify = testing(config, path.join(root, 'test'), blobs);
  const run = (candidateSha, key, cases = draft.cases) => verify({
    project: draft.project, version: draft.version, platform: 'web', revision: approved.revision,
    baseSha, candidateSha, cases, checks: ['visual']
  }, { key, signal: new AbortController().signal });
  const success = await run(baseSha, 'original');
  assert.equal(success.status, 'PASS', JSON.stringify(success));
  assert.equal(success.checks[0].cases.length, draft.cases.length);
  assert.deepEqual(blobs.get(success.checks[0].images.truth), fs.readFileSync(truth));
  const incomplete = await run(baseSha, 'multi', [...draft.cases, { ...draft.cases[0], id: 'additional-proof' }]);
  assert.equal(incomplete.status, 'NOT_RUN');
  fs.writeFileSync(truth, 'different');
  await git(repo, ['commit', '-am', 'Changed baseline']);
  const changed = await run(await git(repo, ['rev-parse', 'HEAD']), 'changed');
  assert.equal(changed.status, 'REVIEW');
  assert.equal(changed.checks[0].category, 'BASELINE_CHANGED');
});

test('a successful command cannot hide missing, duplicate or failed case results', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-cases-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { draft, config } = setup();
  const repo = config.repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['commit', '--allow-empty', '-m', 'Pilot']);
  const candidateSha = await git(repo, ['rev-parse', 'HEAD']);
  const output = {
    cases: [{ id: 'one', status: 'PASS' }, { id: 'two', status: 'PASS' }, { id: 'two', status: 'PASS' },
      { id: 'four', status: 'FAIL', summary: 'Wrong mode' }]
  };
  const report = 'cases.json';
  config.checks.supplement = { report, command: ['node', '-e',
    "require('fs').writeFileSync(require('path').join(process.argv[1], 'cases.json'), process.argv[2])",
    '{output}', JSON.stringify(output)] };
  const verify = testing(config, path.join(root, 'test'), artifacts(path.join(root, 'blobs')));
  const result = await verify({
    project: draft.project, version: draft.version, platform: 'web', revision: revisionFor(output), candidateSha,
    cases: ['one','two','three','four'].map(id => ({ id, check: 'supplement' })), checks: ['supplement', 'later']
  }, { key: 'check-results', signal: new AbortController().signal });
  assert.equal(result.status, 'FAIL');
  assert.equal(result.checks[0].exitCode, 0);
  assert.deepEqual(result.checks[0].cases.map(row => row.status), ['PASS', 'NOT_RUN', 'NOT_RUN', 'FAIL']);
  assert.equal(result.checks[1].status, 'NOT_RUN');
});
