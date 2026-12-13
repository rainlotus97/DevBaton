// Use the actual bridge, MCP session and compiled card. Replace only the project
// registry, clipboard and desktop chat host. No real repositories or model calls.
const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
const { launchBrowser } = require('../../packages/verifier/playwright-collector');
const { bridge, session, uri, mimeType } = require('../desktop.cjs');
const { INBOX } = require('../inbox.cjs');

// Render small example product screens in memory at the inbox preview resolution.
function thumbnails() {
  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 240;
  const ctx = canvas.getContext('2d');
  const box = (x, y, w, h, color, r = 5) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  };
  const label = (text, x, y, size = 12, color = '#142043') => {
    ctx.font = '600 ' + size + 'px sans-serif';
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  };
  return ['数据概览', '渠道分析', '订单明细', '提醒设置', '热销排行', '销售趋势'].map((title, i) => {
    const accent = ['#365cf5', '#6349df', '#0f8f87', '#1367ca', '#6557db', '#007f89'][i];
    box(0, 0, 360, 240, '#eff3fa', 0);
    box(0, 0, 48, 240, '#16264b', 0);
    box(13, 14, 22, 22, '#7392ff', 6);
    label('N', 18, 30, 15, 'white');
    for (let j = 0; j < 4; j++) {
      if (i === j) box(8, 54 + j * 34, 32, 28, accent);
      box(18, 62 + j * 34, 12, 12, i === j ? 'white' : '#8295bf', 3);
    }
    label(title, 64, 29, 16);
    box(268, 12, 76, 24, accent);
    label(i === 3 ? '保存设置' : '最近 7 天', 283, 28, 11, 'white');
    if (i === 4) {
      box(64, 46, 280, 181, 'white');
      ['家电', '服装', '数码', '美妆', '运动'].forEach((text, j) => {
        label(text, 80, 74 + 33 * j);
        box(122, 63 + 33 * j, 198, 12, '#eff3fa');
        box(122, 63 + 33 * j, 188 - 32 * j, 12, j < 2 ? accent : '#ada9f8');
      });
    } else if (i === 5) {
      box(64, 46, 280, 181, 'white');
      label('成交额', 80, 70, 12, '#697c9a');
      label('¥ 284,350', 80, 102, 24);
      for (let j = 0; j < 4; j++) box(80, 123 + j * 29, 248, 1, '#e9edf4');
      [accent, '#83adff'].forEach((color, k) => {
        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.lineWidth = 5;
        [27, 38, 34, 62, 38, 49, 67, 53, 72, 82].forEach((v, j) =>
          ctx.lineTo(80 + j * 27, 210 - (k ? v * .45 : v)));
        ctx.stroke();
      });
    } else if (i < 2) {
      for (let k = 0; k < 2; k++) {
        const x = 64 + 146 * k;
        box(x, 46, 134, 58, 'white');
        label(k ? '转化率' : '活跃用户', x + 12, 65, 11, '#697c9a');
        label(k ? '8.36%' : '26,814', x + 12, 90, 20);
        box(x + 99, 73, 22, 14, k ? '#a8ebd6' : '#bcd0ff');
      }
      box(64, 115, 280, 112, 'white');
      if (i === 0) {
        [32, 47, 38, 51, 65, 49, 68, 89, 72, 80, 62, 90].forEach((v, j) =>
          box(80 + j * 21, 216 - v, 14, v, j % 3 ? accent : '#9fb8ff', 3));
      } else {
        [accent, '#42c8bb', '#abbdfa'].forEach((color, j) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = 18;
          ctx.beginPath();
          ctx.arc(136, 171, 36, [0, 3.12, 5.05][j], [3.04, 4.96, 6.2][j]);
          ctx.stroke();
          box(219, 141 + j * 24, 10, 10, color, 3);
          label(['直接访问', '内容推荐', '外部链接'][j], 240, 151 + j * 24);
        });
      }
    } else {
      box(64, 46, 280, 181, 'white');
      ['订单更新', '库存变更', '客户评价', '退款申请', '报表生成'].forEach((text, j) => {
        const y = 60 + 35 * j;
        box(78, y, 16, 16, ['#d0daff', '#bdece4', '#ffe0ac'][j % 3]);
        label(i === 2 ? 'NO. 62410' + j : text, 105, y + 13);
        if (i === 2) {
          label('¥ ' + (180 + j * 10), 200, y + 12, 11);
          box(276, y - 2, 54, 20, '#dcf8ed');
          label('已支付', 287, y + 12, 10, accent);
        } else {
          box(292, y, 34, 17, j % 3 ? '#d8e0ed' : accent, 9);
          box(j % 3 ? 294 : 311, y + 2, 13, 13, 'white', 7);
        }
      });
    }
    return canvas.toDataURL('image/png').split(',')[1];
  });
}

const group = '运营工作台';
const webIds = ['S-63cf31ac10', 'S-348ad0eebb', 'S-9876cf40f2', 'S-0be47caf42', 'S-726a3ed5b2', 'S-6d8058ca01'];
const otherId = 'S-71bf3aed00';
function fakeRegistry(images, created) {
  const projects = [
    { id: 'web', label: '星云零售', platform: 'web', online: true },
    { id: 'ohos', label: '门店助手', platform: 'arkui', online: true },
    { id: 'studio', label: '产品原型', platform: 'svg', profile: 'inbox', online: true }
  ];
  const web = ['数据概览', '渠道分析', '订单明细', '提醒设置', '热销排行', '销售趋势']
    .map((name, i) => ({ id: webIds[i], name, collection: group }));
  web.push({ id: 'S-30dd7be760', name: '归档页', collection: '历史版本' });
  const ohos = [{ id: otherId, name: '移动端设置', collection: '门店端' }];
  const studio = web.map((row, i) => ({ ...row, id: 'S-730000000' + i, svg:
    '<svg viewBox="0 0 360 240"><image width="360" height="240" xlink:href="data:image/png;base64,' +
      images[i % images.length] + '"/></svg>' }));
  return {
    list: async () => projects,
    async resolve(id) {
      assert.ok(projects.some(p => p.id === id), 'Unknown project ' + id);
      const items = id === 'web' ? web : id === 'studio' ? studio : ohos;
      return { id, info: projects.find(p => p.id === id), async call(tool, args = {}) {
        if (tool === 'list_briefs') return { briefs: id === 'web' ? Array.from({ length: 14 }, (_, i) =>
          ({ id: 'history-' + i, title: '历史需求 ' + (i+1) + ' · 销售数据筛选与汇总', version: i + 1 })) : [] };
        if (tool === 'inbox_list') {
          const matches = items.filter(x => (!args.collection || x.collection === args.collection) &&
            [x.id, x.name, x.collection].join(' ').includes(args.query || ''));
          return { total: matches.length, collections: [...new Set(items.map(x => x.collection))],
            items: matches.map(({svg, ...row}) => row) };
        }
        if (tool === 'inbox_preview') {
          const index = items.findIndex(x => x.id === args.id);
          assert.ok(index >= 0, 'Cross-project preview');
          if (id === 'studio') return { id: args.id, svg: items[index].svg };
          return { id: args.id, png: images[index % images.length] };
        }
        if (tool === 'inbox_manage') {
          for (const key of args.ids) {
            const i = items.findIndex(row => row.id === key);
            assert.notEqual(i, -1);
            if (args.remove) items.splice(i, 1);
            else if (args.name) items[i].name = args.name;
            else items[i].collection = args.collection;
          }
          return { updated: args.ids.length };
        }
        if (tool === 'inbox_add') {
          assert.equal(id, 'web');
          assert.ok(args.svg.startsWith('<svg'));
          items.push({ ...args, id: 'S-3800000001' });
          return items.at(-1);
        }
        if (tool === 'search_brief_resources') {
          assert.notEqual(id, 'studio');
          return { items: [], total: 0 };
        }
        if (tool === 'create_brief') {
          const sources = args.input.designs.map(({ bundleId, itemId, use }, i) => {
            assert.equal(bundleId, INBOX);
            const found = items.find(x => x.id === itemId);
            assert.ok(found, 'Cross-project selection');
            return { name: found.name, type: use || 'auto', id: 'ui' + (i + 1) };
          });
          const briefId = 'brief-' + id + '-' + (created.length + 1);
          created.push({ id, briefId, input: args.input });
          return { briefId, title: args.input.note, version: 1, original: { sources } };
        }
        throw new Error('Unexpected project operation ' + tool);
      } };
    }
  };
}

async function embedded(page, registry, messages, calls) {
  const dispatch = session(registry);
  let id = 0;
  const rpc = async (method, params) => {
    const out = await dispatch({ id: ++id, jsonrpc: '2.0', method, params });
    assert.ok(!out.error && !out.result?.isError, JSON.stringify(out.error || out.result?.content));
    return out.result;
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'fixture', version: '1' },
    capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } } });
  const { tools } = await rpc('tools/list', {});
  assert.equal(tools.find(t => t.name === 'open_workspace')._meta.ui.resourceUri, uri);
  assert.deepEqual(tools.find(t => t.name === 'design_preview')._meta.ui.visibility, ['app']);
  const launch = await rpc('tools/call', { name: 'open_workspace', arguments: {} });
  const [card] = (await rpc('resources/read', { uri })).contents;
  assert.equal(card.mimeType, mimeType);
  await page.exposeFunction('desktopHost', async packet => {
    const { method, id, params } = packet;
    calls.push(method === 'tools/call' ? params.name : method);
    if (method === 'ui/notifications/initialized') {
      return { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: launch };
    }
    if (id === undefined) return;
    if (method === 'tools/call') {
      const result = await dispatch(packet);
      if (params.name === 'design_preview') {
        assert.ok(result.result._meta.png || result.result._meta.svg);
        assert.deepEqual(result.result.structuredContent, { id: params.arguments.id });
        assert.doesNotMatch(JSON.stringify(result.result.content), /iVBOR|<svg/);
      }
      return result;
    }
    if (method === 'ui/initialize') return { jsonrpc: '2.0', id, result: {
      protocolVersion: params.protocolVersion, hostInfo: { name: 'fixture', version: '1' },
      hostCapabilities: { serverTools: {}, message: { text: {} } },
      hostContext: { theme: 'light', displayMode: 'inline', locale: 'zh-CN' }
    } };
    if (method === 'ui/message') {
      messages.push(params);
      return { jsonrpc: '2.0', id, result: {} };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported method ' + method } };
  });
  await page.setContent('<style>body{margin:0} iframe{border:0;display:block;width:100%;height:100vh}</style>');
  await page.evaluate(html => {
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts';
    window.addEventListener('message', async event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== '2.0') return;
      const response = await window.desktopHost(event.data);
      if (response) frame.contentWindow.postMessage(response, '*');
    });
    // Sandboxed srcdoc does not inherit the host's mocked navigator. Supply
    // the platform before the untouched MCP bundle runs.
    const platform = `<script>
      Object.defineProperty(navigator, 'platform', { value: 'Win32' });
      Object.defineProperty(navigator, 'userAgentData', { value: {platform:'Windows'} });
    </script>`;
    frame.srcdoc = html.replace('<head>', '<head>' + platform);
    document.body.append(frame);
  }, card.text);
  return page.frameLocator('iframe');
}

const combo = (card, id) => card.locator('button.uf-select[role=combobox][data-select="' + id + '"]');
const menuItem = (card, value) => card.locator('.uf-options [role=option][data-value="' + value + '"]');

async function choose(card, id, value) {
  const trigger = combo(card, id);
  await trigger.click();
  const option = menuItem(card, value);
  await option.waitFor();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  const fits = await option.evaluate(item => {
    const bounds = item.closest('.uf-options').getBoundingClientRect();
    return bounds.left >= -1 && bounds.top >= -1 && bounds.right <= window.innerWidth + 1 &&
      bounds.bottom <= window.innerHeight + 1;
  });
  assert.ok(fits, id + ' menu is clipped');
  await option.click();
  assert.equal(await card.locator('#' + id).inputValue(), value);
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
}

async function exercise(page, card, created, messages) {
  const el = name => card.locator('#' + name);
  const designs = card.locator('button[data-design]');
  const tile = name => designs.filter({ hasText: name });
  const layout = async () => {
    for (const width of [320, 760]) {
      await page.setViewportSize({ width, height: 750 });
      const size = await card.locator('body').evaluate(body => ({
        viewport: body.ownerDocument.defaultView.innerWidth,
        content: body.ownerDocument.documentElement.scrollWidth
      }));
      assert.equal(size.viewport, width);
      assert.ok(size.content <= width, JSON.stringify(size));
    }
  };
  const before = created.length;
  await card.locator('#project option[value="web"]').waitFor({ state: 'attached' });
  assert.equal(await el('project').inputValue(), '');
  assert.ok(await el('board').isHidden());
  if (messages) {
    const project = combo(card, 'project');
    await project.press('Enter');
    await menuItem(card, 'web').waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    assert.equal(await el('project').inputValue(), '');
    await choose(card, 'project', 'web');
  } else {
    await card.locator('[data-select-project="web"]').click();
    await card.locator('#newAction summary').click();
    await el('startBrief').click();
  }
  await tile('归档页').waitFor();
  await choose(card, 'collection', group);
  await tile('归档页').waitFor({ state: 'detached' });
  await tile('数据概览').click();
  await tile('渠道分析').click();
  const previews = card.locator('button[data-design] img[src^="data:image/png;"]');
  await previews.nth(webIds.length - 1).waitFor();
  await previews.evaluateAll(images => Promise.all(images.map(img => img.decode())));
  const use = 'purpose-' + webIds[0];
  await combo(card, use).press('Enter');
  await menuItem(card, 'page').waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await el(use).inputValue(), 'page');
  await combo(card, 'brief').click();
  await card.locator('.uf-filter').fill('历史需求 13');
  await menuItem(card, 'history-12').click();
  assert.equal(await el('brief').inputValue(), 'history-12');
  assert.ok(await el('note').isHidden());
  await choose(card, 'brief', '');
  assert.equal(await el(use).inputValue(), 'page');
  assert.equal(await card.locator('select:visible').count(), 0);
  const document = Buffer.from('记住本次选择的时间范围，切换页面不重置。');
  await el('files').setInputFiles({ name: '筛选规则.md', mimeType: 'text/markdown', buffer: document });
  await el('note').fill('概览和渠道分析共用日期筛选，切换时保留已选范围。');
  await layout();
  assert.equal(created.length, before);
  await el('handoff').click();
  await el('receipt').waitFor();
  assert.equal(created.length, before + 1);
  const item = created.at(-1);
  assert.equal(item.id, 'web');
  assert.deepEqual(item.input.designs.map(d => d.itemId).sort(), webIds.slice(0, 2).sort());
  assert.equal(item.input.designs.find(d => d.itemId === webIds[0]).use, 'page');
  assert.deepEqual(item.input.files, [{ name: '筛选规则.md', base64: document.toString('base64') }]);
  assert.match(item.input.note, /共用日期筛选/);
  let text;
  if (messages) {
    assert.equal(messages.length, 1);
    assert.equal(messages[0].role, 'user');
    text = messages[0].content.find(row => row.type === 'text').text;
  } else {
    await el('prompt').waitFor();
    text = await el('prompt').inputValue();
    await el('copy').click();
    assert.equal(await page.evaluate(() => window.clipboardText), text);
  }
  assert.ok(text.includes(item.briefId) && text.includes('web'), text);
  assert.doesNotMatch(text, /iVBOR|data:image/);
  await layout();
  if (messages) await choose(card, 'project', 'ohos');
  else {
    await el('switchProject').click();
    await card.locator('[data-select-project="ohos"]').click();
  }
  await tile('移动端设置').waitFor();
  assert.equal(await designs.count(), 1);
  assert.equal(await el('note').inputValue(), '');
  assert.equal(await card.locator('#picks .chip').count(), 0);
  assert.ok(await el('receipt').isHidden());
  assert.ok(await el('handoff').isDisabled());
  await tile('移动端设置').click();
  await el('handoff').click();
  await el('receipt').waitFor();
  assert.equal(created.length, before + 2);
  assert.equal(created.at(-1).id, 'ohos');
  assert.deepEqual(created.at(-1).input.designs.map(d => d.itemId), [otherId]);
  assert.deepEqual(created.at(-1).input.files, []);
}

async function organize(page, card, created, messages) {
  const el = id => card.locator('#' + id);
  const designs = card.locator('button[data-design]');
  const tile = name => designs.filter({ hasText: name });
  const before = created.length;
  if (messages) {
    await choose(card, 'project', 'studio');
    await tile('归档页').waitFor();
    await choose(card, 'collection', group);
  }
  await tile('数据概览').waitFor();
  assert.equal(await el('project').inputValue(), 'studio');
  assert.equal(await el('collection').inputValue(), group);
  assert.equal(await designs.count(), 6);
  assert.ok(await card.locator('[data-kind="case"]').isHidden());
  assert.ok(await card.locator('[data-kind="document"]').isHidden());
  assert.ok(await combo(card, 'brief').isHidden());
  assert.match(await el('capture').innerText(), messages ? /Alt \+ Shift/ : /⌥/);
  const previews = card.locator('button[data-design] img[src^="data:image/svg+xml"]');
  await previews.nth(5).waitFor();
  await previews.evaluateAll(images => Promise.all(images.map(img => img.decode())));
  assert.equal(await card.locator('#grid svg').count(), 0);
  await page.setViewportSize({ width: 320, height: 680 });
  await card.getByRole('button', { name: '预览 数据概览' }).click();
  await el('zoom').waitFor();
  await el('full').evaluate(img => img.decode());
  await el('scale').click();
  assert.ok(await el('canvas').evaluate(c => c.scrollWidth > c.clientWidth));
  await el('forward').click();
  assert.equal(await el('zoomTitle').innerText(), '渠道分析');
  await el('closeZoom').click();
  assert.equal(await el('picks').locator('.chip').count(), 0);
  await tile('数据概览').click();
  await tile('渠道分析').click();
  assert.ok(await el('rename').isDisabled());
  if (messages) await el('note').fill('这两页共用筛选条件，返回概览时保留时间范围。');
  assert.ok(await card.locator('body').evaluate(body => body.ownerDocument.documentElement.scrollWidth <= 320));
  if (!messages) {
    await page.setViewportSize({ width: 960, height: 800 });
    await card.locator('main').screenshot({ path: path.resolve(__dirname, '../../reports/workspace/desktop-organize.png'), animations: 'disabled' });
  }
  await el('move').click();
  const edit = el('editValue');
  assert.equal(await edit.getAttribute('role'), 'combobox');
  assert.ok(await edit.evaluate(input => !input.list));
  await edit.fill('历史');
  await menuItem(card, '历史版本').waitFor();
  await edit.press('ArrowDown');
  await edit.press('Enter');
  assert.equal(await edit.inputValue(), '历史版本');
  assert.ok(await el('change').isVisible());
  await el('cancelChange').click();
  await el('move').click();
  await el('editValue').fill('筛选联动');
  await el('confirmChange').click();
  await el('change').waitFor({ state: 'hidden' });
  await tile('数据概览').waitFor();
  assert.equal(await el('collection').inputValue(), '筛选联动');
  assert.equal(await designs.count(), 2);
  await tile('渠道分析').click();
  await el('rename').click();
  await el('renameValue').fill('概览首页');
  await el('confirmChange').click();
  await tile('概览首页').waitFor();
  await el('remove').click();
  assert.match(await el('removeWarning').innerText(), /快照/);
  await el('cancelChange').click();
  assert.equal(await designs.count(), 2);
  await el('remove').click();
  await el('confirmChange').click();
  await el('change').waitFor({ state: 'hidden' });
  await tile('渠道分析').waitFor();
  assert.equal(await designs.count(), 1);
  assert.ok(await el('handoff').isDisabled());
  await tile('渠道分析').click();
  if (messages) {
    await el('note').press(messages ? 'Control+Enter' : 'Meta+Enter');
    await el('receipt').waitFor();
    const prompt = await el('prompt').inputValue();
    assert.match(prompt, /studio.*S-7300000001/);
    assert.doesNotMatch(prompt, /S-7300000000|iVBOR|<svg/);
    assert.equal(created.length, before);
    if (messages) assert.equal(messages.length, 2);
    await el('reset').click();
    assert.match(await el('note').inputValue(), /筛选条件/);
  } else {
    await el('handoff').click();
    const prompt = await page.evaluate(() => window.clipboardText);
    assert.match(prompt, /studio.*S-7300000001/);
    assert.doesNotMatch(prompt, /S-7300000000|iVBOR|<svg/);
    assert.equal(created.length, before);
    await el('useBrief').click();
    await el('note').fill('这两页共用筛选条件，返回概览时保留时间范围。');
    await combo(card, 'target').click();
    await menuItem(card, 'web').hover();
    await card.locator('main').screenshot({ path: path.resolve(__dirname, '../../reports/workspace/desktop-menu.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    assert.equal(await el('target').inputValue(), '');
  }
  await choose(card, 'target', 'web');
  await el('files').setInputFiles({ name: '订单.md', mimeType: 'text/markdown', buffer: Buffer.from('已确认') });
  await choose(card, 'target', '');
  assert.equal(await el('handoff').isDisabled(), !!messages); // Local briefs can save documents.
  await choose(card, 'target', 'web');
  assert.ok(await el('handoff').isEnabled());
  if (messages) assert.deepEqual(page.viewportSize(), { width: 320, height: 680 });
  await el('handoff').scrollIntoViewIfNeeded();
  await el('handoff').click();
  await el('receipt').waitFor();
  assert.equal(created.length, before + 1);
  const target = created.at(-1);
  assert.equal(target.id, 'web');
  assert.equal(target.input.files[0].name, '订单.md');
  assert.deepEqual(target.input.designs.map(row => row.itemId), ['S-3800000001']);
  const text = messages ? messages.at(-1).content[0].text : await el('prompt').inputValue();
  assert.ok(text.includes(target.briefId) && text.includes('"projectId":"web"'), text);
}

async function verify() {
  const browser = await launchBrowser(chromium);
  const created = [], calls = [], messages = [], errors = [];
  let server, page;
  try {
    const makePage = async (standalone = false) => {
      const p = await browser.newPage({ viewport: { width: 760, height: 750 }, reducedMotion: 'reduce' });
      p.setDefaultTimeout(10000);
      p.on('pageerror', error => errors.push(error.message));
      if (standalone) await p.addInitScript(() => {
        Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
        Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'macOS' }, configurable: true });
      });
      await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async text => { window.clipboardText = text; }
      } }));
      return p;
    };
    page = await makePage(true);
    const images = await page.evaluate(thumbnails);
    const registry = fakeRegistry(images, created);
    server = bridge(registry, 0);
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + '/');
    await exercise(page, page, created);
    await page.goto(origin + '/?projectId=studio&collection=' + encodeURIComponent(group));
    await organize(page, page, created);
    await page.close();
    page = await makePage();
    await page.route('**/*', route => { errors.push('Unexpected iframe fetch ' + route.request().url()); return route.abort(); });
    // Give the host a concrete origin before creating a sandboxed srcdoc guest.
    await page.route(origin + '/host', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Host</title>' }));
    await page.goto(origin + '/host');
    const frame = await embedded(page, fakeRegistry(images, created), messages, calls);
    await exercise(page, frame, created, messages);
    await organize(page, frame, created, messages);
    for (const method of ['ui/initialize', 'ui/notifications/initialized', 'design_catalog', 'design_preview', 'design_manage', 'compose_brief', 'ui/message']) {
      assert.ok(calls.includes(method), method + ' missing from host calls');
    }
    assert.equal(messages.length, 3);
    assert.ok(messages.at(-1).content[0].text.includes(created.at(-1).briefId));
    assert.deepEqual(errors, []);
    console.log('Verified desktop card, keyboard menus and pointer handoff over HTTP and a sandboxed MCP iframe, including 320×680.');
  } catch (error) {
    if (page && !page.isClosed()) {
      console.error(errors, calls, (await page.frames().at(-1).locator('body').innerText()).slice(0, 1800));
    }
    throw error;
  } finally {
    server?.closeAllConnections();
    server?.close();
    await browser.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
