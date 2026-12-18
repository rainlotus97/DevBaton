(function (ns) {
  const { deepClone, namespaceSvgIds } = ns.Utils;
  const { extractL1Scene } = ns.L1Extractor;
  const { buildIR2Document } = ns.LayoutInfer;
  const { validateIR2 } = ns.Validator;
  const {
    exportPng,
    buildCompactManifest,
    buildVlmPrompt,
    applyVlmPatch,
    renderOcrGlyphCrops,
    calibrateOutlinedTextTypography,
    transformKeyValueFields,
    applyStressTestTexts
  } = ns.VlmBridge;
  const { renderIR2ToDOM, emitHtmlDocument } = ns.HtmlEmitter;
  const { emitArkUI } = ns.ArkUiEmitter;
  const { emitSwiftUI } = ns.SwiftUiEmitter;
  const { emitCompose } = ns.ComposeEmitter;
  const { emitAgentHandoff, emitCompactBlueprint, emitAgentSkillMd } = ns.HandoffEmitter;
  const { buildZip, base64DataUrlToBytes } = ns.ZipBuilder;
  const { measureDomSnapshot, verifyFidelity } = ns.DiffEngine;

  const inStudio = /^(?:\/workflows\/[a-zA-Z][\w-]{0,31})?\/studio\//.test(location.pathname);
  const binding = inStudio && new URLSearchParams(location.search).get('binding');
  const embedded = inStudio && parent !== window;
  const workflow = inStudio ? new URL('../', location.href) : new URL('http://127.0.0.1:4180/');
  const workflowLink = document.getElementById('openDelivery');
  if (inStudio) workflowLink.href = workflow.href;
  document.documentElement.classList.toggle('embedded', embedded);
  if (inStudio) document.querySelector('#workflowEntry span').hidden = true;
  const endpoint = (location.protocol === 'file:' ? 'http://127.0.0.1:4173' : location.origin) + '/mcp';
  document.querySelector('#mcpEndpointBadge code').textContent = endpoint;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => '&#' + char.charCodeAt(0) + ';');
  function deliver(bundleId, itemId) {
    if (embedded) parent.postMessage({ type: 'uiforge:deliver', bundleId, itemId }, location.origin);
    else {
      const url = new URL(workflow);
      url.search = new URLSearchParams({ bundleId, itemId });
      workflowLink.href = url.href;
      window.open(url.href, '_blank', 'noopener,noreferrer');
      setStatus('组件已归档。若浏览器未打开新页面，请点击上方「打开交付工作台」。');
    }
  }

  const state = {
    dirty: false,
    metaDirty: false,
    saving: false,
    rawSvg: '',
    l1Scene: null,
    hydratedIrDoc: null,
    irDoc: null,
    activeMidTab: 'sidebyside',
    activeJsonTab: 'ir2',
    activeStates: {},
    parseToken: 0,
    editingNodeId: null,
    editingOrigFontSize: null,
    activePage: 'workbench',
    activeEditingBundleId: null,
    activeEditingItemId: null,
    loadedItemSvg: null,
    selectedReqId: null,
    expandedBundleIds: new Set(),
    mcpBundles: []
  };

  const els = {
    fileInput: document.getElementById('fileInput'),
    svgInput: document.getElementById('svgInput'),
    jsonOutput: document.getElementById('jsonOutput'),
    status: document.getElementById('status'),
    sandbox: document.getElementById('sandbox'),
    report: document.getElementById('validationReport'),
    badgeScore: document.getElementById('badgeScore'),
    stageOriginal: document.getElementById('stageOriginal'),
    stagePreview: document.getElementById('stagePreview'),
    stageCompareLeft: document.getElementById('stageCompareLeft'),
    stageCompareRight: document.getElementById('stageCompareRight'),
    curtainBaseSvg: document.getElementById('curtainBaseSvg'),
    curtainTopHtml: document.getElementById('curtainTopHtml'),
    curtainDivider: document.getElementById('curtainDivider'),
    curtainControls: document.getElementById('curtainControls'),
    rngCurtain: document.getElementById('rngCurtain'),
    lblCurtain: document.getElementById('lblCurtain'),
    rngOpacity: document.getElementById('rngOpacity'),
    lblOpacity: document.getElementById('lblOpacity'),
    rngScale: document.getElementById('rngScale'),
    lblScale: document.getElementById('lblScale'),
    selScaleMode: document.getElementById('selScaleMode'),
    selTextPolicy: document.getElementById('selTextPolicy'),
    stateBar: document.getElementById('stateBar'),
    chkCompactAssets: document.getElementById('chkCompactAssets'),
    compactAssetsWrap: document.getElementById('compactAssetsWrap'),
    chkAbsoluteMode: document.getElementById('chkAbsoluteMode'),
    chkShowLayoutGuides: document.getElementById('chkShowLayoutGuides'),
    selStressMode: document.getElementById('selStressMode'),
    selKvMode: document.getElementById('selKvMode'),
    overlayLegend: document.getElementById('overlayLegend'),
    previewModeWrap: document.getElementById('previewModeWrap'),
    advancedBar: document.getElementById('advancedBar'),
    patchInput: document.getElementById('patchInput'),
    workspaceGrid: document.getElementById('pageWorkbench'),
    pageWorkbench: document.getElementById('pageWorkbench'),
    pageRequirements: document.getElementById('pageRequirements'),
    workbenchHeaderControls: document.getElementById('workbenchHeaderControls'),
    panelLeft: document.getElementById('panelLeft'),
    innerLeft: document.getElementById('innerLeft'),
    stripLeft: document.getElementById('stripLeft'),
    panelRight: document.getElementById('panelRight'),
    innerRight: document.getElementById('innerRight'),
    stripRight: document.getElementById('stripRight'),
    selExportLang: document.getElementById('selExportLang'),
    inpItemName: document.getElementById('inpItemName'),
    inpItemNotes: document.getElementById('inpItemNotes'),
    selTargetBundle: document.getElementById('selTargetBundle'),
    inpNewReqTitle: document.getElementById('inpNewReqTitle'),
    inpNewReqLink: document.getElementById('inpNewReqLink'),
    btnSaveAndDeliver: document.getElementById('btnSaveAndDeliver'),
    btnSaveToRequirement: document.getElementById('btnSaveToRequirement'),
    btnSaveAsNewItem: document.getElementById('btnSaveAsNewItem'),
    lblSavedReqCount: document.getElementById('lblSavedReqCount'),
    reqTreeList: document.getElementById('reqTreeList'),
    selReqFilterStatus: document.getElementById('selReqFilterStatus'),
    lblDetailShortId: document.getElementById('lblDetailShortId'),
    reqDetailEmpty: document.getElementById('reqDetailEmpty'),
    reqDetailForm: document.getElementById('reqDetailForm'),
    detReqTitle: document.getElementById('detReqTitle'),
    detReqLink: document.getElementById('detReqLink'),
    detReqLang: document.getElementById('detReqLang'),
    detReqStatus: document.getElementById('detReqStatus'),
    detReqNotes: document.getElementById('detReqNotes'),
    agentTipText: document.getElementById('agentTipText'),
    inlineTextEditor: document.getElementById('inlineTextEditor'),
    inlineEditorTitle: document.getElementById('inlineEditorTitle'),
    inpInlineText: document.getElementById('inpInlineText'),
    inpInlineFontSize: document.getElementById('inpInlineFontSize'),
    selInlineFontWeight: document.getElementById('selInlineFontWeight'),
    chkSyncSameFontSize: document.getElementById('chkSyncSameFontSize')
  };

  function setStatus(msg) {
    els.status.textContent = msg;
  }

  function mountOriginalSvg(container, rawSvg, prefix, viewport, extraHtml = '') {
    if (!container) return;
    if (!rawSvg) {
      container.innerHTML = extraHtml;
      return;
    }
    const scopedSvg = typeof namespaceSvgIds === 'function'
      ? namespaceSvgIds(rawSvg, prefix)
      : rawSvg;
    container.innerHTML = scopedSvg + extraHtml;
    const svgEl = container.querySelector('svg');
    if (svgEl && viewport && viewport.width > 0 && viewport.height > 0) {
      const wAttr = (svgEl.getAttribute('width') || '').trim();
      const hAttr = (svgEl.getAttribute('height') || '').trim();
      if (!wAttr || wAttr.endsWith('%')) svgEl.style.width = `${Math.round(viewport.width)}px`;
      if (!hAttr || hAttr.endsWith('%')) svgEl.style.height = `${Math.round(viewport.height)}px`;
      svgEl.style.display = 'block';
    }
  }

  function renderOverlay(rawSvg, flatNodes) {
    mountOriginalSvg(els.stageOriginal, rawSvg, 'orig_ov_', state.l1Scene?.viewport, '<div class="overlay" id="overlayLayer"></div>');
    const overlay = document.getElementById('overlayLayer');
    const colors = { Text: '#ff4d4f', Vector: '#52c41a', Image: '#52c41a', Box: '#1677ff', Divider: '#faad14' };

    for (const n of flatNodes) {
      const b = n.boundingBox;
      const c = colors[n.type] || '#ccc';
      const el = document.createElement('div');
      el.style.cssText = `position:absolute;left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${Math.max(2, b.height)}px;border:1px solid ${c};`;
      if (n.type === 'Text' || n.type === 'Vector' || n.type === 'Image') {
        const tag = document.createElement('span');
        tag.className = 'box-tag';
        tag.textContent = n.id;
        tag.style.cssText = `top:-12px;left:0;background:${c};color:#fff;`;
        el.appendChild(tag);
      }
      overlay.appendChild(el);
    }
  }

  function updateCurtainStyle() {
    const pct = Number(els.rngCurtain.value);
    const op = Number(els.rngOpacity.value) / 100;
    els.lblCurtain.textContent = `${pct}%`;
    els.lblOpacity.textContent = `${Math.round(op * 100)}%`;
    els.curtainTopHtml.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
    els.curtainTopHtml.style.opacity = String(op);
    els.curtainDivider.style.left = `${pct}%`;
  }

  function renderStateControls() {
    const states = state.irDoc?.states || [];
    if (states.length === 0) {
      els.stateBar.classList.add('hidden');
      els.stateBar.innerHTML = '';
      return;
    }
    els.stateBar.classList.remove('hidden');
    els.stateBar.innerHTML = '<strong>交互状态调试：</strong>';
    for (const st of states) {
      const btn = document.createElement('button');
      const active = Boolean(state.activeStates[st.id]);
      btn.className = 'state-btn' + (active ? ' active' : '');
      btn.textContent = `${st.name} (${active ? '已触发' : '默认'})`;
      btn.onclick = () => {
        state.activeStates[st.id] = !state.activeStates[st.id];
        recomputeAndRender();
      };
      els.stateBar.appendChild(btn);
    }
  }

  function highlightNodeInPreview(irId) {
    document.querySelectorAll('.ir2-highlight-pulse').forEach(el => el.classList.remove('ir2-highlight-pulse'));
    document.querySelectorAll(`[data-ir-id="${irId}"]`).forEach(el => {
      el.classList.add('ir2-highlight-pulse');
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    });
  }

  function renderValidationReport(res, fidelityRes) {
    const combinedScore = fidelityRes
      ? Math.round(res.score * 0.4 + fidelityRes.geometryScore * 0.6)
      : res.score;
    const isOk = res.valid && (!fidelityRes || fidelityRes.passed);
    els.badgeScore.textContent = `${isOk ? '通过' : '需关注'} · ${combinedScore} 分`;
    els.badgeScore.className = 'badge ' + (!res.valid ? 'fail' : (res.warnings.length || (fidelityRes && !fidelityRes.passed)) ? 'warn' : 'pass');

    const ef = res.stats.effectsCaptured;
    const glyphCount = res.stats.pendingOcrNodes - (res.stats.pendingOcrWithoutGlyph || 0);
    const lines = [
      `<div class="report-item"><strong>1. 节点树结构：</strong>共 ${res.stats.totalNodes} 节点（容器 ${res.stats.containers} [Grid ${res.stats.gridNodes}] / 文本 ${res.stats.textNodes}${glyphCount > 0 ? ` [矢量字形 ${glyphCount}]` : ''} / 图标 ${res.stats.vectorNodes} / 开关 ${res.stats.switchNodes} / 分割线 ${res.stats.dividerNodes}），资产 ${res.stats.assetCount} 项，Tokens ${res.stats.tokenCount} 项${res.stats.stateCount ? `，交互态 ${res.stats.stateCount} 项` : ''}。</div>`,
      `<div class="report-item"><strong>2. 视觉特效：</strong>渐变 ${ef.gradients} · 边框 ${ef.borders} · 圆角 ${ef.radius} · 毛玻璃 ${ef.blurs} · 阴影 ${ef.shadows}。</div>`
    ];

    if (fidelityRes) {
      const cls = fidelityRes.passed ? 'report-ok' : 'report-warn';
      lines.push(`<div class="report-item ${cls}"><strong>3. 实时几何对齐：</strong>${fidelityRes.passedGeometry}/${fidelityRes.totalChecked} 节点对齐基准（${fidelityRes.geometryScore}%）</div>`);
      if (fidelityRes.geometryDrifts.length > 0) {
        fidelityRes.geometryDrifts.slice(0, 8).forEach(d => {
          lines.push(`<div class="report-item report-warn drift-link" data-highlight-id="${d.id}" title="点击在预览中定位该节点">↳ ${d.id} (${d.type}): Δx=${d.delta.dx}, Δy=${d.delta.dy}, Δw=${d.delta.dw}, Δh=${d.delta.dh}</div>`);
        });
      }
    }

    if (res.errors.length === 0) {
      lines.push('<div class="report-item report-ok">✓ IR2 v2.2 协议契约与资产引用全部合法。</div>');
    } else {
      res.errors.forEach(e => lines.push(`<div class="report-item report-err">✗ ${e}</div>`));
    }

    res.warnings.forEach(w => lines.push(`<div class="report-item report-warn">⚠ ${w}</div>`));
    els.report.innerHTML = lines.join('');

    els.report.querySelectorAll('[data-highlight-id]').forEach(el => {
      el.onclick = () => highlightNodeInPreview(el.dataset.highlightId);
    });
  }

  function currentEmitOptions(doc) {
    const scalePct = Number(els.rngScale.value) / 100;
    const vpW = Math.round((doc?.meta?.viewport?.width || 0) * scalePct);
    return {
      viewportWidth: vpW,
      scalePct: Number(els.rngScale.value),
      scaleMode: els.selScaleMode?.value || 'proportional',
      textPolicy: els.selTextPolicy?.value || 'auto',
      absoluteMode: Boolean(els.chkAbsoluteMode?.checked),
      activeStates: state.activeStates
    };
  }

  function formatOutputForView(doc) {
    if (!doc) return '';
    const emitOpts = currentEmitOptions(doc);
    if (state.activeJsonTab === 'manifest') {
      return JSON.stringify(buildCompactManifest(doc), null, 2);
    }
    if (state.activeJsonTab === 'html') {
      return emitHtmlDocument(doc, emitOpts);
    }
    if (state.activeJsonTab === 'arkui') {
      return emitArkUI(doc, emitOpts);
    }
    if (state.activeJsonTab === 'swiftui') {
      return emitSwiftUI(doc, emitOpts);
    }
    if (state.activeJsonTab === 'compose') {
      return emitCompose(doc, emitOpts);
    }
    if (state.activeJsonTab === 'handoff') {
      return emitAgentHandoff(doc, emitOpts);
    }

    const copy = deepClone(doc);
    if (els.chkCompactAssets.checked && copy.assets) {
      for (const key of Object.keys(copy.assets)) {
        const c = copy.assets[key].content;
        if (typeof c === 'string' && c.length > 90) {
          copy.assets[key].content = c.slice(0, 90) + `... [已折叠，共 ${c.length} 字符]`;
        }
      }
    }
    return JSON.stringify(copy, null, 2);
  }

  function recomputeAndRender() {
    if (!state.hydratedIrDoc || !state.l1Scene) return;

    let doc = deepClone(state.hydratedIrDoc);
    const stressMode = els.selStressMode.value;
    if (stressMode && stressMode !== 'normal') {
      doc = applyStressTestTexts(doc, stressMode);
    }
    doc = transformKeyValueFields(doc, els.selKvMode.value);
    const textPolicy = els.selTextPolicy?.value || 'auto';
    if (textPolicy !== 'auto') {
      (function applyPolicy(node) {
        if (node.type === 'Text' && node.text && !node.meta?.needsOcr) {
          node.text.style = node.text.style || {};
          if (textPolicy === 'nowrap') {
            node.text.overflowPolicy = { mode: 'nowrap', maxLines: 1 };
            node.text.style.whiteSpace = 'nowrap';
            delete node.text.style.maxLines;
            delete node.text.style.textOverflow;
          } else if (textPolicy === 'ellipsis') {
            node.text.overflowPolicy = { mode: 'ellipsis', maxLines: 1 };
            node.text.style.maxLines = 1;
            node.text.style.textOverflow = 'ellipsis';
          } else if (textPolicy === 'wrap') {
            node.text.overflowPolicy = { mode: 'wrap', maxLines: 0 };
            node.text.style.whiteSpace = 'normal';
            node.text.style.wordBreak = 'break-word';
            delete node.text.style.maxLines;
            delete node.text.style.textOverflow;
          }
        }
        if (node.children) node.children.forEach(applyPolicy);
      })(doc.root);
    }
    state.irDoc = doc;

    renderStateControls();

    const scalePct = Number(els.rngScale.value);
    els.lblScale.textContent = `${scalePct}%`;
    const targetW = Math.round(doc.meta.viewport.width * (scalePct / 100));

    const opts = {
      absoluteMode: els.chkAbsoluteMode.checked,
      showGuides: els.chkShowLayoutGuides.checked,
      viewportWidth: targetW,
      scaleMode: els.selScaleMode?.value || 'fluid',
      activeStates: state.activeStates,
      onTriggerState: (stateId) => {
        state.activeStates[stateId] = !state.activeStates[stateId];
        recomputeAndRender();
      }
    };

    mountOriginalSvg(els.stageCompareLeft, state.rawSvg, 'orig_cmp_', state.irDoc.meta?.viewport);
    renderIR2ToDOM(state.irDoc, els.stageCompareRight, opts);
    renderIR2ToDOM(state.irDoc, els.stagePreview, opts);

    mountOriginalSvg(els.curtainBaseSvg, state.rawSvg, 'orig_curt_', state.irDoc.meta?.viewport);
    renderIR2ToDOM(state.irDoc, els.curtainTopHtml, opts);
    updateCurtainStyle();

    // Run live DOM geometry fidelity check when in 100% scale + normal stress + default state
    let fidelityRes = null;
    const isBaselineMode = scalePct === 100 && stressMode === 'normal' && Object.values(state.activeStates).every(v => !v);
    if (isBaselineMode && els.selKvMode.value === 'none') {
      const measureEl = !els.stageCompareRight.closest('.view-pane').classList.contains('hidden')
        ? els.stageCompareRight
        : els.stagePreview;
      if (measureEl && measureEl.firstElementChild) {
        const snap = measureDomSnapshot(state.irDoc, measureEl, { platform: 'web' });
        fidelityRes = verifyFidelity(state.irDoc, snap, { positionTol: 5, sizeTol: 6, textWidthTol: 22 });
      }
    }

    const report = validateIR2(state.irDoc);
    renderValidationReport(report, fidelityRes);
    els.jsonOutput.value = formatOutputForView(state.irDoc);
  }

  async function autoHydrateOutlinedTexts(runToken, platform, s) {
    if (!state.hydratedIrDoc) return;
    const crops = await renderOcrGlyphCrops(state.hydratedIrDoc);
    if (crops.length === 0 || runToken !== state.parseToken) return;

    const endpoints = [getApiBase() + '/api/ocr'];

    for (const url of endpoints) {
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
        const resp = await studioFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: crops }),
          ...(ctrl ? { signal: ctrl.signal } : {})
        });
        if (timer) clearTimeout(timer);
        if (!resp.ok) continue;
        const data = await resp.json();
        if (runToken !== state.parseToken) return;
        const texts = data && data.texts ? data.texts : {};
        const recognizedKeys = Object.keys(texts);
        if (recognizedKeys.length > 0) {
          const suggestions = Object.fromEntries(Object.entries(texts).map(([id, content]) => [id, {
            content, source: data.engine || 'local-ocr', version: data.version || 'local-ocr/1', automatic: true
          }]));
          const calibrated = await calibrateOutlinedTextTypography(state.hydratedIrDoc, suggestions);
          if (runToken !== state.parseToken) return;
          const { doc, updatedCount } = applyVlmPatch(state.hydratedIrDoc, calibrated);
          state.hydratedIrDoc = doc;
          recomputeAndRender();
          saveDraft();
          const st2 = validateIR2(state.irDoc).stats;
          setStatus(`IR2 v2.2 构建完成（来源：${platform}）：已回填 ${updatedCount}/${crops.length} 处转曲文案，未确认的数值请对照原稿，${st2.gridNodes} Grid、${st2.assetCount} 资产、${st2.tokenCount} Tokens。`);
        }
        return;
      } catch (_) { }
    }
    if (runToken === state.parseToken) {
      setStatus(`IR2 v2.2 构建完成（来源：${platform}）：${s.gridNodes} Grid、${s.assetCount} 资产、${s.tokenCount} Tokens（转曲文字未能自动识别，可在高级工具中回填）。`);
    }
  }

  function runPipeline() {
    state.dirty = true;
    const raw = els.svgInput.value.trim();
    if (!raw.includes('<svg')) {
      setStatus('未检测到有效的 <svg> 标签。');
      return;
    }

    const runToken = ++state.parseToken;
    if (state.activeEditingItemId && state.loadedItemSvg && raw !== state.loadedItemSvg) {
      state.activeEditingItemId = null;
      state.loadedItemSvg = null;
      updateSaveButtonMode();
    }
    state.rawSvg = raw;
    state.activeStates = {};
    els.sandbox.innerHTML = raw;
    const svgEl = els.sandbox.querySelector('svg');
    if (!svgEl) {
      setStatus('SVG DOM 解析失败。');
      return;
    }

    const platform = raw.includes('master_svg') ? 'mastergo' : raw.includes('figma') ? 'figma' : 'svg';
    state.l1Scene = extractL1Scene(svgEl);
    els.sandbox.innerHTML = '';
    state.hydratedIrDoc = buildIR2Document(state.l1Scene, { sourcePlatform: platform });

    renderOverlay(raw, state.l1Scene.flatNodes);
    recomputeAndRender();
    saveDraft();

    const s = validateIR2(state.irDoc).stats;
    setStatus(`IR2 v2.2 构建完成（来源：${platform}）：${s.gridNodes} Grid、${s.assetCount} 资产、${s.tokenCount} Tokens、${s.stateCount} 交互态。`);
    if (s.pendingOcrNodes > 0) {
      autoHydrateOutlinedTexts(runToken, platform, s);
    }
  }

  // Event listeners
  els.fileInput.onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      els.svgInput.value = reader.result;
      runPipeline();
    };
    reader.readAsText(file);
  };

  function resetDocument() {
    state.dirty = false;
    state.parseToken++;
    state.rawSvg = '';
    state.l1Scene = null;
    state.hydratedIrDoc = null;
    state.irDoc = null;
    els.svgInput.value = '';
    els.jsonOutput.value = '';
    if (els.origPreview) els.origPreview.innerHTML = '';
    if (els.irPreview) els.irPreview.innerHTML = '';
    if (els.verifyReport) els.verifyReport.innerHTML = '';
    setStatus('已清空输入与当前 IR2 文档状态。');
  }

  document.getElementById('btnParse').onclick = runPipeline;
  document.getElementById('btnClear').onclick = resetDocument;

  document.getElementById('btnCopyIr').onclick = () => {
    if (!state.irDoc) return;
    const text = state.activeJsonTab === 'ir2' ? JSON.stringify(state.irDoc, null, 2) : els.jsonOutput.value;
    navigator.clipboard?.writeText(text)
      .then(() => setStatus('当前内容已复制到剪贴板。'))
      .catch(() => {
        els.jsonOutput.select();
        document.execCommand('copy');
      });
  };

  document.getElementById('btnDownloadIr').onclick = () => {
    if (!state.irDoc) return;
    const blob = new Blob([JSON.stringify(state.irDoc, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'design-ir2.json';
    a.click();
    setStatus('已下载完整 design-ir2.json。');
  };

  function buildSelectedCodeMap(irDoc, emitOpts, langChoice) {
    const map = {};
    if (langChoice === 'html' || langChoice === 'all') map.html = emitHtmlDocument(irDoc, emitOpts);
    if (langChoice === 'arkui' || langChoice === 'all') map.arkui = emitArkUI(irDoc, emitOpts);
    if (langChoice === 'swiftui' || langChoice === 'all') map.swiftui = emitSwiftUI(irDoc, emitOpts);
    if (langChoice === 'compose' || langChoice === 'all') map.compose = emitCompose(irDoc, emitOpts);
    return map;
  }

  document.getElementById('btnExportHandoff').onclick = async () => {
    if (!state.irDoc || !state.l1Scene) return;
    const langChoice = els.selExportLang ? els.selExportLang.value : 'all';
    setStatus(`正在打包 Agent 交付包 (${langChoice.toUpperCase()})...`);
    const emitOpts = currentEmitOptions(state.irDoc);
    const md = emitAgentHandoff(state.irDoc, emitOpts);
    const skillMd = emitAgentSkillMd(state.irDoc, emitOpts);
    const blueprintJson = JSON.stringify(emitCompactBlueprint(state.irDoc), null, 2);
    const codeMap = buildSelectedCodeMap(state.irDoc, emitOpts, langChoice);
    const irJson = JSON.stringify(state.irDoc, null, 2);

    const [cleanDataUrl, annotatedDataUrl] = await Promise.all([
      exportPng(state.rawSvg, state.l1Scene.flatNodes, state.l1Scene.viewport, {
        annotated: false,
        stripArtboardBg: true,
        tightCrop: true,
        download: false
      }),
      exportPng(state.rawSvg, state.l1Scene.flatNodes, state.l1Scene.viewport, {
        annotated: true,
        allNodes: true,
        download: false
      })
    ]);

    const svgAssetEntries = [];
    const assetsMap = state.irDoc.assets || {};
    for (const [assetId, asset] of Object.entries(assetsMap)) {
      if (asset && asset.kind === 'svg' && typeof asset.content === 'string') {
        svgAssetEntries.push({ name: `assets/${assetId}.svg`, data: asset.content });
      }
    }

    const codeFileNames = {
      html: 'code/index.html',
      arkui: 'code/Component.ets',
      swiftui: 'code/Component.swift',
      compose: 'code/Component.kt'
    };
    const codeEntries = Object.entries(codeMap).map(([k, data]) => ({
      name: codeFileNames[k] || `code/${k}.txt`,
      data
    }));

    const zipBytes = buildZip([
      { name: 'SKILL.md', data: skillMd },
      { name: 'ground-truth.png', data: base64DataUrlToBytes(cleanDataUrl) },
      { name: 'annotated-for-ocr.png', data: base64DataUrlToBytes(annotatedDataUrl) },
      { name: 'AGENT_HANDOFF.md', data: md },
      { name: 'blueprint-ir2-lite.json', data: blueprintJson },
      { name: 'design-ir2.json', data: irJson },
      ...svgAssetEntries,
      ...codeEntries
    ]);

    const blob = new Blob([zipBytes], { type: 'application/zip' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const suffix = langChoice === 'all' ? 'all' : langChoice;
    a.download = `ir2-handoff-${suffix}.zip`;
    a.click();
    setStatus(`已导出交付包 ir2-handoff-${suffix}.zip（目标语言：${langChoice}）。`);
  };

  document.getElementById('btnExportCleanPng').onclick = () => {
    if (!state.l1Scene) return;
    exportPng(state.rawSvg, state.l1Scene.flatNodes, state.l1Scene.viewport, {
      annotated: false,
      stripArtboardBg: true,
      tightCrop: true,
      filename: 'ground-truth.png'
    }).then(() => setStatus('已导出纯净原图 ground-truth.png。'));
  };

  document.getElementById('btnExportOcrPng').onclick = () => {
    if (!state.l1Scene) return;
    exportPng(state.rawSvg, state.l1Scene.flatNodes, state.l1Scene.viewport, {
      annotated: true,
      filename: 'annotated-for-ocr.png'
    }).then(() => setStatus('已导出编号图 annotated-for-ocr.png。'));
  };

  document.getElementById('btnCopyVlmPrompt').onclick = () => {
    if (!state.irDoc) return;
    navigator.clipboard?.writeText(buildVlmPrompt(state.irDoc))
      .then(() => setStatus('VLM 回填 Prompt 已复制到剪贴板。'));
  };

  document.getElementById('btnToggleAdvanced').onclick = () => els.advancedBar.classList.toggle('hidden');
  document.getElementById('btnCloseAdvanced').onclick = () => els.advancedBar.classList.add('hidden');

  document.getElementById('btnFillDemoPatch').onclick = () => {
    const pending = (state.irDoc ? buildCompactManifest(state.irDoc).pendingOcrIds : []);
    const demo = {};
    pending.forEach((id, idx) => {
      demo[id] = idx === 0 ? { content: '2026-04-26 13:00:00', fontSize: 12, role: 'dynamic_value' } : `识别文本_${id}`;
    });
    els.patchInput.value = JSON.stringify(demo, null, 2);
    setStatus('已根据当前待回填 ID 填入示例映射。');
  };

  document.getElementById('btnApplyPatch').onclick = async () => {
    if (!state.hydratedIrDoc) {
      setStatus('请先解析 SVG 生成 IR2，再执行回填。');
      return;
    }
    try {
      const patch = JSON.parse(els.patchInput.value.trim());
      state.dirty = true;
      const calibrated = await calibrateOutlinedTextTypography(state.hydratedIrDoc, patch);
      const { doc, updatedCount } = applyVlmPatch(state.hydratedIrDoc, calibrated);
      state.hydratedIrDoc = doc;
      recomputeAndRender();
      setStatus(`VLM 回填完成：已更新 ${updatedCount} 个节点。`);
    } catch (err) {
      setStatus(`回填 JSON 解析失败：${err.message}`);
    }
  };

  els.chkCompactAssets.onchange = () => {
    if (state.irDoc) els.jsonOutput.value = formatOutputForView(state.irDoc);
  };
  els.chkAbsoluteMode.onchange = recomputeAndRender;
  els.chkShowLayoutGuides.onchange = recomputeAndRender;
  els.selStressMode.onchange = recomputeAndRender;
  els.selKvMode.onchange = recomputeAndRender;
  els.rngScale.oninput = recomputeAndRender;
  if (els.selScaleMode) els.selScaleMode.onchange = recomputeAndRender;
  if (els.selTextPolicy) els.selTextPolicy.onchange = recomputeAndRender;
  els.rngCurtain.oninput = updateCurtainStyle;
  els.rngOpacity.oninput = updateCurtainStyle;

  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('[data-tab]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.activeMidTab = btn.dataset.tab;

      document.getElementById('viewSideBySide').classList.toggle('hidden', state.activeMidTab !== 'sidebyside');
      document.getElementById('viewCurtain').classList.toggle('hidden', state.activeMidTab !== 'curtain');
      document.getElementById('viewOverlay').classList.toggle('hidden', state.activeMidTab !== 'overlay');
      document.getElementById('viewPreview').classList.toggle('hidden', state.activeMidTab !== 'preview');
      els.curtainControls.classList.toggle('hidden', state.activeMidTab !== 'curtain');
      els.overlayLegend.classList.toggle('hidden', state.activeMidTab !== 'overlay');
      els.previewModeWrap.classList.toggle('hidden', state.activeMidTab === 'overlay');
    };
  });

  document.querySelectorAll('[data-json-tab]').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('[data-json-tab]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.activeJsonTab = btn.dataset.jsonTab;
      els.compactAssetsWrap.classList.toggle('hidden', state.activeJsonTab !== 'ir2');
      if (state.irDoc) els.jsonOutput.value = formatOutputForView(state.irDoc);
    };
  });

  // --- 1. Collapsible Left & Right Panels ---
  function setPanelCollapsed(side, collapsed) {
    if (side === 'left') {
      els.panelLeft.classList.toggle('collapsed', collapsed);
      els.innerLeft.classList.toggle('hidden', collapsed);
      els.stripLeft.classList.toggle('hidden', !collapsed);
      els.workspaceGrid.classList.toggle('left-collapsed', collapsed);
    } else {
      els.panelRight.classList.toggle('collapsed', collapsed);
      els.innerRight.classList.toggle('hidden', collapsed);
      els.stripRight.classList.toggle('hidden', !collapsed);
      els.workspaceGrid.classList.toggle('right-collapsed', collapsed);
    }
  }
  document.getElementById('btnCollapseLeft').onclick = () => { setPanelCollapsed('left', true); saveDraft(); };
  document.getElementById('btnExpandLeft').onclick = () => { setPanelCollapsed('left', false); saveDraft(); };
  document.getElementById('btnCollapseRight').onclick = () => { setPanelCollapsed('right', true); saveDraft(); };
  document.getElementById('btnExpandRight').onclick = () => { setPanelCollapsed('right', false); saveDraft(); };

  // --- 2. Direct Inline Text & FontSize Editing on Rendered Stage ---
  function findNodeById(root, id) {
    if (!root) return null;
    if (root.id === id) return root;
    for (const child of root.children || []) {
      const found = findNodeById(child, id);
      if (found) return found;
    }
    return null;
  }

  function closeInlineEditor() {
    state.editingNodeId = null;
    state.editingOrigFontSize = null;
    els.inlineTextEditor.classList.add('hidden');
    document.querySelectorAll('.editing-active').forEach(el => el.classList.remove('editing-active'));
  }

  function openInlineEditor(nodeId) {
    if (!state.irDoc?.root) return;
    const node = findNodeById(state.irDoc.root, nodeId);
    if (!node || node.type !== 'Text') return;

    state.editingNodeId = nodeId;
    const fs = Number(node.text?.style?.fontSize) || 14;
    state.editingOrigFontSize = fs;

    els.inlineEditorTitle.textContent = `编辑文本 ${nodeId}`;
    els.inpInlineText.value = node.text?.content || '';
    els.inpInlineFontSize.value = Math.round(fs);
    els.selInlineFontWeight.value = String(node.text?.style?.fontWeight || 400);
    els.chkSyncSameFontSize.checked = false;
    els.inlineTextEditor.classList.remove('hidden');

    document.querySelectorAll('.editing-active').forEach(el => el.classList.remove('editing-active'));
    document.querySelectorAll(`[data-ir-id="${nodeId}"]`).forEach(el => el.classList.add('editing-active'));
  }

  function handleStageTextClick(e) {
    const target = e.target?.closest?.('[data-ir-type="Text"][data-ir-id]');
    if (!target) return;
    e.stopPropagation();
    openInlineEditor(target.getAttribute('data-ir-id'));
  }

  els.stageCompareRight.addEventListener('click', handleStageTextClick);
  els.stagePreview.addEventListener('click', handleStageTextClick);
  document.getElementById('btnCloseInlineEditor').onclick = closeInlineEditor;
  document.getElementById('btnCancelInlineText').onclick = closeInlineEditor;

  document.getElementById('btnFontMinus').onclick = () => {
    const cur = parseInt(els.inpInlineFontSize.value, 10) || 14;
    els.inpInlineFontSize.value = Math.max(8, cur - 1);
  };
  document.getElementById('btnFontPlus').onclick = () => {
    const cur = parseInt(els.inpInlineFontSize.value, 10) || 14;
    els.inpInlineFontSize.value = Math.min(140, cur + 1);
  };

  document.getElementById('btnSaveInlineText').onclick = () => {
    if (!state.hydratedIrDoc?.root || !state.editingNodeId) return;
    const newText = els.inpInlineText.value;
    const newFs = Math.max(8, Math.min(140, Number(els.inpInlineFontSize.value) || 14));
    const newFw = Number(els.selInlineFontWeight.value) || 400;
    const syncSame = els.chkSyncSameFontSize.checked;
    const origFs = state.editingOrigFontSize;

    let updated = 0;
    function walkAndUpdate(node) {
      if (node.type === 'Text' && node.text) {
        const isTarget = node.id === state.editingNodeId;
        const isSameFs = syncSame && origFs && Math.abs((node.text.style?.fontSize || 14) - origFs) <= 0.5;
        if (isTarget || isSameFs) {
          node.text.style = node.text.style || {};
          if (isTarget && typeof newText === 'string' && newText.trim()) {
            node.text.content = newText;
          }
          const prevFs = node.text.style.fontSize || 14;
          node.text.style.fontSize = newFs;
          if (isTarget) node.text.style.fontWeight = newFw;

          const prevLh = node.text.style.lineHeight?.value;
          if (!prevLh || prevLh < newFs * 1.15 || Math.abs(newFs - prevFs) >= 1) {
            node.text.style.lineHeight = { value: Math.round(newFs * 1.35 * 10) / 10, unit: 'px' };
          }
          if (isTarget) {
            delete node.text.fallbackGlyphAssetId;
            if (node.meta) {
              delete node.meta.needsOcr;
              node.meta.ocrHydrated = true;
              node.meta.provenance = 'manual_inline_edit';
            }
          }
          updated++;
        }
      }
      if (node.children) node.children.forEach(walkAndUpdate);
    }

    state.dirty = true;
    walkAndUpdate(state.hydratedIrDoc.root);
    recomputeAndRender();
    saveDraft();
    closeInlineEditor();
    setStatus(`已保存文本修改（共更新 ${updated} 处），已同步生效到所有预览、代码输出与导出包。`);
  };

  // --- 3. Two-Page Navigation, Draft Persistence, Reset & Requirement Tree ---
  const DRAFT_KEY = 'ui-forge:draft-v1' + (inStudio && workflow.pathname !== '/' ? ':' + workflow.pathname : '');

  function studioFetch(url, options = {}) {
    if (binding) options.headers = { ...options.headers, 'X-UIForge-Project': binding };
    return fetch(url, options);
  }

  function getApiBase() {
    return (typeof window !== 'undefined' && window.location?.protocol === 'file:')
      ? 'http://127.0.0.1:4173'
      : (inStudio ? new URL('.', location.href).pathname.slice(0, -1) : '');
  }

  function saveDraft() {
    try {
      const payload = {
        exportLang: els.selExportLang.value || 'html',
        leftCollapsed: els.panelLeft.classList.contains('collapsed'),
        rightCollapsed: els.panelRight.classList.contains('collapsed')
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    } catch (_) { }
  }

  function clearDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch (_) { }
  }

  function switchPage(pageName) {
    if (!['workbench', 'requirements'].includes(pageName)) return;
    if (embedded && state.activePage !== pageName) parent.postMessage({ type: 'uiforge:page', page: pageName }, location.origin);
    state.activePage = pageName;
    document.querySelectorAll('.page-tab').forEach(b => {
      b.classList.toggle('active', b.dataset.page === pageName);
    });
    const isWorkbench = pageName === 'workbench';
    els.pageWorkbench.classList.toggle('hidden', !isWorkbench);
    els.workbenchHeaderControls.classList.toggle('hidden', !isWorkbench);
    if (!isWorkbench) els.advancedBar.classList.add('hidden');
    els.pageRequirements.classList.toggle('hidden', isWorkbench);
    if (!isWorkbench) {
      refreshRequirementsList();
    }
  }

  if (embedded) window.addEventListener('message', event => {
    if (event.source !== parent || event.origin !== location.origin || event.data?.type !== 'uiforge:navigate') return;
    switchPage(event.data.page);
  });

  document.querySelectorAll('.page-tab').forEach(btn => {
    btn.onclick = () => switchPage(btn.dataset.page);
  });

  document.getElementById('mcpEndpointBadge').onclick = () => {
    navigator.clipboard?.writeText(endpoint).then(() => setStatus('已复制 MCP 地址 ' + endpoint));
  };

  function toggleNewReqInputs() {
    const isNew = els.selTargetBundle.value === '__new__';
    els.inpNewReqTitle.classList.toggle('hidden', !isNew);
    els.inpNewReqLink.classList.toggle('hidden', !isNew);
  }
  els.selTargetBundle.onchange = () => {
    toggleNewReqInputs();
    saveDraft();
  };

  [els.svgInput, els.inpItemName, els.inpItemNotes, els.inpNewReqTitle, els.inpNewReqLink, els.selExportLang].forEach(el => {
    el.addEventListener('input', () => {
      state.dirty = true;
      if (el === els.svgInput) state.parseToken++;
      saveDraft();
    });
  });
  els.reqDetailForm.addEventListener('input', () => { state.metaDirty = true; });
  if (embedded) window.hasUnsavedStudioEdits = () => state.dirty || state.metaDirty || state.saving;
  if (embedded) window.addEventListener('beforeunload', event => {
    if (window.hasUnsavedStudioEdits()) {
      event.preventDefault();
      event.returnValue = true;
    }
  });

  function updateSaveButtonMode() {
    const isEditingExisting = Boolean(state.activeEditingItemId);
    if (els.btnSaveToRequirement) {
      els.btnSaveToRequirement.textContent = isEditingExisting ? '更新当前组件' : '保存到归档';
    }
    if (els.btnSaveAsNewItem) {
      els.btnSaveAsNewItem.classList.toggle('hidden', !isEditingExisting);
    }
  }

  document.getElementById('btnResetWorkspace').onclick = () => {
    state.dirty = false;
    state.parseToken++;
    state.rawSvg = '';
    state.l1Scene = null;
    state.hydratedIrDoc = null;
    state.irDoc = null;
    state.activeStates = {};
    state.activeEditingBundleId = null;
    state.activeEditingItemId = null;
    state.loadedItemSvg = null;
    updateSaveButtonMode();
    els.svgInput.value = '';
    els.jsonOutput.value = '';
    els.inpItemName.value = '';
    els.inpItemNotes.value = '';
    els.inpNewReqTitle.value = '';
    els.inpNewReqLink.value = '';
    els.stageOriginal.innerHTML = '';
    els.stagePreview.innerHTML = '';
    els.stageCompareLeft.innerHTML = '';
    els.stageCompareRight.innerHTML = '';
    els.curtainBaseSvg.innerHTML = '';
    els.curtainTopHtml.innerHTML = '';
    els.report.textContent = '工作区已重置。已保存的需求与组件均安全保留在「需求集合」中。';
    els.badgeScore.className = 'badge';
    els.badgeScore.textContent = '未运行';
    closeInlineEditor();
    clearDraft();
    setStatus('已重置当前临时画布，所有已保存的需求与组件均不受影响。');
  };

  async function buildCurrentItemPayload(forceNew = false) {
    const langChoice = els.selExportLang ? els.selExportLang.value : 'html';
    const emitOpts = currentEmitOptions(state.irDoc);
    const cleanDataUrl = await exportPng(state.rawSvg, state.l1Scene.flatNodes, state.l1Scene.viewport, {
      annotated: false,
      stripArtboardBg: true,
      tightCrop: true,
      download: false
    });
    const svgAssets = [];
    for (const [assetId, asset] of Object.entries(state.irDoc.assets || {})) {
      if (asset && asset.kind === 'svg' && typeof asset.content === 'string') {
        svgAssets.push({ id: assetId, content: asset.content });
      }
    }
    return {
      id: (!forceNew && state.activeEditingItemId) ? state.activeEditingItemId : `ui_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: (els.inpItemName.value || '').trim() || `UI组件_${new Date().toLocaleTimeString()}`,
      notes: (els.inpItemNotes.value || '').trim(),
      targetLang: langChoice,
      viewport: state.irDoc.meta?.viewport || state.l1Scene.viewport,
      rawSvg: state.rawSvg,
      irJson: state.irDoc,
      blueprintJson: emitCompactBlueprint(state.irDoc),
      handoffMd: emitAgentHandoff(state.irDoc, emitOpts),
      code: buildSelectedCodeMap(state.irDoc, emitOpts, langChoice),
      svgAssets,
      pngDataUrl: cleanDataUrl
    };
  }

  function syncBundleDropdown() {
    const prev = els.selTargetBundle.value;
    const opts = [new Option('+ 新建需求', '__new__')];
    for (const b of state.mcpBundles) {
      opts.push(new Option('[' + b.shortId + '] ' + b.title + ' (' + (b.items?.length || 0) + '项)', b.id));
    }
    els.selTargetBundle.replaceChildren(...opts);
    if (prev === '__new__') els.selTargetBundle.value = prev;
    else if (prev && state.mcpBundles.some(b => b.id === prev)) {
      els.selTargetBundle.value = prev;
    } else if (state.activeEditingBundleId && state.mcpBundles.some(b => b.id === state.activeEditingBundleId)) {
      els.selTargetBundle.value = state.activeEditingBundleId;
    } else {
      els.selTargetBundle.value = '__new__';
    }
    toggleNewReqInputs();
  }

  function renderRequirementDetail(bundle) {
    if (state.metaDirty && bundle?.id === state.selectedReqId) return;
    state.metaDirty = false;
    if (!bundle) {
      els.lblDetailShortId.textContent = '未选择需求';
      els.reqDetailEmpty.classList.remove('hidden');
      els.reqDetailForm.classList.add('hidden');
      return;
    }
    state.selectedReqId = bundle.id;
    els.lblDetailShortId.textContent = bundle.shortId || bundle.id;
    els.reqDetailEmpty.classList.add('hidden');
    els.reqDetailForm.classList.remove('hidden');
    els.detReqTitle.value = bundle.title || '';
    els.detReqLink.value = bundle.reqLink || '';
    els.detReqLang.value = bundle.targetLang || 'html';
    els.detReqStatus.value = bundle.status || 'pending';
    els.detReqNotes.value = bundle.notes || '';
    els.agentTipText.textContent = '从组件旁选择「用于交付」，即可将组件快照加入交付草案。归档 ID ' + bundle.shortId;
  }

  function renderRequirementsTree() {
    const filter = els.selReqFilterStatus.value || 'all';
    const list = filter === 'all' ? state.mcpBundles : state.mcpBundles.filter(b => b.status === filter);
    els.lblSavedReqCount.textContent = String(state.mcpBundles.length);

    if (list.length === 0) {
      els.reqTreeList.innerHTML = '<div style="padding:18px;color:#57606a;text-align:center;">暂无已保存的需求。可在「SVG 加工台」保存组件，或点击「+ 新建需求」。</div>';
      return;
    }

    const statusLabel = { pending: '⏳ 待实现', in_progress: '🚧 进行中', completed: '✅ 已完成' };
    els.reqTreeList.innerHTML = list.map(b => {
      const expanded = state.expandedBundleIds.has(b.id);
      const selected = state.selectedReqId === b.id;
      const childrenHtml = (b.items || []).length === 0
        ? '<div style="color:#57606a;font-size:11.5px;padding:4px 0;">（暂无子组件，可在工作台选择此需求后保存）</div>'
        : (b.items || []).map((it, idx) => (
            `<div class="req-tree-child">` +
              `<div>` +
                `<strong>${idx + 1}. ${escape(it.name)}</strong>` +
                `<span style="color:#57606a;margin-left:6px;">(${escape(it.targetLang || b.targetLang)}${it.viewport ? ` · ${Math.round(it.viewport.width)}×${Math.round(it.viewport.height)}` : ''})</span>` +
                (it.notes ? `<div style="color:#57606a;font-size:11px;">备注：${escape(it.notes)}</div>` : '') +
              `</div>` +
              `<div class="archive-actions">` +
                `<button class="mini primary" data-deliver-item="${escape(b.id)}::${escape(it.id)}">用于交付</button>` +
                `<button class="mini" data-load-item="${escape(b.id)}::${escape(it.id)}">在工作台打开</button>` +
                `<button class="mini" data-remove-item="${escape(b.id)}::${escape(it.id)}" style="color:#cf222e;">移除</button>` +
              `</div>` +
            `</div>`
          )).join('');

      return (
        `<div class="req-tree-node ${selected ? 'selected' : ''}" data-bundle-id="${escape(b.id)}">` +
          `<div class="req-tree-parent" tabindex="0" role="button" aria-expanded="${expanded}" data-toggle-bundle="${escape(b.id)}">` +
            `<div class="req-tree-title-row">` +
              `<span>${expanded ? '▾' : '▸'}</span>` +
              `<span class="short-id-pill" data-copy-shortid="${escape(b.shortId)}" title="点击复制需求ID">${escape(b.shortId)}</span>` +
              `<strong>${escape(b.title)}</strong>` +
              `<span class="badge">${escape(statusLabel[b.status] || b.status)}</span>` +
              `<span style="color:#57606a;font-size:11.5px;">${b.items?.length || 0} 个组件 · ${escape(b.targetLang)}</span>` +
            `</div>` +
            `<span style="font-size:11px;color:#57606a;">${b.reqLink ? '🔗 已关联需求' : ''}</span>` +
          `</div>` +
          `<div class="req-tree-children ${expanded ? '' : 'hidden'}">${childrenHtml}</div>` +
        `</div>`
      );
    }).join('');

    els.reqTreeList.querySelectorAll('[data-copy-shortid]').forEach(pill => {
      pill.onclick = (e) => {
        e.stopPropagation();
        const sid = pill.getAttribute('data-copy-shortid');
        navigator.clipboard?.writeText(sid).then(() => setStatus(`已复制需求 ID：${sid}`));
      };
    });

    els.reqTreeList.querySelectorAll('[data-toggle-bundle]').forEach(row => {
      row.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.click(); }
      };
      row.onclick = () => {
        const id = row.getAttribute('data-toggle-bundle');
        if (id !== state.selectedReqId && state.metaDirty && !confirm('切换后会丢弃未保存的归档信息，是否继续？')) return;
        if (state.expandedBundleIds.has(id)) state.expandedBundleIds.delete(id);
        else state.expandedBundleIds.add(id);
        const found = state.mcpBundles.find(b => b.id === id);
        renderRequirementDetail(found);
        renderRequirementsTree();
      };
    });

    els.reqTreeList.querySelectorAll('[data-deliver-item]').forEach(btn => {
      btn.onclick = () => deliver(...btn.dataset.deliverItem.split('::'));
    });
    els.reqTreeList.querySelectorAll('[data-load-item]').forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        if (state.saving || (state.dirty && !confirm('打开此组件会替换当前未保存的画布，是否继续？'))) return;
        const [bundleId, itemId] = btn.getAttribute('data-load-item').split('::');
        try {
          const resp = await studioFetch(`${getApiBase()}/api/mcp/bundles/item-load?bundleId=${encodeURIComponent(bundleId)}&itemId=${encodeURIComponent(itemId)}`);
          const data = await resp.json();
          if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
          if (!data.rawSvg) throw new Error('归档中缺少 SVG 源码');
          state.parseToken++;
          state.activeEditingBundleId = bundleId;
          state.activeEditingItemId = itemId;
          state.loadedItemSvg = data.rawSvg || null;
          updateSaveButtonMode();
          els.inpItemName.value = data.item.name || '';
          els.inpItemNotes.value = data.item.notes || '';
          if (data.item.targetLang) els.selExportLang.value = data.item.targetLang;
          if (data.rawSvg) {
            state.rawSvg = data.rawSvg;
            els.svgInput.value = data.rawSvg;
            els.sandbox.innerHTML = data.rawSvg;
            const svgEl = els.sandbox.querySelector('svg');
            if (svgEl) state.l1Scene = extractL1Scene(svgEl);
            els.sandbox.innerHTML = '';
          }
          if (data.irDoc) {
            state.hydratedIrDoc = data.irDoc;
            if (state.l1Scene) renderOverlay(state.rawSvg, state.l1Scene.flatNodes);
            recomputeAndRender();
          } else if (data.rawSvg) {
            runPipeline();
          }
          syncBundleDropdown();
          els.selTargetBundle.value = bundleId;
          toggleNewReqInputs();
          state.dirty = false;
          saveDraft();
          switchPage('workbench');
          setStatus(`已载入组件「${data.item.name}」到工作台，修改后可更新或另存为新组件。`);
        } catch (err) {
          setStatus(`载入组件失败：${err.message}`);
        }
      };
    });

    els.reqTreeList.querySelectorAll('[data-remove-item]').forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm('确定从归档中移除此组件？')) return;
        const [bundleId, itemId] = btn.getAttribute('data-remove-item').split('::');
        await studioFetch(`${getApiBase()}/api/mcp/bundles/item?bundleId=${encodeURIComponent(bundleId)}&itemId=${encodeURIComponent(itemId)}`, { method: 'DELETE' });
        await refreshRequirementsList();
      };
    });
  }

  async function refreshRequirementsList() {
    try {
      const resp = await studioFetch(`${getApiBase()}/api/mcp/bundles`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.mcpBundles = Array.isArray(data.bundles) ? data.bundles : [];
      els.lblSavedReqCount.textContent = String(state.mcpBundles.length);
      syncBundleDropdown();
      renderRequirementsTree();
      if (state.selectedReqId) {
        const cur = state.mcpBundles.find(b => b.id === state.selectedReqId);
        renderRequirementDetail(cur || null);
      }
    } catch (error) {
      setStatus('暂时无法读取归档，请检查服务并刷新。' + error.message);
    }
  }

  async function saveCurrentItem(forceNew = false, forDelivery = false) {
    if (state.saving) return;
    if (!state.irDoc || !state.l1Scene || els.svgInput.value.trim() !== state.rawSvg) {
      setStatus('请先解析 SVG 生成 IR2，再保存到需求。');
      return;
    }
    const controls = [els.btnSaveToRequirement, els.btnSaveAndDeliver, els.btnSaveAsNewItem];
    const version = state.parseToken;
    state.saving = true;
    controls.forEach(button => { button.disabled = true; });
    try {
      const targetVal = els.selTargetBundle.value;
      const bundleId = targetVal === '__new__' ? null : targetVal;
      const isDifferentBundle = state.activeEditingBundleId && bundleId !== state.activeEditingBundleId;
      const item = await buildCurrentItemPayload(forceNew || isDifferentBundle);
      if (version !== state.parseToken) throw new Error('画布已更改，请重新解析后保存');
      const resp = await studioFetch(`${getApiBase()}/api/mcp/bundles/item`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bundleId,
          item,
          newBundleMeta: {
            title: (els.inpNewReqTitle.value || '').trim() || item.name,
            reqLink: (els.inpNewReqLink.value || '').trim(),
            targetLang: item.targetLang
          }
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);

      if (version !== state.parseToken) {
        setStatus('已保存上一版组件，当前画布的更新尚未保存。');
        return;
      }
      state.dirty = false;
      // Keep activeEditingItemId null after saving a new item so subsequent SVGs append instead of overwriting!
      if (forceNew || !state.activeEditingItemId || isDifferentBundle) {
        state.activeEditingItemId = null;
        state.loadedItemSvg = null;
      }
      state.activeEditingBundleId = data.bundle.id;
      state.expandedBundleIds.add(data.bundle.id);
      if (!state.metaDirty) state.selectedReqId = data.bundle.id;
      updateSaveButtonMode();
      await refreshRequirementsList();
      els.selTargetBundle.value = data.bundle.id;
      toggleNewReqInputs();
      saveDraft();
      setStatus(`已保存「${item.name}」到需求 [${data.bundle.shortId}] ${data.bundle.title}（当前共 ${data.bundle.items?.length || 1} 个组件）。`);
      if (forDelivery) deliver(data.bundle.id, item.id);
    } catch (err) {
      setStatus('保存失败。' + err.message);
    } finally {
      state.saving = false;
      controls.forEach(button => { button.disabled = false; });
    }
  }

  els.btnSaveAndDeliver.onclick = () => saveCurrentItem(false, true);
  els.btnSaveToRequirement.onclick = () => saveCurrentItem(false);
  els.btnSaveAsNewItem.onclick = () => saveCurrentItem(true);

  document.getElementById('btnCreateEmptyReq').onclick = async () => {
    if (state.metaDirty && !confirm('新建需求会丢弃未保存的归档信息，是否继续？')) return;
    try {
      const resp = await studioFetch(`${getApiBase()}/api/mcp/bundles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `新需求_${new Date().toLocaleTimeString()}`,
          targetLang: els.selExportLang.value || 'html',
          items: []
        })
      });
      const data = await resp.json();
      if (data.ok && data.bundle) {
        state.expandedBundleIds.add(data.bundle.id);
        state.metaDirty = false;
        state.selectedReqId = data.bundle.id;
        await refreshRequirementsList();
      }
    } catch (err) {
      setStatus(`新建需求失败：${err.message}`);
    }
  };

  document.getElementById('btnRefreshReqTree').onclick = refreshRequirementsList;
  els.selReqFilterStatus.onchange = renderRequirementsTree;

  document.getElementById('btnSaveReqMeta').onclick = async () => {
    if (!state.selectedReqId) return;
    try {
      const resp = await studioFetch(`${getApiBase()}/api/mcp/bundles/meta`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bundleId: state.selectedReqId,
          title: els.detReqTitle.value,
          reqLink: els.detReqLink.value,
          targetLang: els.detReqLang.value,
          status: els.detReqStatus.value,
          notes: els.detReqNotes.value
        })
      });
      const data = await resp.json();
      if (data.ok) {
        state.metaDirty = false;
        await refreshRequirementsList();
        setStatus(`已更新需求 [${data.bundle.shortId}] 信息。`);
      }
    } catch (err) {
      setStatus(`保存需求信息失败：${err.message}`);
    }
  };

  document.getElementById('btnDeleteReq').onclick = async () => {
    if (!state.selectedReqId || !confirm('确定删除该归档及全部组件？')) return;
    state.metaDirty = false;
    await studioFetch(`${getApiBase()}/api/mcp/bundles?id=${encodeURIComponent(state.selectedReqId)}`, { method: 'DELETE' });
    state.selectedReqId = null;
    renderRequirementDetail(null);
    await refreshRequirementsList();
  };

  // Load saved requirements on startup; temporary unsaved canvas starts clean on refresh
  (async function initPersistence() {
    await refreshRequirementsList();
    try {
      const rawDraft = localStorage.getItem(DRAFT_KEY);
      if (!rawDraft) return;
      const draft = JSON.parse(rawDraft);
      if (draft.leftCollapsed) setPanelCollapsed('left', true);
      if (draft.rightCollapsed) setPanelCollapsed('right', true);
      if (draft.exportLang && els.selExportLang) els.selExportLang.value = draft.exportLang;
    } catch (_) { }
  })();
})(window.IR2);
