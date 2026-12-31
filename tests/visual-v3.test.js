'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runBuiltinVisualGate } = require('../delivery/verify/visual-gate.cjs');
const { captureVisual, validateVisualSpec } = require('../delivery/verify/visual-capture.cjs');
const { encodePng } = require('../packages/verifier/png-diff.js');

const layout = { mode: 'proportional', designSize: [120, 80], viewport: [60, 60] };
const box = (width, height, x = 0, y = 0) => ({ x, y, width, height });
const ir = { root: { id: 'card', type: 'Box', layout: { boundingBox: box(120, 80) }, children: [
  { id: 'bar', type: 'Box', layout: { boundingBox: box(20, 20, 16, 16) } }
] } };
const node = (id, bounds) => ({ id, bounds, visible: true });
const snapshot = { stateName: 'default', nodes: { card: node('card', box(60,40)), bar: node('bar', box(10,10,8,8)) } };
function png(w,h,n = 0) {
  const pixels = Buffer.alloc(w*h*4, 255);
  for (let i = 0; i < n; i++) pixels.fill(0, i*4, i*4+3);
  return encodePng(w, h, pixels);
}
function fixture(t) {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-visual-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  fs.writeFileSync(path.join(output, 'truth.png'), png(120,80));
  fs.writeFileSync(path.join(output, 'ir.json'), JSON.stringify(ir));
  const artifacts = require('../delivery/protocol.cjs').artifacts(path.join(output, 'artifacts'));
  return { output, inputs: output, artifacts, request: { candidateSha: 'a'.repeat(40) }, context: { cwd: output },
    cases: [{ id: 'TC-01' }], spec: { layout, html: 'index.html', testId: 'card', bindings: { bar: 'bar' } } };
}

test('scale only the reference, never infer a fit from a bad candidate', () => {
  const spec = { truthPng: png(120,80), actualPng: png(60,40), layout, irJson: ir, snapshot };
  const result = runBuiltinVisualGate(spec);
  assert.equal(result.status, 'PASS', result.summary);
  assert.equal(result.metrics.transform.scale, 0.5);
  assert.equal(runBuiltinVisualGate({ ...spec, actualPng: png(60,39) }).status, 'REVIEW');
  const bad = structuredClone(snapshot);
  bad.nodes.bar.bounds.x += 5;
  assert.equal(runBuiltinVisualGate({ ...spec, snapshot: bad }).status, 'FAIL');
  bad.nodes.bar = { ...snapshot.nodes.bar, duplicate: true };
  assert.match(runBuiltinVisualGate({ ...spec, snapshot: bad }).summary, /duplicate/);
  assert.equal(runBuiltinVisualGate({ ...spec, state: 'selected' }).status, 'REVIEW');
  assert.equal(runBuiltinVisualGate({ ...spec, cases: [{id:'a'}, {id:'b'}] }).status, 'NOT_RUN');
  assert.throws(() => validateVisualSpec({ html: 'index.html', actualPng: 'mock.png' }, 'web'));
});

test('local pixel failure overrides globally acceptable result under both versioned engines', () => {
  const frames = { truthPng: png(100,100), actualPng: png(100,100,100) };
  for (const engine of ['legacy', 'pixelmatch']) {
    const pass = runBuiltinVisualGate({ ...frames, engine });
    assert.equal(pass.status, 'PASS');
    const fail = runBuiltinVisualGate({ ...frames, engine, regions: [{ id:'header', ...box(100, 5) }] });
    assert.equal(fail.status, 'FAIL');
    assert.ok(fail.metrics.algorithm.startsWith(engine + '@'));
    assert.equal(fail.metrics.regions[0].diffPercent, 20);
    assert.equal(runBuiltinVisualGate({ ...frames, engine, kind: 'regression' }).status, 'FAIL');
  }
});

test('fresh Web component capture for each state, with stable frames and reference-only evidence', async t => {
  const opts = fixture(t);
  fs.writeFileSync(path.join(opts.output, 'index.html'), '<body style="margin:0"><div data-visual-host><div data-testid="card" style="height:80px"><div data-testid="bar" style="position:absolute;top:16px;left:16px;width:20px;height:20px"></div></div></div><script>document.querySelector("[data-testid]").dataset.visualState=new URLSearchParams(location.search).get("state")</script>');
  opts.spec.state = 'selected';
  const pass = await captureVisual(opts);
  assert.equal(pass.status, 'PASS', pass.summary);
  assert.equal(pass.visualDiff.state, 'selected');
  assert.ok(pass.visualDiff.images.aligned && pass.visualDiff.images.original && pass.visualDiff.images.diff);
  assert.equal(JSON.parse(opts.artifacts.get(pass.visualDiff.snapshot)).stateName, 'selected');
  assert.equal(JSON.parse(opts.artifacts.get(pass.visualDiff.structure)).fidelity.passed, true);
  assert.ok(!JSON.stringify(pass).includes('base64'));
  assert.equal(pass.cases[0].screenshot.sha256, pass.visualDiff.actualSha);
  fs.appendFileSync(path.join(opts.output, 'index.html'), '<style>[data-testid=bar]{left:116px!important}</style>');
  const fail = await captureVisual(opts);
  assert.equal(fail.status, 'FAIL', fail.summary);
  assert.match(fail.summary, /溢出/);
});

test('ArkUI fresh tree and screen capture, proof only for a verified screenshot denial', async t => {
  const opts = fixture(t);
  opts.device = { device: 'demo', bundle: 'test.app' };
  const tree = { attributes: { id:'card', bounds:'[0,0][60,40]' },
    children: [{ attributes: { id:'bar', bounds:'[8,8][18,18]' } }] };
  let message = '', count = 0;
  opts.runHdc = async (cmd,args) => {
    if (args.includes('recv')) {
      const file = args.at(-1);
      fs.writeFileSync(file, file.endsWith('.json') ? JSON.stringify(tree) : png(60,60));
    }
    if (args.includes('screenCap')) {
      count++;
      if (message) return { code: 1, stderr: message };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const result = await captureVisual(opts);
  assert.equal(result.status, 'PASS', result.summary);
  assert.equal(count, 2);
  message = 'permission denied';
  const block = await captureVisual(opts);
  assert.equal(block.status, 'BLOCK');
  assert.equal(block.cases[0].blockProof.type, 'test/block');
  const { verifiedBlock } = require('../delivery/gates.cjs');
  assert.ok(verifiedBlock(block.cases[0], opts.request.candidateSha, opts.artifacts));
  assert.ok(!verifiedBlock(block.cases[0], 'b'.repeat(40), opts.artifacts));
  message = 'unknown failure';
  assert.equal((await captureVisual(opts)).status, 'INVALID');
});

test('component host has seven distinct states and the workbench reads PNG chunks only on demand', async t => {
  const { launchBrowser } = require('../packages/verifier/playwright-collector.js');
  const browser = await launchBrowser(require('playwright-core').chromium);
  t.after(async () => await browser.close());
  const page = await browser.newPage({ viewport: { width: 440, height: 550 } });
  page.setDefaultTimeout(5000);
  const example = path.resolve(__dirname, '../delivery/examples/component-lab');
  await page.route('**/*', route => {
    const file = new URL(route.request().url()).pathname.split('/').at(-1);
    return ['index.html','alarm-card.js'].includes(file) ? route.fulfill({path:path.join(example,file)}) : route.fulfill({status:404});
  });
  const images = new Set();
  for (const name of ['default','selected','loading','disabled','error','empty','long_text']) {
    await page.goto('http://devbaton.invalid/index.html?state=' + name);
    const card = page.getByTestId('alarm.card');
    assert.equal(await card.getAttribute('data-visual-state'), name);
    images.add(createHash('sha256').update(await card.screenshot()).digest('hex'));
    if (name === 'default') {
      await page.getByTestId('alarm.action').click();
      assert.equal(await page.getByTestId('alarm.action').getAttribute('aria-pressed'), 'true');
    }
    if (name === 'disabled') assert.ok(await page.getByTestId('alarm.action').isDisabled());
  }
  assert.equal(images.size, 7);
  const bundle = require('esbuild').buildSync({
    stdin: { resolveDir: path.resolve(__dirname, '..'), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { VisualDiffCard } from './web/src/components/VisualDiffCard.tsx';
      const current = {
        state:'selected', status:'PASS', diffPercent:0, maxDiffPercent:3, algorithm:'pixelmatch@7',
        images: { truth: {sha256:'truth'}, actual: {sha256:'actual'}, diff: {sha256:'heat'} }
      };
      window.reads = [];
      const read = async ({ sha256 }, offset) => {
        window.reads.push([sha256,offset]);
        const bytes = atob(window.png);
        return offset === 0 ? {base64:btoa(bytes.slice(0,20)), nextOffset:20} :
          {base64:btoa(bytes.slice(20)), nextOffset:null};
      };
      createRoot(document.querySelector('main')).render(<VisualDiffCard visualDiff={current} readArtifact={read}
        history={[{ ...current, status:'FAIL', algorithm:'legacy@1' }]} />);
    ` }, bundle: true, write: false
  });
  await page.evaluate(data => { document.body.innerHTML = '<main></main>'; window.png = data; }, png(100,60).toString('base64'));
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const card = page.getByTestId('visual.diffCard');
  await card.waitFor();
  assert.deepEqual(await page.evaluate(() => window.reads), []);
  await card.locator('button[aria-expanded]').click();
  const mask = page.getByTestId('visual.mask');
  await mask.waitFor();
  const slider = card.getByRole('slider');
  await slider.press('ArrowRight');
  assert.equal(await slider.getAttribute('aria-valuenow'), '51');
  await mask.click({ position: { x: 60, y: 30 } });
  assert.ok(Number(await slider.getAttribute('aria-valuenow')) < 30);
  await card.locator('button[aria-pressed]').nth(2).click();
  await card.locator('img[src^="blob:"]').waitFor();
  assert.ok((await page.evaluate(() => window.reads)).some(([key, offset]) => key === 'heat' && offset === 20));
  await card.locator('img[src^="blob:"]').click();
  await card.getByTestId('capture.viewer').waitFor();
  assert.equal(await card.getByTestId('capture.title').innerText(),'热力图');
  await card.getByTestId('capture.select.actual').click();
  assert.equal(await card.getByTestId('capture.title').innerText(),'实际');
  assert.equal((await page.evaluate(()=>window.reads)).filter(([key])=>key==='heat').length,2);
  await page.keyboard.press('Escape');
  await card.getByTestId('capture.viewer').waitFor({state:'hidden'});
  await card.getByTestId('visual.version.1').click();
  assert.equal(await card.getByTestId('visual.version.1').getAttribute('aria-selected'),'true');
  assert.equal(await card.locator('.db-badge.red').textContent(), 'FAIL');
});

test('standard tolerance is bounded, text edges require an explicit binding and an exact live assertion', () => {
  const bounds = box(100, 40);
  const text = {id:'caption', type:'Text', text:{content:'已保存'}, layout:{boundingBox:box(70,20,10,10)}};
  const irJson = {root:{id:'panel', type:'Box',layout:{boundingBox:bounds},children:[text]}};
  const snapshot = {nodes:{panel:node('panel',bounds),caption:{...node('caption',text.layout.boundingBox),text:'已保存'}}};
  const image = (offset, color=0) => {
    const data = Buffer.alloc(4000*4,255);
    for (let x=15;x<75;x+=12) for(let y=14;y<24;y++) {
      const i=(y*100+x+offset)*4;
      for(let j=0;j<4;j++) data.fill(color,i+j*4,i+j*4+3);
    }
    return encodePng(100,40,data);
  };
  const spec = {truthPng:image(0), actualPng:image(1), irJson, snapshot,
    bindings:{caption:'label'}, regions:[{id:'button',...bounds,textNodeId:'caption'}]};
  const result = runBuiltinVisualGate(spec);
  assert.equal(result.status,'PASS',result.summary);
  const area = result.metrics.regions[0];
  assert.equal(area.diffPercent,2.5);
  assert.equal(area.edgeCheck.residualPercent,0);
  for(const patch of [
    {bindings:undefined}, {kind:'regression'}, {criticalDiffPercent:0.5},
    {actualPng:image(1,110)}, {actualPng:image(4)},
    {regions:[{...spec.regions[0],maxDiffPercent:1}]},
    {snapshot:{nodes:{...snapshot.nodes,caption:{...snapshot.nodes.caption,text:'未保存'}}}},
    {snapshot:{nodes:{...snapshot.nodes,caption:{...snapshot.nodes.caption,duplicate:true}}}},
    {snapshot:{nodes:{...snapshot.nodes,caption:{...snapshot.nodes.caption,bounds:box(0,20,10,10)}}}},
    {snapshot:{nodes:{panel:snapshot.nodes.panel}}}
  ]) assert.equal(runBuiltinVisualGate({...spec,...patch}).status,'FAIL', JSON.stringify(patch).slice(0,80));
  assert.equal(runBuiltinVisualGate({truthPng:png(100,100),actualPng:png(100,100,400)}).status,'PASS');
  const bad = runBuiltinVisualGate({truthPng:png(100,100),actualPng:png(100,100,401)});
  assert.equal(bad.status,'FAIL');
  assert.equal(bad.failureKind,'baseline');
});
