'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { decodePng, generateDiffPng, scaleReference } = require('../../packages/verifier/png-diff.js');
const { verifyFidelity, verifyAdaptiveInvariants } = require('../../packages/verifier/diff-engine.js');
const { requireThat } = require('../protocol.cjs');

function readBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (typeof input === 'string' && fs.existsSync(input)) return fs.readFileSync(input);
  return null;
}

function readJson(value) {
  return typeof value === 'string' ? JSON.parse(fs.readFileSync(value, 'utf8')) : value;
}

function validateComparison(spec) {
  requireThat(['pixelmatch', 'legacy'].includes(spec.engine ?? 'pixelmatch'), 'Unknown visual engine');
  requireThat(spec.layout === undefined || (spec.layout && typeof spec.layout === 'object' && !Array.isArray(spec.layout)), 'Invalid visual layout');
  requireThat(['fixed', 'proportional', 'fluid', 'responsive'].includes(spec.layout?.mode ?? 'fixed'), 'Unknown visual layout');
  requireThat(['component', 'integration', 'regression'].includes(spec.kind ?? 'component'), 'Unknown visual check kind');
  for (const k of ['maxDiffPercent', 'criticalDiffPercent', 'pixelThreshold']) {
    const limit = k === 'pixelThreshold' ? 1 : 100;
    requireThat(spec[k] === undefined || (Number.isFinite(spec[k]) && spec[k] >= 0 && spec[k] <= limit), 'Invalid visual ' + k);
  }
  for (const k of ['viewport', 'designSize']) {
    const shape = spec.layout?.[k];
    requireThat(shape === undefined || (Array.isArray(shape) && shape.length === 2 &&
      shape.every(n => Number.isSafeInteger(n) && n > 0 && n <= 16384) && shape[0] * shape[1] <= 16777216),
      'Invalid layout.' + k);
  }
  requireThat(spec.dpr === undefined || (Number.isFinite(spec.dpr) && spec.dpr > 0 && spec.dpr <= 8), 'Invalid visual DPR');
  if (spec.layout?.viewport) requireThat(spec.layout.viewport[0] * spec.layout.viewport[1] * (spec.dpr ?? 1) ** 2 <= 16777216,
    'Visual viewport exceeds 16 megapixels after scaling');
  if (spec.fixedTime !== undefined) requireThat(typeof spec.fixedTime === 'string' &&
    /(?:Z|[+-]\d\d:\d\d)$/.test(spec.fixedTime) && Number.isFinite(Date.parse(spec.fixedTime)), 'Invalid visual fixedTime');
  requireThat(spec.layout?.mode !== 'proportional' || spec.layout.viewport,
    'Proportional checks need an approved layout.viewport [width,height]');
  const regions = spec.regions ?? [];
  requireThat(Array.isArray(regions) && regions.length <= 128 && new Set(regions.map(r => r?.id)).size === regions.length,
    'Specify unique visual regions');
  for (const r of regions) {
    requireThat(typeof r?.id === 'string' && r.id.length && [r.x,r.y,r.width,r.height].every(Number.isFinite) &&
      r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 &&
      (r.maxDiffPercent === undefined || (Number.isFinite(r.maxDiffPercent) && r.maxDiffPercent >= 0 && r.maxDiffPercent <= 100)),
      'Invalid critical region ' + r?.id);
    if (r.textNodeId !== undefined) requireThat(typeof r.textNodeId === 'string' && r.textNodeId.trim() &&
      r.textNodeId.length <= 256, 'Invalid critical text reference');
    if (spec.layout?.designSize) requireThat(r.x + r.width <= spec.layout.designSize[0] && r.y + r.height <= spec.layout.designSize[1],
      'Critical region is outside design ' + r.id);
  }
}

function layoutScale(layout, width, height) {
  if (layout?.mode !== 'proportional') return 1;
  return Math.min(layout.viewport[0] / width, layout.viewport[1] / height);
}

// The runner records the state and the actual input reference for each check.
// An observed frame can only give a verdict for one explicitly bound case.
function withCase(cases, result) {
  return cases.length ? { ...result, cases: cases.map(({ id }) => ({
    id, status: result.status, summary: result.summary,
    ...(result.images?.actual && { screenshot: result.images.actual }),
    ...(result.failureKind && { failureKind: result.failureKind })
  })) } : result;
}

function unscale(snapshot, scale) {
  if (scale === 1) return snapshot;
  const nodes = Object.entries(snapshot.nodes).map(([id, node]) => [id, {
    ...node, bounds: Object.fromEntries(Object.entries(node.bounds).map(([key, v]) => [key, v / scale]))
  }]);
  return { ...snapshot, nodes: Object.fromEntries(nodes), scaleFactor: scale };
}

function describeFidelity(report, adaptive, snapshot) {
  const issues = [];
  for (const id of report.missingCritical) issues.push('缺少控件 ' + id);
  for (const { id, reason } of report.invalidCritical) issues.push('无效控件 ' + id + ' · ' + reason);
  for (const { id, expected, actual } of report.textMismatches) {
    issues.push(id + ' 预期「' + expected.slice(0, 120) + '」，实际「' + actual.slice(0, 120) + '」');
  }
  for (const { id, delta } of report.geometryDrifts) {
    issues.push(id + ' 布局偏差 Δx ' + delta.dx + ' / Δy ' + delta.dy + ' / Δw ' + delta.dw + ' / Δh ' + delta.dh);
  }
  for (const scale of adaptive.scales) {
    for (const issue of scale.overflows) issues.push(issue.id + ' 水平溢出');
    for (const issue of scale.siblingOverlaps) issues.push(issue.a + ' 与 ' + issue.b + ' 非预期重叠');
    for (const issue of scale.ratioViolations) issues.push(issue.id + ' 宽高比不符');
  }
  for (const issue of snapshot.overflows || []) issues.push(issue + ' 内容溢出');
  if (!report.passed && !issues.length) issues.push('未定位到设计控件');
  return issues;
}

function runBuiltinVisualGate(spec = {}) {
  const { artifacts, irJson, snapshot, outputDir, cases = [], engine = 'pixelmatch',
    kind = spec.baselineType === 'regression' ? 'regression' : 'component', layout = {}, dpr = 1, state = 'default', pixelThreshold = 0.1,
    maxDiffPercent = kind === 'regression' ? 0.5 : 4, criticalDiffPercent = kind === 'regression' ? 0.2 : 2 } = spec;
  const finish = result => withCase(cases, result);
  if (cases.length > 1) return finish({ status: 'NOT_RUN', summary: '每个状态必须单独采集，单帧不可对应多个用例' });
  validateComparison(spec);
  const truth = readBuffer(spec.truthPng), actual = readBuffer(spec.actualPng);
  if (!truth || !actual) return finish({ status: 'NOT_RUN', summary: '缺少基准图或本次实际截图' });
  const irDoc = readJson(irJson), runtime = readJson(snapshot);
  const source = decodePng(truth), capture = decodePng(actual);
  const [designWidth, designHeight] = layout.designSize ?? [source.width, source.height];
  const designDpr = source.width / designWidth;
  const scale = layoutScale(layout, designWidth, designHeight);
  const ratio = scale * dpr / designDpr;
  const target = [Math.round(designWidth * scale * dpr), Math.round(designHeight * scale * dpr)];
  const transform = { mode: layout.mode ?? 'fixed', designSize: [designWidth, designHeight],
    viewport: layout.viewport, scale, dpr, target, actual: [capture.width, capture.height] };
  const images = artifacts ? { truth: artifacts.put('image/png', truth), actual: artifacts.put('image/png', actual) } : {};
  const refs = runtime && artifacts ? { snapshot: artifacts.put('visual/snapshot', runtime) } : {};
  const algorithm = engine === 'pixelmatch' ? 'pixelmatch@' + require('pixelmatch/package.json').version : 'legacy@1';
  const label = { state, kind, algorithm, pixelThreshold, maxDiffPercent, criticalDiffPercent, transform,
    platform: runtime?.platform, locale: runtime?.locale, theme: runtime?.theme, fixedTime: spec.fixedTime };
  const review = summary => finish({ status: 'REVIEW', failureKind: 'baseline', summary, images, ...refs,
    visualDiff: { ...label, images, ...refs, status: 'REVIEW', summary } });
  if (irDoc && !runtime) return review('缺少运行时结构快照，无法验证关键控件');
  if (runtime?.stateName !== undefined && runtime.stateName !== state) return review('运行状态与目标状态不同');
  if (Math.round(designHeight * designDpr) !== source.height) return review('基准图与设计尺寸比例不符');
  if (capture.width !== target[0] || capture.height !== target[1]) {
    return review('尺寸不可比较，要求 ' + target.join('×') + '，实际 ' + transform.actual.join('×') + '，请核对视口和布局');
  }
  const aligned = ratio === 1 ? truth : scaleReference(source, ratio);
  if (artifacts && ratio !== 1) images.aligned = artifacts.put('image/png', aligned);
  const regions = (spec.regions || []).map(r => {
    requireThat(r.x + r.width <= designWidth && r.y + r.height <= designHeight, 'Critical region is outside design ' + r.id);
    const x = Math.floor(r.x * scale * dpr), y = Math.floor(r.y * scale * dpr);
    const right = Math.min(target[0], Math.ceil((r.x + r.width) * scale * dpr));
    const bottom = Math.min(target[1], Math.ceil((r.y + r.height) * scale * dpr));
    return { id: r.id, x, y, width: right - x, height: bottom - y, maxDiffPercent: r.maxDiffPercent ?? criticalDiffPercent };
  });
  const heatmap = generateDiffPng(aligned, actual, { pixelThreshold, engine, regions });
  if (outputDir) {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, 'diff.png'), heatmap.diffPngBuffer);
  }
  if (artifacts) images.diff = artifacts.put('image/png', heatmap.diffPngBuffer);
  let issues = [];
  let fidelity, adaptive;
  if (irDoc && runtime) {
    const normalized = unscale(runtime, scale);
    fidelity = verifyFidelity(irDoc, normalized, { criticalIds: spec.bindings && Object.keys(spec.bindings), requireText: true });
    adaptive = verifyAdaptiveInvariants(irDoc, [{ scale, snap: normalized }]);
    issues = describeFidelity(fidelity, adaptive, runtime);
    if (artifacts) refs.structure = artifacts.put('visual/structure', { fidelity, adaptive });
  }
  const pixelOnly = !issues.length;
  if (pixelOnly && fidelity?.passed && kind !== 'regression' && engine === 'pixelmatch' && criticalDiffPercent >= 2) {
    require('./text-edges.cjs').checkEdges({ irDoc, runtime, spec, heatmap, aligned, capture, scale, dpr });
  }
  const percent = heatmap.diffPercent;
  if (100 * heatmap.diffPixelCount > maxDiffPercent * heatmap.totalPixels) issues.push('全局差异超过 ' + maxDiffPercent + '%');
  for (const area of heatmap.regions) if (!area.passed) issues.push(area.id + ' 差异 ' + (area.edgeCheck?.residualPercent ?? area.diffPercent) + '%，允许 ' + area.maxDiffPercent + '%');
  const status = issues.length ? 'FAIL' : 'PASS';
  const summary = state + ' · 全局差异 ' + percent + '% / ' + maxDiffPercent + '% · ' +
    (issues.length ? issues.slice(0, 4).join('；') : '符合已配置的检查项') +
    heatmap.regions.filter(r => r.edgeCheck).map(r =>
      ' · ' + r.id + ' 原始 ' + r.diffPercent + '%，核验文字边缘后 ' + r.edgeCheck.residualPercent + '%').join('');
  const metrics = {
    ...label, similarity: heatmap.similarity, diffPercent: percent, diffPixelCount: heatmap.diffPixelCount,
    totalPixels: heatmap.totalPixels, width: capture.width, height: capture.height, regions: heatmap.regions,
    geometryScore: fidelity?.geometryScore, missingCritical: fidelity?.missingCritical, issues: issues.slice(0, 40)
  };
  const visualDiff = { ...metrics, status, summary, images, ...refs, truthSha: images.truth?.sha256,
    actualSha: images.actual?.sha256, diffSha: images.diff?.sha256 };
  // Direct, in-memory consumers of the old API can request a preview. Never
  // serialize image data into the workflow, even without an artifact store.
  if (!artifacts) for (const [name, bytes] of Object.entries({ truth, actual, diff: heatmap.diffPngBuffer })) {
    Object.defineProperty(visualDiff, name + 'DataUrl', { get: () => 'data:image/png;base64,' + bytes.toString('base64') });
  }
  return finish({ status, summary, metrics, visualDiff, images, ...refs,
    ...(status === 'FAIL' && pixelOnly && { failureKind:'baseline' }) });
}

module.exports = { runBuiltinVisualGate, validateComparison, layoutScale };
