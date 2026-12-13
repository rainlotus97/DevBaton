const { workbenchApi, workbenchAsset } = require('../scripts/serve.js');
async function studio(req, res, url) {
  if (url.pathname === '/studio') {
    res.writeHead(308, { Location: '/studio/' + url.search });
    res.end();
    return true;
  }
  if (!url.pathname.startsWith('/studio/')) return false;
  const resource = url.pathname.slice('/studio/'.length) || 'index.html';
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'");
  if (resource.startsWith('api/')) {
    if (req.method === 'POST' || req.method === 'PATCH') {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        res.writeHead(415);
        res.end('Expected JSON');
        return true;
      }
    }
    const api = new URL(url.href);
    api.pathname = '/' + resource;
    if (await workbenchApi(req, res, api)) return true;
  } else if (await workbenchAsset(req, res, resource)) return true;
  res.writeHead(404);
  res.end('Not Found');
  return true;
}

module.exports = { studio };
