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
  const stack = [], ids = new Map();
  let root, count = 0;
  parser.on('error', () => { throw new Error(invalid); });
  const declaration = () => { throw new Error('SVG 不允许脚本、事件、实体或外部声明'); };
  parser.on('doctype', declaration);
  parser.on('processinginstruction', declaration);
  parser.on('xmldecl', ({ encoding }) => requireThat(!encoding || /^utf-?8$/i.test(encoding), '请使用 UTF-8 格式的 SVG'));
  parser.on('opentag', tag => {
    const parent = stack.at(-1);
    const backdrop = tag.local === 'div' && tag.uri === 'http://www.w3.org/1999/xhtml' && parent?.tag === 'foreignObject';
    if (!parent) requireThat(tag.name === 'svg' && tag.uri === SVG, invalid);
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
  return { source: svg.trim().replace(/^<\?xml\s+[^?]*\?>/i, ''), nodes };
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

async function render(browser, source) {
  const page = await browser.newPage({ javaScriptEnabled: false, offline: true, serviceWorkers: 'block', deviceScaleFactor: 1 });
  await page.route('**/*', route => route.abort('blockedbyclient'));
  await page.setContent(`<!DOCTYPE html><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'">
    <body style="margin:0!important;padding:0!important;overflow:hidden!important">`);
  const size = await page.evaluate(mount, source);
  await page.setViewportSize(size);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const options = { type: 'png', omitBackground: true, animations: 'disabled' };
  const baseline = await page.screenshot(options);
  const scale = Math.min(1, 360 / size.width, 240 / size.height);
  let preview = baseline;
  if (scale < 1) {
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
  const runtime = ['utils', 'style-parser', 'l1-extractor', 'layout-normalizer', 'layout-infer']
    .map(file => fs.readFileSync(path.join(__dirname, '../packages/ir2-core', file + '.js'), 'utf8')).join('\n;');
  await page.evaluate(runtime + '\n;void 0;');
  const ir = await page.evaluate(sourcePlatform => {
    const scene = window.IR2.L1Extractor.extractL1Scene(document.body.firstElementChild);
    const doc = window.IR2.LayoutInfer.buildIR2Document(scene, { sourcePlatform });
    // The layout pass folds a full-size box into its artboard. For a single
    // shape retain the real artboard as well so the layer can still be bound.
    if (scene.flatNodes.length === 1 && doc.root.id !== 'root_canvas' && !doc.root.children?.length) {
      const { root } = window.IR2.LayoutInfer.buildIR2Document({ ...scene, flatNodes: [] }, { sourcePlatform });
      root.children = [doc.root];
      doc.root = root;
      doc.componentContract = window.IR2.LayoutNormalizer.annotateComponentContracts(doc, {});
    }
    doc.meta.viewport.devicePixelRatio = 1;
    return doc;
  }, /master_svg|mastergo/i.test(source) ? 'mastergo' : /figma/i.test(source) ? 'figma' : 'svg');
  return { ir, baseline, preview };
}

async function captureSvg({ svg, name, platform }, blobs) {
  const { source, nodes } = validateSvg(svg);
  requireThat(nodes <= 5000, 'IR 转换最多支持 5000 个展开后的 SVG 节点，请拆分设计后重试');
  requireThat(platform === 'web' || platform === 'arkui', '请选择 Web 或 ArkUI 项目');
  requireThat(name === undefined || typeof name === 'string', '请提供 SVG 名称');
  name = name?.trim() || '粘贴的 SVG';
  requireThat(name.length <= 255, 'SVG 名称过长');
  const { chromium } = require('playwright-core');
  const { launchBrowser } = require('../packages/verifier/playwright-collector');
  const { validateIR2 } = require('../packages/ir2-core/validator');
  const { emitCompactBlueprint, emitAgentHandoff } = require('../packages/emitters/handoff-emitter');
  const { emitHtmlDocument } = require('../packages/emitters/html-emitter');
  const { emitArkUI } = require('../packages/emitters/arkui-emitter');
  const browser = await launchBrowser(chromium);
  let timer, result;
  try {
    result = await Promise.race([render(browser, source), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('SVG 渲染超时，请简化图层后重试')), 20000);
    })]);
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
  const { ir, baseline, preview } = result;
  const report = validateIR2(ir);
  requireThat(report.valid && ir.root?.id, '无法生成有效 IR2，请检查 SVG 图层。' + report.errors.slice(0, 2).join(' '));
  const opts = { viewportWidth: ir.meta.viewport.width, scalePct: 100, scaleMode: 'proportional', textPolicy: 'auto' };
  const lang = platform === 'arkui' ? 'arkui' : 'html';
  const code = lang === 'arkui' ? emitArkUI(ir, opts) : emitHtmlDocument(ir, opts);
  const blueprint = emitCompactBlueprint(ir);
  const handoff = emitAgentHandoff(ir, opts);
  const assets = Object.entries(ir.assets).filter(([, asset]) => asset.kind === 'svg')
    .map(([id, asset]) => ({ name: id + '.svg', ref: blobs.put('image/svg+xml', Buffer.from(asset.content)) }));
  const manifest = {
    version: VERSION, bundleId: 'paste', itemId: 'svg-' + hash(svg).slice(0, 24), name, notes: '',
    viewport: ir.meta.viewport, componentContract: ir.componentContract || { props: [], callbacks: [] },
    files: {
      svg: blobs.put('image/svg+xml', Buffer.from(svg)), ir: blobs.put('ir2/document', ir),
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
  return { ref: blobs.put('ui-forge/component', manifest), manifest, rootId: ir.root.id };
}

module.exports = { captureSvg, validateSvg };
