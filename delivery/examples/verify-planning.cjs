// End-to-end journey in an isolated archive, Git repository and loopback PR service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
const { launchBrowser } = require('../../packages/verifier/playwright-collector');
const { Client } = require('../mcp.cjs');

async function verify() {
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-workspace-'));
  const out = path.resolve(__dirname, '../../reports/workspace');
  fs.mkdirSync(out, { recursive: true });
  const server = spawn(process.execPath, [path.join(__dirname, 'run-demo.cjs'), '--workspace', '--port', String(port)], {
    env: { ...process.env, UI_FORGE_DEMO_DIR: path.join(root, 'demo'), UI_FORGE_STORE_DIR: path.join(root, 'store'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_ALLOW_PROTOCOL: 'file' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '', browser, page;
  const closed = once(server, 'close');
  const ready = new Promise(resolve => server.stdout.setEncoding('utf8').on('data', data => {
    log += data;
    if (log.includes('打开 DevBaton 工作台')) resolve(true);
  }));
  server.stderr.on('data', data => { log += data; });
  const timeout = setTimeout(() => server.kill(), 60000);
  try {
    assert.ok(await Promise.race([ready, closed.then(() => false)]), log);
    clearTimeout(timeout);
    const base = 'http://127.0.0.1:' + port;
    const client = new Client(base + '/mcp');

    browser = await launchBrowser(chromium);
    page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
    page.setDefaultTimeout(25000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const shot = name => page.screenshot({ path: path.join(out, name + '.png') });
    const click = selector => page.locator(selector).click();
    const tab = name => click('#tabs [data-view="' + name + '"]');
    const fit = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const run = async () => client.call('run_status', { runId: new URL(page.url()).searchParams.get('run') });
    await page.goto(base);
    await page.locator('#connection.online').waitFor();
    await page.locator('#pipeline .station').first().waitFor();
    await click('#quick-new');
    await page.locator('#brief-files').setInputFiles([{name:'告警.md',mimeType:'text/markdown',buffer:Buffer.from('保存选项，刷新后仍然可见。')}]);
    await page.locator('#brief-message').fill('告警模式保存与冲突处理');
    await click('#brief-svg');
    const frame = page.frameLocator('#studio');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40" viewBox="0 0 100 40"><rect width="100" height="40" fill="#084"/><text x="12" y="22" font-size="14">Save</text></svg>';
    await frame.locator('#svgInput').fill(svg);
    await tab('home');
    await tab('workbench');
    assert.equal(await frame.locator('#svgInput').inputValue(), svg);
    await frame.locator('#btnParse').click();
    await frame.locator('#inpItemName').fill('保存按钮');
    await frame.locator('#inpNewReqTitle').fill('告警模式');
    await frame.locator('#btnSaveToRequirement').click();
    await frame.locator('#btnSaveToRequirement:enabled').waitFor();
    await tab('requirements');
    await frame.locator('[data-deliver-item]').first().click();
    await page.locator('#attach-dialog[open]').waitFor();
    assert.equal(await page.locator('#attach-to').inputValue(),'discuss');
    await click('#attach-confirm');
    await page.locator('#brief-library select').selectOption('existing');
    await click('#brief-designs');
    await page.locator('#picker-rows input:checked').first().waitFor();
    await click('#picker-done');
    await shot('brief-new');
    await fit();
    await click('#brief-save');
    await page.waitForURL(/brief=/);
    const briefId=new URL(page.url()).searchParams.get('brief');
    const initial=await client.call('get_brief',{briefId});
    const context=await client.call('brief_context',{briefId,version:initial.version});
    assert.equal(context.note,'告警模式保存与冲突处理');
    assert.match(context.sources[0].preview,/刷新/);
    const ui=context.sources[1];
    assert.equal(ui.type,'existing');
    assert.ok(ui.root);
    assert.match(ui.preview,/Save/);
    assert.ok(context.irColumns.includes('xywh'));
    const plan=await client.call('example_tasks');
    plan.behaviors[0].ui.bindings=[{instance:ui.id,node:ui.root,event:'展示'}];
    plan.behaviors[0].sources=['doc1',ui.id];
    plan.behaviors[0].edgeCases='刷新时保留保存值';
    const answer=await client.call('answer_brief',{briefId,version:initial.version,reply:{message:'可以独立检查保存流程。',plan}});
    await page.locator('#brief-preview details summary').first().click();
    await fit();
    await shot('brief-proposal');
    await page.locator('#brief-history').click();
    const file = page.waitForEvent('download');
    await page.getByRole('button',{name:'下载原件'}).click();
    assert.equal(fs.readFileSync(await (await file).path(),'utf8'),'保存选项，刷新后仍然可见。');
    await page.locator('#brief-preview .brief-task').first().click();
    assert.match(await page.locator('#brief-message').inputValue(),/guide/);
    await page.locator('#brief-message').fill('');
    await page.setViewportSize({width:360,height:820});
    await fit();
    await shot('brief-mobile');
    await page.setViewportSize({width:1440,height:940});
    const adopt=page.getByRole('button',{name:'采纳并放入任务池'});
    await adopt.click();
    await page.waitForURL(/draft=/);
    const draftId=new URL(page.url()).searchParams.get('draft');
    const saved=await client.call('get_draft',{draftId});
    assert.equal(saved.draft.origin.digest,answer.digest);
    await click('#brief-adjust');
    await page.waitForURL(/brief=/);
    const again=await client.call('get_brief',{briefId});
    await client.call('answer_brief',{briefId,version:again.version,reply:{message:'已修改标题',changes:{title:'新的讨论结果'}}});
    await adopt.click();
    await page.waitForURL(/draft=/);
    const revised=await client.call('get_draft',{draftId});
    assert.equal(revised.draftVersion,2);
    assert.equal(revised.draft.title,'新的讨论结果');
    if (!await page.locator('#fields[open]').count()) await click('#fields summary');
    await page.locator('#form-fields [data-task="guide"]').getByText('只测此任务的 UI').click();
    await page.waitForURL(/run=/);
    await page.locator('#detail .badge.complete').first().waitFor({timeout:150000});
    const result=await run();
    assert.equal(result.testOnly,true);
    assert.equal(result.phase,'complete');
    assert.equal(result.evidence.find(row=>row.check==='functional').status,'PASS');
    assert.equal(result.caseExpectations.length,1);
    assert.equal((await client.call('run_brief',{runId:result.id})).prompts.count,0);
    assert.deepEqual(errors,[]);
    console.log('Verified document + SVG, proposal, revision, mobile layout and isolated browser case');
  } catch (error) {
    if (page) {
      console.error((await page.locator('body').innerText()).slice(0, 2100));
      await page.screenshot({ path: path.join(out, 'last-error.png') }).catch(() => {});
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    await browser?.close();
    server.kill();
    await closed;
    fs.rmSync(root, { recursive: true, force: true });
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
