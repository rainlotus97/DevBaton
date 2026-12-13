// Run the shipped popup and its CSP in isolated Chrome. Every URL is intercepted,
// including the collector. No extension install, real clipboard, inbox or user profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { launchBrowser } = require('../../packages/verifier/playwright-collector');

async function verify() {
  const dir = path.resolve(__dirname, '../../extensions/svg-inbox');
  const source = require(path.join(dir, 'sources.js'));
  const manifest = require(path.join(dir, 'manifest.json'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*']);
  assert.deepEqual(manifest.permissions, ['activeTab']);
  assert.equal(manifest.background.service_worker, 'launch.js');
  assert.ok(!manifest.action.default_popup && !manifest.content_scripts);
  assert.ok(manifest.commands._execute_action.suggested_key.default);
  for (const file of Object.values(manifest.icons)) assert.ok(fs.statSync(path.join(dir, file)).size);
  const csp = manifest.content_security_policy.extension_pages;
  const {origin} = require('../desktop/endpoint.cjs');
  assert.ok(csp.includes('connect-src '+origin+';'));
  assert.ok(fs.readFileSync(path.join(dir,'popup.js'),'utf8').includes(origin+'/inbox/'));
  const web = { id: 'web', label: '告警中心', platform: 'web', online: true };
  const ohos = { id: 'ohos', label: '告警中心', platform: 'arkui', online: true };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="48"><title>保存按钮</title><rect width="180" height="48" rx="8" fill="#315bed"/><text x="90" y="30" text-anchor="middle" fill="white">保存</text></svg>';
  const posted = [], errors = [], mutations = [];
  let projects = [web, ohos], available = true, reject = false, removed;
  const browser = await launchBrowser(chromium);
  try {
    const page = await browser.newPage({ viewport: { width: 430, height: 690 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(text => {
      window.reads = 0;
      window.mockShortcut = 'Alt+Shift+D';
      Object.defineProperty(window, 'chrome', { value: {
        commands: { getAll: async () => [{ name: '_execute_action', shortcut: window.mockShortcut }] },
        runtime: { id: 'fixture', onMessage: { addListener(fn) { window.collect = source =>
          new Promise(resolve => fn({ type: 'collect', source }, { id: 'fixture' }, resolve)); } } },
        windows: { getCurrent: async () => ({ id: 12 }) }
      } });
      Object.defineProperty(navigator, 'clipboard', { value: {
        readText: async () => {
          window.reads++;
          if (window.denied) throw new Error('Clipboard unavailable');
          return text;
        },
        writeText: async value => {
          if (window.denied) throw new Error('Clipboard unavailable');
          window.copied = value;
        }
      } });
    }, svg);
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin && url.pathname.startsWith('/inbox/')) {
        if (req.headers()['x-uiforge-inbox'] !== '1') errors.push('Missing X-UIForge-Inbox');
        if (req.method() === 'GET' && url.pathname === '/inbox/projects') {
          if (!available) return route.abort();
          return route.fulfill({ json: { projects } });
        }
        if (req.method() === 'POST' && url.pathname === '/inbox/svg') {
          const input = req.postDataJSON();
          posted.push(input);
          if (reject) return route.fulfill({ status: 422, json: { error: '收集组暂不可写' } });
          const duplicate = posted.length === 2;
          return route.fulfill({ json: { name: input.name, collection: input.collection, id: 'S-01234abcde', duplicate } });
        }
        if (req.method() === 'POST' && url.pathname === '/inbox/project') {
          const input = req.postDataJSON();
          mutations.push(input);
          if (input.action === 'create') {
            const project = { id: 'img1', label: input.label, platform: 'svg', profile: 'inbox', online: true, binding: 'v1' };
            projects.push(project);
            return route.fulfill({ json: { project } });
          }
          if (input.action === 'restore' && removed?.id === input.projectId && removed.binding === input.binding) {
            projects.push(removed);
            return route.fulfill({ json: { project: removed } });
          }
          const item = projects.find(p => p.id === input.projectId && p.binding === input.binding);
          if (item?.profile !== 'inbox') return route.fulfill({ status: 400, json: { error: '未找到项目' } });
          if (input.action === 'rename') {
            item.label = input.label;
            item.binding = 'v2';
            return route.fulfill({ json: { project: item } });
          }
          if (input.action === 'remove') {
            removed = item;
            projects = projects.filter(p => p !== item);
            return route.fulfill({ json: { removed: true } });
          }
        }
      }
      if (url.origin === origin && /^\/(sources\.js|select\.(css|js)|popup\.(html|css|js)|icon\d+\.png)$/.test(url.pathname)) {
        return route.fulfill({ path: path.join(dir, url.pathname.slice(1)), headers: { 'content-security-policy': csp } });
      }
      errors.push('Unexpected request: ' + req.url());
      return route.abort();
    });
    const el = id => page.locator('#' + id);
    const trigger = id => page.locator('button.uf-select[data-select="' + id + '"]');
    const option = value => page.locator('.uf-options [role=option][data-value="' + value + '"]');
    async function choose(id, value) {
      await trigger(id).click();
      await option(value).click();
      assert.equal(await el(id).inputValue(), value);
      assert.equal(await trigger(id).getAttribute('aria-expanded'), 'false');
    }
    const connected = () => page.locator('#connection.online').waitFor();
    const fit = async () => assert.ok(await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth && document.body.scrollHeight <= innerHeight));
    const shot = async name => {
      if (process.env.UI_FORGE_EXTENSION_SCREENSHOTS) await page.screenshot({
        path: path.join(process.env.UI_FORGE_EXTENSION_SCREENSHOTS, name + '.png'), animations: 'disabled'
      });
    };
    await page.goto(origin + '/popup.html');
    await connected();
    assert.equal(await page.evaluate(() => window.reads), 0);
    assert.equal(await el('project').inputValue(), '');
    await fit();
    await el('svg').fill('普通剪贴板内容');
    await el('issue').waitFor();
    assert.ok(await el('send').isDisabled());
    await el('svg').evaluate(node => {
      node.value = '<svg>' + '文'.repeat(5600000) + '</svg>';
      node.dispatchEvent(new Event('input'));
    });
    assert.match(await el('issue').innerText(), /16 MiB/);
    await el('svg').evaluate(node => {
      node.value = '<svg xmlns="http://www.w3.org/2000/svg"><!--' + '文'.repeat(700000) + '--></svg>';
      node.dispatchEvent(new Event('input'));
    });
    await el('clear').click();
    await el('paste').click();
    assert.equal(await page.evaluate(() => window.reads), 1);
    await el('preview').waitFor();
    assert.ok(await el('send').isDisabled());
    assert.equal(await el('name').inputValue(), '保存按钮');
    assert.equal(await page.locator('select:visible').count(), 0);
    await trigger('project').press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    assert.equal(await el('project').inputValue(), '');
    assert.ok(await trigger('project').evaluate(node => document.activeElement === node));
    await trigger('project').press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    assert.equal(await el('project').inputValue(), 'ohos');
    await el('collection').fill('告警设置改版');
    await el('image').evaluate(img => img.decode());
    await fit();
    await shot('inbox-preview');
    assert.equal(posted.length, 0);
    await page.keyboard.press('Control+Enter');
    await el('receipt').waitFor();
    assert.deepEqual(posted, [{ projectId: 'ohos', collection: '告警设置改版', name: '保存按钮', svg }]);
    assert.equal(await el('code').innerText(), 'S-01234abcde');
    assert.match(await el('saved-project').innerText(), /ohos/);
    await el('copy').click();
    assert.match(await page.evaluate(() => window.copied), /项目 ohos .*S-01234abcde/);
    await fit();
    await el('copy-group').click();
    const groupRef = await page.evaluate(() => window.copied);
    assert.match(groupRef, /"projectId":"ohos","collection":"告警设置改版"/);
    assert.doesNotMatch(groupRef,/S-01234abcde|<svg/);
    await shot('inbox-receipt');
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /保存按钮|<svg/);

    await page.reload();
    await connected();
    assert.equal(await page.evaluate(() => window.reads), 0);
    assert.equal(await el('project').inputValue(), 'ohos');
    assert.equal(await el('collection').inputValue(), '告警设置改版');
    assert.equal(await el('name').inputValue(), '');
    await page.evaluate(() => { window.denied = true; });
    await el('paste').click();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'svg');
    await el('svg').fill(svg);
    await el('send').click();
    await el('receipt').waitFor();
    assert.match(await el('result').innerText(), /沿用原编号/);
    await el('copy').click();
    await el('phrase').waitFor();
    assert.match(await el('phrase').inputValue(), /项目 ohos .*S-01234abcde/);
    await el('again').click();
    await connected();
    await el('svg').fill(svg);
    projects = [web, { ...ohos, online: false }];
    await el('send').click();
    await el('issue').waitFor();
    assert.equal(posted.length, 2);
    assert.ok(await el('send').isDisabled());
    await el('reload').click();
    await connected();
    assert.equal(await el('project').inputValue(), 'ohos');
    assert.ok(await el('send').isDisabled());
    projects = [web];
    await page.reload();
    await connected();
    assert.equal(await el('project').inputValue(), '');
    assert.equal(await el('collection').inputValue(), '');
    await choose('project', 'web');
    await el('collection').fill('另一组');
    await el('svg').fill(svg);
    reject = true;
    await el('send').click();
    await el('issue').filter({ hasText: '收集组暂不可写' }).waitFor();
    assert.ok(await el('preview').isVisible());
    assert.equal(posted.length, 3);
    available = false;
    await el('reload').click();
    await el('connection').filter({ hasText: '未连接' }).waitFor();
    assert.ok(await el('send').isDisabled());
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('inbox.lastTarget')).id), 'ohos');
    reject = false;
    available = true;
    await el('reload').click();
    await connected();
    await el('clear').click();
    const figma = source.inspect({ url: 'https://www.figma.com/design/Ab123/Details?token=PRIVATE#node', title: '销售看板 - Figma' });
    const launch = async context => {
      assert.deepEqual(await page.evaluate(s => window.collect(s), context), { windowId: 12 });
      await connected();
    };
    await launch(figma);
    assert.equal(await el('project').inputValue(), ':new');
    assert.equal(await el('new-label').inputValue(), '销售看板');
    assert.equal(await el('collection').inputValue(), '未分组');
    assert.match(await el('shortcut').innerText(), /Alt\+Shift\+D/);
    await el('new-label').fill('运营看板');
    await el('svg').fill(svg);
    await launch(figma);
    assert.equal(await el('new-label').inputValue(), '运营看板');
    assert.ok(await el('preview').isVisible());
    assert.ok(await el('switch').isHidden());
    await fit();
    await shot('inbox-first');
    assert.equal(mutations.length, 0);
    reject = true;
    await el('send').click();
    await el('issue').filter({ hasText: '收集组暂不可写' }).waitFor();
    assert.equal(await el('project').inputValue(), 'img1');
    reject = false;
    await el('send').click();
    await el('receipt').waitFor();
    assert.deepEqual(mutations, [{ action: 'create', label: '运营看板' }]);
    assert.equal(posted.at(-1).binding, 'v1');
    await launch(source.inspect({ url: 'https://figma.com/proto/Ab123/Demo', title: '改标题 - Figma' }));
    assert.equal(await el('project').inputValue(), 'img1');
    await el('svg').fill(svg);
    await launch(source.inspect({ url: 'https://mastergo.com/#/file/735000?token=PRIVATE' }));
    await el('switch').waitFor();
    assert.ok(await el('send').isDisabled());
    await el('stay').click();
    assert.equal(await el('project').inputValue(), 'img1');
    assert.ok(await el('preview').isVisible());
    await el('clear').click();
    await el('manage').click();
    await el('edit-label').fill('零售管理台');
    await el('save-project').click();
    await el('feedback').filter({ hasText: '零售管理台' }).waitFor();
    await choose('mapping', '');
    await el('prefix').fill('https://design.example.com/');
    await el('save-rule').click();
    await el('feedback').filter({ hasText: '具体文件' }).waitFor();
    await el('prefix').fill('https://design.example.com/portal/sale?secret=PRIVATE');
    await choose('map-target', 'img1');
    await el('save-rule').click();
    await el('feedback').filter({ hasText: '已保存关联' }).waitFor();
    await el('prefix').fill('https://design.example.com/team/shop');
    await el('save-rule').click();
    await shot('inbox-mappings');
    await el('back').click();
    await connected();
    assert.equal(await el('project').inputValue(), 'img1');
    await launch(source.inspect({ url: 'https://design.example.com/team/shop/product?token=PRIVATE' }));
    assert.equal(await el('project').inputValue(), 'img1');
    await el('manage').click();
    await el('delete-rule').click();
    await el('accept-confirm').click();
    await el('feedback').filter({ hasText: '已解除' }).waitFor();
    await choose('edit-project', 'web');
    assert.ok(await el('delete-project').isHidden());
    await choose('edit-project', 'img1');
    await el('delete-project').click();
    const requestsBefore = mutations.length;
    await page.keyboard.press('Escape');
    await el('confirm').waitFor({ state: 'hidden' });
    assert.equal(mutations.length, requestsBefore);
    await el('delete-project').click();
    await el('accept-confirm').click();
    await el('feedback').filter({ hasText: '已删除' }).waitFor();
    assert.equal(mutations.at(-1).binding, 'v2');
    await el('undo-remove').click();
    await el('feedback').filter({ hasText: '已恢复' }).waitFor();
    assert.equal(mutations.at(-1).action, 'restore');
    assert.ok(await el('undo-remove').isHidden());
    await el('back').click();
    await connected();
    assert.equal(await el('project').inputValue(), '');
    assert.doesNotMatch(JSON.stringify({ mutations, posted }), /PRIVATE|figma\.com|mastergo\.com|design\.example/);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /PRIVATE|team\/shop|img1/);
    await choose('project', 'web');
    available = false;
    await page.evaluate(s => window.collect(s), figma);
    await el('connection').filter({ hasText: '未连接' }).waitFor();
    available = true;
    await el('reload').click();
    await connected();
    assert.equal(await el('project').inputValue(), ':new');
    await page.evaluate(() => {
      window.mockShortcut = '';
      window.dispatchEvent(new Event('focus'));
    });
    await el('shortcut').filter({ hasText: '未分配' }).waitFor();
    await page.addInitScript(() => Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Windows' } }));
    await page.reload();
    await connected();
    assert.match(await el('submit-keys').innerText(), /Ctrl/);
    projects.push(...Array.from({ length: 24 }, (_, i) => ({
      id: 'retail-' + i, label: '星云零售 · 运营工作台 ' + (i + 1), platform: 'svg', profile: 'inbox',
      binding: 'desk' + i, online: true
    })));
    await el('reload').click();
    await connected();
    await page.setViewportSize({ width: 320, height: 540 });
    await trigger('project').click();
    const filter = page.locator('.uf-filter');
    await filter.fill('无此项目');
    await page.getByText('未找到匹配项').waitFor();
    await filter.fill('零售 23');
    await shot('inbox-dropdown');
    await page.keyboard.press('Enter');
    assert.equal(await el('project').inputValue(), 'retail-22');
    await trigger('project').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    assert.equal(await el('project').inputValue(), 'retail-23');
    await trigger('project').click();
    const bounds = await page.locator('.uf-menu').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 540);
    await page.mouse.click(8, 8);
    assert.equal(await page.locator('.uf-menu').count(), 0);
    assert.equal(await page.locator('select:visible').count(), 0);
    assert.deepEqual(errors, []);
    console.log('SVG inbox popup verified with isolated browser routes, clipboard fixture and project switching.');
  } finally { await browser.close(); }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
