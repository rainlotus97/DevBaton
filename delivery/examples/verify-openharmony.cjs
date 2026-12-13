// Prove offline build and device gating through the same workbench the user sees.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { launchBrowser } = require('../../packages/verifier/playwright-collector');
const { Client } = require('../mcp.cjs');
const { artifacts, hash } = require('../protocol.cjs');
const { pilot, cli } = require('./openharmony.cjs');

async function verify() {
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-arkui-'));
  const out = path.resolve('reports/openharmony');
  fs.mkdirSync(out, { recursive: true });
  const logs = artifacts(path.join(root, 'state/artifacts'));
  let browser, page;
  const errors = [];
  try {
    const address = await pilot(root, port);
    const client = new Client(address.mcp, address.instance);
    const project = await client.call('project_info');
    assert.equal(project.isOpenHarmonyPilot, true);
    assert.deepEqual(project.nativeCaseChecks, ['functional']);
    assert.equal(project.allowAutoDraftPR, false);
    browser = await launchBrowser(chromium);
    page = await browser.newPage({ viewport: { width: 1400, height: 960 } });
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(20000);
    await page.goto(address.url);
    await page.locator('#ohos-test').waitFor();
    await page.screenshot({ path: path.join(out, 'plan.png') });
    await page.locator('#case-library summary').click();
    await page.locator('#read-cases').click();
    await page.locator('#library-source').selectOption('save-mode');
    assert.match(await page.locator('#case-steps').innerText(), /Mode: all/);
    await page.locator('#ohos-test').click();
    await page.locator('#test-start').click();
    await page.waitForURL(/run=/);
    const runId = new URL(page.url()).searchParams.get('run');
    console.log('Testing', project.baseSha, runId);
    const url = page.url();
    await browser.close();
    page = browser = undefined;
    let run;
    for (let i = 0; i < 360; i++) {
      run = await client.call('run_brief', { runId });
      if (run.paused || run.phase === 'complete') break;
      await delay(1000);
    }
    run = await client.call('run_status', { runId });
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ candidateSha: run.candidateSha, hold: run.hold?.code,
      checks: run.evidence, pageTested: false }, null, 2));
    const build = run.evidence.find(row => row.check === 'build');
    if (build?.log) fs.writeFileSync(path.join(out, 'build.log'), logs.get(build.log));
    assert.ok(run.testOnly && run.paused && run.hold?.code === 'DEVICE_UNAVAILABLE', JSON.stringify(run.hold));
    assert.equal(run.attempts, 1);
    assert.equal(run.evidence.find(row => row.check === 'standards').status, 'PASS');
    assert.equal(build.status, 'PASS');
    assert.equal(run.evidence.find(row => row.check === 'functional').status, 'UNAVAILABLE');
    const hap = logs.get(build.hap);
    const metrics = JSON.parse(logs.get(build.report));
    assert.equal(build.metrics.size, hap.length);
    assert.equal(metrics.sha256, hash(hap));
    fs.writeFileSync(path.join(out, 'entry-default-unsigned.hap'), hap);
    fs.writeFileSync(path.join(out, 'build.json'), JSON.stringify(metrics, null, 2));
    browser = await launchBrowser(chromium);
    page = await browser.newPage({ viewport: { width: 1400, height: 960 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.locator('#detail .badge.UNAVAILABLE').first().waitFor();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载未签名 HAP' }).click();
    assert.equal(hash(fs.readFileSync(await (await download).path())), metrics.sha256);
    await page.screenshot({ path: path.join(out, 'result.png'), fullPage: true });
    await page.setViewportSize({ width: 360, height: 820 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log('Offline proof only. Device UI remains UNAVAILABLE.', metrics);
  } catch (error) {
    if (page) await page.screenshot({ path: path.join(out, 'failure.png'), fullPage: true }).catch(() => {});
    console.error(errors);
    throw error;
  } finally {
    await browser?.close();
    const file = path.join(root, 'project.json');
    if (fs.existsSync(file)) cli(file, 'down');
    fs.rmSync(root, { recursive: true, force: true });
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
