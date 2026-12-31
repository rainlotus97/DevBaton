const { pipeline } = require('node:stream/promises');
const { send } = require('../mcp.cjs');
const { HASH, requireThat } = require('../protocol.cjs');
const {workspacePath}=require('./endpoint.cjs');

const routes = new Map([
  ['/project', ['GET']],
  ['/brief-events', ['GET']],
  ['/mcp', ['POST']],
  ['/studio/api/ocr', ['POST']],
  ['/studio/api/mcp/bundles', ['GET','POST','DELETE']],
  ['/studio/api/mcp/bundles/item', ['POST','DELETE']],
  ['/studio/api/mcp/bundles/item-load', ['GET']],
  ['/studio/api/mcp/bundles/meta', ['POST','PATCH']]
]);

// Shared by the desktop MCP facade and the standalone HTTP proxy. A local
// start without publication consent, local acceptance and previews stay local.
function publicationAccess(registry,project,action,input){
  const settings=(action==='configure_git_pr'||action==='workflow_settings')&&input?.apply===true;
  const delivery=['merge_pr','github_merge','revoke_merge'].includes(action)||
    (action==='approve_and_start'&&(input?.autoMerge!==undefined||input?.autoDraftPR!==undefined))||
    (action==='accept_candidate'&&input?.action==='draft_pr');
  if(!settings&&!delivery)return 'ordinary';
  const cfg=registry.registeredConfigs?.().find(c=>c.id===project.id);
  if(registry.previewProject||project.preview||project.info?.readOnly||cfg?.readOnly||
     (registry.registeredConfigs&&!cfg)||(delivery&&project.info?.profile!=='delivery'))return 'denied';
  return 'writable';
}

async function workflow(registry, id, origin) {
  const p = await registry.resolve(id,{identityOnly:true});
  requireThat(p?.id === id && p.info?.profile !== 'inbox' && typeof p.info?.workspaceKey === 'string' && HASH.test(p.info.workspaceKey) &&
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(p.base) && new URL(p.base).origin === p.base &&
    p.base !== origin, '该项目没有可用的工作流');
  return p;
}

// Only advertise a second project if the registry independently verifies its address.
async function peerLink(registry, project, target, origin) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(target || '')) return;
  for (const row of await registry.list()) {
    if (!row.online || row.profile === 'inbox' || row.id === project.id || !/^[a-zA-Z][\w-]{0,31}$/.test(row.id)) continue;
    const peer = await workflow(registry, row.id, origin).catch(() => null);
    if (peer && peer.base + '/' === target) return origin + workspacePath(peer.id);
  }
}

async function workflowRoute(req, res, registry, origin) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (req.headers.origin && req.headers.origin !== origin) return send(res, 403, { error: '请求来源无效' });
  const parts = /^\/workflows\/([a-zA-Z][\w-]{0,31})(\/[\w./-]*)?(\?[^#]*)?$/.exec(req.url);
  if (!parts || /\/\/|\/\.{1,2}(?:\/|$)/.test(parts[2])) return send(res, 404, { error: '工作流路径无效' });
  const [, id, path = '', search = ''] = parts;
  const url = new URL((path || '/') + search, origin);
  const methods = routes.get(path);
  if (!(methods || ['GET','HEAD']).includes(req.method)) return send(res, 405, { error: '不支持该操作' });
  // Loading each local stylesheet and script must not trigger project_info (and a Git process).
  const studioAsset = path.startsWith('/studio/') && !path.startsWith('/studio/api/');
  if (!methods && /\.(css|js)$/.test(path)) {
    if (studioAsset) return require('../studio.cjs').studio(req, res, url);
    return send(res, 404, { error: '未找到工作流资源' });
  }
  const project = await workflow(registry, id, origin);
  const key = project.info.workspaceKey;
  for (const pin of [req.headers['x-uiforge-project'], url.searchParams.get('binding')]) {
    if (pin != null && pin !== key) return send(res, 409, { error: '工作流已切换，请重新打开并核对项目' });
  }

  // Serve only local, known assets. No executable content comes from the workflow HTTP service.
  if (!methods) {
    if (path === '' || path === '/') {
      res.writeHead(307,{Location:workspacePath(id,url.searchParams)});
      return res.end();
    }
    if (path === '/studio') {
      res.writeHead(308, { Location: '/workflows/' + id + path + '/' + url.search });
      return res.end();
    }
    if (studioAsset) return require('../studio.cjs').studio(req, res, url);
    return send(res, 404, { error: '未找到工作流资源' });
  }

  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'");
  const headers = { Origin: project.base, 'X-UIForge-Project': key };
  let body;
  if (req.method === 'POST' || req.method === 'PATCH') {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: '需要 JSON 请求' });
    const limit = (path === '/mcp' ? 36 : path === '/studio/api/ocr' ? 12 : 48) * 1024 * 1024;
    const chunks = [];
    let size = 0;
    if (Number(req.headers['content-length']) > limit) return send(res, 413, { error: '请求内容过大' });
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if ((size += chunk.length) > limit) {
        req.resume();
        return send(res, 413, { error: '请求内容过大' });
      }
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks);
    const rpc=JSON.parse(body.toString('utf8'));
    if(path==='/mcp'&&rpc?.method==='tools/call'){
      const access=publicationAccess(registry,project,rpc.params?.name,rpc.params?.arguments);
      if(access==='denied'||(access==='writable'&&
        (req.headers.origin!==origin||req.headers['x-uiforge-project']!==key)))
        return send(res,403,{error:'请从已连接的可写项目执行发布操作'});
    }
    headers['Content-Type'] = 'application/json';
  }
  if (res.destroyed) return;
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  try {
    url.searchParams.delete('binding');
    const upstream = await fetch(project.base + path + url.search, {
      method: req.method, headers, body, redirect: 'manual', signal: abort.signal
    });
    const stream = path === '/brief-events' && upstream.ok;
    const type = stream ? 'text/event-stream' : 'application/json';
    if (upstream.status >= 300 && upstream.status < 400 ||
        upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== type) {
      abort.abort();
      return send(res, 502, { error: '工作流返回了不支持的内容' });
    }
    if (path === '/project' && upstream.ok) {
      const data = await upstream.json();
      data.binding = key;
      // Expose display labels only. CLI settings and file paths stay local.
      const { modelPolicyFile, modelDefaults } = project.info;
      if (modelPolicyFile) {
        const store=require('../model-store.cjs');
        const policy=store.read(modelPolicyFile,modelDefaults);
        const {piLead,needsLeadChoice}=policy;
        const roles=store.effective(policy);
        data.piLeadModel=piLead?.model;
        data.needsLeadChoice=needsLeadChoice;
        const modes = modelDefaults?.modes || {};
        data.modelModes = modes;
        data.modelRoles = Object.fromEntries(Object.entries(roles).map(([role,row]) =>
          [role,{provider:row.provider,model:row.model,effort:row.effort,...(row.binding && {binding:row.binding})}]));
      }
      if(project.label)data.label=project.label;
      data.linkedPilot = await peerLink(registry, project, data.linkedPilot, origin);
      return send(res, 200, data);
    }
    res.writeHead(upstream.status, { 'Content-Type': type + '; charset=utf-8' });
    if (stream) res.flushHeaders();
    if (!upstream.body) return res.end();
    await pipeline(upstream.body, res);
  } catch {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    send(res, 502, { error: '工作流连接中断，请检查项目服务' });
  }
}

module.exports = { workflowRoute, publicationAccess };
