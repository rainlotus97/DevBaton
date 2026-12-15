const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const { Client } = require('../delivery/mcp.cjs');

async function reserve(port = 0) {
  const server = net.createServer();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'demo');
  const gitConfig = path.join(root, '.gitconfig');
  fs.writeFileSync(gitConfig, '');
  const env = {
    ...process.env, UI_FORGE_DEMO_DIR: dir, UI_FORGE_STORE_DIR: path.join(root, 'store'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: gitConfig, GIT_ALLOW_PROTOCOL: 'file',
    IR2_DEMO_RELEASE_GRANT: 'do-not-persist-inherited-values'
  };
  const reservation = await reserve();
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));

  async function launch(action, selected = port) {
    const child = spawn(process.execPath, [
      path.resolve(__dirname, '../delivery/examples/run-demo.cjs'), '--workspace', '--port', String(selected)
    ], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    let output = '';
    child.stderr.setEncoding('utf8').on('data', data => { output += data; });
    const ready = new Promise(resolve => {
      child.stdout.setEncoding('utf8').on('data', data => {
        output += data;
        if (output.includes('打开 DevBaton 工作台')) resolve(true);
      });
    });
    const timeout = setTimeout(() => child.kill('SIGKILL'), 30000);
    try {
      const started = await Promise.race([ready, closed.then(() => false)]);
      assert.equal(started, Boolean(action), output);
      if (started) await action(new Client('http://127.0.0.1:' + selected + '/mcp'));
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await closed;
      clearTimeout(timeout);
    }
    const [code, signal] = await closed;
    if (process.platform === 'win32') assert.ok(signal === null || signal === 'SIGTERM', output);
    else assert.equal(signal, null, output);
    return { output, code };
  }
  const config = () => JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
  return { launch, dir, config, env, port };
}

test('persistent workbench reuses live instance, draft revisions, internal ports and private demo grant', async t => {
  const { launch, dir, config } = await workspace(t);
  const grant = path.join(dir, '.demo-grant');
  let before;
  const initial = await launch(async client => {
    before = (await client.call('list_drafts')).drafts;
    assert.equal(before.length, 1);
    assert.equal(before[0].version, 2);
    const duplicate = await launch();
    assert.equal(duplicate.code, 0, duplicate.output);
    assert.match(duplicate.output, /本地演练已启动/);
  });
  const saved = config();
  const value = fs.readFileSync(grant, 'utf8');
  assert.match(value, /^[a-f0-9-]{36}$/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(grant).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(saved).includes(value) && !initial.output.includes(value));
  // Simulate interruption immediately after writing the second draft revision.
  fs.unlinkSync(path.join(dir, 'seed.json'));
  await launch(async client => assert.deepEqual((await client.call('list_drafts')).drafts, before));
  assert.equal(fs.readFileSync(grant, 'utf8'), value);
  assert.deepEqual(config(), saved);
});

test('workbench preserves interrupted setup files and refuses a changed local push target', async t => {
  const { launch, dir, config, env } = await workspace(t);
  const marker = path.join(dir, 'project', 'keep');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, 'pre-existing');
  await launch(async () => {});
  const saved = config();
  assert.equal(fs.readFileSync(marker, 'utf8'), 'pre-existing');
  assert.notEqual(saved.repo, path.dirname(marker));
  await launch(async () => {});
  execFileSync('git', ['remote', 'set-url', '--push', 'origin', dir], { cwd: saved.repo, env });
  const failed = await launch();
  assert.equal(failed.code, 1);
  assert.match(failed.output, /origin 必须只指向本机演练仓库/);
  assert.deepEqual(config(), saved);
});

test('workbench distinguishes occupied panel, mock PR and browser ports without changing saved settings', async t => {
  const { launch, config, port } = await workspace(t);
  await launch(async () => {});
  const saved = config();
  const api = Number(new URL(saved.github.api).port);
  const browser = Number(new URL(saved.checks.functional.origin).port);
  for (const [number, hint] of [[port, '切换工作台端口'], [api, '模拟 PR 服务端口 ' + api], [browser, '演练测试服务端口 ' + browser]]) {
    const blocker = await reserve(number);
    try {
      const failed = await launch();
      assert.equal(failed.code, 1);
      assert.ok(failed.output.includes(hint), failed.output);
      if (number !== port) assert.doesNotMatch(failed.output, /切换工作台端口/);
    } finally { blocker.close(); }
  }
  const collision = await launch(null, api);
  assert.equal(collision.code, 1);
  assert.match(collision.output, /工作台与模拟 PR 服务共用端口/);
  assert.deepEqual(config(), saved);
});
