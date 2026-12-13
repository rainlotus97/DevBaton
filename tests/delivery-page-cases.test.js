const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { git } = require('../delivery/git.cjs');
const { hash } = require('../delivery/protocol.cjs');
const { parseCases, readLibrary, verifySources } = require('../delivery/page-cases.cjs');
const { locate, runCases } = require('../delivery/uitest.cjs');

const sha = 'a'.repeat(40);
const sample = require('../delivery/examples/demo/page-cases.json');
const native = require('../delivery/examples/arkui-pilot/test/page-cases.json');
const bytes = data => Buffer.from(JSON.stringify(data));

test('GitHub cases require a full commit, fixed raw content URL and an actual UI assertion', async () => {
  const config = { platform: 'web', caseLibrary: { repository: 'team/cases', commit: sha, path: 'a b/save.json' } };
  const body = bytes(sample);
  const result = await readLibrary(config, sha, async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/team/cases/contents/a%20b/save.json?ref=' + sha);
    assert.equal(options.headers.Accept, 'application/vnd.github.raw+json');
    assert.equal(options.redirect, 'error');
    return new Response(body);
  });
  assert.equal(result.source.sha256, hash(body));
  assert.deepEqual(result.cases, sample.cases);
  await assert.rejects(readLibrary(config, sha, async () => new Response('x'.repeat(524289))), /512 KiB/);
  await assert.rejects(readLibrary(config, sha, async () => new Response('missing', { status: 404 })), /404/);
  config.caseLibrary.commit = 'main';
  await assert.rejects(readLibrary(config, sha, assert.fail), /SHA/);
  config.caseLibrary.path = '../cases.json';
  await assert.rejects(readLibrary(config, sha, assert.fail), /JSON/);
});

test('rejects mixed platforms, empty assertions, duplicate IDs, scripts and cross-origin visits', () => {
  assert.deepEqual(parseCases(bytes(native), 'arkui'), native.cases);
  assert.throws(() => parseCases(bytes(native)), /平台/);
  assert.throws(() => parseCases(bytes({ ...sample, cases: [sample.cases[0], sample.cases[0]] })), /重复/);
  const check = steps => parseCases(bytes({ ...sample, cases: [{ ...sample.cases[0], steps }] }));
  assert.throws(() => check([{ action: 'response', path: '/', status: 200 }]), /页面断言/);
  assert.throws(() => check([{ action: 'visible', testId: 'x', script: 'hello' }]), /脚本/);
  assert.throws(() => check([{ action: 'go', path: '//example.org' }, ...sample.cases[0].steps]));
  assert.throws(() => parseCases(bytes({ ...native, cases: [{ ...native.cases[0], steps: [
    { action: 'text', testId: 'x', value: 'ok' }, { action: 'relaunch', bundle: 'other' }
  ] }] }), 'arkui'), /未支持/);
});

test('ArkUI pinned bindings ignore the working copy and require a new import after edits', async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cases-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const file = path.join(repo, 'plan.json');
  fs.writeFileSync(file, bytes(native));
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-m', 'Original acceptance cases']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(file, '{}');
  const config = { repo, project: 'pilot', platform: 'arkui', caseLibrary: { path: 'plan.json' },
    checks: { functional: { mode: 'arkui', uiTest: true } } };
  const { source, cases } = await readLibrary(config, baseSha);
  const draft = { baseSha, cases: [{ ...cases[0], check: 'functional', pageSource: { ...source, caseId: cases[0].id } }] };
  await verifySources(config, draft);
  draft.cases[0].steps.pop();
  await assert.rejects(verifySources(config, draft), /重新导入/);
  delete draft.cases[0].pageSource;
  await verifySources(config, draft);
});

test('ArkUI refuses ambiguous and invisible targets and a lost device cannot yield a PASS', async t => {
  const control = { attributes: { id: 'mode', bounds: '[1,2][9,10]', text: 'on' } };
  assert.equal(locate(control, 'mode').text, 'on');
  assert.equal(locate({ children: [control, control] }, 'mode').bounds, undefined);
  assert.equal(locate({ attributes: { ...control.attributes, visible: false } }, 'mode').bounds, undefined);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uitest-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const result = await runCases('selected', 'test.app', 'Main', native.cases, { signal: AbortSignal.timeout(2000) },
    tmp, require('../delivery/protocol.cjs').artifacts(tmp), async (exe, args) => {
      assert.equal(exe, 'hdc');
      assert.deepEqual(args.slice(0, 2), ['-t', 'selected']);
      return { code: 1, stderr: 'device lost', stdout: '' };
    });
  assert.equal(result.status, 'UNAVAILABLE');
  assert.equal(result.cases[0].status, 'NOT_RUN');
  assert.equal(result.cases[0].summary, 'device lost');
});

test('ArkUI rejects duplicate keys even when one is hidden, invisible ancestors and offscreen bounds', () => {
  const control = { attributes: { key: 'mode', text: 'OK', bounds: '[0,0][100,40]' } };
  assert.equal(locate(control, 'mode').text, 'OK');
  assert.match(locate({ children: [control, { attributes: { id: 'mode', visible: false } }] }, 'mode').reason, /多个/);
  assert.match(locate({ attributes: { visible: 'false' }, children: [control] }, 'mode').reason, /不可见/);
  assert.match(locate({ attributes: { ...control.attributes, bounds: '[-10,-1][-2,9]' } }, 'mode').reason, /边界/);
  assert.equal(locate({ attributes: { ...control.attributes, enabled: false } }, 'mode').enabled, false);
});

test('ArkUI failure proof identifies the exact post-click observation without retaining raw UI dumps', async t => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'uitest-failure-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  const store = require('../delivery/protocol.cjs').artifacts(path.join(output, 'evidence'));
  const paths = new Set();
  const cases = [{ id: 'save', steps: [{ action: 'click', testId: 'button' }, { action: 'text', testId: 'state', value: 'Saved' }] }];
  let clicks = 0;
  const result = await runCases('selected', 'test.app', 'Main', cases, { signal: AbortSignal.timeout(30000) },
    output, store, async (exe, args) => {
      assert.equal(exe, 'hdc');
      if (args[3] === 'recv') {
        assert.ok(!paths.has(args[4]));
        paths.add(args[4]);
        fs.writeFileSync(args[5], JSON.stringify({ children: ['button', 'state'].map(id => ({
          attributes: { id, bounds: '[1,2][9,10]', text: 'Save blocked' }
        })) }));
      }
      if (args[4] === 'uiInput') {
        clicks++;
        assert.deepEqual(args.slice(-3), ['click', '5', '6']);
      }
      return { code: 0, stdout: 'success', stderr: '' };
    });
  assert.equal(clicks, 1);
  assert.equal(result.status, 'FAIL');
  const [row] = result.cases;
  assert.equal(row.step, 2);
  assert.equal(row.steps, 1);
  assert.equal(row.expected, 'Saved');
  assert.equal(row.observed, 'Save blocked');
  assert.equal(row.testId, 'state');
  assert.deepEqual(JSON.parse(store.get(row.trace)).map(entry => entry.status), ['PASS', 'FAIL']);
  assert.deepEqual(fs.readdirSync(output), ['evidence']);
});
