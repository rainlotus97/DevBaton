'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { copyTree, includeProjectFile } = require('../scripts/package-macos.cjs');

test('Mac bundle keeps the desktop runtime, visual driver and project assets separate from user data', () => {
  for (const name of [
    'delivery/core/executors.json', 'delivery/studio/native.cjs', 'delivery/verify/visual-gate.cjs',
    'packages/verifier/browser.js', 'macos/DevBaton/ui/index.html', 'macos/DevBaton/runtime/main.cjs'
  ]) assert.equal(includeProjectFile(name), true, name);
  for (const name of [
    'delivery/pi/index.cjs', 'delivery/examples/verify-installed.cjs', 'delivery/core/auth.json',
    '.delivery-state/secret.cjs', 'macos/DevBaton/ui/.env', 'macos/DevBaton/ui/../credentials.js',
    'macos/DevBaton/runtime/state.json', 'macos/DevBaton/ui/cookies.json', 'packages/mcp-server/store.js'
  ]) assert.equal(includeProjectFile(name), false, name);
});

test('Mac packaging never follows symlinks or copies hidden folders, including credentials', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-copy-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const source = path.join(tmp, 'src'), target = path.join(tmp, 'target');
  fs.mkdirSync(path.join(source, '.git'), { recursive: true });
  fs.writeFileSync(path.join(source, '.git/info.js'), 'private');
  fs.writeFileSync(path.join(source, 'app.js'), 'ok');
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(source, '.git'), path.join(source, 'unsafe'));
    fs.symlinkSync(path.join(source, '.git/info.js'), path.join(source, 'unsafe.js'));
  }
  copyTree(source, target, () => true);
  assert.deepEqual(fs.readdirSync(target), ['app.js']);
});

test('Mac app launch metadata always requires visual verification', () => {
  const {classify} = require('../delivery/verification-scope.cjs');
  const file = 'macos/Packaging/Info.plist';
  assert.equal(classify([file],{paths:{[file]:'service'}}),'ui');
  assert.equal(classify(['misc/something.plist']),'unknown');
});

test('packaged Codex can load trusted packet instructions without copying unrelated documents', () => {
  for (const mode of ['packet','qa','planning']) {
    const file = 'delivery/'+mode+'-instructions.md';
    assert.ok(includeProjectFile(file),file);
    assert.ok(fs.statSync(path.resolve(__dirname,'..',file)).size);
  }
  for (const name of ['delivery/README.md','delivery/private-instructions.md','delivery/tmp/packet-instructions.md'])
    assert.equal(includeProjectFile(name),false);
});
