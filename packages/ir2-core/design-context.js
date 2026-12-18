'use strict';

// Compact projections. The canonical document and visual baseline are immutable.
// Text budgets use an explicit approximation, never model-reported usage.
const { createHash } = require('node:crypto');
const { emitCompactBlueprint } = require('../emitters/handoff-emitter');

const words = n => typeof n.text === 'string' ? n.text : n.text?.content;
const box = n => n.layout?.boundingBox;
const rounded = n => Math.round(n * 10) / 10;
const tuple = b => b && [b.x, b.y, b.width, b.height].map(rounded);
const fields = object => Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const version = 'design/3';

function indexNodes(ir) {
  const byId = new Map();
  function walk(node, parent, index) {
    if (!node?.id || byId.has(node.id)) throw new Error('设计节点 ID 缺失或重复');
    byId.set(node.id, { node, parent, index });
    node.children?.forEach((n, i) => walk(n, node.id, i));
  }
  walk(ir.root, null, 0);
  return byId;
}

function semantic(node) {
  const meta = node.meta || {};
  const label = [node.name, meta.groupId].filter(Boolean).join(' ');
  const chart = node.chartMeta;
  const control = meta.interactive?.kind ||
    (/^(Switch|Checkbox|Button|Input|Slider|Tab)$/i.test(node.type) ? node.type.toLowerCase() :
      /button|(^|\W)btn|按钮|提交|确认/i.test(label) ? 'button' :
      /switch|开关/i.test(label) ? 'switch' : /输入框|textbox/i.test(label) ? 'input' : undefined);
  if (meta.needsOcr) return { kind: 'outline', confidence: 'unknown', confirm: 'text/units', ocr: meta.ocr };
  if (meta.ocrHydrated) return { kind: 'transcription', confidence: meta.reading?.confidence ?? 'unknown',
    source: meta.reading?.source || meta.provenance, version: meta.reading?.version, candidate: words(node) };
  if (meta.designHint?.source==='project') return meta.designHint;
  if (control) return { kind: control, confidence: 'inferred', confirm: 'behavior' };
  const kind = /topology|拓扑/i.test(label) ? 'topology' :
    /gauge|仪表盘|表盘/i.test(label) ? 'gauge' :
    /schematic|diagram|设备图|示意图/i.test(label) ? 'schematic' :
    /decoration|装饰/i.test(label) || meta.isDecoration || meta.isBackdrop ? 'decoration' :
    chart?.chartKind || (/chart|趋势|折线图|柱状图/i.test(label) ? 'chart' : undefined) ||
    (node.type === 'Canvas' || meta.trustLevel === 'untrusted_visual' ? 'custom' : undefined);
  if (!kind) return;
  return { kind, confidence: chart?.axisLabels?.length && chart.seriesColors?.length ? 'medium' : 'low',
    confirm: kind === 'decoration' ? 'static?' : 'data/units/interaction' };
}

function tokenEstimate(text) {
  let cost = 0;
  for (const ch of text) cost += ch.codePointAt(0) > 127 ? 1.4 : /[a-z0-9 ]/i.test(ch) ? 0.28 : 0.62;
  return Math.ceil(cost);
}

function textPage(text, offset, budget) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length ||
      /[\uDC00-\uDFFF]/.test(text[offset])) throw new Error('读取起点无效');
  let cost = 0, end = offset;
  while (end < text.length && end - offset < 12000) {
    const ch = String.fromCodePoint(text.codePointAt(end));
    cost += ch.codePointAt(0) > 127 ? 1.4 : /[a-z0-9 ]/i.test(ch) ? 0.28 : 0.62;
    if (cost > budget && end > offset) break;
    end += ch.length;
  }
  return { text: text.slice(offset, end), next: end < text.length ? end : null };
}

function summary(ir, options = {}) {
  const vp = ir.meta?.viewport;
  const root = ir.root;
  const summary = {
    schema: version, root: root.id, size: vp && [vp.width, vp.height],
    facts: { text: [] }, inferred: { layout: root.type, regions: [], roles: [] }
  };
  if(ir.meta?.adapters)summary.adapterConflicts=ir.meta.adapters.conflicts;
  const candidates = [[], [], []];
  const seen = new Set();
  const readings = new Set();
  const outlines = [];
  for (const { node: n, parent } of indexNodes(ir).values()) {
    const hint = semantic(n);
    if (hint?.kind === 'outline') {
      const label = hint.ocr?.candidate;
      if (!hint.ocr?.sensitive && typeof label === 'string' && label.length <= 48 && /\p{L}/u.test(label) &&
          !/[0-9０-９%％¥￥$€]/u.test(label) && !readings.has(label)) {
        readings.add(label);
        outlines.push([n.id, 'ocr-unverified', label]);
      } else if (!outlines.length) outlines.push([n.id, hint.kind]);
    } else if (hint && hint.kind !== 'decoration') candidates[0].push([n.id, hint.kind,...(hint.component?[hint.component]:[])]);
    if (parent === root.id && (n.children?.length || n.type === 'Canvas')) {
      candidates[1].push([n.id, n.type, tuple(box(n))]);
    }
    if (n.meta?.needsOcr || n.meta?.ocrHydrated) continue;
    for (const str of [words(n), ...(n.chartMeta?.axisLabels || [])]) {
      if (typeof str === 'string' && str.trim() && !seen.has(str)) {
        seen.add(str);
        candidates[2].push(str);
      }
    }
  }
  // Avoid spending the page budget on hundreds of identical outline markers.
  // Include unresolved node references in the full region, never as design facts.
  candidates[0].push(...outlines);
  const target = [summary.inferred.roles, summary.inferred.regions, summary.facts.text];
  const budget = options.budget?.summaryTokens ?? 600;
  let left = budget - tokenEstimate(JSON.stringify(summary)) - 15;
  let skipped = 0;
  // Interleave semantic hints, layout and text so large lists cannot starve the others.
  for (let i = 0; i < Math.max(...candidates.map(a => a.length)); i++) {
    for (const [j, rows] of candidates.entries()) {
      if (i >= rows.length) continue;
      const cost = tokenEstimate(JSON.stringify(rows[i])) + 1;
      if (cost > left) { skipped++; continue; }
      left -= cost;
      target[j].push(rows[i]);
    }
  }
  if (skipped) summary.omitted = skipped;
  return summary;
}

function region(ir, nodeId, options = {}) {
  const match = indexNodes(ir).get(nodeId);
  if (!match) throw new Error('未找到该设计区域');
  const root = match.node, origin = box(root);
  const { foldRepeaters = true, deduplicateStyles = true, externalizeVectors = true } = options.compression || {};
  const styles = [], styleKeys = new Map();
  const interests = new Set();
  const signals = [];
  // References are by node ID, not file paths. Coordinates are local to the requested region.
  function project(t, n) {
    interests.add(n.id);
    const b = box(n);
    const local = b && tuple({ ...b, x: b.x - (origin?.x || 0), y: b.y - (origin?.y || 0) });
    const hint = semantic(n);
    if (hint) signals.push({ id: n.id, ...hint });
    const { fills, radius, border, opacity, text, assetPath, chartMeta, canvasHint, trust, children, ...layout } = t;
    const style = fields({ fills, radius, border, opacity, font: n.text?.style, shadows: n.style?.shadows });
    const result = fields({ ...layout, xywh: local, text: n.meta?.needsOcr ? undefined : text?.content,
      spans: text?.spans, asset: assetPath, glyph: n.text?.fallbackGlyphAssetId || n.meta?.reading?.glyph,
      vector: !externalizeVectors && assetPath ? ir.assets?.[n.assetId || n.media?.assetId]?.content : undefined,
      observed: chartMeta && { labels: chartMeta.axisLabels, colors: chartMeta.seriesColors,
        ticks: chartMeta.axisTicks, bars: chartMeta.dataBarsCount, curves: chartMeta.wavyCurves } });
    if (Object.keys(style).length) {
      if (deduplicateStyles) {
        const key = JSON.stringify(style);
        if (!styleKeys.has(key)) styleKeys.set(key, styles.push(style) - 1);
        result.style = styleKeys.get(key);
      } else result.style = style;
    }
    if (children) result.children = children;
    return result;
  }
  const structure = emitCompactBlueprint({ root }, { foldRepeaters, project }).tree;
  const bindings = {};
  for (const field of ['props', 'callbacks']) {
    const rows = ir.componentContract?.[field]?.filter(row => interests.has(row.sourceNodeId || row.triggerNodeId || row.nodeId));
    if (rows?.length) bindings[field] = rows;
  }
  return { schema: version, originalBox: tuple(origin), inferredRoles: signals,
    ...(Object.keys(bindings).length ? { inferredBindings: bindings } : {}),
    crop: { detail: 'crop', node: nodeId }, styles, inferredLayout: structure };
}

function delta(previous, current) {
  const old = indexNodes(previous), now = indexNodes(current);
  const changed = [], added = [], removed = [];
  function signature(ir, { node, parent, index }) {
    const { children, ...own } = node;
    const asset = node.assetId || node.media?.assetId || node.text?.fallbackGlyphAssetId;
    return digest([own, parent, index, asset && ir.assets?.[asset]]);
  }
  for (const [id, row] of now) {
    if (!old.has(id)) added.push(id);
    else if (signature(previous, old.get(id)) !== signature(current, row)) {
      const before = old.get(id).node, n = row.node;
      changed.push(fields({ id, text: words(before) !== words(n) ? words(n) ?? null : undefined,
        xywh: JSON.stringify(box(before)) !== JSON.stringify(box(n)) ? tuple(box(n)) : undefined }));
    }
  }
  for (const id of old.keys()) if (!now.has(id)) removed.push(id);
  return { added, changed, removed };
}

function crop(ir, nodeId, png) {
  const { decodePng, cropCapture } = require('../verifier/png-diff');
  const vp = ir.meta?.viewport;
  const b = box(indexNodes(ir).get(nodeId)?.node || {});
  if (!b || !vp || !(vp.width > 0 && vp.height > 0)) throw new Error('该设计区域缺少有效坐标');
  if (png.length < 24 || png.readUInt32BE(16) * png.readUInt32BE(20) > 16000000) throw new Error('原图超过裁剪尺寸上限');
  const image = decodePng(png);
  const sx = image.width / vp.width, sy = image.height / vp.height;
  if (Math.abs(sx - sy) > Math.max(1 / vp.width, 1 / vp.height)) throw new Error('原图比例与 IR 坐标系不符');
  const x = Math.max(0, Math.floor(b.x * sx)), y = Math.max(0, Math.floor(b.y * sy));
  const width = Math.min(image.width, Math.ceil((b.x + b.width) * sx)) - x;
  const height = Math.min(image.height, Math.ceil((b.y + b.height) * sy)) - y;
  return { box: [x, y, width, height], png: cropCapture(image, { x, y, width, height }) };
}

module.exports = { summary, region, delta, crop, semantic, indexNodes, tokenEstimate, textPage };
