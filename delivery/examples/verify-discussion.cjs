// Browser + MCP discussion regression. Only a temporary Git checkout, archive and fixture planner are used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

// Do not finish a chunk until the browser has rendered it. A final response or
// polling the saved message alone cannot satisfy the streaming assertions.
async function fixture(dir) {
  const prompt = fs.readFileSync(0, 'utf8');
  assert.match(prompt, /保存按钮/);
  assert.match(prompt, /save-and-reopen/);
  const emit = value => console.log(JSON.stringify(value));
  const wait = async gate => {
    const end = Date.now() + 30000;
    while (!fs.existsSync(path.join(dir, gate))) {
      if (Date.now() > end) throw new Error('Browser did not acknowledge ' + gate);
      await delay(30);
    }
  };
  emit({ type: 'tool', name: 'read_file', id: 't1', status: 'running', arguments: 'fixture-only-argument' });
  await wait('tool');
  emit({ type: 'tool', name: 'read_file', id: 't1', status: 'done' });
  emit({ type: 'text', text: '先确认' });
  await wait('first');
  emit({ type: 'text', text: '目标页' });
  await wait('second');
  emit({ message: '先确认目标页' });
}

async function verify() {
  const { chromium } = require('playwright-core');
  const { launchBrowser } = require('../../packages/verifier/playwright-collector');
  const { Client } = require('../mcp.cjs');
  const { git } = require('../git.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-discussion-'));
  const out = path.resolve(__dirname, '../../reports/workspace');
  const shot = name => page.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled' });
  const repo = path.join(root, 'repo');
  const file = path.join(root, 'project.json');
  const children = [];
  const errors = [];
  const streams = [];
  let browser, page;
  const config = {
    project: 'discussion-test', platform: 'web', profile: 'candidate', repo, state: path.join(root, 'state'),
    planningAgent: 'fixture', agents: { fixture: { role: 'planner', command: process.execPath,
      args: [__filename, '--fixture', root], readOnly: true, timeoutMs: 100000 } },
    requiredChecks: ['functional'], checks: { functional: { mode: 'web' } }, caseLibrary: { path: 'page-cases.json' }
  };
  async function start(stage) {
    fs.writeFileSync(file, JSON.stringify(config));
    const child = spawn(process.execPath, [path.resolve(__dirname, '../server.cjs'), stage, '--config', file, '--port', '0'], {
      cwd: root, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
        UI_FORGE_STORE_DIR: path.join(root, 'store'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_ALLOW_PROTOCOL: 'file' }
    });
    const closed = once(child, 'close');
    children.push({ child, closed });
    let log = '';
    const address = new Promise(resolve => child.stderr.setEncoding('utf8').on('data', chunk => {
      log += chunk;
      const match = log.match(/http:\/\/127\.0\.0\.1:\d+\/mcp/);
      if (match) resolve(match[0]);
    }));
    const timer = setTimeout(() => child.kill(), 30000);
    try {
      return await Promise.race([address, closed.then(() => { throw new Error(stage + ' failed to start\n' + log); })]);
    } finally { clearTimeout(timer); }
  }

  try {
    Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_ALLOW_PROTOCOL: 'file' });
    fs.mkdirSync(repo);
    fs.copyFileSync(path.join(__dirname, 'demo/page-cases.json'), path.join(repo, 'page-cases.json'));
    await git(repo, ['init', '-b', 'main']);
    await git(repo, ['add', 'page-cases.json']);
    await git(repo, ['commit', '-m', 'Local discussion cases']);
    config.stages = { requirements: await start('requirements') };
    const endpoint = await start('workflow');
    const client = new Client(endpoint);
    assert.deepEqual((await client.call('list_components')).bundles, []);
    browser = await launchBrowser(chromium);
    page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (new URL(response.url()).pathname === '/brief-events') streams.push(response);
    });
    const fit = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const tab = name => page.locator('#tabs [data-view="' + name + '"]').click();
    await page.goto(new URL('/', endpoint).href);
    await page.locator('#connection.online').waitFor();
    await page.locator('#quick-new').click();
    await page.locator('#brief-message').fill('起始说明 ＠');
    await page.locator('#brief-suggest').getByRole('button',{name:'粘贴新 SVG'}).click();
    const frame = page.frameLocator('#studio');
    await frame.locator('#svgInput').fill('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40" viewBox="0 0 100 40"><rect width="100" height="40" fill="#084"/><text x="12" y="22" font-size="14">Save</text></svg>');
    await frame.locator('#btnParse').click();
    await frame.locator('#inpItemName').fill('保存按钮');
    await frame.locator('#inpNewReqTitle').fill('告警模式');
    await frame.locator('#btnSaveToRequirement').click();
    await frame.locator('#btnSaveToRequirement:enabled').waitFor();
    await tab('requirements');
    await frame.locator('[data-deliver-item]').first().waitFor();
    await tab('home');
    await page.locator('#quick-new').click();
    await page.locator('#brief-message:visible').waitFor();
    assert.equal((await page.locator('#brief-message').inputValue()).trim(),'起始说明');

    const input = page.locator('#brief-message');
    const refs = page.locator('#brief-refs');
    const options = page.locator('#brief-suggest [role=option]');
    const search = async (term, pattern) => {
      await input.focus();
      await input.press('ControlOrMeta+End');
      await page.keyboard.insertText(' ' + term);
      const option = options.filter({ hasText: pattern }).first();
      await option.waitFor();
      await fit();
      return option;
    };
    await input.fill('请核对告警保存流程');
    await search('@保存', /保存按钮/);
    await input.press('Escape');
    await options.first().waitFor({ state: 'hidden' });
    await input.fill('请核对告警保存流程');
    await search('@保存', /保存按钮/);
    await input.press('Enter');
    await refs.getByText(/保存按钮/).first().waitFor();
    assert.match(await input.inputValue(), /保存按钮/);
    await search('@保存', /保存按钮/);
    await input.press('ArrowRight');
    const textNode = options.filter({ hasText: /Save/ }).first();
    await textNode.waitFor();
    await shot('brief-suggest');
    await textNode.click();
    assert.match(await refs.innerText(), /Save/);
    await (await search('/拆分', /拆分/)).click();
    const expanded = await input.inputValue();
    assert.doesNotMatch(expanded, /\/拆分/);
    assert.match(expanded, /可并行任务/);
    await page.setViewportSize({ width: 360, height: 820 });
    await (await search('$save-and', /save-and-reopen/)).click();
    assert.match(await refs.innerText(), /save-and-reopen/);
    assert.match(await refs.innerText(), /保存按钮/);
    await fit();
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.locator('#brief-agent').selectOption('fixture');
    assert.equal(await page.locator('#brief-agent').inputValue(), 'fixture');
    const [turn] = await Promise.all([
      page.waitForResponse(response => {
        const req = response.request();
        return req.url() === endpoint && req.method() === 'POST' && req.postDataJSON()?.params?.name === 'brief_turn';
      }),
      page.locator('#brief-send').click()
    ]);
    const { error, result: pending } = await turn.json();
    assert.ok(!error && !pending?.isError, error?.message || pending?.content?.[0]?.text);
    assert.equal(pending.structuredContent.busy, 'fixture');
    await page.waitForURL(/brief=/);
    const briefId = new URL(page.url()).searchParams.get('brief');
    const get = () => client.call('get_brief', { briefId });
    const gate = name => fs.writeFileSync(path.join(root, name), '');
    const live = page.locator('#brief-live');
    await live.locator('.brief-activity .running').filter({ hasText: 'read_file' }).waitFor();
    const stream = streams.find(response => new URL(response.url()).searchParams.get('briefId') === briefId);
    assert.ok(stream?.ok(), 'The browser must receive a successful event stream for this discussion');
    assert.match(stream.headers()['content-type'], /^text\/event-stream/);
    assert.equal((await get()).busy, 'fixture');
    gate('tool');
    await live.filter({ hasText: '先确认' }).waitFor();
    await live.locator('.brief-activity .done').filter({ hasText: 'read_file' }).waitFor();
    assert.doesNotMatch(await live.innerText(), /目标页/);
    // Reconnecting during the turn must restore both the partial answer and tool status.
    await page.reload();
    await live.filter({ hasText: '先确认' }).filter({ hasText: 'read_file' }).waitFor();
    assert.doesNotMatch(await live.innerText(), /fixture-only-argument/);
    gate('first');
    await live.filter({ hasText: '先确认目标页' }).waitFor();
    assert.equal((await get()).busy, 'fixture');
    gate('second');
    const thread = page.locator('#brief-thread');
    const savedActivity = thread.locator('.brief-activity').filter({ hasText: 'read_file' });
    await page.locator('#brief-send:visible').waitFor();
    await savedActivity.waitFor();
    await shot('brief-activity');
    const result = await get();
    assert.ok(!result.error && !result.busy, result.error);
    const reply = result.messages.at(-1);
    assert.equal(reply.text, '先确认目标页');
    assert.equal(reply.agent, 'fixture');
    assert.deepEqual(reply.tools, [{ id: 'tool-1', name: 'read_file', status: 'done' }]);
    const context = await client.call('brief_context', { briefId, version: result.version });
    assert.match(context.note, /请核对告警保存流程/);
    const design = context.references.find(row => row.kind === 'design');
    assert.equal(design.name, '保存按钮');
    const source = context.sources.find(row => row.id === design.sourceId);
    assert.ok(source.root);
    assert.match(source.preview, /Save/);
    const ir = context.references.find(row => row.kind === 'ir');
    assert.equal(ir.sourceId, design.sourceId);
    assert.equal(ir.label, 'Save');
    assert.ok(source.preview.includes(ir.node));
    assert.equal(context.references.find(row => row.kind === 'case').id, 'save-and-reopen');
    await page.reload();
    await savedActivity.waitFor();
    assert.equal(await thread.getByText('先确认目标页', { exact: true }).count(), 1);
    // Delay A's stop response after the server processed it. B's unsent text
    // must remain owned by B, even when A also notifies the page via SSE.
    const other=await client.call('create_brief',{input:{note:'另一份需求'}});
    fs.unlinkSync(path.join(root,'tool'));
    await page.reload();
    await savedActivity.waitFor();
    await page.locator('#brief-agent').selectOption('fixture');
    await input.fill('继续规划');
    await page.locator('#brief-send').click();
    await live.locator('.running').waitFor();
    const stopped=Promise.withResolvers(), release=Promise.withResolvers();
    await page.route(endpoint,async route=>{
      if(route.request().postDataJSON()?.params?.name!=='stop_planning')return route.continue();
      const response=await route.fetch();
      stopped.resolve();
      await release.promise;
      await route.fulfill({response});
    });
    await page.locator('#brief-stop').click();
    await stopped.promise;
    await page.locator('#brief-recent').selectOption(other.briefId);
    await thread.getByText('另一份需求',{exact:true}).waitFor();
    await input.fill('只属于另一份需求的决定');
    const stopReply=page.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON()?.params?.name==='stop_planning');
    release.resolve();
    await (await stopReply).finished();
    await page.locator('#brief-agent').selectOption('desktop');
    await page.locator('#brief-send').click();
    await thread.getByText('只属于另一份需求的决定',{exact:true}).waitFor();
    const target=await client.call('get_brief',{briefId:other.briefId});
    assert.equal(target.messages.at(-1).text,'只属于另一份需求的决定');
    assert.ok(!(await get()).messages.some(m=>m.text===target.messages.at(-1).text));
    assert.deepEqual((await client.call('list_drafts')).drafts, []);
    assert.deepEqual((await client.call('list_runs')).runs, []);
    assert.deepEqual(errors, []);
    console.log('Verified @ archived IR, / shortcut, $ Git case, streamed CLI tool and text, saved discussion and mobile layout.');
  } catch (error) {
    if (page && !page.isClosed()) console.error(errors, (await page.locator('body').innerText()).slice(0, 2000));
    throw error;
  } finally {
    for (const { child } of children) child.kill();
    await Promise.allSettled([...children.map(row => row.closed), browser?.close()]);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

(process.argv[2] === '--fixture' ? fixture(process.argv[3]) : verify()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
