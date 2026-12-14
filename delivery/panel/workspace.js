'use strict';
let view = 'home', savedDrafts = [], recentRuns = [], selectedTest, resumeKey, toastTimer;
let linkRequest, linkDraft, frameReady = false;
const studioView = name => name === 'workbench' || name === 'requirements';
const screens = { home: 'home', brief: 'brief', draft: 'draft-panel', detail: 'detail', setup: 'setup', tests: 'tests' };
const endpoint = location.origin + '/mcp';
const desktopId = location.pathname.match(/^\/workflows\/([\w-]+)\/$/)?.[1];
const workspaceHint = desktopId
  ? '先用 open_workspace 核对当前工作目录已绑定到 ' + desktopId + '，不匹配时请停止。'
  : '';
if (desktopId) {
  const home = document.querySelector('.brand');
  delete home.dataset.view;
  home.href = '/?view=home&projectId=' + desktopId;
  home.title = '返回当前项目工作台';
  home.append(node('small', '交付工作台'));
  $('test-center').href = '/?view=tests&projectId=' + desktopId;
  $('quick-task').href = '/?projectId=' + desktopId + '&mode=task';
  $('project-tickets').href = '/?projectId=' + desktopId + '&view=tasks';
  $('test-center').hidden = $('export-ui').hidden = $('export-xlsx').hidden = $('export-xlsx-blank').hidden = false;
  $('quick-task').hidden = $('project-tickets').hidden = false;
  if (window.parent !== window) {
    document.body.classList.add('embedded-workbench');
    $('test-center').hidden = true;
    $('project-tickets').addEventListener('click', event => {
      event.preventDefault();
      window.parent.postMessage({ type: 'devbaton:openTasks', projectId: desktopId }, location.origin);
    });
    $('quick-task').addEventListener('click', event => {
      event.preventDefault();
      window.parent.postMessage({ type: 'devbaton:openTaskCreate', projectId: desktopId }, location.origin);
    });
  }
} else {
  $('quick-new').classList.add('primary');
}

function notifyUser(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}
async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    notifyUser('已复制到剪贴板');
  } catch {
    const dialog = $('copy-dialog'), box = dialog.querySelector('textarea');
    box.value = value;
    dialog.showModal();
    box.select();
  }
}
function updateLocation() {
  url.search = '';
  url.hash = '';
  if (view === 'detail') url.searchParams.set('run', current);
  else if (view === 'brief' && briefRoom.id()) url.searchParams.set('brief', briefRoom.id());
  else if (view === 'draft' && draftId()) url.searchParams.set('draft', draftId());
  else if (view !== 'home') url.searchParams.set('view', view);
  history.replaceState(null, '', url);
}
function highlightLinks() {
  for (const el of document.querySelectorAll('#tabs button')) {
    el.setAttribute('aria-current', String(el.dataset.view === (view === 'detail' ? 'tests' : view === 'brief' ? 'draft' : view)));
  }
  for (const el of $('drafts').querySelectorAll('button[data-id]')) {
    const matchDraft = view === 'draft' && el.dataset.id === draftId();
    const matchRun = view === 'detail' && el.dataset.runId && el.dataset.runId === current;
    el.setAttribute('aria-current', String(Boolean(matchDraft || matchRun)));
  }
  for (const el of $('runs').querySelectorAll('button[data-id]')) el.setAttribute('aria-current', String(view === 'detail' && el.dataset.id === current));
}
function tellStudio() {
  if (frameReady && studioView(view)) $('studio').contentWindow.postMessage({ type: 'uiforge:navigate', page: view }, location.origin);
}
$('studio').onload = () => { frameReady = true; tellStudio(); };
function navigate(name, selected) {
  $('entry-hint').hidden = true;
  if(view==='brief' && name!=='brief')briefRoom.disconnect();
  if (!studioView(name) && !Object.hasOwn(screens, name)) name = 'home';
  view = name;
  document.body.dataset.view = name;
  if (name === 'home') { resumeKey = null; showResume(); }
  ++testSequence;
  $('toast').hidden = true;
  report(null);
  $('workspace').hidden = studioView(name);
  $('studio').hidden = !studioView(name);
  for (const [key, id] of Object.entries(screens)) $(id).hidden = key !== view;
  if (studioView(name)) {
    if (!$('studio').hasAttribute('src')) $('studio').src = './studio/' + (project.binding ? '?binding=' + project.binding : '');
    else tellStudio();
  }
  if (name === 'tests') openTests(selected || draftId()).catch(report);
  if (name === 'draft') {
    if (typeof syncPoolRunState === 'function') syncPoolRunState();
    renderDrafts();
  }
  highlightLinks();
  updateLocation();
  window.scrollTo(0, 0);
}
async function openDraft(id) {
  if (!canReplaceDraft()) return;
  const result = await call('get_draft', { draftId: id });
  loadDraft(result);
  showDraft();
}
const issues = new Map();
function serviceHealth(name, error) {
  if (!error) issues.delete(name);
  else issues.set(name, name + '暂时不可用。' + error.message);
  $('service-warning').hidden = !issues.size;
  $('service-warning').textContent = [...issues.values(), '可继续使用 SVG 加工台，恢复服务后点击「刷新」。'].join(' ');
}
const DELIVERY_STATUS = {
  DRAFTING: 'DRAFTING', PENDING: 'PENDING', SCHEDULED: 'SCHEDULED', IN_PROGRESS: 'IN_PROGRESS',
  PAUSED: 'PAUSED', AWAITING_ACCEPTANCE: 'AWAITING_ACCEPTANCE', DONE: 'DONE', ARCHIVED: 'ARCHIVED'
};
const DELIVERY_LABELS = {
  DRAFTING: '规划中', PENDING: '待执行', SCHEDULED: '已预约', IN_PROGRESS: '执行中',
  PAUSED: '已暂停', AWAITING_ACCEPTANCE: '待验收', DONE: '已交付', ARCHIVED: '已归档'
};
function deliveryStatusFor(draft, run) {
  if (run && (run.phase !== 'complete' || !draft || run.draftVersion === draft.version)) {
    if (run.deliveryStatus && DELIVERY_LABELS[run.deliveryStatus]) return run.deliveryStatus;
    if (run.phase === 'complete') return (run.closed || run.manualAccepted) ? DELIVERY_STATUS.ARCHIVED : DELIVERY_STATUS.DONE;
    if (run.phase === 'awaiting_acceptance' || run.phase === 'manual') return DELIVERY_STATUS.AWAITING_ACCEPTANCE;
    if (run.paused || run.reason || run.waiting?.manual?.length) return DELIVERY_STATUS.PAUSED;
    if (run.waiting?.scheduled?.length) return DELIVERY_STATUS.SCHEDULED;
    return DELIVERY_STATUS.IN_PROGRESS;
  }
  return draft ? DELIVERY_STATUS.PENDING : DELIVERY_STATUS.DRAFTING;
}
let draftStateKey = '';
function renderDrafts() {
  const deliveryRuns = recentRuns.filter(r => !r.testOnly && r.profile !== 'candidate');
  const entries = savedDrafts.map(draft => {
    const related = deliveryRuns.filter(r => r.draftId === draft.id);
    const activeRun = related.find(r => r.phase !== 'complete');
    const versionRun = related.find(r => r.draftVersion === draft.version && r.phase === 'complete');
    const run = activeRun || versionRun || null;
    const status = deliveryStatusFor(draft, run);
    return {
      key: draft.id,
      id: draft.id,
      runId: run?.id || '',
      title: draft.title || draft.id,
      draft,
      run,
      status,
      settled: status === DELIVERY_STATUS.DONE || status === DELIVERY_STATUS.ARCHIVED,
      action: () => (activeRun ? choose(activeRun.id) : openDraft(draft.id)),
      meta: [DELIVERY_LABELS[status] || status, 'v' + draft.version, formatStamp(draft.createdAt, run?.updatedAt || draft.updatedAt)].filter(Boolean).join(' · ')
    };
  });
  for (const run of deliveryRuns) {
    if (run.draftId && savedDrafts.some(d => d.id === run.draftId)) continue;
    const status = deliveryStatusFor(null, run);
    entries.push({
      key: run.id,
      id: run.draftId || run.id,
      runId: run.id,
      title: run.title || run.id,
      draft: null,
      run,
      status,
      settled: status === DELIVERY_STATUS.DONE || status === DELIVERY_STATUS.ARCHIVED,
      action: () => choose(run.id),
      meta: [DELIVERY_LABELS[status] || status, run.draftVersion && ('v' + run.draftVersion), formatStamp(run.createdAt, run.updatedAt)].filter(Boolean).join(' · ')
    });
  }
  const archived = entries.filter(item => item.settled);
  const active = entries.filter(item => !item.settled);
  const keepOpen = (view === 'draft' && archived.some(item => item.draft?.id === draftId())) ||
    (view === 'detail' && archived.some(item => item.runId === current));
  const focusToken = view === 'draft' ? draftId() : view === 'detail' ? current : '';
  const nextKey = JSON.stringify([entries.map(e => [e.key, e.status, e.meta]), keepOpen ? focusToken : '']);
  if (nextKey === draftStateKey && $('drafts').childElementCount) return;
  draftStateKey = nextKey;
  $('draft-count').textContent = active.length;
  const itemButton = item => {
    const link = button(item.title, item.action);
    link.dataset.id = item.id;
    if (item.runId) link.dataset.runId = item.runId;
    link.dataset.status = item.status;
    link.prepend(deskIcon(item.run && !item.settled ? 'clock' : 'file', 15));
    link.append(node('small', item.meta));
    return link;
  };
  const wasOpen = $('drafts').querySelector('.draft-archive')?.open;
  $('drafts').replaceChildren(...active.map(itemButton));
  if (!active.length) $('drafts').append(node('p', archived.length ? '暂无待办任务' : '暂无交付任务', 'muted'));
  if (archived.length) {
    const fold = node('details', undefined, 'draft-archive');
    fold.open = Boolean(wasOpen) || keepOpen;
    fold.append(traceId(node('summary', '已归档 · ' + archived.length), 'draft.archive'), ...archived.map(itemButton));
    $('drafts').append(fold);
  }
  highlightLinks();
}
async function syncDrafts() {
  const { drafts: rows } = await call('list_drafts').catch(error => {
    serviceHealth('草案列表', error);
    throw error;
  });
  serviceHealth('草案列表');
  const latest = rows.find(item => item.id === draftId());
  if (latest && latest.version !== draftVersion) {
    $('draft-update').hidden = false;
    $('draft-update').replaceChildren(node('p', '其他客户端已更新这份需求。你正在查看第 ' + draftVersion + ' 版。'),
      button('打开最新的第 ' + latest.version + ' 版', () => openDraft(latest.id)));
    if (approved) invalidate();
  }
  if (JSON.stringify(rows) === JSON.stringify(savedDrafts) && $('drafts').childElementCount) return;
  savedDrafts = rows;
  renderDrafts();
  showResume();
}
function showResume() {
  const pending = recentRuns.filter(run => run.phase !== 'complete' && !(run.testOnly && run.paused && run.canRetest));
  const focus = pending.find(run => run.phase === 'awaiting_acceptance') || pending.find(run => !run.testOnly) || pending[0];
  $('activity').hidden = !focus;
  if (focus) {
    $('activity').textContent = pending.length + ' · ' + runLabel(focus);
    $('activity').onclick = () => choose(focus.id);
  }
  const key = JSON.stringify([focus, savedDrafts, draftId(), recentRuns]);
  if (view !== 'home' || key === resumeKey || !project.checks) return;
  resumeKey = key;
  paintBoard(focus).catch(error => { resumeKey = null; report(error); });
}
function showRuns(rows) {
  recentRuns = rows;
  if (view === 'tests' && selectedTest) showLastTest();
  if (view === 'draft' && typeof syncPoolRunState === 'function') syncPoolRunState();
  renderDrafts();
  $('count').textContent = rows.length;
  const rowButton = (run, full) => {
    const link = button(run.title || run.id, () => choose(run.id));
    link.dataset.id = run.id;
    if (!full) link.prepend(deskIcon('clock',15));
    link.dataset.state = run.paused ? 'HELD' : run.phase;
    const status = runLabel(run);
    const info = [run.profile === 'candidate' ? '仅测试' : '交付', run.draftVersion && '第 ' + run.draftVersion + ' 版',
      status, formatStamp(run.createdAt, run.updatedAt), full && run.candidateSha?.slice(0, 10)].filter(Boolean).join(' · ');
    link.append(node('small', info));
    return link;
  };
  for (const key of ['runs', 'test-runs']) {
    const archived = key === 'runs' ? rows.filter(row => row.phase === 'complete' && !row.testOnly && row.profile !== 'candidate') : [];
    const wasOpen = $(key).querySelector('.run-archive')?.open;
    $(key).replaceChildren(...rows.filter(run => !archived.includes(run)).map(run => rowButton(run, key === 'test-runs')));
    if (archived.length) {
      const fold = node('details',undefined,'run-archive');
      fold.open = wasOpen || archived.some(run => run.id === current);
      fold.append(traceId(node('summary', '已归档 · ' + archived.length), 'pool.archive'),...archived.map(run => rowButton(run,false)));
      $(key).append(fold);
    }
    if (!rows.length) $(key).append(node('p', '暂无运行记录', 'muted'));
  }
  highlightLinks();
  showResume();
}
async function syncProject() {
  const info = await call('project_info').catch(error => {
    serviceHealth('项目基线', error);
    throw error;
  });
  if (info.project !== project.name) throw new Error('工作台已切换项目，请刷新并核对项目名称。');
  serviceHealth('项目基线');
  Object.assign(project, info);
  if (info.requiredChecks) project.checks = info.requiredChecks;
  if (info.hasTestIds && info.baseSha && project.indexedCommit !== info.baseSha) {
    try {
      const result = await call('get_test_ids', { baseSha: info.baseSha });
      if (result.baseSha !== project.baseSha) return;
      project.testIds = result.items;
      project.indexedCommit = result.baseSha;
      window.refreshTestIds?.();
    } catch { project.testIds = []; }
  }
}
let testSequence = 0;
let evidenceVersion = 0;
const caseEvidence = new Map();
function showLastTest() {
  const panel = $('last-test');
  const version = ++evidenceVersion;
  panel.hidden = false;
  const {draftId, version: revision, baseSha} = selectedTest;
  const latest = recentRuns.find(run => run.draftId === draftId);
  for (const {label, outcome} of caseEvidence.values()) {
    label.hidden = true;
    outcome.hidden = true;
  }
  if (!latest) {
    panel.textContent = '这份计划还没有运行记录。';
    return;
  }
  const same = latest.draftVersion === revision;
  const ref = latest.candidateSha;
  const meta = ['最近运行', '第 ' + latest.draftVersion + ' 版', ref?.slice(0, 10), runLabel(latest),
    !same ? '历史版本' : ref && baseSha && ref !== baseSha ? '其他提交' : ''].filter(Boolean);
  panel.replaceChildren(node('span',meta.join(' · ')),
    button(latest.canRetest && ref ? '查看证据与复测' : '查看运行详情', () => choose(latest.id)));
  // A run against another draft or commit is useful history, never a verdict for this selection.
  if (!same || !baseSha || ref !== baseSha || !caseEvidence.size) return;
  call('run_status', {runId:latest.id}).then(run => {
    if (view !== 'tests' || version !== evidenceVersion || run.id !== latest.id ||
        run.draftId !== draftId || run.draftVersion !== revision || run.candidateSha !== baseSha) return;
    for (const [id,{test,label,outcome}] of caseEvidence) {
      const check = run.evidence?.findLast(row => row.check === test.check);
      if (!check || (check.candidateSha && check.candidateSha !== baseSha)) continue;
      const result = check.cases?.find(item => item.id === id);
      const status = result?.status || (check.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'NOT_RUN');
      label.className = 'badge ' + status;
      label.textContent = '上次 · ' + (result ? stateLabel(status) : status === 'UNAVAILABLE' ? checkOutcome(check) : '无用例结果');
      label.hidden = false;
      if (result?.status === 'FAIL') {
        outcome.textContent = failedStep(result) || '请在运行详情核对截图与日志。';
        outcome.hidden = false;
      }
    }
  }).catch(() => {
    if (version === evidenceVersion && view === 'tests') panel.append(node('small','未能加载用例结果，请查看运行详情。'));
  });
}
async function editTestCase(selected, caseId) {
  if (draftId() === selected.draftId && (dirty() || selected.version === draftVersion)) showDraft();
  else await openDraft(selected.draftId);
  if (view === 'draft' && draftId() === selected.draftId) editCase(caseId);
}
function resetTests() {
  ++evidenceVersion;
  caseEvidence.clear();
  $('last-test').hidden = $('test-delivery').hidden = $('arkui-test-guide').hidden = true;
  $('test-runtime').textContent = '核对测试环境和用例…';
  $('test-start').disabled = $('test-plan').disabled = $('export-ui').disabled = $('export-xlsx').disabled = $('export-xlsx-blank').disabled = true;
  selectedTest = null;
}
function offerExport(cases) {
  const launch = $('export-ui');
  const xlsxBtn = $('export-xlsx');
  const blankBtn = $('export-xlsx-blank');
  if (!desktopId) return;
  const rows = cases.filter(row => row.steps?.length).map(({id,expected,steps}) => ({id,expected,steps}));
  launch.disabled = false;
  launch.textContent = '导出 UI 测试' + (rows.length ? ' · ' + rows.length : '');
  launch.title = rows.length ? '使用已保存的页面步骤生成测试文件，不会执行测试。' : '打开导出工具，手动填写页面步骤。';
  const downloadXlsx = async (mode, btn) => {
    if (dirty() || briefRoom.pending() || $('studio').contentWindow?.hasUnsavedStudioEdits?.()) {
      $('entry-hint').textContent = '请先保存草案、需求资料或设计稿，再导出测试用例。';
      $('entry-hint').hidden = false;
      return;
    }
    const draftId = $('test-source').value;
    btn.disabled = true;
    try {
      const response = await fetch('/export-xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-uiforge-inbox': '1' },
        body: JSON.stringify({ projectId: desktopId, draftId, mode })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '导出失败');
      const raw = atob(result.base64), bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
      link.download = result.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      notifyUser('已导出 ' + result.filename + '（' + result.count + ' 条用例）');
    } catch (error) {
      notifyUser(error.message);
    } finally {
      btn.disabled = !cases.length;
    }
  };
  blankBtn.disabled = !cases.length;
  blankBtn.textContent = '导出空白用例 (.xlsx)' + (cases.length ? ' · ' + cases.length : '');
  blankBtn.onclick = () => downloadXlsx('blank', blankBtn);
  xlsxBtn.disabled = !cases.length;
  xlsxBtn.textContent = '导出含结果 (.xlsx)' + (cases.length ? ' · ' + cases.length : '');
  xlsxBtn.onclick = () => downloadXlsx('with_results', xlsxBtn);
  launch.onclick = () => {
    if (dirty() || briefRoom.pending() || $('studio').contentWindow?.hasUnsavedStudioEdits?.()) {
      $('entry-hint').textContent = '请先保存草案、需求资料或设计稿，再打开导出工具。';
      $('entry-hint').hidden = false;
      return;
    }
    try {
      // Per-tab handoff. Never place test inputs, account data or test IDs in the URL.
      const key = 'devbaton.ui.export';
      sessionStorage.removeItem(key);
      if (rows.length) sessionStorage.setItem(key, JSON.stringify({cases:rows}));
    } catch {
      notifyUser('无法暂存用例，请检查浏览器存储空间与权限。');
      return;
    }
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'devbaton:exportUi', cases: rows }, location.origin);
      return;
    }
    location.assign('/?view=testui' + (desktopId ? '&projectId=' + desktopId : ''));
  };
}
async function loadTestBrief() {
  const key = ++testSequence;
  const id = $('test-source').value;
  resetTests();
  $('test-brief').replaceChildren();
  if (!id) {
    offerExport([]);
    $('test-runtime').textContent = '还没有可执行的计划';
    $('test-brief').append(node('p', '从任务或需求创建计划，保存操作步骤与预期结果。'));
    if (desktopId) {
      const link = node('a','新建任务');
      link.href = $('quick-task').href;
      if (window.parent !== window) {
        link.addEventListener('click', event => {
          event.preventDefault();
          window.parent.postMessage({ type: 'devbaton:openTaskCreate', projectId: desktopId }, location.origin);
        });
      }
      $('test-brief').append(link);
    }
    $('test-brief').append(button('新建需求', () => $('draft-new').click()));
    return;
  }
  const result = await call('get_draft', { draftId: id });
  if (key !== testSequence) return;
  selectedTest = { draftId: id, version: result.draftVersion, baseSha: project.baseSha };
  const skipped = new Set(result.draft.tasks?.filter(t => t.execution?.mode === 'skip').map(t => t.id));
  const cases = (result.draft.cases || []).filter(test => !skipped.has(test.owner));
  offerExport(cases);
  const enabled = test => project.testChecks?.includes(test.check) && test.steps?.length;
  const web = cases.filter(test => enabled(test) && project.checkModes?.[test.check] === 'web');
  const device = cases.filter(test => enabled(test) && project.nativeCaseChecks?.includes(test.check));
  const ui = [...web, ...device];
  const engines = [web.length && '浏览器 · Playwright', device.length && '设备 · UITest'].filter(Boolean);
  $('test-runtime').textContent = engines.length ? engines.join(' / ') + ' · ' + ui.length + ' 条页面用例' :
    '项目检查 · 暂无已接入的页面用例';
  if (!ui.length) $('test-brief').append(node('p','可运行已配置的检查。页面黑盒测试需要 UI 执行器和包含控件 ID 的步骤。','warn'));
  let verdicts = {};
  if (desktopId && cases.length) {
    try {
      const res = await fetch('/case-results', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-uiforge-inbox': '1' },
        body: JSON.stringify({ projectId: desktopId, draftId: id, action: 'get' })
      });
      if (res.ok) verdicts = (await res.json()).results || {};
    } catch {}
    if (key !== testSequence) return;
  }
  const summaryBar = desktopId && cases.length ? node('div', '', 'case-gate-summary') : null;
  const refreshGateSummary = () => {
    if (!summaryBar) return;
    let pass = 0, fail = 0, block = 0, pending = 0;
    for (const c of cases) {
      const s = verdicts[c.id]?.status;
      if (s === 'PASS') pass++;
      else if (s === 'FAIL') fail++;
      else if (s === 'BLOCK') block++;
      else pending++;
    }
    const gate = fail > 0 ? '存在 FAIL 需修改' : (pass + block > 0 && pending === 0) ? 'PASS + BLOCK 可通过' : '待测试';
    summaryBar.textContent = '汇总：' + pass + ' 通过 · ' + block + ' 阻塞 · ' + fail + ' 失败 · ' + pending + ' 未测（' + gate + '）';
  };
  refreshGateSummary();
  const list = node('ul');
  const selection = selectedTest;
  for (const test of cases) {
    const row = node('li');
    const details = node('details');
    const summary = node('summary', test.expected || '待补充预期结果');
    const steps = test.steps || [];
    const count = steps.filter(step => ['text','value','visible'].includes(step.action)).length;
    summary.append(node('small', steps.length ? steps.length + ' 步 · ' + count + ' 个断言' : checkLabel(test.check)));
    const label = node('span'), outcome = node('p', undefined, 'warn');
    label.hidden = outcome.hidden = true;
    const saved = verdicts[test.id];
    if (saved?.status) {
      label.className = 'badge ' + saved.status;
      label.textContent = stateLabel(saved.status);
      label.hidden = false;
      if (saved.remark && saved.status !== 'PASS') {
        outcome.textContent = saved.remark;
        outcome.hidden = false;
      }
    }
    caseEvidence.set(test.id, {test,label,outcome});
    summary.append(label);
    details.open = test === ui[0] && steps.length <= 8;
    const sequence = node('ol',undefined,'test-steps');
    for (const step of steps) {
      const labels = { click:'点击', text:'文字为', value:'值为', visible:'可见', response:'接口', relaunch:'重启应用',
        go:'前往', reload:'刷新', select:'选择', fill:'输入' };
      const item = node('li');
      item.dataset.kind = stepKind(step.action);
      item.append(node('span', item.dataset.kind,'step-kind'),node('span', labels[step.action] || step.action));
      if (step.testId || step.path) item.append(node('code', step.testId || step.path));
      if (['text','value','select','fill'].includes(step.action)) item.append(node('strong',step.value));
      if (step.action === 'response') item.append(node('span',(step.method || 'GET') + ' · ' + step.status));
      sequence.append(item);
    }
    const tools = node('div', undefined, 'case-tools');
    tools.append(node('code', test.id),button('编辑用例', () => editTestCase(selection,test.id)));
    details.append(summary,outcome);
    if (steps.length) details.append(sequence);
    if (desktopId) {
      const bar = node('div', undefined, 'case-verdict');
      const sel = document.createElement('select');
      for (const [val, text] of [['', '未测'], ['PASS', 'PASS'], ['FAIL', 'FAIL'], ['BLOCK', 'BLOCK']]) {
        sel.append(new Option(text, val, false, saved?.status === val));
      }
      const remark = document.createElement('input');
      remark.placeholder = '备注（BLOCK/FAIL 必填原因）';
      remark.value = saved?.remark || '';
      const msg = node('small');
      const saveBtn = button('保存打标', async () => {
        saveBtn.disabled = true;
        msg.textContent = '保存中…';
        try {
          const response = await fetch('/case-results', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-uiforge-inbox': '1' },
            body: JSON.stringify({ projectId: desktopId, draftId: id, action: 'set', caseId: test.id, status: sel.value, remark: remark.value })
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || '保存失败');
          verdicts = data.results || {};
          const next = verdicts[test.id];
          if (next?.status) {
            label.className = 'badge ' + next.status;
            label.textContent = stateLabel(next.status);
            label.hidden = false;
            if (next.remark && next.status !== 'PASS') {
              outcome.textContent = next.remark;
              outcome.hidden = false;
            } else {
              outcome.hidden = true;
            }
          } else {
            label.hidden = true;
            outcome.hidden = true;
          }
          refreshGateSummary();
          msg.textContent = '已保存';
        } catch (err) {
          msg.textContent = err.message;
        } finally {
          saveBtn.disabled = false;
        }
      });
      bar.append(sel, remark, saveBtn, msg);
      details.append(bar);
    }
    details.append(tools);
    row.append(details);
    list.append(row);
  }
  const testContainer = $('test-brief');
  testContainer.append(node('small', '第 ' + result.draftVersion + ' 版 · ' + cases.length + ' 条用例'));
  if (summaryBar) testContainer.append(summaryBar);
  testContainer.append(list);
  if (id === draftId() && dirty()) $('test-brief').append(node('p', '当前草案有未保存修改，本次使用已保存的版本。', 'warn'));
  if (project.demo && cases.some(t => t.id === 'stale-save-protected')) $('test-brief').append(
    node('p', '演练基线缺少冲突保护，预期会有 1 条失败。', 'warn'));
  $('test-start').disabled = !project.baseSha;
  $('test-delivery').hidden = !!project.isOpenHarmonyPilot;
  showLastTest();
  if (project.platform === 'arkui') showDeviceGuide($('arkui-test-guide'));
  $('test-plan').disabled = false;
}
async function openTests(selected) {
  const key = ++testSequence;
  resetTests();
  $('test-brief').textContent = '正在核对提交和验收用例…';
  $('arkui-test-guide').hidden = true;
  $('test-source').replaceChildren();
  $('test-source').disabled = true;
  await Promise.all([syncProject(), syncDrafts()]);
  if (key !== testSequence || view !== 'tests') return;
  $('test-source').disabled = false;
  $('test-source').replaceChildren(...savedDrafts.map(item => new Option(item.title, item.id)));
  if (savedDrafts.some(item => item.id === selected)) $('test-source').value = selected;
  $('head-checks').textContent = '提交 ' + (project.baseSha?.slice(0, 12) || '不可用') + ' · ' + (project.testChecks || []).map(checkLabel).join('、');
  await loadTestBrief();
}
$('test-source').onchange = () => loadTestBrief().catch(report);
action('ohos-test', () => navigate('tests', draftId()));
action('test-start', async () => {
  if (!selectedTest) return;
  try {
    const run = await call('test_draft', selectedTest);
    choose(run.id);
  } catch (error) { throw humanError(error); }
});
action('test-plan', () => openDraft($('test-source').value));
action('sync', async () => {
  await Promise.all([syncProject(), syncDrafts(), refresh()]);
  projectLabels();
  if (!draftId() && !dirty()) loadDraft({ draft: blankDraft() });
  if (view === 'tests') await openTests($('test-source').value);
  notifyUser('已刷新草案和运行记录');
});
action('copy-endpoint', () => copyText(endpoint));
function setupPrompt(delivery) {
  return ['请在 DevBaton 中为我的业务仓库接入工作流。先确定目标仓库路径、平台和启动命令，参考 delivery/README.md 和 delivery/examples 的清单。',
    '给开发、独立只读评审以及可选的只读 QA 分配不同的具名执行器。配置 testIds 和 functional，用稳定 ID 编写实际页面步骤和最终断言。',
    '保留已有配置，为该项目选独立 state 和空闲端口，使用可信的构建与验收命令，确认干净工作区能运行。' +
      (delivery ? '配置 profile delivery，核对 GitHub 远端和目标分支，检查所需的环境变量是否存在，勿读取或输出密钥。' :
        '先用 profile local，不接远程发布。'),
    '运行 doctor，问题修好后执行 npm start -- -c 对应清单。' +
      (desktopId ? '注册到 DevBaton 桌面项目清单，返回统一入口的工作流链接和 MCP 地址 ' + endpoint + '。' : '给我返回工作台链接和 HTTP MCP 地址。') +
      '不要自动开工、验收或推送。'].join('\n');
}
action('copy-setup', () => copyText(setupPrompt(false)));
action('copy-publish', () => copyText(setupPrompt(true)));

async function selectDestination() {
  const target = $('attach-to').value;
  const discuss = target === 'discuss';
  $('attach-event').parentElement.hidden = discuss;
  $('attach-dialog').querySelector('.muted').hidden = discuss;
  $('attach-confirm').textContent = discuss ? '带回需求讨论' : '带入需求计划';
  if (discuss) {
    $('attach-field').hidden = true;
    $('attach-confirm').disabled = false;
    return;
  }
  $('attach-confirm').disabled = true;
  const result = target === 'new' ? { draft: blankDraft() } : target === 'current'
    ? { draftId: draftId(), draftVersion, draft: draftBody() } : await call('get_draft', { draftId: target });
  if (target !== $('attach-to').value) return;
  linkDraft = result;
  const options = result.draft.behaviors.map(b => new Option(b.requirement || b.id, b.id));
  $('attach-behavior').replaceChildren(...options);
  $('attach-field').hidden = target === 'new';
  $('attach-confirm').disabled = !options.length;
}
async function attach(item) {
  if ($('attach-dialog').open) return;
  const [, , archive] = await Promise.all([syncDrafts(), syncProject(), call('list_components')]);
  const bundle = archive.bundles.find(b => b.id === item.bundleId);
  const component = bundle?.items?.find(i => i.id === item.itemId);
  if (!component) throw new Error('当前项目找不到该归档组件，请检查工作台是否使用同一个组件库。');
  linkRequest = { bundleId: item.bundleId, itemId: item.itemId };
  $('attach-source').textContent = [bundle.title, component.name].filter(Boolean).join(' / ');
  $('attach-event').value = '展示';
  const hasEditor = dirty() || !!draftId();
  const editing = dirty() || (!project.demo && draftId());
  const currentEntry = new Option((dirty() ? '编辑中 · ' : '当前 · ') +
    (savedDrafts.find(d => d.id === draftId())?.title || '未保存的新需求'), 'current');
  const options = [new Option('新建一份需求', 'new')];
  if (project.hasPlanning) options.push(new Option('加入需求讨论', 'discuss'));
  if (hasEditor) options.push(currentEntry);
  for (const d of savedDrafts) if (d.id !== draftId()) options.push(new Option(d.title, d.id));
  $('attach-to').replaceChildren(...options);
  if (project.hasPlanning && (briefRoom.collecting() || !editing)) $('attach-to').value = 'discuss';
  else if (editing) $('attach-to').value = 'current';
  await selectDestination();
  $('attach-dialog').showModal();
}
$('attach-to').onchange = () => selectDestination().catch(report);
$('attach-cancel').onclick = () => $('attach-dialog').close();
action('attach-confirm', async () => {
  if ($('attach-to').value === 'discuss') {
    $('attach-dialog').close();
    return briefRoom.addDesign({ ...linkRequest, name: $('attach-source').textContent, use:'auto' });
  }
  const event = $('attach-event').value.trim();
  if (!event) { $('attach-event').focus(); return; }
  const target = $('attach-to').value;
  const result = linkDraft;
  const draft = structuredClone(result.draft);
  const behavior = draft.behaviors.find(b => b.id === $('attach-behavior').value);
  if (!behavior || (target !== 'current' && !canReplaceDraft())) return;
  $('attach-dialog').close();
  notifyUser('正在读取归档并固定组件快照…');
  const original = $('draft-json').value;
  const item = await call('import_component', linkRequest);
  if (original !== $('draft-json').value) throw new Error('导入时需求已变化，请从归档重新选择。');
  if (!item.rootId) throw new Error('组件没有可绑定的节点，请在加工台重新解析并保存。');
  const name = item.manifest.name || '归档组件';
  const instance = 'ui-' + crypto.randomUUID().slice(0, 8);
  (draft.components ||= []).push({ id: instance, name, ref: item.ref });
  if (!behavior.ui || behavior.ui.kind === 'none') behavior.ui = { kind: 'component' };
  (behavior.ui.bindings ||= []).push({ instance, node: item.rootId, event });
  if (target === 'new') {
    draft.title = '接入' + name;
    behavior.requirement = item.manifest.notes || '在目标页面展示' + name;
    draft.tasks[0].title = '接入' + name + '并验证交互';
  }
  if (target !== 'current') loadDraft(result);
  changeDraft(draft, true);
  $('fields').open = true;
  showDraft();
  notifyUser('已带入「' + name + '」，请核对用途并保存草案。');
});
window.addEventListener('message', event => {
  if (event.origin !== location.origin || event.source !== $('studio').contentWindow || !event.data) return;
  const data = event.data;
  if (data.type === 'uiforge:page' && studioView(data.page) && studioView(view) && view !== data.page) {
    view = data.page;
    updateLocation();
    highlightLinks();
  }
  if (data.type === 'uiforge:deliver' && typeof data.bundleId === 'string' && typeof data.itemId === 'string') attach(data).catch(report);
});

function configuredDevice() {
  return project.arkuiDevice && project.arkuiDevice !== 'unconfigured' ? project.arkuiDevice : '';
}
function deviceInstructions() {
  const instructions = node('div', undefined, 'device-instructions');
  const steps = node('ol');
  steps.append(node('li', '在运行工作流的电脑上连接测试设备，用 hdc list targets 查看设备 ID。'));
  if (configuredDevice() && !project.isOpenHarmonyPilot) {
    steps.append(node('li', '如果只是断线，确认列表里有原设备 ' + configuredDevice() + '，再回到运行记录点「重新测试此提交」。'));
  }
  steps.append(node('li', '首次接入或切换目标时，参考 delivery/examples/project.example.yaml 创建业务清单。配置 arkui.device、bundle、ability、构建命令和已签名的 HAP 路径。'),
    node('li', '启动项目服务，在工作台核对计划、提交和用例后运行测试。试点的未签名包不能直接用于设备验收。'));
  instructions.append(steps, button('复制设备检查命令', () => copyText('hdc list targets')));
  return instructions;
}
function showDeviceGuide(box) {
  const device = configuredDevice();
  const setup = box.id === 'arkui-setup';
  const title = setup ? '接入 ArkUI 设备' : device ? '已指定设备 · ' + device : '尚未指定测试设备';
  const message = project.isOpenHarmonyPilot ?
    '试点只构建未签名的 HAP。设备页面测试会显示「设备不可用」，不会计为通过。' :
    device ? '设备测试会安装并启动应用。请先确认目标设备在线，并允许更新其上的测试应用。' :
      '请先配置已签名的 HAP 和目标设备。缺少设备时无法验证页面。';
  box.hidden = false;
  box.replaceChildren(node(setup ? 'h2' : 'h3', title), node('p', message));
  if (setup) box.append(deviceInstructions());
  else {
    const details = node('details');
    details.append(node('summary', '如何检查或配置设备？'), deviceInstructions());
    box.append(details);
  }
}
function configureCapabilities() {
  $('continue-brief').hidden = !project.hasPlanning;
  const pilot = project.isOpenHarmonyPilot === true;
  $('demo-tasks').hidden = !(project.hasExampleTasks ?? (project.demo && project.simulatedPR && project.hasCaseLibrary));
  $('arkui-setup').hidden = project.platform !== 'arkui';
  if (project.platform === 'arkui') showDeviceGuide($('arkui-setup'));
  $('create-task-demo').replaceChildren(deskIcon('layers',16), document.createTextNode('新建示例'));
  if (!pilot) return;
  for (const key of ['candidate-field', 'draft-validate', 'draft-start', 'draft-handoff']) $(key).hidden = true;
}
function projectLabels() {
  const candidate = project.profile === 'candidate', local = project.profile === 'local';
  const title = project.simulatedPR ? '本地演练' :
    candidate ? '仅验证提交' : local ? '仅本地交付' : 'GitHub Draft PR';
  const pr = project.simulatedPR ? '模拟 Draft PR · 仅本机'
    : candidate ? '只验证已有提交' : local ? '仅保留本地提交' : project.repository + ' → ' + project.target;
  const label = project.label || project.name;
  $('project').textContent = label;
  $('project').title = label;
  document.title = label + ' · DevBaton';
  $('mode').textContent = title;
  $('home-kicker').textContent = label;
  $('setup-mode').textContent = project.name + ' · ' + title + ' · ' + pr;
  $('publish-hint').textContent = pr;
  $('full-title').textContent = candidate ? '验证指定提交' : '开发、测试与交付';
  $('endpoint').textContent = endpoint;
  $('draft-mode').textContent = project.isOpenHarmonyPilot ? '' : pr;
  $('candidate-field').hidden = !candidate;
  configureCapabilities();
}

// Command links may inspect existing runs, but never dispatch a task, test or PR.
const entryViews = new Set(['#tasks', '#status', '#test', '#review', '#pr']);
async function openEntry(hash, requestedRun) {
  if (hash === '#status' || hash === '#tasks') {
    boardTab = hash === '#status' ? 'history' : 'tasks';
    navigate('home');
    return;
  }
  if (hash === '#test') return navigate('tests');
  const {runs} = await call('list_runs');
  if (location.hash !== hash) return;
  const review = hash === '#review';
  const latest = requestedRun ? runs.find(run => run.id === requestedRun) :
    runs.find(run => !run.testOnly && run.profile !== 'candidate');
  if (!latest) {
    navigate('tests');
    $('entry-hint').textContent = requestedRun ? '该运行记录不可用，请从下方列表选择。' :
      review ? '尚无交付评审记录。仅测试不会发起交付评审。' : '尚无交付记录。仅测试不会提交 PR。';
    $('entry-hint').hidden = false;
    return;
  }
  current = latest.id;
  navigate('detail');
  await refresh();
  if (view !== 'detail' || current !== latest.id) return;
  const target = $('detail').querySelector(review ? '[data-source^="review:"]' : '.pr-status');
  if (target) target.scrollIntoView({block:'center'});
  else if (review) notifyUser('这次运行没有独立评审记录。');
}
async function boot() {
  const params = new URLSearchParams(url.search);
  if (url.hash === '#test' || params.get('view') === 'tests') {
    view = document.body.dataset.view = 'tests';
    $('tests').hidden = false;
    highlightLinks();
  }
  const response = await fetch('./project');
  project = await response.json();
  if (!response.ok) throw new Error(project.error || '无法连接此项目');
  decorateDesk();
  await Promise.allSettled([
    syncProject(),
    syncDrafts(),
    call('list_runs').then(({ runs }) => { recentRuns = runs || []; }).catch(() => {})
  ]);
  projectLabels();
  renderDrafts();
  const requested = params.get('draft');
  const id = requested || savedDrafts[0]?.id;
  if (id) {
    try { loadDraft(await call('get_draft', { draftId: id })); }
    catch (error) { loadDraft({ draft: blankDraft() }); notifyUser('原草案不可用，请从列表重新选择。'); }
  } else loadDraft({ draft: blankDraft() });
  for (const el of document.querySelectorAll('a[data-view],button[data-view]')) el.addEventListener('click', event => {
    event.preventDefault();
    if (el.dataset.view === 'draft' && project.hasPlanning && !dirty() && !draftId() && view !== 'draft') return briefRoom.open().catch(report);
    navigate(el.dataset.view);
  });
  if (entryViews.has(location.hash)) await openEntry(location.hash, params.get('run'));
  else if (project.hasPlanning && (params.get('brief') || params.get('view')==='brief')) await briefRoom.open(params.get('brief'),!params.get('brief'));
  else navigate(current ? 'detail' : requested ? 'draft' : params.get('view') || 'home');
  window.addEventListener('hashchange', () => {
    if (entryViews.has(location.hash)) openEntry(location.hash, new URL(location.href).searchParams.get('run')).catch(report);
  });
  await refresh();
  setInterval(refresh, 1500);
  setInterval(() => { if (!document.hidden) syncDrafts().catch(report); }, 8000);
  if (params.get('bundleId') && params.get('itemId')) await attach(Object.fromEntries(params));
}
new ResizeObserver(([entry]) => {
  document.documentElement.style.setProperty('--bar-height', entry.target.offsetHeight + 'px');
}).observe(document.querySelector('.bar'));
boot().catch(report);
