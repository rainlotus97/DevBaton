const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { recognizeGlyphCrops } = require('../packages/ir2-core/local-ocr');
const mcpStore = require('../packages/mcp-server/store');
const { processJsonRpcRequest } = require('../packages/mcp-server/index');

const ROOT = fs.realpathSync(path.resolve(__dirname, '..'));
const PORT = parseInt(process.env.PORT || '4173', 10);
const LIVE_RELOAD_ROUTE = '/__dev/events';
const WATCHED_EXTENSIONS = new Set(['.html', '.js', '.css', '.svg', '.json', '.png', '.jpg', '.jpeg', '.webp', '.ets']);
const IGNORED_WATCH_DIRECTORIES = new Set(['.git', 'node_modules', 'reports']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
};

function readJsonBody(req, limitBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      if (total > limitBytes) return;
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Request body too large'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (total > limitBytes) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function shouldReloadForPath(filename) {
  if (!filename) return false;

  const relativePath = String(filename).replace(/\\/g, '/');
  const segments = relativePath.split('/');
  if (segments.some((segment) => IGNORED_WATCH_DIRECTORIES.has(segment))) return false;

  // Node's --watch restarts the dev server for these server-side modules.
  if (relativePath === 'scripts/serve.js' || relativePath === 'packages/ir2-core/local-ocr.js') return false;

  return WATCHED_EXTENSIONS.has(path.extname(relativePath).toLowerCase());
}

function injectLiveReloadScript(html) {
  const script = `
<script>
(() => {
  const source = new EventSource('${LIVE_RELOAD_ROUTE}');
  let connectedOnce = false;

  source.addEventListener('open', () => {
    if (connectedOnce) window.location.reload();
    connectedOnce = true;
  });
  source.addEventListener('reload', () => window.location.reload());
})();
</script>
`;

  if (/<\/body\s*>/i.test(html)) return html.replace(/<\/body\s*>/i, `${script}</body>`);
  return `${html}${script}`;
}

const assets = new Set([
  'index.html', 'styles.css', 'js/app.js',
  ...['utils', 'style-parser', 'l1-extractor', 'layout-normalizer', 'layout-infer', 'vlm-bridge', 'validator']
    .map(name => 'packages/ir2-core/' + name + '.js'),
  ...['html-emitter', 'arkui-emitter', 'swiftui-emitter', 'compose-emitter', 'handoff-emitter', 'zip-builder']
    .map(name => 'packages/emitters/' + name + '.js'),
  'packages/verifier/diff-engine.js'
]);

async function workbenchAsset(req, res, resource, live = false) {
  if (!assets.has(resource) || !['GET', 'HEAD'].includes(req.method)) return false;
  const filename = path.join(ROOT, resource);
  if (await fs.promises.realpath(filename).catch(() => null) !== filename) return false;
  const data = await fs.promises.readFile(filename).catch(() => null);
  if (!data) return false;
  const ext = path.extname(filename);
  const body = live && ext === '.html' ? injectLiveReloadScript(data.toString('utf8')) : data;
  res.writeHead(200, { 'Content-Type': MIME[ext], 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

// Shared by npm run dev and the delivery workbench at /studio/.
// This handler never serves files or delegates arbitrary MCP calls.
async function workbenchApi(req, res, parsedUrl) {
  const route = parsedUrl.pathname;
  const reply = (data, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
    return true;
  };
  const checkId = value => {
    if (value == null) return;
    if (typeof value !== 'string' || !value.trim() || /^[.]+$/.test(value.trim()) ||
        /[\\/:<>\"|?*\x00-\x1f]/.test(value)) throw new Error('Invalid archive ID');
  };
  const read = async (limit) => {
    const body = await readJsonBody(req, limit);
    checkId(body.id);
    checkId(body.bundleId);
    checkId(body.item?.id);
    if (Array.isArray(body.items)) for (const item of body.items) checkId(item?.id);
    return body;
  };
  const limit = 48 * 1024 * 1024;
  try {
    if (route === '/api/ocr' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return reply(await recognizeGlyphCrops(body.items || [], { langTag: body.langTag }));
    }
    const query = parsedUrl.searchParams;
    if (route === '/api/mcp/bundles') {
      if (req.method === 'GET') return reply({ bundles: mcpStore.listBundles({ status: query.get('status') || 'all' }) });
      if (req.method === 'POST') return reply({ ok: true, bundle: mcpStore.saveBundle(await read(limit)) });
      if (req.method === 'DELETE') return reply({ ok: !!query.get('id') && mcpStore.deleteBundle(query.get('id')) });
    }
    const bundleId = query.get('bundleId'), itemId = query.get('itemId');
    if (route === '/api/mcp/bundles/item') {
      if (req.method === 'POST') {
        const body = await read(limit);
        if (!body.item || typeof body.item !== 'object') throw new Error('Missing item');
        if (body.bundleId && !mcpStore.listBundles().some(bundle => bundle.id === body.bundleId)) {
          return reply({ ok: false, error: '需求不存在，请刷新归档后重新选择。' }, 404);
        }
        return reply({ ok: true, bundle: mcpStore.saveItemToBundle(body.bundleId, body.item, body.newBundleMeta || {}) });
      }
      if (req.method === 'DELETE') {
        const bundle = bundleId && itemId ? mcpStore.removeItemFromBundle(bundleId, itemId) : null;
        return reply({ ok: Boolean(bundle), bundle });
      }
    }
    if (route === '/api/mcp/bundles/meta' && ['POST', 'PATCH'].includes(req.method)) {
      const body = await read();
      const bundle = mcpStore.updateBundleMeta(body.bundleId, body);
      return reply({ ok: Boolean(bundle), bundle });
    }
    if (route === '/api/mcp/bundles/item-load' && req.method === 'GET') {
      const data = bundleId && itemId && mcpStore.readItemPayload(bundleId, itemId);
      return data ? reply({ ok: true, ...data }) : reply({ ok: false, error: 'Item not found' }, 404);
    }
    return false;
  } catch (error) {
    return reply({ ok: false, error: error.message, ...(route === '/api/ocr' ? { texts: {} } : {}) }, 400);
  }
}

function startServer(port = PORT) {
  const liveReloadClients = new Set();
  const sseSessions = new Map();
  let watcher = null;
  let reloadTimer = null;

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const reqPath = parsedUrl.pathname;

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Mcp-Session-Id, Accept');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (reqPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        status: 'ok',
        service: 'ui-forge',
        sseUrl: `http://127.0.0.1:${port}/sse`,
        mcpUrl: `http://127.0.0.1:${port}/mcp`,
        activeSseSessions: sseSessions.size
      }));
      return;
    }

    if (reqPath === '/sse' && req.method === 'GET') {
      const sessionId = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(12).toString('hex');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(`event: endpoint\ndata: /message?sessionId=${sessionId}\n\n`);
      const heartbeat = setInterval(() => {
        if (!res.destroyed) res.write(': ping\n\n');
      }, 15000);
      sseSessions.set(sessionId, { res, heartbeat });
      req.on('close', () => {
        clearInterval(heartbeat);
        sseSessions.delete(sessionId);
      });
      return;
    }

    if (reqPath === '/message' && req.method === 'POST') {
      const sessionId = parsedUrl.searchParams.get('sessionId');
      const session = sessionId ? sseSessions.get(sessionId) : Array.from(sseSessions.values())[0];
      if (!session || session.res.destroyed) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'No active SSE session found' }));
        return;
      }
      try {
        const rpcReq = await readJsonBody(req);
        const rpcResp = processJsonRpcRequest(rpcReq);
        if (rpcResp) {
          session.res.write(`event: message\ndata: ${JSON.stringify(rpcResp)}\n\n`);
        }
        res.writeHead(202, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Accepted');
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (reqPath === '/mcp') {
      if (req.method === 'DELETE') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'GET') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Method Not Allowed: use POST /mcp for Streamable HTTP or GET /sse for legacy SSE' }));
        return;
      }
      if (req.method === 'POST') {
        try {
          const rpcReq = await readJsonBody(req);
          const sessionId = req.headers['mcp-session-id'] || (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(12).toString('hex'));
          if (Array.isArray(rpcReq)) {
            const results = rpcReq.map(processJsonRpcRequest).filter(Boolean);
            if (results.length === 0) {
              res.writeHead(202, { 'Mcp-Session-Id': String(sessionId) });
              res.end();
              return;
            }
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Mcp-Session-Id': String(sessionId)
            });
            res.end(JSON.stringify(results));
            return;
          }
          const rpcResp = processJsonRpcRequest(rpcReq);
          if (!rpcResp) {
            res.writeHead(202, { 'Mcp-Session-Id': String(sessionId) });
            res.end();
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Mcp-Session-Id': String(sessionId)
          });
          res.end(JSON.stringify(rpcResp));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } }));
        }
        return;
      }
    }

    if (reqPath === LIVE_RELOAD_ROUTE && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write('retry: 500\n: connected\n\n');
      liveReloadClients.add(res);
      res.on('close', () => liveReloadClients.delete(res));
      return;
    }

    if (await workbenchApi(req, res, parsedUrl)) return;

    const resource = reqPath === '/' ? 'index.html' : reqPath.slice(1);
    if (await workbenchAsset(req, res, resource, true)) return;
    res.writeHead(404);
    res.end('Not Found');
  });

  server.on('close', () => {
    if (reloadTimer) clearTimeout(reloadTimer);
    if (watcher) watcher.close();
    for (const client of liveReloadClients) client.end();
    liveReloadClients.clear();
    for (const sess of sseSessions.values()) {
      clearInterval(sess.heartbeat);
      try { sess.res.end(); } catch (_) { }
    }
    sseSessions.clear();
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      try {
        watcher = fs.watch(ROOT, { recursive: true }, (_eventType, filename) => {
          if (!shouldReloadForPath(filename)) return;

          if (reloadTimer) clearTimeout(reloadTimer);
          reloadTimer = setTimeout(() => {
            for (const client of liveReloadClients) {
              if (!client.destroyed) client.write('event: reload\ndata: source changed\n\n');
            }
          }, 120);
        });
        watcher.on('error', (err) => {
          console.warn(`Live reload file watcher stopped: ${err.message}`);
        });
      } catch (err) {
        console.warn(`Live reload unavailable: ${err.message}`);
      }

      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer(PORT).then(() => {
    console.log(`IR2 Workbench running at http://127.0.0.1:${PORT} (live reload enabled)`);
  });
}

module.exports = { startServer, workbenchApi, workbenchAsset };
