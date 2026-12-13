// Full browser, desktop bridge, restart and handoff smoke test. Only disposable local state.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { Client } = require('../mcp.cjs');
const { git } = require('../git.cjs');
const { pilot } = require('./local-pilot.cjs');
const { launchBrowser } = require('../../packages/verifier/playwright-collector');

async function check() {
  const temp = net.createServer().listen(0, '127.0.0.1');
  await once(temp, 'listening');
  const port = temp.address().port;
  await new Promise(resolve => temp.close(resolve));
  const project = await pilot({ port });
  const { config, url, mcp, instance } = project;
  let browser;
  const stop = () => execFileSync(process.execPath, [path.join(__dirname, '../cli.cjs'), 'down', '-c', config]);
  const out = path.resolve(__dirname, '../../reports/delivery-local');
  fs.mkdirSync(out, { recursive: true });
  try {
    browser = await launchBrowser(chromium);
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(60000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const client = new Client(mcp, instance);
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await page.goto(url);
    await page.getByText('已连接').first().waitFor();
    await click('校验并预览');
    await page.locator('#draft-start:enabled').waitFor();
    await page.screenshot({ path: path.join(out, 'plan.png'), fullPage: true });
    await click('确认并执行');
    await page.waitForURL(/run=/);
    const runId = new URL(page.url()).searchParams.get('run');
    console.log('Running', runId);
    const card = page.locator('.acceptance');
    await card.waitFor({ timeout: 420000 });
    const packet = await client.call('acceptance_packet', { runId });
    assert.deepEqual(packet.actions, ['local']);
    assert.equal(packet.round, 2);
    await click('打开在线预览');
    const address = await page.getByTestId('preview.candidate').getAttribute('href');
    const a = await browser.newPage();
    const b = await browser.newPage();
    await Promise.all([a.goto(address), b.goto(address)]);
    await Promise.all([a.getByText('可以保存').waitFor(), b.getByText('可以保存').waitFor()]);
    await b.getByTestId('mode').selectOption('local');
    await b.getByTestId('save').click();
    await b.getByText('已保存', { exact: true }).waitFor();
    await a.getByTestId('save').click();
    await a.getByText('设置已被其他客户端更新，请刷新后再保存').waitFor();
    assert.equal(await a.getByTestId('mode').inputValue(), 'off');
    await a.getByTestId('refresh').click();
    await a.getByText('当前模式：仅本地告警').waitFor();
    await a.close();
    await b.close();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(out, 'acceptance.png') });
    await page.getByText('退回修复或调整需求').click();
    await page.getByLabel('退回用例').selectOption('stale-save-protected');
    await page.getByLabel('退回原因').fill('重新核对过期更新后的页面提示和本地选择');
    await click('按用例退回修复');
    await card.waitFor({ state: 'detached' });
    await card.waitFor({ timeout: 300000 });
    const next = await client.call('acceptance_packet', { runId });
    assert.equal(next.round, 3);
    await assert.rejects(client.call('accept_candidate', { runId, acceptanceKey: packet.acceptanceKey,
      candidateSha: packet.candidateSha, action: 'local' }), /Stale/);
    console.log('Browser preview and return passed. Restarting at acceptance.');
    stop();
    const rpc = [{ id: 1, method: 'initialize', params: {} }, { method: 'notifications/initialized' },
      { id: 2, method: 'tools/call', params: { name: 'acceptance_packet', arguments: { runId } } }];
    const input = rpc.map(item => JSON.stringify({ ...item, jsonrpc: '2.0' })).join('\n') + '\n';
    const output = execFileSync(process.execPath, [path.join(__dirname, '../stdio.cjs'), config], { input, encoding: 'utf8' });
    const [, restored] = output.trim().split('\n').map(JSON.parse);
    assert.equal(restored.result.structuredContent.acceptanceKey, next.acceptanceKey);
    // A pre-restart pooled socket can fail before reaching the instance check.
    // Use a new TCP connection with the old instance ID to verify the server response.
    const status = await new Promise((resolve, reject) => {
      require('node:http').get(mcp, { agent: false, headers: { 'X-Delivery-Instance': instance } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    assert.equal(status, 409);
    await page.reload();
    await click('验收通过，保留本地');
    await page.getByTestId('accept.confirm').click();
    await page.locator('.review-summary').getByText('已验收并保留本地提交').waitFor();
    const state = await new Client(mcp).call('run_status', { runId });
    assert.equal(state.phase, 'complete');
    assert.deepEqual(state.decisions.map(d => d.action), ['changes', 'local']);
    assert.equal(await git(path.join(path.dirname(config), 'project'), ['rev-parse', state.candidateRef]), state.candidateSha);
    assert.deepEqual(errors, []);
    console.log('Verified local candidate', state.candidateRef);
  } finally {
    try { await browser?.close(); } finally { stop(); }
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
