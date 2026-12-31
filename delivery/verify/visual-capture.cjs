'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { existingInside, requireThat } = require('../protocol.cjs');
const { decodePng, cropCapture } = require('../../packages/verifier/png-diff.js');
const { blockCase, captureDevicePng } = require('./steps.cjs');
const { layoutScale, runBuiltinVisualGate, validateComparison } = require('./visual-gate.cjs');
const { locate } = require('../uitest.cjs');
const { runProcess } = require('../jobs.cjs');

function validateVisualSpec(spec, platform, cases = []) {
  validateComparison(spec);
  requireThat(platform === 'web' || platform === 'arkui', 'Visual capture requires Web or ArkUI');
  requireThat(cases.length <= 1, 'Use one visual check per state and case');
  if (platform === 'web') requireThat(typeof spec.html === 'string' && spec.html.length > 0, 'Missing visual.html');
  requireThat(!('actualPng' in spec || 'snapshot' in spec), 'Pre-recorded visual results are forbidden');
  const valid = x => typeof x === 'string' && x.length > 0 && x.length <= 256 && !/[\0-\x1f]/.test(x);
  for (const key of ['state', 'testId', 'selectStateId']) requireThat(spec[key] === undefined || valid(spec[key]), 'Invalid visual ' + key);
  requireThat(spec.theme === undefined || ['dark', 'light'].includes(spec.theme), 'Invalid visual theme');
  if (spec.bindings !== undefined) {
    const items = Object.entries(spec.bindings || {});
    requireThat(typeof spec.bindings === 'object' && !Array.isArray(spec.bindings) && items.length && items.every(([k, v]) => valid(k) && valid(v)) &&
      new Set(Object.values(spec.bindings)).size === items.length, 'Supply unique IR node to testId bindings');
  }
}

function targets(spec, ir, native) {
  const items = [];
  function walk(node) {
    const binding = Object.hasOwn(spec.bindings || {}, node.id) && spec.bindings[node.id];
    const name = node === ir.root && spec.testId || binding;
    if (!spec.bindings || binding || node === ir.root) items.push({
      id: node.id, testId: name || (native ? 'ir_' + node.id : node.id), ir: !name, type: node.type
    });
    for (const child of node.children || []) walk(child);
  }
  walk(ir.root);
  requireThat(new Set(items.map(i => i.testId)).size === items.length, 'Duplicate testId in visual mapping');
  return items;
}

// Executed in the page. Only approved text fields and geometric measurements
// leave the page. Use the unmodified root as the crop boundary.
function inspectWeb(items) {
  const elements = [document, ...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot);
  const nodes = [document, ...elements].flatMap(e => [...e.querySelectorAll('[data-testid],[data-ir-id]')]);
  const find = item => nodes.filter(el => el.getAttribute(item.ir ? 'data-ir-id' : 'data-testid') === item.testId);
  const roots = find(items[0]);
  if (roots.length !== 1) return { error: '目标组件数量 ' + roots.length + '，预期 1' };
  const root = roots[0], box = root.getBoundingClientRect();
  const entries = [], overflows = [];
  for (const item of items) {
    const found = find(item), el = found[0];
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    const visible = el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && rect.width > 0 && rect.height > 0;
    const id = item.id;
    const bounds = { x: rect.left - box.left, y: rect.top - box.top, width: rect.width, height: rect.height };
    entries.push([id, { id, type: item.type, bounds, visible, duplicate: found.length > 1,
      text: item.type === 'Text' ? el.innerText ?? el.textContent : undefined }]);
  }
  for (const el of [root, ...root.querySelectorAll('*')]) {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    if (b.left < box.left - 1 || b.top < box.top - 1 || b.right > box.right + 1 || b.bottom > box.bottom + 1 ||
        (el.clientWidth && el.scrollWidth > el.clientWidth + 1) || (el.clientHeight && el.scrollHeight > el.clientHeight + 1)) {
      overflows.push(el.dataset.testid || el.dataset.irId || el.tagName);
      if (overflows.length === 32) break;
    }
  }
  const toPixel = v => Math.round(v * devicePixelRatio);
  return { platform: 'web', viewport: { width: innerWidth, height: innerHeight }, dpr: devicePixelRatio,
    stateName: root.getAttribute('data-visual-state') ?? 'default', nodes: Object.fromEntries(entries), overflows,
    theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', locale: navigator.language,
    box: { x: toPixel(box.left), y: toPixel(box.top), width: toPixel(box.width), height: toPixel(box.height) } };
}

async function stable(inspect, capture, signal) {
  let previous;
  for (let i = 0; i < 5; i++) {
    signal?.throwIfAborted();
    if (i) await delay(120, undefined, { signal });
    const snapshot = await inspect();
    if (snapshot.error) { previous = { snapshot }; continue; }
    const raw = await capture();
    const after = await inspect();
    if (JSON.stringify(after) !== JSON.stringify(snapshot)) { previous = { snapshot:after }; continue; }
    const image = decodePng(raw), box = snapshot.box;
    if (box.width <= 0 || box.height <= 0 || box.x < 0 || box.y < 0 ||
        box.x + box.width > image.width || box.y + box.height > image.height) {
      return { snapshot, raw, error: '组件超出可用视口或不可见，不能裁剪后放行' };
    }
    const actual = cropCapture(image, box);
    if (previous?.actual?.equals(actual) && JSON.stringify(previous.snapshot) === JSON.stringify(snapshot)) {
      return { snapshot, raw, actual };
    }
    previous = { snapshot, raw, actual };
  }
  return { ...previous, error: previous.snapshot.error || '连续采集的像素或控件树不稳定，检查字体、数据与动画' };
}

async function captureWeb({ spec, context, ir, design }) {
  const { createBrowserSession } = require('../../packages/verifier/browser');
  const session = context.browserSession ?? createBrowserSession();
  const browser = await session.get();
  const stop = () => session.close().catch(() => {});
  let page;
  context.signal?.addEventListener('abort', stop, { once: true });
  try {
    const [width, height] = spec.layout?.viewport || design;
    requireThat(width * height * (spec.dpr ?? 1) ** 2 <= 16777216, 'Visual viewport exceeds 16 megapixels');
    page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: spec.dpr ?? 1,
      serviceWorkers: 'block', reducedMotion: 'reduce', colorScheme: spec.theme ?? 'light', locale: spec.locale ?? 'zh-CN' });
    page.setDefaultTimeout(10000);
    // Fulfil local resources from the candidate only. No live network or file:// access.
    const origin = 'http://devbaton.invalid';
    await page.context().route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      try {
        const file = existingInside(context.cwd, decodeURIComponent(url.pathname.slice(1)));
        return await route.fulfill({ path: file });
      } catch {
        return route.fulfill({ status: 404 });
      }
    });
    await page.context().routeWebSocket('**/*', ws => ws.close());
    const url = new URL('/' + spec.html.split('/').map(encodeURIComponent).join('/'), origin);
    url.searchParams.set('state', spec.state ?? 'default');
    if (spec.fixedTime) await page.clock.setFixedTime(new Date(spec.fixedTime));
    const loaded = await page.goto(url.href);
    requireThat(loaded?.ok(), '组件宿主页加载失败');
    const scale = layoutScale(spec.layout, ...design);
    if (spec.layout?.mode === 'proportional') {
      // Only scale an explicitly designated harness. Never stretch the component.
      const wrapper = page.locator('[data-visual-host]');
      if (await wrapper.count()) await wrapper.evaluate((el, { scale, design }) => {
        Object.assign(el.style, { width: design[0] + 'px', height: design[1] + 'px',
          transformOrigin: 'top left', transform: 'scale(' + scale + ')' });
      }, { scale, design });
    }
    if (spec.selectStateId) await page.getByTestId(spec.selectStateId).click();
    await page.evaluate(() => Promise.race([
      Promise.all([document.fonts.ready, ...[...document.images].map(image => image.decode())]).then(() => true),
      new Promise((_, reject) => setTimeout(() => reject(new Error('字体或图像未能就绪')), 8000))
    ]));
    const items = targets(spec, ir, false);
    return await stable(() => page.evaluate(inspectWeb, items),
      () => page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' }), context.signal);
  } finally {
    context.signal?.removeEventListener('abort', stop);
    if (context.browserSession) await page?.close();
    else await session.close();
  }
}

async function captureArkUI({ spec, context, output, device, ir, runHdc = runProcess }) {
  const { device: target, bundle } = device;
  requireThat(/^[\w.:_-]+$/.test(target || '') && /^[\w.]+$/.test(bundle || ''), '缺少设备或应用标识');
  async function hdc(...args) {
    const r = await runHdc('hdc', ['-t', target, ...args], { ...context, timeout: 15000, maxCapture: 4096 });
    requireThat(r.code === 0 && !/\[fail\]|error:|\bfailed\b/i.test(r.stdout + r.stderr), '设备控件树或状态操作失败');
  }
  async function tree() {
    const filename = 'visual-' + randomUUID() + '.json';
    const local = path.join(output, filename), remote = '/data/local/tmp/' + filename;
    try {
      await hdc('shell', 'uitest', 'dumpLayout', '-b', bundle, '-p', remote);
      await hdc('file', 'recv', remote, local);
      const stat = fs.lstatSync(local);
      requireThat(stat.isFile() && stat.size < 16 * 1024 * 1024, '设备控件树无效');
      return JSON.parse(fs.readFileSync(local, 'utf8'));
    } finally {
      fs.rmSync(local, { force: true });
      await hdc('shell', 'rm', '-f', remote).catch(() => {});
    }
  }
  if (spec.selectStateId) {
    const control = locate(await tree(), spec.selectStateId);
    requireThat(control.enabled !== false && control.clickable !== false && control.bounds, '找不到用于切换状态的唯一可用控件');
    const [x,y,r,b] = control.bounds;
    await hdc('shell', 'uitest', 'uiInput', 'click', String(Math.floor((x+r)/2)), String(Math.floor((y+b)/2)));
  }
  const items = targets(spec, ir, true), dpr = spec.dpr ?? 1;
  async function inspect() {
    const t = await tree(), root = locate(t, items[0].testId);
    if (!root.bounds) return { error: root.reason || '目标组件不可见' };
    const [x,y,r,b] = root.bounds, entries = [], overflows = [];
    for (const item of items) {
      const found = locate(t, item.testId);
      if (!found.bounds) continue;
      const [left,top,right,bottom] = found.bounds;
      if (left < x || top < y || right > r || bottom > b) overflows.push(item.id);
      entries.push([item.id, { id: item.id, type: item.type, visible: true,
        text: item.type === 'Text' ? found.text : undefined,
        bounds: { x: (left-x)/dpr, y: (top-y)/dpr, width: (right-left)/dpr, height: (bottom-top)/dpr } }]);
    }
    const stateName = spec.state === undefined ? 'default' : locate(t, 'visual.' + spec.state).bounds ? spec.state : null;
    return { platform: 'arkui', stateName, dpr, nodes: Object.fromEntries(entries), overflows, box: { x, y, width: r-x, height: b-y } };
  }
  return stable(inspect, () => captureDevicePng(target, output, context, runHdc), context.signal);
}

async function captureVisual(options) {
  const { spec, context, device, request, output, artifacts, inputs, baseline, cases = [] } = options;
  const reject = (status, summary) => ({ status, summary, baseline, cases: cases.map(({ id }) => ({ id, status, summary })) });
  try {
    validateVisualSpec(spec, device ? 'arkui' : 'web', cases);
    const ir = JSON.parse(fs.readFileSync(path.join(inputs, 'ir.json'), 'utf8'));
    const truth = fs.readFileSync(path.join(inputs, 'truth.png'));
    const { width, height } = decodePng(truth);
    const design = spec.layout?.designSize || [width, height];
    const acquire = device ? captureArkUI : captureWeb;
    let frame = await acquire({ ...options, ir, design });
    if (!device && !frame.error && frame.snapshot?.stateName !== (spec.state ?? 'default')) {
      frame = await acquire({ ...options, ir, design });
    }
    const original = frame.raw && artifacts.put('image/png', frame.raw);
    if (frame.error) {
      const snapshot = artifacts.put('visual/snapshot', frame.snapshot);
      const images = { truth: baseline?.truth ?? artifacts.put('image/png', truth), original,
        actual: frame.actual ? artifacts.put('image/png', frame.actual) : original };
      return { ...reject('REVIEW', frame.error), original, images, snapshot, failureKind: 'capture',
        visualDiff: { images, snapshot, state: spec.state ?? 'default', status: 'REVIEW', summary: frame.error } };
    }
    const result = runBuiltinVisualGate({ ...spec, truthPng: truth, actualPng: frame.actual,
      irJson: ir, snapshot: frame.snapshot, outputDir: output, artifacts, cases });
    if (result.images) result.images.original = original;
    return { ...result, baseline, original };
  } catch (error) {
    context.signal?.throwIfAborted();
    const reason = String(error.message).slice(0, 480);
    if (device && error.code === 'SCREENSHOT_UNAVAILABLE') {
      return { status: 'BLOCK', summary: reason, baseline,
        cases: cases.map(({ id }) => blockCase(artifacts, request.candidateSha, id, error.code, reason)) };
    }
    return { ...reject('INVALID', reason), failureKind: 'capture' };
  }
}

module.exports = { validateVisualSpec, captureVisual };
