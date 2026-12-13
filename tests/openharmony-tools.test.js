const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const pilot = path.resolve(__dirname, '../delivery/examples/arkui-pilot');
const { checkSource } = require(path.join(pilot, 'test/check-source.cjs'));
const { discover } = require(path.join(pilot, 'test/build-hap.cjs'));
const { checkHap, hap } = require(path.join(pilot, 'test/check-hap.cjs'));
const { measureHvigor } = require(path.join(pilot, 'test/measure-hvigor.cjs'));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohos-tools-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'pilot project');
  fs.cpSync(pilot, cwd, { recursive: true, filter: file =>
    !['build', '.hvigor', 'oh_modules', '.git', '.idea', 'local.properties'].includes(path.basename(file)) });
  const output = path.join(root, 'output');
  const signDir = path.join(root, 'must-not-sign');
  const invoke = (...args) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 180000,
    env: { ...process.env, DELIVERY_PILOT_SIGN_STATE: signDir } });
  return { cwd, output, signDir, invoke };
}

test('OpenHarmony pilot resolves bundled tools and accepts explicit SDK root and API directory', () => {
  const studio = path.resolve('/example/DevEco/Contents');
  const sdk = path.resolve('/example/Sdk');
  const wrapper = path.join(studio, 'tools/hvigor/bin/hvigorw.js');
  const auto = discover({ DELIVERY_DEVECO_HOME: studio, OHOS_BASE_SDK_HOME: sdk });
  assert.equal(auto.tools, path.join(studio, 'tools/hvigor'));
  assert.equal(auto.wrapper, wrapper);
  assert.equal(auto.sdk, sdk);
  assert.equal(discover({ DELIVERY_HVIGOR_JS: wrapper, DELIVERY_OHOS_SDK: path.join(sdk, '18') }).sdk, sdk);
});

test('source checks reject signing, wrong API, unregistered pages and missing UI IDs before compilation', t => {
  const { cwd, invoke } = fixture(t);
  const result = invoke('test/check-source.cjs');
  assert.equal(result.status, 0, result.stderr);
  for (const [name, before, after] of [
    ['build-profile.json5', '"signingConfigs": []', '"signingConfigs": [{}]'],
    ['build-profile.json5', '"targetSdkVersion": 18', '"targetSdkVersion": 17'],
    ['entry/src/main/resources/base/profile/main_pages.json', 'pages/Settings', 'pages/Unknown'],
    ['entry/src/main/ets/pages/Settings.ets', 'mode-all', 'mode-off']
  ]) {
    const file = path.join(cwd, name);
    const original = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, original.replace(before, after));
    assert.throws(() => checkSource(cwd), { name: 'AssertionError' });
    fs.writeFileSync(file, original);
  }
  assert.equal(fs.existsSync(path.join(cwd, 'local.properties')), false);
});

test('offline build rejects invalid flags and corrupt archives without signing', t => {
  const { cwd, output, invoke, signDir } = fixture(t);
  const invalid = invoke('test/build-hap.cjs', '--offlne', output);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /--offline/);
  assert.equal(fs.existsSync(signDir), false);
  const fake = path.join(cwd, 'corrupt.hap');
  fs.writeFileSync(fake, 'not a HAP');
  assert.throws(() => checkHap(fake));
});

test('measurement collects command wall time and OS peak RSS independently of the SDK', {
  skip: !['darwin', 'linux'].includes(process.platform) || !fs.existsSync('/usr/bin/time')
}, t => {
  const { cwd } = fixture(t);
  const run = (command, args, options) => {
    const result = spawnSync(command, args, options);
    assert.equal(result.status, 0, result.stderr?.toString());
  };
  const values = measureHvigor(run, process.execPath, ['--version'], { cwd, env: { HOME: cwd, LANG: 'en_US.UTF-8' } });
  assert.ok(values.durationMs > 0);
  assert.ok(values.peakRssMiB > 0);
});

// Explicit opt-in keeps the normal JS test suite usable on hosts without the SDK.
test('cold API 18 build creates a checked, unsigned HAP and isolated metrics', {
  skip: process.env.UIFORGE_TEST_OHOS_BUILD !== '1', timeout: 200000
}, t => {
  const { cwd, output, invoke, signDir } = fixture(t);
  const properties = path.join(cwd, 'local.properties');
  fs.writeFileSync(properties, 'test sentinel\n');
  const result = invoke('test/build-hap.cjs', '--offline', output);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(output, 'build.json'), 'utf8'));
  const artifact = path.join(cwd, hap);
  const bytes = fs.readFileSync(artifact);
  assert.deepEqual(fs.readFileSync(path.join(output, path.basename(hap))), bytes);
  assert.equal(report.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(report.size, bytes.length);
  assert.equal(report.unsigned, true);
  assert.equal(report.api, 18);
  assert.equal(report.runtimeOS, 'OpenHarmony');
  assert.ok(report.durationMs > 0 && report.peakRssMiB > 0 && report.bytecodeBytes > 0);
  assert.equal(checkHap(artifact).sha256, report.sha256);
  assert.equal(fs.existsSync(signDir), false);
  assert.equal(fs.existsSync(path.join(cwd, '.hvigor')), false);
  assert.equal(fs.readFileSync(properties, 'utf8'), 'test sentinel\n');
  assert.deepEqual(fs.readdirSync(path.dirname(artifact)), [path.basename(hap)]);
});
