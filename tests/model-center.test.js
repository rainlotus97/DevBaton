const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { bridge } = require('../delivery/desktop.cjs');
const { launchBrowser } = require('../packages/verifier/playwright-collector');

// Exercise the real HTTP routes and UI in an empty project directory. No agent
// jobs, credentials, device connections or changes to the user's profiles.
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projects = ['shop', 'studio'].map(id => ({ id, label: id, online: true, profile: 'local' }));
  projects.push({ id: 'notes', label: 'Notes', online: true, profile: 'inbox' });
  const server = bridge({
    list: async () => projects,
    resolve: async id => {
      const row = projects.find(p => p.id === id);
      assert.ok(row);
      return {
        id, info: { ...row, modelPolicyFile: row.profile === 'inbox' ? undefined : path.join(dir, id + '.json') },
        async call(method) {
          if (method === 'list_runs') return { runs: [] };
          if (method === 'list_drafts') return { drafts: [] };
          if (method === 'list_briefs') return { briefs: [] };
          throw Error('Unexpected workflow call ' + method);
        }
      };
    },
    tasks: { call: () => ({ items: [], total: 0 }) }
  }, 0);
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await launchBrowser(require('playwright-core').chromium);
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  return async (width = 970) => {
    const page = await browser.newPage({ viewport: { width, height: 610 } });
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin + '/?view=home&projectId=shop');
    await openCenter(page);
    return page;
  };
}

// Select fields keep their form ID. Only the visible combobox receives input.
const ui = (page, id) => page.getByTestId('models.' + id + (/\.(provider|effort)$/.test(id) ? '.trigger' : ''));
const saved = '已保存，下次新运行生效。';
const loaded = '适用于下次新运行。';
const status = (page, text) => ui(page, 'status').filter({ hasText: text }).waitFor();
async function openCenter(page, expected = loaded) {
  await page.locator('#projectHome').waitFor();
  await page.getByTestId('workspace.more').click();
  await ui(page, 'open').click();
  await ui(page, 'panel').waitFor();
  await status(page, expected);
  if(expected===loaded){
    await ui(page,'summary').waitFor();
    assert.equal(await ui(page,'summary').getAttribute('aria-describedby'),'leadModelSource');
    const source=ui(page,'source');
    assert.ok(await source.isVisible());
    assert.match(await source.innerText(),/模型/);
    if((await ui(page,'summary').innerText())==='当前主 Agent · Codex'&&
      (await ui(page,'planner.model').inputValue())===''){
      assert.match(await source.innerText(),/沿用 Codex CLI 默认模型 · 推理强度/);
    }
    assert.match(await ui(page,'summary').innerText(),/当前主 Agent · |内置 Pi · /);
  }
  assert.equal(await ui(page,'developer.model').isVisible(),false);
  await ui(page,'advanced').click();
  await ui(page,'roles.title').waitFor();
  const allocation=ui(page,'roles.allocation');
  assert.ok(await allocation.isVisible());
  for(const role of ['规划','开发','测试','评审'])assert.match(await allocation.innerText(),new RegExp(role));
}

async function choose(page, field, value) {
  await ui(page, field).click();
  await page.locator('.uf-options [data-value="' + value + '"]').click();
}

async function expectDefaults(page) {
  for (const [role, level] of Object.entries({ planner: '高', developer: '中', qa: '高', review: '高' })) {
    assert.equal(await ui(page, role + '.provider').innerText(), 'Codex', role);
    assert.equal(await ui(page, role + '.effort').innerText(), level, role);
    assert.equal(await ui(page, role + '.model').inputValue(), '', role);
  }
}

test('M-DEFAULTS / M-CANCEL: independent role settings fit a narrow panel and cancel discards edits', async t => {
  const newPage = await fixture(t);
  const page = await newPage(320);
  await expectDefaults(page);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await ui(page, 'panel').evaluate(el => el.scrollWidth <= el.clientWidth));
  await ui(page, 'developer.provider').click();
  const providers = await page.locator('.uf-options [data-value]').evaluateAll(rows => rows.map(row => row.dataset.value));
  assert.deepEqual(providers.sort(), Object.keys(require('../delivery/core/executors.json').cli).sort());
  await page.keyboard.press('Escape');
  await ui(page, 'review.provider').click();
  assert.deepEqual((await page.locator('.uf-options [data-value]').evaluateAll(rows => rows.map(row => row.dataset.value))).sort(), Object.keys(require('../delivery/core/executors.json').cli).sort());
  await page.keyboard.press('Escape');
  await choose(page, 'review.effort', 'medium');
  assert.equal(await ui(page, 'review.effort').innerText(), '中');
  await ui(page, 'qa.model').fill('discard-only');
  await ui(page, 'cancel').click();
  await openCenter(page);
  await expectDefaults(page);
});

test('M-PERSIST: saved role settings survive a reload and project changes, reset is local until saved', async t => {
  const newPage = await fixture(t);
  const page = await newPage();
  await ui(page, 'developer.model').fill('pilot-small');
  await choose(page, 'qa.provider', 'claude');
  assert.equal(await ui(page,'roles.allocation').innerText(),'规划、开发、评审由 Codex 负责。测试由 Claude 负责。');
  await choose(page, 'review.effort', 'medium');
  await ui(page, 'save').click();
  await status(page, saved);
  await page.reload();
  await openCenter(page);
  assert.equal(await ui(page, 'developer.model').inputValue(), 'pilot-small');
  assert.equal(await ui(page, 'qa.provider').innerText(), 'Claude');
  assert.equal(await ui(page, 'planner.provider').innerText(), 'Codex');
  assert.equal(await ui(page, 'developer.provider').innerText(), 'Codex');
  assert.equal(await ui(page, 'qa.model').inputValue(), '');
  assert.equal(await ui(page, 'review.effort').innerText(), '中');
  await ui(page, 'reset').click();
  await expectDefaults(page);
  await ui(page, 'cancel').click();
  for (const id of ['studio', 'shop']) {
    await page.click('#switchProject');
    await page.click('[data-select-project=' + id + ']');
    await openCenter(page);
    if (id === 'studio') await expectDefaults(page);
    else assert.equal(await ui(page, 'developer.model').inputValue(), 'pilot-small');
    await ui(page, 'cancel').click();
  }
  await page.click('#switchProject');
  await page.click('[data-select-project=notes]');
  await openCenter(page, '当前为独立收集项目，接入执行服务后可修改。');
  await expectDefaults(page);
  for (const field of ['planner.model', 'developer.provider', 'review.effort', 'save', 'reset']) {
    assert.equal(await ui(page, field).isDisabled(), true, field);
  }
});

test('M-CONFLICT: invalid or stale edits cannot replace another window’s saved policy', async t => {
  const newPage = await fixture(t);
  const first = await newPage();
  const other = await newPage();
  await ui(first, 'developer.model').fill('--bad value');
  await ui(first, 'save').click();
  await status(first, 'developer 模型名无效，请输入模型标识或留空');
  assert.equal(await ui(first, 'developer.model').inputValue(), '--bad value');
  await ui(other, 'developer.model').fill('new-model');
  await ui(other, 'save').click();
  await status(other, saved);
  await ui(first, 'developer.model').fill('stale-model');
  await ui(first, 'save').click();
  await status(first, '配置已更新，请重新加载后再保存。');
  assert.equal(await ui(first, 'developer.model').inputValue(), 'stale-model');
  await ui(first, 'reload').click();
  await status(first, loaded);
  assert.equal(await ui(first, 'developer.model').inputValue(), 'new-model');
});

test('B01–B04: discovered choices, custom IDs, duplicate rejection and ordered backups survive a reopen',async t=>{
  const page=await (await fixture(t))();
  const queried=[];
  await page.route('**/model-center',async route=>{
    const body=route.request().postDataJSON();
    if(!body.catalog)return route.continue();
    queried.push(body.provider);
    await route.fulfill({json:{codex:{loggedIn:true,models:[{id:'discovered',efforts:['low','medium']}]},
      claude:{loggedIn:false,aliases:true,models:[{id:'opus'},{id:'sonnet'},{id:'haiku'}]}}});
  });
  await ui(page,'discover').click();
  await page.locator('[data-cli="codex"]').filter({hasText:/1 个模型|1 models/}).waitFor();
  assert.deepEqual(queried,['codex']);
  await ui(page,'discover.claude').click();
  await page.locator('[data-cli="claude"]').filter({hasText:/3 个模型|3 models/}).waitFor();
  assert.deepEqual(queried,['codex','claude']);
  await ui(page,'developer.model').click();
  await page.locator('.uf-options [data-value="discovered"]').click();
  assert.match(await ui(page,'developer.options').innerText(),/低 \/ 中/);
  await page.locator('#modelsFields details').nth(1).locator('summary').click();
  for(const i of [0,1]){
    await ui(page,'developer.add').click();
    await ui(page,'developer.backup.'+i+'.model').fill('B');
  }
  await ui(page,'save').click();
  await status(page,'备用模型重复');
  await ui(page,'developer.backup.1.model').fill('C');
  await ui(page,'developer.moveSecondUp').click();
  await ui(page,'save').click();
  await status(page,saved);
  await ui(page,'cancel').click();
  await openCenter(page);
  assert.equal(await ui(page,'developer.fallbackOrder').textContent(),'C → B');
});

test('AGY syncs all four roles and fallback rows without leaking another provider’s model or effort',async t=>{
  const page=await (await fixture(t))();
  let offline=false;
  await page.route('**/model-center',route=>route.request().postDataJSON().catalog?
    route.fulfill({json:{'agy-cli':offline?{models:[],diagnostic:{message:'检测超时'}}:
      {source:'cli',models:[{id:'example-low'},{id:'example-high'}]}}}):route.continue());
  await ui(page,'discover.agy-cli').click();
  await page.locator('[data-cli="agy-cli"]').filter({hasText:'2 个模型'}).waitFor();
  const roles=['planner','developer','qa','review'];
  for(const role of roles){
    await ui(page,role+'.model').fill('codex-only');
    await choose(page,role+'.provider','agy-cli');
    assert.equal(await ui(page,role+'.model').inputValue(),'');
    await choose(page,role+'.model','example-low');
    assert.equal(await ui(page,role+'.effort').innerText(),'低');
    await choose(page,role+'.provider','codex');
    assert.equal(await ui(page,role+'.model').inputValue(),'codex-only');
    await choose(page,role+'.provider','agy-cli');
    assert.equal(await ui(page,role+'.model').inputValue(),'example-low');
  }
  await page.locator('#modelsFields details').last().locator('summary').click();
  await ui(page,'review.add').click();
  await choose(page,'review.backup.0.model','example-high');
  assert.equal(await ui(page,'review.backup.0.provider').innerText(),'AGY CLI');
  assert.equal(await ui(page,'review.backup.0.effort').innerText(),'高');
  const sent=page.waitForRequest(r=>r.url().endsWith('/model-center')&&!!r.postDataJSON().roles);
  await ui(page,'save').click();
  const savedRoles=(await sent).postDataJSON().roles;
  for(const role of roles)assert.equal(savedRoles[role].provider,'agy-cli');
  assert.deepEqual(savedRoles.review.fallbacks,[{provider:'agy-cli',model:'example-high',effort:'high'}]);
  await status(page,saved);
  await ui(page,'cancel').click();
  await page.reload();
  await openCenter(page);
  const agy=page.locator('[data-cli="agy-cli"]');
  assert.match(await agy.innerText(),/2 个模型.*上次获取/);
  offline=true;
  await ui(page,'discover.agy-cli').click();
  await agy.filter({hasText:'检测超时'}).waitFor();
  assert.match(await agy.innerText(),/2 个模型.*上次获取/);
  for(const role of roles){
    assert.equal(await ui(page,role+'.provider').innerText(),'AGY CLI');
    assert.equal(await ui(page,role+'.effort').innerText(),'低');
    assert.equal(await ui(page,role+'.model').inputValue(),'example-low');
  }
});

test('concurrent model labels share project info and a late read cannot restore stale labels', async () => {
  const {createWorkflowClient} = await import('../delivery/desktop/ui/api.js');
  const requests=[];
  const wf=createWorkflowClient({standalone:false,call:()=>new Promise(resolve=>requests.push(resolve))});
  const stale=wf.projectInfo('demo'), parallel=wf.projectInfo('demo');
  assert.equal(requests.length,1);
  wf.clearCache('demo');
  const fresh=wf.projectInfo('demo');
  requests[1]({provider:'agy-cli'});
  assert.equal((await fresh).provider,'agy-cli');
  requests[0]({provider:'codex'});
  await Promise.all([stale,parallel]);
  assert.equal((await wf.projectInfo('demo')).provider,'agy-cli');
  assert.equal(requests.length,2);
});

test('[public] Model setup reuses one connection only on explicit copy and restores CLI roles after Pi',async t=>{
  const page=await (await fixture(t))();
  await page.route('**/model-center',async route=>{
    const data=route.request().postDataJSON();
    if(data.piCatalog)return route.fulfill({json:{providers:[{id:'deepseek',ready:true,variable:'DEEPSEEK_API_KEY',models:['sample']}]}});
    const response=await route.fetch();
    const result=await response.json();
    result.providers=[{id:'claude',installed:true}];
    return route.fulfill({json:result});
  });
  await ui(page,'reload').click();
  await ui(page,'use.claude').click();
  await ui(page,'planner.model').fill('example');
  assert.equal(await ui(page,'developer.provider').innerText(),'Codex');
  await ui(page,'reuse').click();
  for(const role of ['developer','qa','review']){
    assert.equal(await ui(page,role+'.provider').innerText(),'Claude');
    assert.equal(await ui(page,role+'.model').inputValue(),'example');
  }
  await ui(page,'pi.enable').check();
  await page.locator('#leadStatus').filter({hasText:'已检测到'}).waitFor();
  await ui(page,'pi.developer').check();
  assert.equal(await ui(page,'developer.model').isVisible(),false);
  await ui(page,'save').click();
  await status(page,saved);
  await ui(page,'cancel').click();
  await openCenter(page);
  assert.equal(await ui(page,'pi.developer').isChecked(),true);
  await ui(page,'use.claude').click();
  assert.equal(await ui(page,'pi.enable').isChecked(),false);
  assert.equal(await ui(page,'developer.model').inputValue(),'example');
});
