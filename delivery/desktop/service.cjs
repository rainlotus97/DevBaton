// All checkouts for the current user share one listener. A service owns only
// its UUID stop file. The recorded PID is diagnostic and is never signalled.
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { fork } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { requireThat, writeAtomic } = require('../protocol.cjs');
const fixed = require('./endpoint.cjs');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const marker = dir => path.join(dir, 'service.json');
const stopFile = (dir, id) => path.join(dir, id + '.stop');

function read(dir, legacy = false) {
  try {
    const stat = fs.lstatSync(marker(dir));
    if (!stat.isFile() || stat.size > 65536 || (process.getuid && stat.uid !== process.getuid())) return;
    const row = JSON.parse(fs.readFileSync(marker(dir), 'utf8'));
    if (!row || typeof row.id !== 'string' || !uuid.test(row.id) ||
        !Number.isSafeInteger(row.pid) || row.pid <= 0 || typeof row.registry !== 'string' || !row.registry) return;
    if (!legacy && (row.app !== 'uiforge-desktop' || !Number.isInteger(row.port) || row.port < 1 || row.port > 65535)) return;
    return row;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
}

function available(port) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer(socket => socket.destroy());
    probe.once('error', error => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

// SQLite releases its lock on process exit, including abnormal termination.
// Retry asynchronously so concurrent commands in one process can make progress.
async function serial(dir, run) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'lifecycle.sqlite'));
  const deadline = Date.now() + 30000;
  try {
    for (;;) {
      try { db.exec('BEGIN IMMEDIATE'); break; }
      catch (error) {
        if (error.errcode !== 5) throw error;
        requireThat(Date.now() < deadline, '另一个工作台启动操作仍未完成，请稍后重试');
        await delay(80);
      }
    }
    return await run();
  } finally { db.close(); }
}

function createService({ dir, legacyDir, entry, port, origin, endpoint, stopTimeout = 10000 }) {
  const logPath = path.join(dir, 'service.log');
  const busy = '固定端口 ' + port + ' 已被占用，无法确认原服务已退出。请检查占用程序后重试，未终止其他进程或更换端口。';
  const prepare = () => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  async function stop(directory, previous, legacy = false) {
    if (!previous) return false;
    const file = stopFile(directory, previous.id);
    const current = () => read(directory, legacy)?.id === previous.id;
    const started = Date.now();
    // Old repository-local records predate the port field. Their original
    // monitor polls this exact directory every 350 ms.
    const samePort = !legacy && previous.port === port;
    const stale = !samePort || await available(port);
    if (!current()) return false;
    writeAtomic(file, 'stop');
    while (current()) {
      await delay(80);
      const elapsed = Date.now() - started;
      if (stale && elapsed >= 1200 && current() && (!samePort || await available(port))) {
        if (current()) fs.rmSync(marker(directory), { force: true });
        fs.rmSync(file, { force: true });
        break;
      }
      if (elapsed >= stopTimeout && current()) {
        throw new Error((await available(port)) ? '仍在等待原服务结束，请查看 ' + logPath : busy);
      }
    }
    return true;
  }

  async function start(registry) {
    const log = fs.openSync(logPath, 'a', 0o600);
    let child;
    try {
      child = fork(entry, ['serve', '--registry', registry], {
        windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', log, log, 'ipc'], execArgv: []
      });
    } finally { fs.closeSync(log); }
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error('启动超时，请查看 ' + logPath)), 15000);
      function finish(error) {
        clearTimeout(timeout);
        child.off('exit', exited);
        child.off('error', finish);
        child.off('message', ready);
        if (child.connected) child.disconnect();
        child.unref();
        if (error) reject(error);
        else resolve();
      }
      function exited() {
        finish(new Error('工作台启动失败，请检查固定端口 ' + port + ' 及 ' + logPath));
      }
      function ready(message) {
        const current = read(dir);
        if (current && message?.id === current.id && current.pid === child.pid &&
            current.port === port && current.registry === registry) finish();
        else exited();
      }
      child.once('message', ready);
      child.once('error', finish);
      child.once('exit', exited);
    });
  }

  async function manage(command, file, logStatus = console.log) {
    requireThat(command === 'up' || command === 'down', '请选择启动或停止工作台');
    prepare();
    const observed = read(dir)?.id;
    await serial(dir, async () => {
      const previous = read(dir);
      const legacy = read(legacyDir, true);
      if (command === 'down') {
        await stop(legacyDir, legacy, true);
        await stop(dir, previous);
        logStatus(previous || legacy ? '收集服务已停止，项目保持原状态' : '收集服务未运行');
        return;
      }
      const registry = path.resolve(file);
      // Concurrent starts of the same checkout can share the winning launch.
      // A later explicit up always reloads the service, even for the same file.
      const launched = previous && observed !== previous.id && previous.entry === entry &&
        previous.registry === registry && previous.port === port && !await available(port);
      if (!launched) {
        if (!legacy && previous?.port !== port) requireThat(await available(port), busy);
        await stop(legacyDir, legacy, true);
        await stop(dir, previous);
        requireThat(await available(port), busy);
        await start(registry);
      }
      logStatus('MCP ' + endpoint + '\nDevBaton 交付工作台 ' + origin + '/  停止用 npm run desktop:stop');
    });
  }

  function track(server, file) {
    const address = server.address();
    requireThat(address?.address === '127.0.0.1' && address.port === port, '仅跟踪固定的本机工作台端口');
    prepare();
    const id = randomUUID();
    writeAtomic(marker(dir), JSON.stringify({ app: 'uiforge-desktop', id, pid: process.pid,
      registry: path.resolve(file), port, entry }));
    // Browser preconnects and perpetual event streams can otherwise hold
    // server.close() open forever. Drain ordinary requests, including writes.
    const sockets=new Set(),subscriptions=new Set();
    server.on('connection',socket=>{
      sockets.add(socket);
      socket.once('close',()=>sockets.delete(socket));
    });
    server.on('request',(req,res)=>{
      if(req.method!=='GET'||!/^\/workflows\/[^/]+\/brief-events(?:\?|$)/.test(req.url))return;
      subscriptions.add(res);
      res.once('close',()=>subscriptions.delete(res));
    });
    const timer = setInterval(() => {
      if (!fs.existsSync(stopFile(dir, id))) return;
      clearInterval(timer);
      server.close();
      for(const res of subscriptions)res.end();
      for(const socket of sockets)if(!socket.bytesRead)socket.destroy();
      server.closeIdleConnections?.();
    }, 150);
    server.once('close', () => {
      clearInterval(timer);
      if (read(dir)?.id === id) fs.rmSync(marker(dir), { force: true });
      fs.rmSync(stopFile(dir, id), { force: true });
    });
    if (process.connected) process.send({ id });
  }
  return { manage, track };
}

const home = path.join(os.homedir(), '.uiforge', 'desktop');
module.exports = {
  available,
  startRunnerExclusive(run) {
    const dir = path.join(home, 'runner-start');
    fs.mkdirSync(dir, {recursive:true,mode:0o700});
    return serial(dir,run);
  },
  activeRegistry: () => read(home)?.registry,
  ...createService({ ...fixed, dir: home,
    legacyDir: path.resolve(__dirname, '../../.delivery-state/desktop'), entry: require.resolve('../desktop.cjs') }),
  createService
};
