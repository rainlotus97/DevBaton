'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { randomInt, timingSafeEqual, createHash } = require('node:crypto');
const { requireThat } = require('../protocol.cjs');
const { inspectRepoForHandoff, createHandoffPackage, applyHandoffPackage } = require('./handoff.cjs');

function isLanOrLoopbackIp(rawIp) {
  if (!rawIp) return false;
  let ip = rawIp;
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1' || ip === '127.0.0.1') return true;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function listLanUrls(port) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal && isLanOrLoopbackIp(info.address)) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  if (!urls.length) urls.push(`http://127.0.0.1:${port}`);
  return urls;
}

function generatePairingCode() {
  return String(randomInt(100000, 1000000));
}

function safeEqualCode(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

async function startLanHandoffServer({
  repoDir,
  mode = 'in_progress',
  taskState = null,
  sourceDevice = os.hostname(),
  allowSensitive = false,
  note = '',
  ttlMs = 10 * 60 * 1000,
  port = 0,
  handoffStore = null,
  onAck
}) {
  // Pre-validate repository and sensitive files before opening the LAN socket
  const previewInfo = await inspectRepoForHandoff(repoDir);
  if (!allowSensitive && previewInfo.dirtyFiles.length) {
    const { scanSensitiveFiles } = require('./handoff.cjs');
    const sensitive = scanSensitiveFiles(previewInfo.dirtyFiles);
    requireThat(!sensitive.length, `检测到疑似敏感未忽略文件（${sensitive.join(', ')}），请移除后再交接或确认 allowSensitive=true`);
  }

  const code = generatePairingCode();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-lan-srv-'));
  let failedAttempts = 0;
  let closed = false;
  let lastPkg = null;

  const sendJson = (res, status, data) => {
    const body = JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
  };

  let timer;
  const server = http.createServer(async (req, res) => {
    if (closed) return sendJson(res, 410, { error: '交接通道已关闭' });
    if (!isLanOrLoopbackIp(req.socket.remoteAddress)) {
      return sendJson(res, 403, { error: '仅允许局域网设备访问' });
    }
    const provided = req.headers['x-handoff-code'];
    if (!safeEqualCode(String(provided || ''), code)) {
      failedAttempts += 1;
      if (failedAttempts >= 5) {
        close().catch(() => {});
        return sendJson(res, 403, { error: '配对码错误次数过多，通道已自动关闭' });
      }
      return sendJson(res, 401, { error: '配对码无效' });
    }

    try {
      const urlPath = (req.url || '/').split('?')[0];
      if (req.method === 'GET' && urlPath === '/handoff/meta') {
        return sendJson(res, 200, {
          originIdentity: previewInfo.originIdentity,
          branch: previewInfo.branch,
          headSha: previewInfo.headSha,
          hasWorkingChanges: !previewInfo.clean,
          mode,
          sourceDevice
        });
      }
      if (req.method === 'POST' && urlPath === '/handoff/pull') {
        const body = await readJsonBody(req);
        const outFile = path.join(tmpDir, 'pkg.handoff.zip');
        lastPkg = await createHandoffPackage({
          repoDir,
          outFile,
          mode,
          knownBaseSha: typeof body.baseSha === 'string' ? body.baseSha : undefined,
          taskState,
          sourceDevice,
          allowSensitive,
          note
        });
        if (handoffStore && !handoffStore.list().exports.some(e => e.handoffId === lastPkg.handoffId)) {
          handoffStore.recordExport({
            handoffId: lastPkg.handoffId,
            owner: previewInfo.originIdentity,
            taskId: taskState?.taskId || null,
            originIdentity: previewInfo.originIdentity,
            branch: previewInfo.branch,
            headSha: previewInfo.headSha,
            mode
          });
        }
        const stat = fs.statSync(lastPkg.packageFile);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': stat.size,
          'X-Handoff-Id': lastPkg.handoffId,
          'X-Handoff-Sha256': lastPkg.packageSha256
        });
        fs.createReadStream(lastPkg.packageFile).pipe(res);
        return;
      }
      if (req.method === 'POST' && urlPath === '/handoff/ack') {
        const body = await readJsonBody(req);
        const ackId = body.handoffId || lastPkg?.handoffId;
        if (handoffStore && ackId) handoffStore.markHandedOff(ackId, body.targetDevice || 'peer');
        if (typeof onAck === 'function') await onAck({ handoffId: ackId, targetDevice: body.targetDevice });
        sendJson(res, 200, { acknowledged: true, handoffId: ackId });
        setImmediate(() => close().catch(() => {}));
        return;
      }
      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  });

  async function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    await new Promise(resolve => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => resolve());
  });

  timer = setTimeout(() => close().catch(() => {}), ttlMs);
  if (typeof timer.unref === 'function') timer.unref();

  const addr = server.address();
  const urls = listLanUrls(addr.port);

  return {
    port: addr.port,
    code,
    urls,
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    originIdentity: previewInfo.originIdentity,
    branch: previewInfo.branch,
    close
  };
}

async function pullFromLanPeer({
  url,
  code,
  repoDir,
  backupAndOverwrite = false,
  targetDevice = os.hostname(),
  handoffStore = null
}) {
  requireThat(typeof url === 'string' && /^https?:\/\//i.test(url.trim()), '请提供有效的局域网交接地址');
  requireThat(typeof code === 'string' && /^\d{6}$/.test(code.trim()), '请提供 6 位配对码');
  const baseUrl = url.trim().replace(/\/+$/, '');
  const headers = { 'X-Handoff-Code': code.trim() };

  const info = await inspectRepoForHandoff(repoDir);
  if (!info.clean && !backupAndOverwrite) {
    throw new Error(`接收方工作区不干净（${info.dirtyFiles.slice(0, 5).join(', ')}），请先提交/清理，或传入 backupAndOverwrite=true 先备份再覆盖`);
  }

  const metaRes = await fetch(`${baseUrl}/handoff/meta`, { headers });
  const meta = await metaRes.json();
  if (!metaRes.ok) throw new Error(meta.error || `连接发送端失败 (${metaRes.status})`);

  requireThat(
    meta.originIdentity === info.originIdentity,
    `origin 远程仓库不一致，无法同步（本机: ${info.originIdentity}，对端: ${meta.originIdentity}）`
  );
  requireThat(
    meta.branch === info.branch,
    `当前分支不一致，无法同步（本机: ${info.branch}，对端: ${meta.branch}）`
  );

  const pullRes = await fetch(`${baseUrl}/handoff/pull`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseSha: info.headSha })
  });
  if (!pullRes.ok) {
    const err = await pullRes.json().catch(() => ({}));
    throw new Error(err.error || `拉取交接包失败 (${pullRes.status})`);
  }

  const expectedHash = pullRes.headers.get('x-handoff-sha256');
  const buf = Buffer.from(await pullRes.arrayBuffer());
  if (expectedHash) {
    const actualHash = createHash('sha256').update(buf).digest('hex');
    requireThat(actualHash === expectedHash, '局域网传输校验失败（SHA-256 不匹配）');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-lan-cli-'));
  try {
    const pkgPath = path.join(tmpDir, 'incoming.handoff.zip');
    fs.writeFileSync(pkgPath, buf);
    const result = await applyHandoffPackage({
      repoDir,
      packageFile: pkgPath,
      backupAndOverwrite,
      handoffStore
    });

    await fetch(`${baseUrl}/handoff/ack`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ handoffId: result.handoffId, targetDevice })
    }).catch(() => {});

    return result;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = {
  isLanOrLoopbackIp,
  listLanUrls,
  startLanHandoffServer,
  pullFromLanPeer
};
