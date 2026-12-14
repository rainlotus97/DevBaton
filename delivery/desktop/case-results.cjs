'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { requireThat, isRecord, writeAtomic, id: checkId } = require('../protocol.cjs');

const VALID_STATUSES = new Set(['PASS', 'FAIL', 'BLOCK']);
const defaultDir = path.resolve(__dirname, '../../.delivery-state/desktop/case-results');

function storeFile(projectId, root = defaultDir) {
  checkId(projectId, 'projectId');
  return path.join(root, `${projectId}.json`);
}

function readAll(projectId, root = defaultDir) {
  const file = storeFile(projectId, root);
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function summarize(cases, resultsMap) {
  let pass = 0, fail = 0, block = 0, notRun = 0;
  for (const c of cases) {
    const status = resultsMap[c.id]?.status;
    if (status === 'PASS') pass++;
    else if (status === 'FAIL') fail++;
    else if (status === 'BLOCK') block++;
    else notRun++;
  }
  // PASS + BLOCK is allowed; any FAIL blocks acceptance; all NOT_RUN is pending.
  const overall = fail > 0 ? 'FAIL' : (pass + block > 0 && notRun === 0 ? 'PASS' : 'PENDING');
  return { total: cases.length, pass, fail, block, notRun, overall };
}

function handleCaseResults(payload, root = defaultDir) {
  requireThat(isRecord(payload), '无效请求');
  const { projectId, draftId, action = 'get', caseId, status, remark = '' } = payload;
  checkId(projectId, 'projectId');
  checkId(draftId, 'draftId');
  const all = readAll(projectId, root);
  const current = isRecord(all[draftId]) ? { ...all[draftId] } : {};

  if (action === 'get') {
    return { projectId, draftId, results: current };
  }
  if (action === 'clear') {
    delete all[draftId];
    fs.mkdirSync(root, { recursive: true });
    writeAtomic(storeFile(projectId, root), JSON.stringify(all, null, 2));
    return { projectId, draftId, results: {} };
  }
  if (action === 'set') {
    checkId(caseId, 'caseId');
    if (status === '' || status === null) {
      delete current[caseId];
    } else {
      requireThat(VALID_STATUSES.has(status), '状态仅支持 PASS、FAIL 或 BLOCK');
      const cleanRemark = String(remark || '').trim();
      if (status === 'BLOCK' || status === 'FAIL') {
        requireThat(cleanRemark.length > 0, `${status === 'BLOCK' ? '阻塞' : '失败'}用例必须填写原因说明`);
      }
      current[caseId] = {
        id: caseId,
        status,
        remark: cleanRemark,
        updatedAt: new Date().toISOString()
      };
    }
    all[draftId] = current;
    fs.mkdirSync(root, { recursive: true });
    writeAtomic(storeFile(projectId, root), JSON.stringify(all, null, 2));
    return { projectId, draftId, results: current };
  }
  throw new Error('未知操作: ' + action);
}

async function resolveDraftExportData(registry, payload, root = defaultDir) {
  const { projectId, draftId, runId, mode = 'blank', filename } = payload;
  const project = await registry.resolve(projectId);
  let targetDraftId = draftId;
  if (!targetDraftId) {
    const listed = await project.call('list_drafts');
    requireThat(listed.drafts?.length > 0, '当前项目暂无已保存的需求草案');
    targetDraftId = listed.drafts[0].id;
  }
  const envelope = await project.call('get_draft', { draftId: targetDraftId });
  const draft = isRecord(envelope?.draft) ? envelope.draft : envelope;
  const draftVersion = envelope?.draftVersion ?? draft?.version ?? 1;

  const mergedResults = {};
  if (mode === 'with_results') {
    // 1. Pull latest run results if available
    try {
      let targetRunId = runId;
      if (!targetRunId) {
        const runs = await project.call('list_runs');
        const matched = (runs.runs || []).find(r => r.draftId === targetDraftId && r.draftVersion === draftVersion)
          || (runs.runs || []).find(r => r.draftId === targetDraftId)
          || runs.runs?.[0];
        targetRunId = matched?.id;
      }
      if (targetRunId) {
        const run = await project.call('run_status', { runId: targetRunId });
        for (const ev of run.evidence || []) {
          for (const c of ev.cases || []) {
            if (c?.id && ['PASS', 'FAIL', 'BLOCK'].includes(c.status)) {
              mergedResults[c.id] = { id: c.id, status: c.status, summary: c.summary || c.reason || '' };
            }
          }
          for (const a of ev.assessments || []) {
            if (a?.id && ['PASS', 'FAIL', 'BLOCK'].includes(a.status) && !mergedResults[a.id]) {
              mergedResults[a.id] = { id: a.id, status: a.status, summary: a.reason || '' };
            }
          }
        }
      }
    } catch {}
    // 2. Overlay manual Test Center verdicts (allows marking BLOCK/PASS/FAIL in workbench)
    const manual = readAll(projectId, root)[targetDraftId] || {};
    for (const [cid, entry] of Object.entries(manual)) {
      if (isRecord(entry) && VALID_STATUSES.has(entry.status)) {
        mergedResults[cid] = { id: cid, status: entry.status, summary: entry.remark || '' };
      }
    }
  }

  return {
    draft,
    results: mergedResults,
    mode,
    filename: filename || `${project.id}-${targetDraftId}-v${draftVersion}`
  };
}

module.exports = { handleCaseResults, resolveDraftExportData, summarize, readAll };
