const fs = require('node:fs');
const path = require('node:path');
const { send } = require('./mcp.cjs');

const assets = {
  '/run-evidence.js':['run-evidence.js','text/javascript'],
  '/release.js':['release.js','text/javascript'],
  '/acceptance.css': ['acceptance.css', 'text/css'],
  '/documents.js': ['documents.js', 'text/javascript'],
  '/pool.css': ['pool.css', 'text/css'],
  '/pool.js': ['pool.js', 'text/javascript'],
  '/pool-graph.js': ['pool-graph.js', 'text/javascript'],
  '/': ['panel.html', 'text/html'],
  '/desk.css': ['desk.css', 'text/css'],
  '/desk.js': ['desk.js', 'text/javascript'],
  '/discussion.js':['discussion.js','text/javascript'],
  '/brief.js': ['brief.js','text/javascript'],
  '/brief.css': ['brief.css','text/css'],
  '/editor.css': ['editor.css', 'text/css'],
  '/panel.css': ['panel.css', 'text/css'],
  '/run.css': ['run.css', 'text/css'],
  '/workspace.css': ['workspace.css', 'text/css'],
  '/workspace.js': ['workspace.js', 'text/javascript'],
  '/case-library.js': ['case-library.js', 'text/javascript'],
  '/editor.js': ['editor.js', 'text/javascript'],
  '/panel.js': ['panel.js', 'text/javascript']
};

// Offer a shortcut only for our two local examples. Never expose arbitrary
// workspace paths or trust a URL stored in a marker.
function linkedPilot(config) {
  const home = path.resolve(__dirname, '../.delivery-state');
  const arkui = config.openHarmonyPilot === true;
  const own = arkui ? 'openharmony' : 'workbench';
  const peer = arkui ? 'workbench' : 'openharmony';
  if (config.state !== path.join(home, own, 'state')) return;
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(home, peer, 'state/manager.json'), 'utf8'));
    if (marker.project !== (arkui ? 'alert-settings-demo' : 'openharmony-settings') ||
        !Number.isInteger(marker.port) || marker.port < 1 || marker.port > 65535 ||
        !Number.isSafeInteger(marker.pid) || marker.pid <= 0) return;
    process.kill(marker.pid, 0);
    return 'http://127.0.0.1:' + marker.port + '/';
  } catch { return; }
}

function panel(config, listenBrief, filename) {
  return async (req, res, url) => {
    if (url.pathname === '/studio' || url.pathname.startsWith('/studio/')) {
      if (await require('./studio.cjs').studio(req, res, url)) return true;
    }
    if (req.method !== 'GET') return false;
    if (url.pathname === '/brief-events' && listenBrief) {
      listenBrief(url.searchParams.get('briefId'),res);
      return true;
    }
    if (url.pathname === '/project') {
      send(res, 200, { name: config.project, platform: config.platform, profile: config.profile || (config.github ? 'delivery' : 'local'),
        linkedPilot: linkedPilot(config),
        simulatedPR: /^http:\/\/127\.0\.0\.1:\d+$/.test(config.github?.api) && !!config.github?.testRemote,
        demo: config.agents?.[config.defaultAgent]?.args?.[0] === path.join(__dirname, 'examples/demo/agent.cjs'),
        agents: Object.keys(config.agents || {}), target: config.target, checks: config.requiredChecks || [] });
      return true;
    }
    if(filename && Object.hasOwn(assets,url.pathname)){
      const entry=require('./desktop/endpoint.cjs');
      const target=new URL(entry.dashboard(filename,url));
      if(target.origin===entry.origin && target.searchParams.has('projectId')){
        if(url.pathname!=='/'){send(res,404,{error:'请使用统一工作台'});return true;}
        res.writeHead(307,{Location:entry.origin+entry.workspacePath(target.searchParams.get('projectId'),url.searchParams),'Cache-Control':'no-store'});
        res.end();return true;
      }
    }
    return panelAsset(res, url.pathname);
  };
}

function panelAsset(res, pathname) {
  if (!Object.hasOwn(assets, pathname)) return false;
  const [file, type] = assets[pathname];
  const content = fs.readFileSync(path.join(__dirname, 'panel', file));
  res.writeHead(200, {
    'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'self'; frame-src 'self' http://127.0.0.1:*"
  });
  res.end(content);
  return true;
}

module.exports = { panel };
