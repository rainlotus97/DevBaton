const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
const { bridge, uri, mimeType } = require('../delivery/desktop.cjs');

const ui = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } };
const version = '2025-11-25';
const projects = ['alpha', 'beta'].map(id => ({ id, label: id.toUpperCase(), online: true, binding: 'internal' }));

async function endpoint(t) {
  const registry = {
    async list() { return projects; },
    async resolve(id) {
      assert.ok(projects.some(row => row.id === id));
      return { id, async call(method, args) {
        if (method === 'inbox_list') return { total: 1, items: [{ id: 'S-' + id, name: id }] };
        if (method === 'list_briefs') return { briefs: [] };
        if (method === 'inbox_preview') return { id: args.id, svg: '<svg id="' + id + '"/>' };
        assert.fail('Unexpected registry operation ' + method);
      } };
    }
  };
  const server = bridge(registry, 0);
  await once(server, 'listening');
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(c => c.close()));
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  const url = new URL('http://127.0.0.1:' + port + '/mcp');
  async function connect(name, capabilities = {}) {
    const transport = new StreamableHTTPClientTransport(url);
    const client = new Client({ name, version: '1.0.0' }, { capabilities });
    clients.push(client);
    await client.connect(transport, { timeout: 5000 });
    assert.ok(transport.sessionId);
    assert.equal(transport.protocolVersion, version);
    return { client, transport };
  }
  return { url, connect };
}

const packet = (method, params = {}) => ({ jsonrpc: '2.0', id: 1, method, params });
const initialize = packet('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } });
function post(url, data, sessionId, headers = {}) {
  return fetch(url, {
    method: 'POST', signal: AbortSignal.timeout(5000),
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': version } : {}), ...headers
    },
    body: JSON.stringify(data)
  });
}

test('independent SDK windows negotiate their own card, tools and project selections over HTTP', async t => {
  const { connect, url } = await endpoint(t);
  const [card, plain] = await Promise.all([connect('card', ui), connect('terminal')]);
  assert.notEqual(card.transport.sessionId, plain.transport.sessionId);
  assert.ok(card.client.getServerCapabilities().resources);
  assert.equal(plain.client.getServerCapabilities().resources, undefined);

  const [interactive, terminal, resources] = await Promise.all([
    card.client.listTools(), plain.client.listTools(), card.client.listResources()
  ]);
  const tool = (list, name) => list.tools.find(row => row.name === name);
  assert.equal(tool(interactive, 'open_workspace')._meta.ui.resourceUri, uri);
  assert.deepEqual(tool(interactive, 'open_workspace')._meta['com.google.antigravity/ui'].entrypoints, [
    { type: 'aux_pane', title: 'DevBaton', hideFloatingComposer: true },
    { type: 'global', title: 'DevBaton' }
  ]);
  assert.deepEqual(tool(interactive, 'design_preview')._meta.ui.visibility, ['app']);
  assert.equal(tool(terminal, 'open_workspace')._meta?.ui, undefined);
  assert.equal(tool(terminal, 'design_preview'), undefined);
  assert.deepEqual(resources.resources.map(r => r.uri), [uri]);
  const [resource] = (await card.client.readResource({ uri })).contents;
  assert.equal(resource.mimeType, mimeType);
  assert.equal(resource._meta.ui.prefersBorder, false);
  assert.match(resource.text, /compose_brief/);

  const invoke = (client, name, args) => client.callTool({ name, arguments: args });
  const [alpha, beta, workspace, preview] = await Promise.all([
    invoke(card.client, 'design_catalog', { projectId: 'alpha' }),
    invoke(plain.client, 'design_catalog', { projectId: 'beta' }),
    invoke(plain.client, 'open_workspace', {}),
    invoke(card.client, 'design_preview', { projectId: 'alpha', id: 'S-alpha' })
  ]);
  assert.equal(alpha.structuredContent.items[0].id, 'S-alpha');
  assert.equal(beta.structuredContent.items[0].id, 'S-beta');
  assert.deepEqual(workspace.structuredContent.projects.map(p => p.id), ['alpha', 'beta']);
  assert.doesNotMatch(JSON.stringify(workspace), /internal/);
  assert.deepEqual(preview.structuredContent, { id: 'S-alpha' });
  assert.equal(preview._meta.svg, '<svg id="alpha"/>');
  assert.doesNotMatch(JSON.stringify(preview.content), /svg/);

  // Exercise the server directly for operations the plain SDK can reject locally.
  const plainCall = async (method, params) => (await post(url, packet(method, params), plain.transport.sessionId)).json();
  assert.deepEqual((await plainCall('resources/list')).result.resources, []);
  assert.equal((await plainCall('resources/read', { uri })).error.code, -32602);
  const denied = await plainCall('tools/call', { name: 'design_preview', arguments: { projectId: 'beta', id: 'S-beta' } });
  assert.equal(denied.result.isError, true);
  assert.equal(denied.result._meta, undefined);
  const closed = card.transport.sessionId;
  await card.transport.terminateSession();
  assert.equal((await post(url, packet('ping'), closed)).status, 404);
  assert.deepEqual(await plain.client.ping(), {});
  await plain.transport.terminateSession();
});

test('JSON HTTP lifecycle returns 202 for notifications, 405 for GET, 204 for close and 404 for expired IDs', async t => {
  const { url } = await endpoint(t);
  const init = await post(url, initialize, undefined, { Origin: url.origin });
  assert.equal(init.status, 200);
  const sessionId = init.headers.get('Mcp-Session-Id');
  assert.ok(sessionId);
  assert.equal((await init.json()).result.protocolVersion, version);
  const headers = { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': version };
  const notify = await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId);
  assert.equal(notify.status, 202);
  assert.equal(await notify.text(), '');
  const read = await fetch(url, { headers: { ...headers, Accept: 'text/event-stream' } });
  assert.equal(read.status, 405);
  assert.match(read.headers.get('Allow'), /POST/);
  assert.equal((await post(url, initialize, sessionId)).status, 400);
  assert.equal((await post(url, packet('tools/list'))).status, 400);
  assert.equal((await post(url, packet('ping'), sessionId, { 'MCP-Protocol-Version': 'invalid' })).status, 400);
  assert.equal((await post(url, packet('ping'), sessionId, { 'Content-Type': 'text/plain' })).status, 415);
  const close = await fetch(url, { method: 'DELETE', headers });
  assert.equal(close.status, 204);
  assert.equal(await close.text(), '');
  assert.equal((await post(url, packet('tools/list'), sessionId)).status, 404);
  assert.equal((await fetch(url, { method: 'DELETE', headers })).status, 404);
});

test('desktop MCP accepts only local HTTP requests and isolates the collection extension from the workflow', async t => {
  const { url } = await endpoint(t);
  for (const Origin of ['https://example.invalid', 'null', 'chrome-extension://' + 'a'.repeat(32)]) {
    const response = await post(url, initialize, undefined, { Origin, 'X-UIForge-Inbox': '1' });
    assert.equal(response.status, 403);
    assert.equal(response.headers.has('Mcp-Session-Id'), false);
  }
  // Set only the HTTP Host header. The socket still targets this test's loopback listener.
  const request = http.request(url, { method: 'POST', headers: {
    Host: 'example.invalid:' + url.port, 'Content-Type': 'application/json'
  } });
  const result = once(request, 'response');
  request.end(JSON.stringify(initialize));
  const [response] = await result;
  response.resume();
  assert.equal(response.statusCode, 403);
});
