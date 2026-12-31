// One loopback listener for HTTP MCP, the card and the collector. No port scanning.
const port = 47653;
const origin = 'http://127.0.0.1:' + port;
const endpoint = origin + '/mcp';
// Never infer a dashboard from a port number or display name. A standalone
// runner can be used without installing the desktop service.
function dashboard(file, fallback, registryFile = require('./service.cjs').activeRegistry()) {
  if (registryFile) {
    try {
      const alias = require('./projects.cjs').projects(registryFile).aliasFor(file);
      if (alias) return origin + workspacePath(alias);
    } catch { /* An unavailable registry must not interrupt a running job. */ }
  }
  return new URL('/', fallback).href;
}
function workspacePath(id, params=new URLSearchParams()){
  const dest=new URLSearchParams();
  const view=params.get('view');
  const modes={tests:'tests',test:'tests',testui:'testui',assets:'assets',workbench:'assets'};
  dest.set('view', Object.hasOwn(modes,view)?modes[view]:'factory');
  dest.set('projectId',id);
  if(['history','archive'].includes(view))dest.set('history','1');
  for(const name of ['run','draft','brief']){
    const value=params.get(name)||params.get(name+'Id');
    if(value && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value)){
      dest.set('view','factory');dest.set(name,value);
      const accept=params.get('accept');
      if(name==='run'&&accept&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(accept))dest.set('accept',accept);
      break;
    }
  }
  for(const key of ['bundleId','itemId'])if(params.has(key)){
    dest.set('view','assets');dest.set(key,params.get(key));
  }
  return '/?'+dest;
}
module.exports = { workspacePath, port, origin, endpoint, dashboard };
