const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright-core');
const { artifacts, hash, json } = require('../delivery/protocol.cjs');
const { captureSvg } = require('../delivery/svg-capture.cjs');
const { planningTools } = require('../delivery/planning.cjs');
const { launchBrowser, parseSvgAndCaptureGroundTruth } = require('../packages/verifier/playwright-collector');
const { decodePng } = require('../packages/verifier/png-diff');
const { emitCompactBlueprint } = require('../packages/emitters/handoff-emitter');
const { foldRepeatedSubtrees } = require('../packages/ir2-core/layout-normalizer');
const { region, summary, textPage, tokenEstimate, delta } = require('../packages/ir2-core/design-context');
const labels = require('../fixtures/design-v3/labels.cjs');

function temporaryStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-design-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return artifacts(dir);
}

test('catalog reads the artboard size and group names before any browser conversion', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { inbox } = require('../delivery/inbox.cjs');
  const { tools } = inbox(db, { project:'light', platform:'web' }, temporaryStore(t));
  const svg = '<svg viewBox="0 0 120 42"><g id="button"><rect width="100" height="32"/></g></svg>';
  tools.inbox_add.call({ name:'按钮', collection:'base', svg });
  const item = tools.inbox_list.call({}).items[0];
  assert.deepEqual(item.size, [120, 42]);
  assert.deepEqual(item.groups, ['button']);
  assert.equal(db.prepare('SELECT count(*) n FROM svg_compiled').get().n, 0);
});

test('real importer and verifier agree on normalized IR, original pixels, mixed spans and cache', async t => {
  const blobs = temporaryStore(t);
  const svg = labels.find(c => c.name === 'mixed').svg.replace('<text', '<!-- keep original --><text');
  const first = await captureSvg({ svg, platform: 'web' }, blobs);
  const next = await captureSvg({ svg, platform: 'arkui' }, blobs);
  assert.equal(next.cacheHit, true);
  const { files } = first.manifest;
  assert.equal(files.ir.sha256, next.manifest.files.ir.sha256);
  assert.deepEqual(JSON.parse(blobs.get(files.summary)).facts.text, ['电压220V']);
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const { irDoc, groundTruthPng } = await parseSvgAndCaptureGroundTruth(browser, svg);
  assert.equal(hash(json(irDoc)), files.ir.sha256);
  assert.equal(hash(groundTruthPng), files.baseline.sha256);
  assert.equal(blobs.get(files.svg).toString(), svg);
  const preprocess = { stripComments:false, ocr:false, snapToGrid:true };
  const custom = await captureSvg({ svg, platform:'web', design:{ preprocess } }, blobs);
  assert.equal(custom.cacheHit, false);
  const customVerify = await parseSvgAndCaptureGroundTruth(browser, svg, 'svg', preprocess);
  assert.equal(hash(json(customVerify.irDoc)), custom.manifest.files.ir.sha256);
  assert.equal(hash(customVerify.groundTruthPng), files.baseline.sha256);
  await assert.rejects(parseSvgAndCaptureGroundTruth(browser, '<svg><script/></svg>'), /脚本/);
});

test('L1 does not leak code or vectors, L2 preserves varying text, status and false states', () => {
  const root = { id: 'list', type: 'Column', children: ['温度', '压力', '电流'].map((label, i) => ({
    id: 'row' + i, type: 'Row', meta: { selected: i === 0 }, children: [
      { id: 'label' + i, type: 'Text', text: { content: label, style: {
        fill: { color: { value: i === 1 ? '#ff3300' : '#888888' } } } } },
      { id: 'ind' + i, type: 'Vector', assetId: 'icon', meta: { interactive: { defaultChecked: i === 2 } } }
    ]
  })) };
  const ir = { root, assets: { icon: { content: '<svg>SECRET</svg>' } } };
  foldRepeatedSubtrees(root);
  const old = JSON.stringify(ir);
  const compact = emitCompactBlueprint(ir);
  assert.equal(compact.tree.children.length, 1);
  assert.equal(compact.tree.variants.length, 2);
  assert.match(JSON.stringify(compact.tree.variants), /压力/);
  assert.match(JSON.stringify(compact.tree.variants), /#ff3300/);
  assert.match(JSON.stringify(compact.tree.variants), /selected"\],false/);
  assert.match(JSON.stringify(compact.tree.variants), /defaultChecked"\],true/);
  const component = region(ir, root.id);
  assert.equal(component.styles.length, 2);
  assert.deepEqual(summary(ir).facts.text, ['温度', '压力', '电流']);
  assert.doesNotMatch(JSON.stringify([component, summary(ir)]), /SECRET/);
  const expanded = region(ir, root.id, { compression: { foldRepeaters:false, deduplicateStyles:false, externalizeVectors:false } });
  assert.equal(expanded.inferredLayout.children.length, 3);
  assert.match(JSON.stringify(expanded), /SECRET/);
  assert.equal(JSON.stringify(ir), old);
  const changed = structuredClone(ir);
  changed.root.children[1].children[0].text.content = '液压';
  assert.deepEqual(delta(ir, changed).changed, [{ id: 'label1', text: '液压' }]);
});

test('desktop source reads are pinned, cropped from original pixels, paginated and metered per brief', async t => {
  const blobs = temporaryStore(t);
  const svg = labels.find(c => c.name === 'trend').svg;
  const current = await captureSvg({ name:'趋势', svg, platform:'web' }, blobs);
  const previous = await captureSvg({ name:'趋势旧版', svg:svg.replace('08:00', '06:00'), platform:'web' }, blobs);
  const db = new DatabaseSync(':memory:');
  const config = { repo:path.join(__dirname, '..'), project:'design-test', platform:'web',
    v3: { design: { budget: { summaryTokens:600, componentTokens:120 } } } };
  const planning = planningTools(db, config, blobs, {
    importComponent: async (_, id) => id === 'new' ? current : previous
  });
  t.after(() => { planning.close(); db.close(); });
  const tools = planning.tools;
  const { briefId, version } = await tools.create_brief.call({ input:{ designs:[{ itemId:'new' },{ itemId:'old' }] } });
  const key = { briefId, version };
  const bound = await tools.brief_context.call(key);
  assert.doesNotMatch(JSON.stringify(bound.sources), /<svg|base64|<!DOCTYPE|assetId|boundingBox/);
  assert.equal(bound.designUsage.sources, 2);
  const page = JSON.parse(bound.sources[0].preview);
  const node = page.inferred.roles.find(([, kind]) => kind === 'line_area')[0];
  const read = async (detail, args = {}) => tools.read_brief_source.call({ ...key, detail, sourceId:'ui1', ...args });
  let text = '', offset = 0;
  do {
    const part = await read('region', { node, offset });
    assert.ok(tokenEstimate(part.text) <= 120);
    text += part.text;
    offset = part.next;
  } while (offset !== null);
  const data = JSON.parse(text);
  assert.ok(data.inferredLayout.observed.labels.includes('08:00'));
  assert.ok(data.inferredRoles[0].confirm.includes('interaction'));
  const image = await read('crop', { node });
  const crop = decodePng(Buffer.from(image.base64,'base64'));
  assert.equal(crop.width, image.box[2]);
  assert.ok(crop.width < 320 && crop.height < 200);
  const baseline = decodePng(blobs.get(current.manifest.files.baseline));
  for (let y = 0; y < crop.height; y++) {
    const pos = 4 * ((y + image.box[1]) * baseline.width + image.box[0]);
    assert.deepEqual(crop.pixels.subarray(4*y*crop.width, 4*(y+1)*crop.width), baseline.pixels.subarray(pos,pos+4*crop.width));
  }
  assert.ok(JSON.parse((await read('delta', { compareSourceId:'ui2' })).text).changed.some(row => row.id === node));
  assert.equal((await read('svg')).text, svg);
  assert.match((await read('starter')).text, /data-ir-id/);
  const usage = await read('metrics');
  assert.equal(usage.reads.crop, 1);
  assert.equal(usage.reads.summary, 2);
  assert.ok(usage.textBytes > Buffer.byteLength(text) && usage.imageBytes > 0 && usage.cacheHits >= 1);
  await assert.rejects(read('crop', { node:'invalid' }), /坐标/);
  await assert.rejects(read('delta', { compareSourceId:'unbound' }), /绑定/);
  await assert.rejects(read('ir', { version:version + 1 }), /更新/);
});

test('unverified sensitive OCR stays a request for confirmation, separate from native text', () => {
  const { applyVlmPatch } = require('../packages/ir2-core/vlm-bridge');
  const ir = { root: { id:'metric', type:'Text', layout:{}, meta:{ needsOcr:true },
    text:{ style:{}, fallbackGlyphAssetId:'glyph' } } };
  const guess = { source:'scanner', version:'v2', confidence:0.5, content:'123.4%' };
  const pending = applyVlmPatch(ir, { metric:guess });
  assert.equal(pending.updatedCount, 0);
  assert.equal(pending.doc.root.meta.ocr.requiresConfirmation, true);
  assert.doesNotMatch(JSON.stringify(pending.doc), /123.4/);
  const checked = applyVlmPatch(pending.doc, { metric:{ ...guess, confirmed:true } });
  assert.equal(checked.doc.root.text.content, guess.content);
  assert.deepEqual(summary(checked.doc).facts.text, []);
  const reading = region(checked.doc, 'metric');
  assert.equal(reading.inferredRoles[0].version, 'v2');
  assert.equal(reading.inferredLayout.glyph, 'glyph');
});

test('text paging preserves surrogate pairs and rejects invalid offsets', () => {
  const text = '😀船速9.2kt'.repeat(57);
  let offset = 0, value = '';
  do {
    const part = textPage(text, offset, 20);
    assert.equal(part.text.isWellFormed(), true);
    offset = part.next;
    value += part.text;
  } while (offset !== null);
  assert.equal(value, text);
  assert.throws(() => textPage(text, 1, 100), /起点/);
});

test('benchmark pins the four original SVGs and tracks labelled synthetic designs separately', () => {
  const baseline = require('../fixtures/design-v3/baseline.json');
  assert.equal(baseline.fixtures.length, 4);
  for (const record of baseline.fixtures) {
    assert.equal(hash(fs.readFileSync(path.join(__dirname, '..', 'fixtures', record.file))), record.svgSha256);
    assert.ok(record.summaryEstimate < record.blueprintEstimate / 2);
    assert.ok(record.summaryEstimate <= 600);
  }
  assert.equal(baseline.labels.synthetic, labels.length);
  assert.ok(new Set(labels.map(c => c.svg)).size >= 30);
});

test('large outlined designs retain bounded local OCR hints without promoting guesses to facts', async t => {
  const local = require('../packages/ir2-core/local-ocr');
  const calls = t.mock.method(local, 'recognizeGlyphCrops', async crops => ({
    engine: 'fixture', texts: Object.fromEntries(crops.map(c=>[c.id,'保存成功']))
  }));
  const path = labels.find(c=>c.name==='outline').svg.match(/<path .*?\/>/)[0];
  const rows = Array.from({length:70}, (_,i) =>
    path.replace('outlined_cn','outline_'+i).replace('<path ', '<path transform="translate(0 '+(i*36)+')" '));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="2520">'+rows.join('')+'</svg>';
  const browser = await launchBrowser(chromium);
  t.after(()=>browser.close());
  const { irDoc } = await parseSvgAndCaptureGroundTruth(browser,svg);
  const nodes = [...require('../packages/ir2-core/design-context').indexNodes(irDoc).values()].map(x=>x.node);
  assert.ok(nodes.filter(x=>x.meta?.needsOcr).length>64);
  const selected = nodes.filter(x=>x.meta?.ocr);
  assert.equal(selected.length,64);
  assert.ok(calls.mock.calls[0].arguments[0].length <= 64);
  selected[0].meta.ocr = {candidate:'92.5%',sensitive:true};
  selected[1].meta.ocr = {candidate:'▽!?'};
  assert.ok(!JSON.stringify(summary(irDoc)).includes('▽!?'));
  const page=summary(irDoc);
  assert.deepEqual(page.facts.text,[]);
  assert.equal(page.inferred.roles.filter(row=>row[1]==='ocr-unverified' && row[2]==='保存成功').length,1);
  assert.doesNotMatch(JSON.stringify(page),/92.5%/);
});

test('equivalent SVG structures resolve a symbol viewBox, CSS, inherited paint, nested transforms and mixed text', async t => {
  const browser = await launchBrowser(chromium);
  t.after(()=>browser.close());
  const cases = [
    '<rect x="40" y="20" width="20" height="20" fill="#0033cc"/>',
    '<defs><symbol id="s" viewBox="5 10 10 10" fill="#0033cc"><rect x="5" y="10" width="10" height="10"/></symbol></defs><use href="#s" x="20" y="20" width="60" height="20"/>',
    '<defs><rect id="x" width="10" height="10"/></defs><style>.ink{fill:#0033cc}</style><g transform="translate(20,10)"><g transform="scale(2)"><use xlink:href="#x" class="ink" x="10" y="5"/></g></g>'
  ];
  let first;
  for (const markup of cases) {
    const svg = '<svg xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 160 100">'+markup+
      '<text x="10" y="80">电压<tspan>220</tspan>V</text></svg>';
    const {irDoc,groundTruthPng} = await parseSvgAndCaptureGroundTruth(browser,svg);
    const nodes = [...require('../packages/ir2-core/design-context').indexNodes(irDoc).values()].map(x=>x.node);
    assert.ok(nodes.some(n=>n.text?.content==='电压220V'));
    assert.ok(nodes.some(n=>{ const b=n.layout.boundingBox;return b.x===40&&b.y===20&&b.width===20&&b.height===20; }));
    first ??= groundTruthPng;
    assert.equal(hash(groundTruthPng),hash(first));
  }
});

test('later opaque panels hide earlier text without hiding masked, transparent or clipped content', async t => {
  const browser = await launchBrowser(chromium);
  t.after(()=>browser.close());
  for(const [style,hidden] of [['',true],['opacity=".8"',false],['clip-path="url(#slice)"',false],['mask="url(#fade)"',false]]) {
    const svg='<svg viewBox="0 0 300 150"><defs><clipPath id="slice"><rect width="20" height="20"/></clipPath>'+
      '<mask id="fade"><rect width="200" height="80" fill="gray"/></mask></defs>'+
      '<text x="30" y="48">底层</text><g '+style+'><rect width="200" height="80" fill="#343434" rx="8"/>'+
      '<text x="120" y="48">顶层</text></g></svg>';
    const {irDoc} = await parseSvgAndCaptureGroundTruth(browser,svg);
    assert.equal(JSON.stringify(irDoc.root).includes('底层'),!hidden,style);
    assert.equal(JSON.stringify(irDoc.root).includes('顶层'),true);
    if(hidden)assert.ok(irDoc.meta.occluded.some(r=>r.coveredBy && r.tag==='text'));
  }
});
