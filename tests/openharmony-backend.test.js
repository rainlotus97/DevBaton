const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const jobs = require('../delivery/jobs.cjs');
const { git } = require('../delivery/git.cjs');
const { doctor } = require('../delivery/cli.cjs');
const { testing } = require('../delivery/testing.cjs');
const { plan } = require('../delivery/plan.cjs');
const { createRunner } = require('../delivery/runner.cjs');
const { artifacts, revisionFor } = require('../delivery/protocol.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openharmony-backend-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'module.json'), JSON.stringify({ module: { name: 'entry' } }));
  fs.writeFileSync(path.join(repo, 'stale.hap'), 'left over from a previous build');
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-m', 'local test fixture']);
  const sha = await git(repo, ['rev-parse', 'HEAD']);
  const { original: draft } = drafts(sha);
  draft.platform = 'arkui';
  draft.cases[0].steps = [{ action: 'text', testId: 'mode', value: '已保存' }];
  const config = {
    project: draft.project, platform: draft.platform, profile: 'candidate', repo,
    requiredChecks: ['build', 'functional'], stages: { test: 'test', requirements: 'requirements' },
    arkui: { device: 'unconfigured', ability: 'EntryAbility', bundle: 'example.fixture',
      build: ['git', 'archive', '--format=zip', '--output=app.hap', 'HEAD', 'module.json'], hap: 'app.hap' },
    checks: { build: { mode: 'arkui-build' }, functional: { mode: 'arkui', uiTest: true } }
  };
  const blobs = artifacts(path.join(root, 'blobs'));
  const run = testing(config, path.join(root, 'checks'), blobs);
  const log = [];
  const device = { targets: ['another-board'] };
  // No host hdc, SDK or device is used. Only the fixture's local git archive
  // command runs, producing a ZIP with a module descriptor for the build gate.
  const local = jobs.runProcess;
  t.mock.method(jobs, 'runProcess', async (cmd, args, options) => {
    log.push([cmd, ...args]);
    const ok = { code: 0, stdout: 'success', stderr: '' };
    if (cmd === 'hdc') {
      if (device.missing) throw new Error('hdc ENOENT');
      if (args[0] === 'list') return { ...ok, stdout: device.targets.join('\n') };
      if (args[2] === 'file' && args[3] === 'recv') {
        fs.writeFileSync(args[5], JSON.stringify({ attributes: { id: 'mode', text: '已保存', bounds: '[0,0][120,50]' } }));
      }
      return ok;
    }
    if (cmd === 'mock-report') {
      fs.writeFileSync(path.join(args[1], 'cases.json'), JSON.stringify({
        cases: draft.cases.map(({ id }) => ({ id, status: 'PASS' }))
      }));
      return ok;
    }
    if (cmd === 'missing-output') return ok;
    if (cmd === 'broken-output') {
      fs.writeFileSync(path.join(options.cwd, 'app.hap'), 'not a package');
      return ok;
    }
    if (cmd === 'build-error') return { ...ok, code: 1, stderr: 'compile failed' };
    assert.equal(cmd, 'git');
    return local(cmd, args, options);
  });
  const request = { version: draft.version, revision: revisionFor(draft), project: draft.project,
    platform: draft.platform, candidateSha: sha, baseSha: sha, cases: draft.cases, includeQA: false };
  const execute = (key, checks = config.requiredChecks) =>
    run({ ...request, checks }, { key, signal: new AbortController().signal });
  const description = { project: config.project, platform: config.platform, stage: 'test',
    checks: Object.keys(config.checks), contract: 'test', version: draft.version };
  const validate = () => plan(config, draft, sha, stage => stage, () => ({ call: async () => description }));
  return { config, draft, log, blobs, execute, validate, device, run, description, sha };
}

test('offline build archives fresh HAP evidence, never probes unconfigured devices and cannot satisfy functional checks', async t => {
  const { config, log, blobs, execute, validate } = await fixture(t);
  const info = await doctor(config);
  assert.equal(info.ready, true);
  assert.match(info.warnings.join(' '), /未选择/);
  await validate();
  const result = await execute('offline', ['functional', 'build']);
  assert.equal(result.status, 'UNAVAILABLE');
  assert.equal(result.code, 'DEVICE_UNAVAILABLE');
  assert.deepEqual(result.checks.map(row => [row.check, row.status]), [['build', 'PASS'], ['functional', 'UNAVAILABLE']]);
  const hap = result.checks[0].hap;
  assert.equal(hap.type, 'application/vnd.openharmony.hap');
  assert.ok(blobs.get(hap).includes('module.json'));
  assert.equal(log.filter(([cmd]) => cmd === 'git').length, 1);
  assert.ok(!log.some(([cmd]) => ['hdc', 'mock-report'].includes(cmd)));
  config.requiredChecks = ['build'];
  delete config.arkui.device;
  delete config.arkui.bundle;
  delete config.arkui.ability;
  assert.deepEqual((await doctor(config)).warnings, []);
  assert.equal((await execute('build-only')).status, 'PASS');
  assert.deepEqual(log.map(([cmd]) => cmd), ['git', 'git']);
});

test('declarative ArkUI cases require native assertions and run only against the pinned device and archived HAP', async t => {
  const { config, draft, validate, execute, device, log, blobs } = await fixture(t);
  config.arkui.device = 'chosen-board';
  device.targets.push('chosen-board');
  config.checks.functional = { mode: 'arkui', uiTest: true };
  draft.cases[0].steps = [{ action: 'click', testId: 'mode' }];
  await assert.rejects(validate(), /断言/);
  draft.cases[0].steps.push({ action: 'text', testId: 'mode', value: '已保存' });
  config.checks.functional.installOnly = true;
  await assert.rejects(validate(), /功能验收|安装/);
  delete config.checks.functional.installOnly;
  await validate();
  const result = await execute('native');
  assert.equal(result.status, 'PASS', JSON.stringify(result));
  const [build, functional] = result.checks;
  assert.equal(build.hap.sha256, functional.hap.sha256);
  assert.equal(functional.cases[0].status, 'PASS');
  const trace = JSON.parse(blobs.get(functional.cases[0].trace));
  assert.equal(trace[1].observed, '已保存');
  assert.equal(log.filter(([cmd]) => cmd === 'git').length, 1);
  assert.ok(log.filter(row => row[0] === 'hdc' && row[1] !== 'list').every(row => row[1] === '-t' && row[2] === 'chosen-board'));
});

test('a missing, stale or malformed HAP and a failing build cannot produce a green check', async t => {
  const { config, execute, log, blobs } = await fixture(t);
  for (const name of ['missing-output', 'broken-output', 'build-error', 'stale']) {
    config.arkui.build = [name];
    if (name === 'stale') config.arkui.hap = 'stale.hap';
    const result = await execute(name);
    assert.equal(result.status, 'FAIL');
    assert.equal(result.checks[0].hap, undefined);
    if (name === 'build-error') assert.match(blobs.get(result.checks[0].log).toString(), /compile failed/);
    else assert.equal(result.checks[0].category, 'INVALID_HAP');
    assert.equal(result.checks[1].status, 'NOT_RUN');
  }
  assert.deepEqual(log.map(([cmd]) => cmd), ['missing-output', 'broken-output', 'build-error']);
});

test('device installation, launch and legacy report reuse exactly one build and one explicitly selected target', async t => {
  const { config, draft, execute, device, log } = await fixture(t);
  config.arkui.device = 'chosen-board';
  device.targets.push('chosen-board');
  config.checks.install = { mode: 'arkui', installOnly: true };
  config.checks.legacy = { mode: 'arkui', command: ['mock-report', '{device}', '{output}'], report: 'cases.json' };
  draft.cases[0].check = 'legacy';
  const result = await execute('connected', ['build', 'install', 'legacy']);
  assert.equal(result.status, 'PASS', JSON.stringify(result));
  assert.ok(result.checks.every(row => row.hap.sha256 === result.checks[0].hap.sha256));
  assert.deepEqual(log.map(row => row.slice(0, 2)), [
    ['git', 'archive'], ['hdc', 'list'], ['hdc', '-t'], ['hdc', '-t'], ['mock-report', 'chosen-board']
  ]);
  assert.equal(log[2][2], 'chosen-board');
  assert.equal(log[3][2], 'chosen-board');
  assert.equal(result.checks[2].cases[0].status, 'PASS');
  log.length = 0;
  assert.equal((await execute('legacy', ['install', 'legacy'])).status, 'PASS');
  assert.equal(log.filter(([cmd]) => cmd === 'git').length, 1);
});

test('doctor distinguishes missing tools or disconnected targets from malformed build and device configuration', async t => {
  const { config, validate, log, device, execute } = await fixture(t);
  config.arkui.device = 'chosen-board';
  const offline = await doctor(config);
  assert.ok(offline.ready);
  assert.match(offline.warnings[0], /chosen-board/);
  device.missing = true;
  const missing = await doctor(config);
  assert.ok(missing.ready);
  assert.match(missing.warnings[0], /hdc/);
  const result = await execute('no-hdc');
  assert.equal(result.code, 'DEVICE_UNAVAILABLE');
  assert.ok(log.filter(([cmd]) => cmd === 'hdc').every(row => row[1] === 'list'));
  config.arkui.hap = '../outside.hap';
  assert.equal((await doctor(config)).ready, false);
  await assert.rejects(validate(), /relative file/);
  config.arkui.hap = 'app.hap';
  config.checks.functional.mode = 'arkui-build';
  await assert.rejects(validate(), /功能验收|HAP 编译/);
  config.checks.functional.mode = 'arkui';
  delete config.arkui.device;
  await assert.rejects(validate(), /Incomplete ArkUI/);
  assert.equal((await doctor(config)).ready, false);
});

test('an offline candidate stops without automatic retries and can be rechecked when the pinned device returns', async t => {
  const { config, draft, device, log, run, description, sha, blobs } = await fixture(t);
  config.arkui.device = 'chosen-board';
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const runner = createRunner(db, config, blobs, new Map([
    ['requirements', { call: async () => ({ baseline: draft, revision: revisionFor(draft) }) }],
    ['test', { call: async (name, { request } = {}) => {
      if (name === 'describe_stage') return description;
      const result = await run(request, { key: request.jobKey, signal: new AbortController().signal });
      return { state: 'FINISHED', result };
    } }]
  ]));
  const plan = await runner.tools.validate_draft.call({ draft, candidateSha: sha });
  const { id: runId } = await runner.tools.approve_and_start.call({ draftId: 'draft', version: 1, candidateSha: sha,
    planHash: plan.planHash, approval: plan.revision });
  for (let n = 0; n < 5; n++) await runner.tick();
  const status = () => runner.tools.run_status.call({ runId });
  assert.equal(status().paused, true);
  assert.equal(status().hold.code, 'DEVICE_UNAVAILABLE');
  assert.equal(status().canRetest, true);
  assert.equal(status().attempts, 1);
  assert.equal(log.filter(([cmd]) => cmd === 'git').length, 1);
  assert.ok(!log.some(row => row[1] === '-t'));
  device.targets.push('chosen-board');
  runner.tools.retest_candidate.call({ runId, candidateSha: sha });
  await runner.tick();
  await runner.tick();
  assert.equal(status().phase, 'complete');
  assert.equal(status().candidateSha, sha);
  assert.equal(status().attempts, 2);
});
