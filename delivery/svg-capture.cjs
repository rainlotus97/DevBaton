const fs = require('node:fs');
const path = require('node:path');
const { SaxesParser } = require('saxes');
const { VERSION, hash, requireThat } = require('./protocol.cjs');

const SVG = 'http://www.w3.org/2000/svg';
const XLINK = 'http://www.w3.org/1999/xlink';
const tags = new Set(('svg g path rect circle ellipse line polyline polygon text tspan textPath title desc ' +
  'defs symbol use style image clipPath mask pattern linearGradient radialGradient stop filter marker foreignObject').split(' '));

function staticStyle(value) {
  const local = value.replace(/url\(\s*(['"]?)#[\p{L}\p{N}_.:-]+\1\s*\)/giu, '');
  requireThat(!/url\s*\(|@|\\|\/\*|(?:image-set|image|src|expression)\s*\(|(?:animation|transition)[\w-]*\s*:/i.test(local),
    'SVG 样式只允许本地图层引用和静态样式');
}

// The collection and preview path needs neither a browser nor the IR runtime.
// Parse XML, including entity-decoded attributes, before storing the exact bytes.
function validateSvg(svg) {
  requireThat(typeof svg === 'string' && Buffer.byteLength(svg) <= 16 * 1024 * 1024 && svg.trim(),
    '请粘贴不超过 16 MiB 的单个 SVG');
  const invalid = '请粘贴一份完整且格式正确的 SVG';
  const parser = new SaxesParser({ xmlns: true, additionalNamespaces: { '': SVG, xlink: XLINK } });
  const stack = [], ids = new Map(), catalog = {};
  let root, count = 0;
  parser.on('error', () => { throw new Error(invalid); });
  const declaration = () => { throw new Error('SVG 不允许脚本、事件、实体或外部声明'); };
  parser.on('doctype', declaration);
  parser.on('processinginstruction', declaration);
  parser.on('xmldecl', ({ encoding }) => requireThat(!encoding || /^utf-?8$/i.test(encoding), '请使用 UTF-8 格式的 SVG'));
  parser.on('opentag', tag => {
    const parent = stack.at(-1);
    const backdrop = tag.local === 'div' && tag.uri === 'http://www.w3.org/1999/xhtml' && parent?.tag === 'foreignObject';
    if (!parent) {
      requireThat(tag.name === 'svg' && tag.uri === SVG, invalid);
      const attr = key => tag.attributes[key]?.value?.trim();
      const view = attr('viewBox')?.split(/[\s,]+/).map(Number);
      const size = ['width', 'height'].map((key, i) => {
        const value = attr(key);
        return /^(?:\d+\.?\d*|\.\d+)(?:px)?$/.test(value) ? parseFloat(value) : view?.[i + 2];
      });
      if (size.every(n => Number.isFinite(n) && n > 0)) catalog.size = size;
    } else if (stack.length === 1 && tag.local === 'g' && (catalog.groups?.length || 0) < 3) {
      const group = tag.attributes['data-name']?.value || tag.attributes.id?.value;
      if (group && group.length <= 24) (catalog.groups ||= []).push(group);
    }
    requireThat(parent?.tag !== 'div' && parent?.tag !== 'style' &&
      (backdrop || (tag.uri === SVG && (tags.has(tag.local) || /^fe[A-Z]\w+$/.test(tag.local)))),
      'SVG 含不支持的元素，请移除脚本、动画或嵌入网页');
    requireThat(++count <= 50000 && stack.length < 64, 'SVG 层级或引用过多，请简化图层');
    const node = { tag: tag.local, children: [], cost: 0 };
    if (parent) parent.children.push(node);
    else root = node;
    stack.push(node);
    for (const { local, value, uri } of Object.values(tag.attributes)) {
      node.cost += value.length;
      requireThat(!/^(on|src|base$)/i.test(local), 'SVG 不允许事件、脚本或外部资源');
      if (local === 'id' && !ids.has(value)) ids.set(value, node);
      if (local.toLowerCase() === 'href') {
        requireThat((!uri || uri === XLINK) && (/^#[^\s]+$/.test(value) ||
          (tag.local === 'image' && /^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/=\s]+$/.test(value))),
          'SVG 不允许外部链接，请将图片内嵌为 PNG、JPEG 或 WebP');
        if (tag.local === 'use') {
          requireThat(!node.target, '请为每个 use 指定唯一引用');
          node.target = value.slice(1);
        }
      } else if (local === 'style' || /url\s*\(|\\/i.test(value)) staticStyle(value);
    }
  });
  function text(value) {
    const node = stack.at(-1);
    if (!node) return;
    node.cost += value.length;
    if (node.tag === 'style') {
      requireThat(node.cost <= 65536, 'SVG 样式表过大，请简化样式');
      node.css = (node.css || '') + value;
    }
    if (node.tag === 'div') requireThat(!value.trim(), 'SVG 不支持嵌入网页');
  }
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    const node = stack.pop();
    if (node.css) staticStyle(node.css);
  });
  parser.write(svg.trim()).close();
  requireThat(root, invalid);
  // Bound transitive uses and cycles before an image decoder sees the source.
  let expanded = 0, nodes = 0;
  function visit(node, depth) {
    expanded += node.cost;
    requireThat(++nodes <= 50000 && depth <= 64 && expanded <= 64 * 1024 * 1024,
      'SVG 层级或引用过多，请简化图层');
    if (node.target && ids.has(node.target)) visit(ids.get(node.target), depth + 1);
    for (const child of node.children) visit(child, depth + 1);
  }
  visit(root, 0);
  return { source: svg.trim().replace(/^<\?xml\s+[^?]*\?>/i, ''), nodes, catalog };
}

// Runs via Playwright against a blank offline page. Parse in a detached XML
// document and validate before importing nodes. Never interpolate SVG into HTML.
function mount(source) {
  const ns = 'http://www.w3.org/2000/svg';
  const xml = new DOMParser().parseFromString(
    '<capture xmlns="' + ns + '" xmlns:xlink="http://www.w3.org/1999/xlink">' + source + '</capture>', 'image/svg+xml');
  const container = xml.documentElement;
  const root = container.firstElementChild;
  if (container.localName !== 'capture' || container.children.length !== 1 || root?.localName !== 'svg' ||
      root.namespaceURI !== ns || [...container.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) {
    throw new Error('请粘贴一份完整且格式正确的 SVG');
  }
  const view = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  function size(key, index) {
    const attr = root.getAttribute(key)?.trim();
    if ((!attr || attr === '100%') && view?.length === 4) return view[index];
    return /^(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/.test(attr) ? parseFloat(attr) : NaN;
  }
  const width = Math.ceil(size('width', 2)), height = Math.ceil(size('height', 3));
  if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16000000)) {
    throw new Error('请指定 SVG 宽高或 viewBox，单边不超过 8192 px，面积不超过 1600 万像素');
  }
  const svg = document.importNode(root, true);
  svg.style.setProperty('display', 'block', 'important');
  svg.style.setProperty('width', width + 'px', 'important');
  svg.style.setProperty('height', height + 'px', 'important');
  document.body.appendChild(svg);
  return { width, height };
}

function validatedSource(svg) {
  const { source, nodes } = validateSvg(svg);
  requireThat(nodes <= 5000, 'IR 转换最多支持 5000 个展开后的 SVG 节点，请拆分设计后重试');
  return source;
}

async function renderDesign(browser, svg, options = {}) {
  return renderValidated(browser, validatedSource(svg), options);
}

async function renderValidated(browser, source, options = {}) {
  const platform = options.sourcePlatform;
  const sourcePlatform = platform && platform !== 'svg' ? platform :
    /master_svg|mastergo/i.test(source) ? 'mastergo' : /figma/i.test(source) ? 'figma' :
      /lanhu|蓝湖/i.test(source) ? 'lanhu' : 'svg';
  const page = await browser.newPage({ javaScriptEnabled: false, offline: true, serviceWorkers: 'block', deviceScaleFactor: 1 });
  try {
    return await extract(page, source, sourcePlatform, options);
  } finally {
    await page.close();
  }
}

// These switches select trusted built-in passes only. They never relax XML
// validation or accept source code, local filenames or executable plugin names.
function preprocessOptions(input = {}) {
  return { stripComments: input.stripComments !== false, snapToGrid: input.snapToGrid === true, ocr: input.ocr !== false,
    adapters:require('../packages/ir2-core/design-adapters').validate(input.adapters) };
}

async function extract(page, source, sourcePlatform, { thumbnail = true, preprocess }) {
  await page.route('**/*', route => route.abort('blockedbyclient'));
  await page.setContent(`<!DOCTYPE html><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'">
    <body style="margin:0!important;padding:0!important;overflow:hidden!important">`);
  const size = await page.evaluate(mount, source);
  await page.setViewportSize(size);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.querySelectorAll('svg image'), async el => {
      const image = new Image();
      image.src = el.href.baseVal;
      await image.decode();
    }));
  });
  const options = { type: 'png', omitBackground: true, animations: 'disabled' };
  // The compositor may still be presenting the previous viewport even after fonts.ready.
  // Require consecutive identical captures, including alpha, before caching a baseline.
  let baseline;
  for(let attempt=0;attempt<5;attempt++){
    await require('node:timers/promises').setTimeout(50);
    const frame=await page.screenshot(options);
    if(baseline && baseline.equals(frame))break;
    requireThat(attempt<4,'SVG 原图仍在变化，请检查字体与图片加载');
    baseline=frame;
  }
  const scale = Math.min(1, 360 / size.width, 240 / size.height);
  let preview = baseline;
  if (thumbnail && scale < 1) {
    await page.evaluate(scale => {
      document.body.style.transformOrigin = '0 0';
      document.body.style.transform = 'scale(' + scale + ')';
    }, scale);
    preview = await page.screenshot({ ...options, clip: { x: 0, y: 0,
      width: Math.min(360, Math.ceil(size.width * scale)), height: Math.min(240, Math.ceil(size.height * scale)) } });
    await page.evaluate(() => { document.body.style.transform = 'none'; });
  }
  // Only the trusted project extractor runs. It mutates use elements, hence
  // capture the original image first.
  const runtime = ['utils', 'style-parser', 'l1-extractor', 'layout-normalizer', 'layout-infer', 'vlm-bridge']
    .map(file => fs.readFileSync(path.join(__dirname, '../packages/ir2-core', file + '.js'), 'utf8')).join('\n;');
  await page.evaluate(runtime + '\n;void 0;');
  const passes = preprocessOptions(preprocess);
  const adapters = require('../packages/ir2-core/design-adapters');
  const layers = passes.adapters.some(r=>r.match.attribute) ? await page.evaluate(adapters.layerMatches, passes.adapters) : [];
  const ir = await page.evaluate(({ sourcePlatform, passes }) => {
    const svg = document.body.firstElementChild;
    if (passes.stripComments) {
      const walker = document.createTreeWalker(svg, NodeFilter.SHOW_COMMENT);
      const comments = [];
      while (walker.nextNode()) comments.push(walker.currentNode);
      comments.forEach(node => node.remove());
    }
    const scene = window.IR2.L1Extractor.extractL1Scene(svg);
    return window.IR2.LayoutInfer.buildIR2Document(scene, { sourcePlatform, snapToGrid: passes.snapToGrid });
  }, { sourcePlatform, passes });
  adapters.annotate(ir,passes.adapters,sourcePlatform,layers);
  if (passes.ocr) await annotateOutlines(page, ir);
  return { ir, baseline, preview };
}

// OCR suggestions are never promoted to original text. The original glyph
// asset, box and image are still the source of truth, even on machines with OCR.
async function annotateOutlines(page, ir) {
  const targets = new Map();
  const overlays = new Set(ir.meta?.occluded?.map(row => row.coveredBy));
  const foreground = new Set();
  function visit(node, inOverlay = false) {
    inOverlay ||= overlays.has(node.id);
    if (node?.meta?.needsOcr) {
      targets.set(node.id, node);
      if (inOverlay) foreground.add(node.id);
    }
    node?.children?.forEach(child => visit(child, inOverlay));
  }
  visit(ir.root);
  if (!targets.size) return;
  // Keep the raster and inference budget bounded even on very large artboards.
  // Spread samples across the document instead of abandoning the entire page.
  const eligible = [...targets.values()].filter(n => {
    const b = n.layout?.boundingBox;
    return n.text?.fallbackGlyphAssetId && b?.width > 0 && b.height > 0 &&
      b.width / Math.max(8, b.height) <= 80;
  });
  const count = Math.min(64, eligible.length);
  if (!count) return;
  const priority = eligible.filter(n => foreground.has(n.id)).slice(0, Math.floor(count/2));
  const rest = eligible.filter(n => !priority.includes(n));
  const remaining = count - priority.length;
  const selected = priority.concat(Array.from({length:remaining}, (_,i) =>
    rest[Math.floor(i * (rest.length - 1) / Math.max(1, remaining - 1))]));
  const assets = Object.fromEntries(selected.map(n => {
    const id = n.text.fallbackGlyphAssetId;
    return [id, ir.assets[id]];
  }));
  const crops = await page.evaluate(doc => window.IR2.VlmBridge.renderOcrGlyphCrops(doc), {
    root:{children:selected.map(({id,type,meta,text,layout})=>({id,type,meta,text,layout}))}, assets
  });
  if (!crops.length) return;
  const { recognizeGlyphCrops } = require('../packages/ir2-core/local-ocr');
  const unique = new Map();
  for (const crop of crops) {
    if (!unique.has(crop.pngBase64)) unique.set(crop.pngBase64, crop);
  }
  const { texts, engine } = await recognizeGlyphCrops([...unique.values()], { singleLine:true });
  for (const { id, pngBase64 } of crops) {
    const candidate = texts[unique.get(pngBase64).id];
    // Symbol-only guesses are indistinguishable from icons and decoration.
    // Keep the outline asset and request confirmation instead of suggesting text.
    if (!candidate || !/[\p{L}\p{N}]/u.test(candidate)) continue;
    const node = targets.get(id);
    if (!node) continue;
    node.meta.ocr = {
      source: engine, version: 'local-ocr/2', confidence: 'unverified', requiresConfirmation: true,
      ...(/[0-9０-９%％¥￥$€]/u.test(candidate) ? { sensitive: true } : { candidate })
    };
  }
}

// Cache only immutable derived bytes, never project references or mutable IR.
// Content-addressed manifests are written anew to the requesting project.
const renders = new Map();
let idle;
function expireRenders() {
  if (idle) return idle.refresh();
  idle = setTimeout(() => {
    renders.clear();
    cacheBytes = 0;
    idle = undefined;
  }, 10 * 60 * 1000);
  idle.unref();
}
let cacheBytes = 0;
const CACHE_BYTES = 24 * 1024 * 1024;
async function captureOnce(svg, source, preprocess) {
  const key = hash(svg) + ':' + JSON.stringify(preprocessOptions(preprocess));
  const hit = renders.get(key);
  if (hit) {
    renders.delete(key);
    renders.set(key, hit);
    expireRenders();
    return { ...hit, ir: JSON.parse(hit.document), cacheHit: true };
  }
  const { chromium } = require('playwright-core');
  const { launchBrowser } = require('../packages/verifier/playwright-collector');
  const browser = await launchBrowser(chromium);
  let timer;
  try {
    const result = await Promise.race([renderValidated(browser, source, { preprocess }), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('SVG 渲染超时，请简化图层后重试')), 20000);
    })]);
    const { ir, preview, baseline } = result;
    const document = JSON.stringify(ir);
    const size = Buffer.byteLength(document) + preview.length + baseline.length;
    if (size <= CACHE_BYTES && !renders.has(key)) {
      while (renders.size >= 16 || cacheBytes + size > CACHE_BYTES) {
        const oldest = renders.keys().next().value;
        cacheBytes -= renders.get(oldest).size;
        renders.delete(oldest);
      }
      renders.set(key, { size, document, preview, baseline });
      cacheBytes += size;
      expireRenders();
    }
    return { ...result, cacheHit: false };
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

async function captureSvg({ svg, name, platform, design = {} }, blobs) {
  const source = validatedSource(svg);
  requireThat(platform === 'web' || platform === 'arkui', '请选择 Web 或 ArkUI 项目');
  requireThat(name === undefined || typeof name === 'string', '请提供 SVG 名称');
  name = name?.trim() || '粘贴的 SVG';
  requireThat(name.length <= 255, 'SVG 名称过长');
  const { validateIR2 } = require('../packages/ir2-core/validator');
  const { emitCompactBlueprint, emitAgentHandoff } = require('../packages/emitters/handoff-emitter');
  const { emitHtmlDocument } = require('../packages/emitters/html-emitter');
  const { emitArkUI } = require('../packages/emitters/arkui-emitter');
  const { ir, baseline, preview, cacheHit } = await captureOnce(svg, source, design.preprocess);
  const report = validateIR2(ir);
  requireThat(report.valid && ir.root?.id, '无法生成有效 IR2，请检查 SVG 图层。' + report.errors.slice(0, 2).join(' '));
  const opts = { viewportWidth: ir.meta.viewport.width, scalePct: 100, scaleMode: 'proportional', textPolicy: 'auto' };
  const lang = platform === 'arkui' ? 'arkui' : 'html';
  const code = lang === 'arkui' ? emitArkUI(ir, opts) : emitHtmlDocument(ir, opts);
  const blueprint = emitCompactBlueprint(ir, design.compression);
  const handoff = emitAgentHandoff(ir, opts);
  const assets = Object.entries(ir.assets).filter(([, asset]) => asset.kind === 'svg')
    .map(([id, asset]) => ({ name: id + '.svg', ref: blobs.put('image/svg+xml', Buffer.from(asset.content)) }));
  const manifest = {
    version: VERSION, bundleId: 'paste', itemId: 'svg-' + hash(svg).slice(0, 24), name, notes: '',
    viewport: ir.meta.viewport, componentContract: ir.componentContract || { props: [], callbacks: [] },
    files: {
      svg: blobs.put('image/svg+xml', Buffer.from(svg)), ir: blobs.put('ir2/document', ir),
      summary: blobs.put('design/summary', require('../packages/ir2-core/design-context').summary(ir, design)),
      blueprint: blobs.put('ir2/blueprint', blueprint), baseline: blobs.put('image/png', baseline),
      preview: blobs.put('image/png', preview), handoff: blobs.put('text/markdown', Buffer.from(handoff)),
      code: { [lang]: blobs.put('code/' + lang, Buffer.from(code)) }, assets
    },
    checks: [
      { check: 'component-source', status: 'PASS' },
      { check: 'component-schema', status: 'PASS', report: blobs.put('ui-forge/schema-report', report) },
      { check: 'component-runtime', status: 'NOT_RUN' }
    ]
  };
  return { ref: blobs.put('ui-forge/component', manifest), manifest, rootId: ir.root.id, cacheHit };
}

module.exports = { captureSvg, validateSvg, renderDesign };
