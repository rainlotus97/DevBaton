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
      if (alias) return origin + '/workflows/' + alias + '/';
    } catch { /* An unavailable registry must not interrupt a running job. */ }
  }
  return new URL('/', fallback).href;
}
module.exports = { port, origin, endpoint, dashboard };
