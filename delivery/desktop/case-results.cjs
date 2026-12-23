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
  const overall = fail ? 'FAIL' : notRun || !cases.length ? 'PENDING' : block ? 'BLOCK' : 'PASS';
  return { total: cases.length, pass, fail, block, notRun, overall };
}

function resultKey(id, version=1) {
  requireThat(Number.isSafeInteger(version) && version>0,'草案版本错误');
  return version===1?id:id+'@'+version;
}

function handleCaseResults(payload, root = defaultDir) {
  requireThat(isRecord(payload), '无效请求');
  const { projectId, draftId, action = 'get', caseId, status, remark = '' } = payload;
  checkId(projectId, 'projectId');
  checkId(draftId, 'draftId');
  const all = readAll(projectId, root);
  const key=resultKey(draftId,payload.draftVersion);
  const current = isRecord(all[key]) ? { ...all[key] } : {};

  if (action === 'get') {
    return { projectId, draftId, results: current };
  }
  if (action === 'clear') {
    delete all[key];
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
    all[key] = current;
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
    const {runs=[]}=await project.call('list_runs');
    requireThat(payload.draftVersion===undefined || payload.draftVersion===draftVersion,'草案已更新，请刷新后重新导出');
    // null explicitly requests manual records only. Do not silently choose
    // a different candidate when the displayed commit has no machine result.
    const matched=runId===null?undefined:runs.find(r=>!r.closed && !r.simulation && r.draftId===targetDraftId && r.draftVersion===draftVersion && (!runId||runId===r.id));
    requireThat(!runId||matched,'运行记录与当前草案版本不匹配');
    if (matched) {
      const run = await project.call('run_status', {runId:matched.id});
      for(const ev of run.evidence||[]) {
        for(const row of [...(ev.assessments||[]),...(ev.cases||[])]) {
          if(!row?.id)continue;
          mergedResults[row.id]={id:row.id,status:VALID_STATUSES.has(row.status)?row.status:'NOT_RUN',
            summary:row.summary||row.reason||row.status||''};
        }
      }
    }
    const manual=readAll(projectId,root)[resultKey(targetDraftId,draftVersion)]||{};
    for(const [id,entry] of Object.entries(manual)){
      if(!isRecord(entry)||!VALID_STATUSES.has(entry.status))continue;
      const note='[手工 '+entry.status+'] '+(entry.remark||'');
      if(mergedResults[id])mergedResults[id].summary=[mergedResults[id].summary,note].filter(Boolean).join('\n');
      else mergedResults[id]={id,status:entry.status,summary:note};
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
