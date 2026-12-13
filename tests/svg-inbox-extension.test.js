const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = require('../extensions/svg-inbox/sources.js');

test('Figma deep links and renamed layers use one local file key', () => {
  const keys = ['file', 'design', 'proto', 'board'].map((route, i) => {
    const url = 'https://' + (i % 2 ? 'www.' : '') + 'figma.com/' + route + '/Ab1-2/File' + i + '?node-id=PRIVATE#details';
    const result = source.inspect({ url, title: '运营工作台 – Figma' });
    assert.equal(result.stable, true);
    assert.equal(result.label, '运营工作台');
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|node-id|#details/);
    return result.prefix;
  });
  assert.deepEqual([...new Set(keys)], ['https://www.figma.com/design/Ab1-2']);
  assert.equal(source.inspect({ url: 'https://figma.com/files/teams' }).prefix, '');
  assert.equal(source.inspect({ url: 'https://example.com/figma.com/design/Ab1-2' }).stable, false);
});

test('MasterGo normalizes hash routes and allowlisted identifiers without retaining URL parameters', () => {
  const variants = ['/file/731-a?node_id=PRIVATE', '/#/file/731-a?token=PRIVATE', '/#fileId=731-a&token=PRIVATE',
    '/app?fileId=731-a&token=PRIVATE', '/#!/design?file_id=731-a&node_id=PRIVATE'];
  for (const route of variants) {
    const result = source.inspect({ url: 'https://mastergo.com' + route, title: '标签 - MasterGo' });
    assert.equal(result.prefix, 'https://mastergo.com/file/731-a', route);
    assert.equal(result.label, '标签');
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|[#?]/);
  }
  for (const query of ['?accessToken=456', '?fileId=a%2Fb', '?node_id=731-a']) {
    assert.equal(source.inspect({ url: 'https://mastergo.com/' + query }).prefix, '');
  }
});

test('custom rules use the longest whole path and do not match a host alone', () => {
  for (const url of ['https://shop.example/', 'https://shop.example/app/', 'https://*.example/teams',
    'https://shop.example/items/..', 'file:///home/test.svg', 'chrome://settings/apps', 'not a URL']) {
    assert.throws(() => source.validPrefix(url));
  }
  const prefixes = ['https://shop.example/work', 'https://shop.example/work/doc'];
  const rules = prefixes.map((prefix, id) => ({ prefix, id }));
  const pick = url => source.match(source.inspect({ url }).prefix, rules)?.id;
  assert.equal(source.validPrefix(prefixes[1] + '/?api=PRIVATE#page'), prefixes[1]);
  assert.equal(pick(prefixes[1] + '/layer/10'), 1);
  assert.equal(pick(prefixes[1] + 's'), 0);
  assert.equal(pick('https://shop.example/workspace'), undefined);
  assert.equal(pick('https://shop.example:444/work/doc'), undefined);
  assert.equal(pick('http://shop.example/work/doc'), undefined);
});

function worker(api) {
  let click;
  const script = fs.readFileSync(path.join(__dirname, '../extensions/svg-inbox/launch.js'), 'utf8');
  vm.runInNewContext(script, {
    InboxSource: source, importScripts() {}, setTimeout: fn => queueMicrotask(fn),
    chrome: { ...api, action: { onClicked: { addListener(fn) { click = fn; } }, setBadgeText: async () => {} } }
  });
  return click;
}

test('rapid clicks open one independent window and refresh it with the last explicit source', async () => {
  const opened = [], focused = [], received = [];
  let ready = false;
  const click = worker({
    runtime: { getURL: s => s, async sendMessage(msg) {
      if (!opened.length) throw Error('not running');
      if (!ready) { ready = true; throw Error('listener starting'); }
      received.push(msg.source);
      return { windowId: 71 };
    } },
    windows: { async create(options) { opened.push(options); }, async update(id, options) { focused.push({ id, ...options }); } }
  });
  await Promise.all(['A', 'B', 'C'].map(file => click({ url: 'https://figma.com/design/' + file + '/frame?key=PRIVATE' })));
  assert.equal(opened.length, 1);
  assert.equal(opened[0].type, 'popup');
  assert.ok(focused.some(row => row.id === 71 && row.focused));
  assert.equal(received.at(-1).prefix, 'https://www.figma.com/design/C');
  assert.doesNotMatch(JSON.stringify({ opened, received }), /PRIVATE/);
});

test('if the browser declines a separate window the collector can still open in a tab', async () => {
  let fallback;
  const click = worker({
    runtime: { getURL: s => s, async sendMessage() { throw Error('not running'); } },
    windows: { async create() { throw Error('window denied'); } },
    tabs: { async create({ url }) { fallback = url; } }
  });
  await click({ url: 'https://mastergo.com/app?fileId=6234&key=PRIVATE' });
  assert.match(decodeURIComponent(fallback), /mastergo.com\/file\/6234/);
  assert.doesNotMatch(fallback, /PRIVATE/);
});
