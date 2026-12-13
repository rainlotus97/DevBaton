const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { studio } = require('../delivery/studio.cjs');
const { startServer } = require('../scripts/serve.js');
const { serve } = require('../delivery/mcp.cjs');
const { exportComponent } = require('../packages/mcp-server/component-snapshot');
const { launchBrowser } = require('../packages/verifier/playwright-collector');
const { chromium } = require('playwright-core');

async function temporaryStudio(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-studio-'));
  const prev = process.env.UI_FORGE_STORE_DIR;
  process.env.UI_FORGE_STORE_DIR = dir;
  const server = serve('test-studio', {}, { port: 0, panel: async (req, res, url) => {
    if (url.pathname !== '/') return studio(req, res, url);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<script>window.received=[];addEventListener("message", e=>received.push(e.data))</script><iframe src="/studio/" width="100%" height="720"></iframe>');
    return true;
  } });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (prev === undefined) delete process.env.UI_FORGE_STORE_DIR;
    else process.env.UI_FORGE_STORE_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test('studio serves only workbench dependencies and archive APIs under the delivery origin', async t => {
  const origin = await temporaryStudio(t);
  const read = (route, opts) => fetch(origin + '/studio/' + route, opts);
  const response = await read('');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  const html = await response.text();
  assert.ok(!html.includes('/__dev/events'));
  const resources = Array.from(html.matchAll(/(?:src|href)="\.\/([^"]+)"/g), match => match[1]);
  assert.ok(resources.length > 10);
  for (const name of resources) assert.equal((await read(name, { method: 'HEAD' })).status, 200, name);
  for (const name of ['.git/config', 'reports/data.json', 'delivery/runner.cjs', 'packages/mcp-server/store.js',
    'packages/ir2-core/local-ocr.js', 'js/fixtures-bundle.js', 'mcp', 'sse', 'api/mcp/unknown']) {
    assert.equal((await read(name)).status, 404, name);
  }
  assert.equal((await read('api/mcp/bundles/item', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await read('api/mcp/bundles', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: '../invalid' }) })).status, 400);
  assert.deepEqual(await (await read('api/mcp/bundles')).json(), { bundles: [] });
});

test('standalone dev server retains live reload and shares the studio asset boundary', async t => {
  const dev = await startServer(0);
  t.after(async () => {
    dev.closeAllConnections();
    await new Promise(resolve => dev.close(resolve));
  });
  const origin = 'http://127.0.0.1:' + dev.address().port;
  const html = await (await fetch(origin)).text();
  assert.match(html, /__dev\/events/);
  assert.match(html, /npm start/);
  assert.equal((await fetch(origin + '/js/app.js')).status, 200);
  assert.equal((await fetch(origin + '/package.json')).status, 404);
});

test('paste, parse, preserve edits, archive and deliver a snapshot from the embedded studio', { timeout: 120000 }, async t => {
  const origin = await temporaryStudio(t);
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1380, height: 840 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  const frame = page.frameLocator('iframe');
  const navigate = name => page.evaluate(page => {
    document.querySelector('iframe').contentWindow.postMessage({ type: 'uiforge:navigate', page }, location.origin);
  }, name);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120" width="240" height="120"><rect width="240" height="120" fill="#04865f"/><text x="12" y="56" font-size="20">Start</text></svg>';
  await frame.locator('#svgInput').fill(svg);
  await navigate('requirements');
  await frame.locator('#pageRequirements').waitFor();
  await navigate('workbench');
  assert.equal(await frame.locator('#svgInput').inputValue(), svg);
  await frame.locator('#btnParse').click();
  await frame.locator('#inpItemName').fill('Launch <label>');
  await frame.locator('#inpNewReqTitle').fill('Test archive');
  await frame.locator('#btnSaveAndDeliver').click();
  await page.waitForFunction(() => received.some(event => event.type === 'uiforge:deliver'));
  const first = await page.evaluate(() => received.find(event => event.type === 'uiforge:deliver'));
  const snapshot = exportComponent(first);
  assert.equal(snapshot.manifest.name, 'Launch <label>');
  assert.equal(snapshot.manifest.checks.find(check => check.check === 'component-schema').status, 'PASS');
  await navigate('requirements');
  await frame.locator('[data-deliver-item]').click();
  await page.waitForFunction(() => received.filter(event => event.type === 'uiforge:deliver').length === 2);
  assert.deepEqual(await page.evaluate(() => received.at(-1)), first);
  assert.match(await frame.locator('#reqTreeList').innerText(), /Launch <label>/);
  await frame.locator('#detReqNotes').fill('unfinished');
  await navigate('workbench');
  await frame.locator('#pageWorkbench').waitFor();
  await navigate('requirements');
  await frame.locator('#pageRequirements').waitFor();
  assert.equal(await frame.locator('#detReqNotes').inputValue(), 'unfinished');
  await frame.locator('[data-load-item]').click();
  await frame.locator('#pageWorkbench').waitFor();
  assert.equal(await frame.locator('#svgInput').inputValue(), svg);
  assert.deepEqual(errors, []);
});
