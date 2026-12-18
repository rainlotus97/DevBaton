const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { execFile } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { createService } = require('../delivery/desktop/service.cjs');
const run = promisify(execFile);
const service = require.resolve('../delivery/desktop/service.cjs');
const quiet = () => {};

async function listener(t, port = 0) {
  const server = http.createServer((req, res) => res.end('independent'));
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => close(server));
  return server;
}
async function close(server) {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function sandbox(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-forge-lifecycle-')));
  const dir = path.join(root, 'profile', '.uiforge', 'desktop');
  const marker = path.join(dir, 'service.json');
  fs.mkdirSync(dir, { recursive: true });
  const record = () => fs.existsSync(marker) && JSON.parse(fs.readFileSync(marker, 'utf8'));
  const probe = await listener(t);
  const port = probe.address().port;
  await close(probe);
  const origin = 'http://127.0.0.1:' + port;
  const endpoint = origin + '/mcp';
  function checkout(name) {
    const checkout = path.join(root, name);
    const file = path.join(checkout, 'registry.json');
    const entry = path.join(checkout, 'desktop.cjs');
    const legacyDir = path.join(checkout, '.delivery-state', 'desktop');
    const options = { dir, entry, legacyDir, port, origin, endpoint, stopTimeout: 3000 };
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(file, '{}');
    fs.writeFileSync(entry, `
      const http = require('node:http');
      const { track } = require(${JSON.stringify(service)}).createService(${JSON.stringify(options)});
      const registry = process.argv[4];
      const server = http.createServer((req, res) => res.end(JSON.stringify({ cwd: process.cwd(), registry })));
      server.listen(${port}, '127.0.0.1', () => track(server, registry));
      setTimeout(() => { if (server.listening) server.close(); }, 20000).unref();
    `);
    async function startFromCheckout() {
      const script = 'require(' + JSON.stringify(service) + ').createService(' + JSON.stringify(options) +
        ').manage("up","registry.json").catch(e => { console.error(e); process.exitCode = 1; });';
      return run(process.execPath, ['-e', script], { cwd: checkout, timeout: 10000 });
    }
    return { options, file, checkout, startFromCheckout, ...createService(options) };
  }
  // Even a failing assertion can only address instances in this test's temp directory.
  t.after(async () => {
    try {
      const current = record();
      if (current?.app === 'uiforge-desktop' && current.entry?.startsWith(root)) {
        fs.writeFileSync(path.join(dir, current.id + '.stop'), 'stop');
        for (let i = 0; i < 50 && fs.existsSync(marker); i++) await delay(40);
      }
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  });
  return { dir, marker, record, checkout, origin, endpoint, port };
}

test('up replaces the tracked service across checkouts and manifests on exactly the same loopback endpoint', async t => {
  const s = await sandbox(t);
  const first = s.checkout('one worktree'), other = s.checkout('another worktree');
  const { stdout } = await first.startFromCheckout();
  assert.ok(stdout.includes(s.endpoint));
  const initial = s.record();
  assert.equal(initial.registry, first.file);
  assert.equal(initial.port, s.port);
  await other.startFromCheckout();
  const next = s.record();
  assert.notEqual(next.id, initial.id);
  assert.equal(next.registry, other.file);
  assert.equal(next.port, initial.port);
  const response = await (await fetch(s.origin)).json();
  assert.equal(response.registry, other.file);
  assert.equal(fs.realpathSync(response.cwd), fs.realpathSync(other.checkout));
  await other.manage('up', other.file, quiet);
  assert.notEqual(s.record().id, next.id);
  await first.manage('down', first.file, quiet);
  assert.equal(s.record(), false);
  assert.ok(!fs.readdirSync(s.dir).some(name => name.endsWith('.stop')));
});

test('overlapping starts coordinate without duplicate launches; a stale global record may be replaced', async t => {
  const s = await sandbox(t);
  const owner = s.checkout('parallel');
  const stale = { app: 'uiforge-desktop', id: randomUUID(), port: s.port, pid: process.pid, registry: owner.file };
  fs.writeFileSync(s.marker, JSON.stringify(stale));
  const ids = [];
  await Promise.all(Array.from({ length: 4 }, () => owner.manage('up', owner.file, () => ids.push(s.record().id))));
  assert.equal(new Set(ids).size, 1);
  assert.notEqual(ids[0], stale.id);
  assert.equal((await (await fetch(s.origin)).json()).registry, owner.file);
  const results = await Promise.all([owner.startFromCheckout(), owner.startFromCheckout()]);
  assert.ok(results.every(result => result.stdout.includes(s.endpoint)));
  assert.equal((await (await fetch(s.origin)).json()).registry, owner.file);
  await owner.manage('down', owner.file, quiet);
  await owner.manage('down', owner.file, quiet);
  assert.equal(s.record(), false);
});

test('up signals an old checkout-local UUID stop file before migrating to the shared marker', async t => {
  const s = await sandbox(t);
  const owner = s.checkout('legacy');
  const old = await listener(t);
  const legacy = { id: randomUUID(), pid: process.pid, registry: owner.file };
  const file = path.join(owner.options.legacyDir, 'service.json');
  const stop = path.join(owner.options.legacyDir, legacy.id + '.stop');
  fs.writeFileSync(file, JSON.stringify(legacy));
  const timer = setInterval(() => {
    if (!fs.existsSync(stop)) return;
    clearInterval(timer);
    old.close();
    fs.unlinkSync(file);
    fs.unlinkSync(stop);
  }, 25);
  t.after(() => clearInterval(timer));
  await owner.manage('up', owner.file, quiet);
  assert.equal(old.listening, false);
  assert.equal(fs.existsSync(file), false);
  assert.notEqual(s.record().id, legacy.id);
  await owner.manage('down', owner.file, quiet);
});

test('unknown listener remains available on port collision, including malformed and stale PID records', async t => {
  const s = await sandbox(t);
  const owner = s.checkout('collision');
  const occupied = await listener(t, s.port);
  const manager = createService({ ...owner.options, stopTimeout: 300 });
  const blocked = () => assert.rejects(manager.manage('up', owner.file, quiet), new RegExp(s.port + '.*占用'));
  await blocked();
  fs.writeFileSync(s.marker, JSON.stringify({ id: '../outside', pid: process.pid, registry: owner.file }));
  await blocked();
  assert.ok(!fs.existsSync(path.join(s.dir, '../outside.stop')));
  fs.writeFileSync(s.marker, JSON.stringify({ app: 'uiforge-desktop', id: randomUUID(), pid: process.pid,
    registry: owner.file, port: s.port }));
  await blocked();
  assert.equal(occupied.listening, true);
  assert.equal(await (await fetch(s.origin)).text(), 'independent');
  assert.equal(fs.existsSync(path.join(s.dir, 'service.log')), false);
});

test('a foreground listener opts into cooperative shutdown without a child IPC channel', async t => {
  const s = await sandbox(t);
  const owner = s.checkout('foreground');
  const server = await listener(t, s.port);
  owner.track(server, owner.file);
  assert.equal(s.record().pid, process.pid);
  await owner.manage('down', owner.file, quiet);
  assert.equal(server.listening, false);
  assert.equal(s.record(), false);
});

test('shutdown drains discussion subscriptions without waiting for a browser to close',async t=>{
  const s=await sandbox(t);
  const owner=s.checkout('streaming');
  const server=http.createServer((req,res)=>{
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: ready\n\n');
  }).listen(s.port,'127.0.0.1');
  await once(server,'listening');
  owner.track(server,owner.file);
  const response=await fetch(s.origin+'/workflows/demo/brief-events?briefId=example');
  t.after(()=>server.closeAllConnections());
  const body=response.text();
  await owner.manage('down',owner.file,quiet);
  assert.equal(await body,'data: ready\n\n');
  assert.ok(!s.record());
});
