'use strict';
// Deterministic .xlsx test case exporter (zero Python/external binary dependency).
// Supports both unified DevBaton drafts (behaviors + cases + run/manual results)
// and testcase-xlsx JSON ({ ir, sr, cases }).
const { zipSync, strToU8 } = require('fflate');
const { requireThat, isRecord } = require('./protocol.cjs');

const HEAD = [
  '用例编号', 'IR需求号', 'IR名称', 'SR需求号', 'SR需求描述',
  '用例类型', '用例标题', '前置条件', '测试步骤', '预期结果',
  '优先级', '测试结果', '备注（Failed/Block请填原因，Pass可选）'
];
const WIDTHS = [14, 13, 22, 13, 38, 8, 32, 30, 62, 52, 8, 12, 36];
const CENTER_COLS = new Set([1, 2, 4, 6, 11, 12]);
const RESULT_MAP = {
  PASS: 'Pass', Pass: 'Pass', pass: 'Pass',
  FAIL: 'Failed', Failed: 'Failed', failed: 'Failed', fail: 'Failed',
  BLOCK: 'Block', Block: 'Block', block: 'Block'
};

function irOf(srId) {
  const text = String(srId || '');
  return text.includes('.') ? text.slice(0, text.lastIndexOf('.')) : text;
}

function colLetter(n) {
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function escXml(value) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function requestFields(value){
  if(value===null||typeof value!=='object')return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(requestFields).join('，')+']';
  const fields=Object.entries(value).map(([key,v])=>JSON.stringify(key)+' = '+requestFields(v));
  return fields.length?'（'+fields.join('，')+'）':'空对象';
}

function formatStep(step, index) {
  if (typeof step === 'string') return step;
  if (!isRecord(step)) return String(step ?? '');
  step=require('./blackbox.cjs').normalized({steps:[step]}).steps[0];
  const prefix = `${index + 1}. ` + (step.client?'['+step.client+'] ':'');
  switch (step.action) {
    case 'go': return `${prefix}打开页面：${step.path}`;
    case 'back': return prefix+'返回上一页';
    case 'scroll': return prefix+'滚动控件 ['+step.testId+'] '+step.direction;
    case 'checked': case 'enabled': case 'selected': {
      const label={checked:'勾选',enabled:'启用',selected:'选中'}[step.action];
      return prefix+'检查控件 ['+step.testId+'] '+label+'状态为 '+step.value;
    }
    case 'reload': return `${prefix}刷新当前页面`;
    case 'relaunch': return `${prefix}重启应用`;
    case 'click': return `${prefix}点击控件 [${step.testId}]`;
    case 'fill': return `${prefix}在控件 [${step.testId}] 输入：${step.value ?? ''}`;
    case 'select': return `${prefix}在控件 [${step.testId}] 选择：${step.value ?? ''}`;
    case 'visible': return `${prefix}检查控件 [${step.testId}] 唯一可见`;
    case 'text': return `${prefix}检查控件 [${step.testId}] 文本为「${step.value ?? ''}」`;
    case 'value': return `${prefix}检查控件 [${step.testId}] 值为「${step.value ?? ''}」`;
    case 'response': {
      const m = step.method || 'GET';
      const body=Object.hasOwn(step,'body')?'，请求体 '+requestFields(step.body):'';
      const field = step.field ? `，且字段 ${step.field}=${requestFields(step.value)}` : '';
      return `${prefix}调用接口 ${m} ${step.path}${body}，验证返回 HTTP ${step.status}${field}`;
    }
    default: return `${prefix}${JSON.stringify(step)}`;
  }
}

function normalizeSteps(row) {
  if (typeof row.stepsText === 'string' && row.stepsText.trim()) return row.stepsText;
  if (typeof row.steps === 'string') return row.steps;
  if (Array.isArray(row.steps)) return row.steps.map(formatStep).join('\n');
  return '';
}

function normalizeRows(input = {}) {
  const mode = input.mode === 'with_results' ? 'with_results' : 'blank';
  const resultIndex = new Map();
  if (isRecord(input.results)) {
    for (const [k, v] of Object.entries(input.results)) {
      if (isRecord(v)) resultIndex.set(k, v);
    }
  } else if (Array.isArray(input.results)) {
    for (const r of input.results) {
      if (isRecord(r) && r.id) resultIndex.set(r.id, r);
    }
  }

  // Case 1: DevBaton unified draft ({ behaviors, cases }) or { cases, behaviors }
  const draft = isRecord(input.draft) ? input.draft : null;
  const rawCases = draft?.documents?.cases?.generate ? draft.cases.filter(c=>c.check==='functional') : draft?.cases || input.cases;
  requireThat(Array.isArray(rawCases) && rawCases.length > 0, '需要至少一条测试用例');

  const behaviors = draft?.behaviors || input.behaviors || [];
  const irMap = isRecord(input.ir) ? input.ir : {};
  const srMap = isRecord(input.sr) ? input.sr : {};

  // Map caseId -> linked behavior
  const behaviorByCase = new Map();
  for (const b of behaviors) {
    if (!isRecord(b)) continue;
    for (const cid of b.cases || []) {
      if (!behaviorByCase.has(cid)) behaviorByCase.set(cid, b);
    }
  }

  // Group by SR to keep identical IR/SR contiguous for cell merging
  const enriched = rawCases.map(c => {
    requireThat(isRecord(c), '无效的测试用例条目');
    const b = behaviorByCase.get(c.id);
    const sr = String(c.sr || b?.sr || b?.id || 'SR-DEFAULT');
    const ir = String(c.ir || b?.ir || irOf(sr));
    const irName = String(c.irName || irMap[ir] || b?.irName || b?.requirement || ir);
    const srDesc = String(c.srDesc || srMap[sr] || b?.requirement || c.expected || '');
    return { raw: c, b, sr, ir, irName, srDesc };
  });

  const order = [];
  const seenSr = new Set();
  for (const item of enriched) {
    if (!seenSr.has(item.sr)) {
      seenSr.add(item.sr);
      order.push(item.sr);
    }
  }
  enriched.sort((a, b) => order.indexOf(a.sr) - order.indexOf(b.sr));

  const counter = new Map();
  return enriched.map(({ raw, sr, ir, irName, srDesc }) => {
    const n = (counter.get(sr) || 0) + 1;
    counter.set(sr, n);
    let cid = raw.id;
    if (!cid) {
      const parts = sr.split('-');
      const prefix = parts.length >= 3 ? parts.slice(2).join('-') : sr;
      cid = `TC-${prefix}-${String(n).padStart(2, '0')}`;
    }
    const rec = resultIndex.get(cid) || resultIndex.get(raw.id);
    const rawStatus = mode === 'with_results' ? (rec?.status || raw.status || '') : '';
    const mappedStatus = RESULT_MAP[rawStatus] || '';
    const remark = mode === 'with_results' ? String(rec?.summary || rec?.reason || rec?.remark || raw.remark || '') : '';

    const categoryLabels = { functional: '功能', ui_visual: 'UI视觉', boundary_error: '边界异常' };
    return {
      cid: String(cid),
      ir,
      irName,
      sr,
      srDesc,
      type: String(raw.caseType || raw.type || categoryLabels[raw.category] || '功能'),
      title: String(raw.title || raw.expected || cid),
      pre: String(raw.precondition || raw.pre || ''),
      steps: normalizeSteps(raw),
      expect: String(raw.expected || raw.expect || ''),
      priority: String(raw.priority || 'P1'),
      result: mappedStatus,
      remark
    };
  });
}

function buildStylesXml() {
  // Style IDs:
  // 0: default
  // 1: header (bold white on #305496, center, top, wrap, border)
  // 2: body left (top, wrap, border)
  // 3: body center (center, top, wrap, border)
  // 4: merged left (left, center, wrap, border)
  // 5: merged center (center, center, wrap, border)
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF305496"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FF999999"/></left>
      <right style="thin"><color rgb="FF999999"/></right>
      <top style="thin"><color rgb="FF999999"/></top>
      <bottom style="thin"><color rgb="FF999999"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  </cellXfs>
  <dxfs count="3">
    <dxf><fill><patternFill patternType="solid"><bgColor rgb="FFC6EFCE"/></patternFill></fill></dxf>
    <dxf><fill><patternFill patternType="solid"><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>
    <dxf><fill><patternFill patternType="solid"><bgColor rgb="FFFFEB9C"/></patternFill></fill></dxf>
  </dxfs>
</styleSheet>`;
}

function buildSheetXml(rows) {
  const lastRow = rows.length + 1;
  const colsXml = WIDTHS.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');

  // Compute merge ranges for IR (col 2,3) and SR (col 4,5)
  const mergedCells = new Set(); // "row:col"
  const merges = [];
  function computeMerges(keyFn, cols) {
    let start = 0;
    for (let i = 1; i <= rows.length; i++) {
      if (i === rows.length || keyFn(rows[i]) !== keyFn(rows[start])) {
        if (i - 1 > start) {
          const r1 = start + 2;
          const r2 = i + 1;
          for (const col of cols) {
            const letter = colLetter(col);
            merges.push(`${letter}${r1}:${letter}${r2}`);
            mergedCells.add(`${r1}:${col}`);
          }
        }
        start = i;
      }
    }
  }
  computeMerges(r => r.ir, [2, 3]);
  computeMerges(r => r.sr, [4, 5]);

  const inlineCell = (ref, val, styleId) => {
    if (val === '' || val == null) return `<c r="${ref}" s="${styleId}"/>`;
    return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${escXml(val)}</t></is></c>`;
  };

  const sheetRows = [];
  sheetRows.push(`<row r="1">${HEAD.map((h, i) => inlineCell(`${colLetter(i + 1)}1`, h, 1)).join('')}</row>`);

  rows.forEach((row, idx) => {
    const rNum = idx + 2;
    const vals = [
      row.cid, row.ir, row.irName, row.sr, row.srDesc,
      row.type, row.title, row.pre, row.steps, row.expect,
      row.priority, row.result, row.remark
    ];
    const cells = vals.map((v, cIdx) => {
      const col = cIdx + 1;
      const isCenter = CENTER_COLS.has(col);
      const isMergeTop = mergedCells.has(`${rNum}:${col}`);
      const styleId = isMergeTop ? (isCenter ? 5 : 4) : (isCenter ? 3 : 2);
      return inlineCell(`${colLetter(col)}${rNum}`, v, styleId);
    }).join('');
    sheetRows.push(`<row r="${rNum}">${cells}</row>`);
  });

  const mergeXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
    : '';

  const range = `L2:L${lastRow}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView tabSelected="1" workbookViewId="0">
      <pane xSplit="6" ySplit="1" topLeftCell="G2" activePane="bottomRight" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>${colsXml}</cols>
  <sheetData>${sheetRows.join('')}</sheetData>
  ${mergeXml}
  <conditionalFormatting sqref="${range}">
    <cfRule type="cellIs" dxfId="0" priority="1" operator="equal"><formula>&quot;Pass&quot;</formula></cfRule>
    <cfRule type="cellIs" dxfId="1" priority="2" operator="equal"><formula>&quot;Failed&quot;</formula></cfRule>
    <cfRule type="cellIs" dxfId="2" priority="3" operator="equal"><formula>&quot;Block&quot;</formula></cfRule>
  </conditionalFormatting>
  <dataValidations count="1">
    <dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="${range}">
      <formula1>&quot;Pass,Failed,Block&quot;</formula1>
    </dataValidation>
  </dataValidations>
</worksheet>`;
}

function buildXlsxBuffer(rows) {
  const files = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="测试用例" sheetId="1" r:id="rId1"/></sheets>
</workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`),
    'xl/styles.xml': strToU8(buildStylesXml()),
    'xl/worksheets/sheet1.xml': strToU8(buildSheetXml(rows))
  };
  return Buffer.from(zipSync(files, { level: 6 }));
}

function exportXlsx(input = {}) {
  const rows = normalizeRows(input);
  const buffer = buildXlsxBuffer(rows);
  const baseName = String(input.filename || input.title || 'testcases').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'testcases';
  const suffix = input.mode === 'with_results' ? '-results' : '';
  return {
    filename: `${baseName}${suffix}.xlsx`,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    base64: buffer.toString('base64'),
    count: rows.length,
    rows
  };
}

module.exports = { exportXlsx, normalizeRows, formatStep };
