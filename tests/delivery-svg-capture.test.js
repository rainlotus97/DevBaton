const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { artifacts, VERSION, hash, revisionFor } = require('../delivery/protocol.cjs');
const { inbox, workspaceKey, INBOX } = require('../delivery/inbox.cjs');
const { createRunner } = require('../delivery/runner.cjs');
const { captureSvg } = require('../delivery/svg-capture.cjs');
const { validateIR2 } = require('../packages/ir2-core/validator');
const { decodePngRgba } = require('../packages/ir2-core/local-ocr');

function store(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-svg-'));
  const closers = [];
  t.after(async () => {
    for (const fn of closers.reverse()) await fn();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, blobs: artifacts(dir), onCleanup: fn => closers.push(fn) };
}

test('real Web capture writes IR, SVG assets, handoff, full baseline and thumbnail into only the project store', async t => {
  const { blobs, dir } = store(t);
  const svg = fs.readFileSync(path.join(__dirname, '../fixtures/ship-card.svg'), 'utf8');
  const { ref, manifest, rootId } = await captureSvg({ svg, name: ' 船舶卡片 ', platform: 'web' }, blobs);
  assert.equal(ref.version, VERSION);
  assert.equal(ref.type, 'ui-forge/component');
  assert.deepEqual(JSON.parse(blobs.get(ref)), manifest);
  assert.equal(manifest.name, '船舶卡片');
  assert.deepEqual(manifest.checks.map(c => [c.check, c.status]), [
    ['component-source', 'PASS'], ['component-schema', 'PASS'], ['component-runtime', 'NOT_RUN']
  ]);
  const { files } = manifest;
  assert.equal(blobs.get(files.svg).toString(), svg);
  const doc = JSON.parse(blobs.get(files.ir));
  assert.equal(doc.root.id, rootId);
  assert.equal(validateIR2(doc).valid, true);
  assert.equal(JSON.parse(blobs.get(manifest.checks[1].report)).valid, true);
  const blueprint = JSON.parse(blobs.get(files.blueprint));
  assert.equal(blueprint.tree.id, rootId);
  assert.match(JSON.stringify(blueprint.tree), /友联6/);
  assert.ok(blobs.get(files.code.html).toString().includes('data-ir-id="' + rootId + '"'));
  assert.match(blobs.get(files.handoff).toString(), /375/);
  assert.ok(files.assets.length > 0);
  for (const { name, ref } of files.assets) {
    assert.equal(blobs.get(ref).toString(), doc.assets[name.slice(0, -4)].content);
  }
  for (const [file, w, h] of [[files.baseline, 375, 332], [files.preview, 272, 240]]) {
    assert.equal(file.type, 'image/png');
    const { width, height, data } = decodePngRgba(blobs.get(file));
    assert.deepEqual([width, height], [w, h]);
    assert.ok(data.some((v, i) => i % 4 === 3 && v === 255));
  }
  for (const name of fs.readdirSync(dir)) {
    assert.equal(hash(fs.readFileSync(path.join(dir, name))), name);
  }
});

test('MasterGo viewBox-only paste, local use, CSS and Chinese text produce accurate pixels and ArkUI anchors', async t => {
  const { blobs } = store(t);
  const svg = `<?xml version="1.0"?>
    <svg id="master_svg0" viewBox="0 0 64 24">
      <style>.surface {fill:#3844ff}</style>
      <defs><rect id="button" width="64" height="24" class="surface"/></defs>
      <use xlink:href="#button"/>
      <text x="8" y="16" font-size="12">保存</text>
    </svg>`;
  const { manifest: { files }, rootId } = await captureSvg({ svg, platform: 'arkui' }, blobs);
  const doc = JSON.parse(blobs.get(files.ir));
  assert.equal(doc.meta.sourcePlatform, 'mastergo');
  assert.deepEqual(doc.meta.viewport, { width: 64, height: 24, devicePixelRatio: 1 });
  const code = blobs.get(files.code.arkui).toString();
  assert.match(code, /保存/);
  assert.ok(code.includes(".id('ir_" + rootId + "')"));
  assert.deepEqual(files.preview, files.baseline);
  const png = decodePngRgba(blobs.get(files.baseline));
  assert.deepEqual([...png.data.slice(0, 4)], [56, 68, 255, 255]);
});

test('single Figma background keeps a bindable shape while an empty canvas fails validation', async t => {
  const { blobs } = store(t);
  const svg = '<svg id="figma" width="30px" height="30px"><rect width="30" height="30" fill="red"/></svg>';
  const { manifest } = await captureSvg({ svg, platform: 'web' }, blobs);
  const doc = JSON.parse(blobs.get(manifest.files.ir));
  assert.equal(doc.meta.sourcePlatform, 'figma');
  assert.equal(doc.root.children.length, 1);
  assert.equal(validateIR2(doc).valid, true);
  await assert.rejects(captureSvg({ svg: '<svg width="30" height="30"/>', platform: 'web' }, blobs), /IR2/);
});

test('unsafe, malformed or oversized input never contacts a resource or deposits project files', async t => {
  const { blobs, dir } = store(t);
  let count = 0;
  const server = http.createServer((req, res) => { count++; res.end(''); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = 'http://127.0.0.1:' + server.address().port + '/image.png';
  const frame = content => '<svg width="40" height="40">' + content + '</svg>';
  for (const [svg, reason] of [
    ['中'.repeat(5600000), /16 MiB/],
    [frame('<script>fetch("' + url + '")</script>'), /脚本/],
    [frame('<rect onload="alert(1)"/>'), /事件/],
    ['<!DOCTYPE svg>' + frame(''), /声明/],
    [frame('<image href="' + url + '"/>'), /外部链接/],
    [frame('<style>@import "' + url + '";</style>'), /静态样式/],
    [frame('<foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" src="' + url + '"/></foreignObject>'), /网页/],
    [frame('<g id="cycle"><use href="#cycle"/></g>'), /引用过多/],
    [frame('') + frame(''), /格式正确/],
    ['<svg width="8000" height="8000"/>', /像素/]
  ]) await assert.rejects(captureSvg({ svg, platform: 'web' }, blobs), reason);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(count, 0);
});

function workspace(t) {
  const { dir, onCleanup } = store(t);
  const config = { state: dir, project: 'capture', platform: 'web' };
  const blobs = artifacts(path.join(dir, 'artifacts'));
  const open = () => {
    const db = new DatabaseSync(path.join(dir, 'inbox.db'));
    onCleanup(() => db.close());
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
    return db;
  };
  const db = open();
  const local = inbox(db, config, blobs);
  const call = (name, args = {}) => local.tools['inbox_' + name].call(args);
  return { dir, config, blobs, db, open, local, call, onCleanup };
}
const design = { name: '保存', collection: '导航', svg: '<svg width="80" height="28"><rect width="80" height="28" fill="red"/><text x="8" y="20">保存</text></svg>' };

test('add, browse and preview preserve the original SVG up through 16 MiB without compiling', async t => {
  const { call, dir, db, config, blobs, onCleanup } = workspace(t);
  const capture = t.mock.method(require('../delivery/svg-capture.cjs'), 'captureSvg', () => assert.fail('unexpected conversion'));
  const pad = 16 * 1024 * 1024 - Buffer.byteLength(design.svg) - 7;
  const svg = '<!--' + 'x'.repeat(pad) + '-->' + design.svg;
  const { id, duplicate } = call('add', { ...design, svg });
  assert.equal(duplicate, false);
  const preview = call('preview', { id });
  assert.equal(preview.svg === svg, true);
  assert.equal(preview.png, undefined);
  assert.equal(call('list').items[0].id, id);
  const runner = createRunner(db, config, blobs);
  onCleanup(() => runner.close());
  assert.equal((await runner.tools.list_components.call()).bundles[0].items[0].id, id);
  assert.equal((await runner.tools.search_brief_resources.call({ kind: 'design', projectOnly: true })).total, 1);
  assert.equal(capture.mock.callCount(), 0);
  assert.throws(() => call('add', { ...design, svg: svg + ' ' }), /16 MiB/);
  for (const source of [
    '<svg><image href="&#104;ttps://example.invalid/"/></svg>',
    '<svg><style>rect{fill:u<!-- -->rl(https://example.invalid/)}</style></svg>',
    '<svg><script>alert(1)</script></svg>', '<svg onload="x"/>', '<svg/><svg/>',
    '<svg><use href="#self" id="self"/></svg>', '<svg><image href="data:image/svg+xml;base64,AAAA"/></svg>'
  ]) assert.throws(() => call('add', { ...design, svg: source }));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'artifacts')), [hash(svg)]);
});

test('IR lookup and import share one lazy compiler across SQLite connections and retry after failure', async t => {
  const { call, db, config, blobs, open, onCleanup } = workspace(t);
  const compiler = t.mock.method(require('../delivery/svg-capture.cjs'), 'captureSvg', captureSvg);
  compiler.mock.mockImplementationOnce(async () => { throw new Error('browser unavailable'); });
  const { id } = call('add', design);
  const parent = { bundleId: INBOX, itemId: id };
  const runner = createRunner(db, config, blobs);
  onCleanup(() => runner.close());
  const other = inbox(open(), config, blobs);
  const load = () => runner.tools.import_component.call(parent);
  await assert.rejects(load(), /browser unavailable/);
  assert.equal(call('preview', { id }).svg, design.svg);
  const [a, b, lookup] = await Promise.all([load(), other.get(id),
    runner.tools.search_brief_resources.call({ kind: 'ir', parent })]);
  assert.equal(compiler.mock.callCount(), 2);
  assert.deepEqual(a.ref, b.ref);
  assert.ok(lookup.items.some(row => row.ref.node === a.rootId));
  assert.equal(call('preview', { id }).svg, design.svg);
  assert.deepEqual((await inbox(open(), config, blobs).get(id)).ref, a.ref);
  assert.deepEqual(call('manage', { id, name: '另一个名称' }), { updated: 1 });
  const renamed = await load();
  assert.equal(renamed.manifest.name, '另一个名称');
  assert.notEqual(renamed.ref.sha256, a.ref.sha256);
  assert.deepEqual(renamed.manifest.files, a.manifest.files);
  assert.deepEqual(call('manage', { id, remove: true }), { updated: 1 });
  await assert.rejects(load(), /当前项目没有/);
  assert.equal(JSON.parse(blobs.get(a.ref)).name, design.name);
  assert.equal(JSON.parse(blobs.get(a.manifest.files.ir)).root.id, a.rootId);
  assert.equal(compiler.mock.callCount(), 2);
});

test('batch move and removal are all-or-nothing, project scoped, and short IDs survive renaming', async t => {
  const { call, db, config, blobs } = workspace(t);
  const a = call('add', design);
  const b = call('add', { ...design, name: '取消' });
  assert.equal(call('add', design).duplicate, true);
  const before = call('list');
  for (const operation of [{ collection: '移动' }, { remove: true }]) {
    assert.throws(() => call('manage', { ids: [a.id, 'missing'], ...operation }), /当前项目没有/);
    assert.deepEqual(call('list'), before);
  }
  const ids = [a.id, b.id];
  assert.throws(() => call('manage', { ids, name: '错误' }), /只能重命名/);
  assert.throws(() => call('manage', { ids: [a.id, a.id], remove: true }), /重复/);
  assert.throws(() => call('manage', { id: a.id, name: b.name }), /同名/);
  assert.throws(() => call('manage', { id: a.id, remove: true, name: '混合' }), /请选择/);
  assert.deepEqual(call('manage', { ids, collection: '移动' }), { updated: 2 });
  assert.deepEqual(call('list').collections, ['移动']);
  assert.deepEqual(call('manage', { ids: [a.id], name: '已保存' }), { updated: 1 });
  const moved = call('add', { ...design, name: '已保存', collection: '移动' });
  assert.equal(moved.id, a.id);
  assert.equal(moved.duplicate, true);
  const newItem = call('add', design);
  assert.notEqual(newItem.id, a.id);
  const other = inbox(db, { ...config, project: 'another' }, blobs);
  assert.throws(() => other.tools.inbox_manage.call({ id: a.id, remove: true }), /当前项目没有/);
  assert.deepEqual(call('manage', { ids, remove: true }), { updated: 2 });
  assert.deepEqual(call('list').items.map(row => row.id), [newItem.id]);
});

test('legacy rows retain PNG preview and component references without re-rendering', async t => {
  const { call, db, config, blobs, local } = workspace(t);
  const owner = workspaceKey(config);
  const digest = revisionFor([owner, design.collection, design.name, design.svg]);
  const id = 'S-' + digest.slice(0, 10);
  const svg = blobs.put('image/svg+xml', Buffer.from(design.svg));
  const preview = blobs.put('image/png', Buffer.from('legacy-image'));
  const ref = blobs.put('ui-forge/component', { name: design.name, files: { svg, preview } });
  db.prepare('INSERT INTO svg_inbox VALUES(?,?,?,?,?,?,?,?)')
    .run(owner, id, digest, design.collection, design.name, JSON.stringify(ref), 'root', new Date().toISOString());
  assert.equal(call('add', design).duplicate, true);
  assert.deepEqual(call('preview', { id }), { id, png: Buffer.from('legacy-image').toString('base64') });
  assert.deepEqual((await local.get(id)).ref, ref);
  assert.equal(call('manage', { id, collection: '旧组件' }).updated, 1);
  assert.equal((await local.get(id)).rootId, 'root');
});
