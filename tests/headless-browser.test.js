const test = require('node:test');
const assert = require('node:assert/strict');
const { launchBrowser } = require('../packages/verifier/playwright-collector');

test('page verification prefers the Playwright headless shell on every platform', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const options = await launchBrowser({ launch: async options => options }, undefined, platform);
    assert.deepEqual(options, { headless: true });
  }
});

test('missing shell on macOS never starts a desktop channel, even on failure', async () => {
  const calls = [];
  const chromium = { launch: async options => { calls.push(options); throw Error('missing shell'); } };
  await assert.rejects(launchBrowser(chromium, undefined, 'darwin'), /npx playwright-core install chromium-headless-shell/);
  assert.deepEqual(calls, [{ headless: true }]);
});

test('a configured executable is exclusive and failures preserve the underlying reason', async () => {
  const calls = [];
  const chromium = { launch: async options => { calls.push(options); throw Error('bad executable'); } };
  await assert.rejects(launchBrowser(chromium, '/custom/browser', 'win32'), /bad executable/);
  assert.deepEqual(calls, [{ executablePath: '/custom/browser', headless: true }]);
});

test('system fallbacks remain available outside macOS after the shell', async () => {
  const calls = [];
  const chromium = { launch: async options => {
    calls.push(options);
    if (options.channel !== 'chrome') throw Error('not installed');
    return 'ok';
  } };
  assert.equal(await launchBrowser(chromium, undefined, 'linux'), 'ok');
  assert.deepEqual(calls, [{ headless:true }, { headless:true, channel:'msedge' }, { headless:true, channel:'chrome' }]);
});

test('a candidate reuses its own browser until disconnect, executable change or cleanup', async () => {
  const { createBrowserSession } = require('../packages/verifier/browser');
  const launches = [];
  const chromium = { launch: async options => {
    let connected = true;
    launches.push(options);
    return { isConnected: () => connected, close: async () => { connected = false; } };
  } };
  const run = createBrowserSession(chromium);
  const other = createBrowserSession(chromium);
  const first = await run.get();
  assert.equal(await run.get(), first);
  const separate = await other.get();
  assert.notEqual(first, separate);
  await first.close();
  const recovered = await run.get();
  assert.notEqual(recovered, first);
  const custom = await run.get('/explicit');
  assert.equal(recovered.isConnected(), false);
  assert.equal(await run.get('/explicit'), custom);
  assert.equal(launches.length, 4);
  assert.equal(launches.at(-1).executablePath, '/explicit');
  await run.close();
  assert.equal(custom.isConnected(), false);
  assert.equal(separate.isConnected(), true);
  await other.close();
  assert.equal(separate.isConnected(), false);
});

test('preflight checks an explicit path without substituting an installed system browser', () => {
  const { browserAvailable } = require('../packages/verifier/browser');
  assert.equal(browserAvailable(process.execPath), true);
  assert.equal(browserAvailable(__dirname), false);
  assert.equal(browserAvailable('/missing/browser'), false);
});

test('macOS preflight rejects an empty Playwright cache even with desktop Chrome installed', () => {
  const { execFileSync } = require('node:child_process');
  const script = "const {browserAvailable} = require('./packages/verifier/browser'); console.log(browserAvailable(undefined, 'darwin'))";
  const value = execFileSync(process.execPath, ['-e', script], {
    cwd: require('node:path').resolve(__dirname, '..'),
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: __filename + '.empty' }, encoding: 'utf8'
  });
  assert.equal(value.trim(), 'false');
});
