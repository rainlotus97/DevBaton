'use strict';
function describeDraft(result) {
  const summary = node('section', undefined, 'draft-overview');
  const draft = result.draft;
  summary.append(node('p', '第 ' + result.draftVersion + ' 版 · ' + draft.platform + ' · ' + (draft.baseSha || '').slice(0, 12), 'code muted'),
    node('h2', draft.title || '未命名草案'));
  const details = node('details');
  details.append(node('summary', draftCounts(draft)));
  setOverview(details, draft);
  summary.append(details);
  return summary;
}
function draftCounts(draft) {
  return [(draft.behaviors || []).length + ' 条需求', (draft.tasks || []).length + ' 项任务',
    (draft.cases || []).length + ' 条用例'].join('　/　');
}
function setOverview(details, draft) {
  details.ontoggle = () => {
    details.querySelector('.draft-grid')?.remove();
    if (details.open) details.append(draftGrid(draft));
  };
  if (details.open) details.ontoggle();
}
function draftGrid(draft) {
  const grid = node('div', undefined, 'draft-grid');
  const scope = node('section');
  scope.append(node('h3', '需求与验收'));
  for (const behavior of draft.behaviors || []) {
    const item = node('div', undefined, 'item');
    item.append(node('h3', behavior.requirement), node('p', behavior.flow, 'muted'));
    const api = [...(behavior.api?.operations || []), behavior.ui?.route].filter(Boolean);
    if (api.length) item.append(node('p', api.join(' · '), 'code muted'));
    if (behavior.edgeCases) item.append(node('p', '边界 · ' + behavior.edgeCases));
    for (const test of (draft.cases || []).filter(row => behavior.cases?.includes(row.id))) {
      const line = node('div', undefined, 'test-line');
      line.append(badge('check', checkLabel(test.check)), node('span', test.expected));
      item.append(line);
    }
    scope.append(item);
  }
  const tasks = node('section');
  tasks.append(node('h3', '任务与写入范围'));
  for (const task of draft.tasks || []) {
    const item = node('div', undefined, 'item');
    item.append(node('h3', task.id + ' · ' + task.title), node('p', (task.paths || []).join(' · '), 'code'),
      node('small', executionLabel(task.execution) + ' · ' + (task.dependsOn?.length ? '依赖 ' + task.dependsOn.join(', ') : '无前置依赖')));
    tasks.append(item);
  }
  tasks.append(node('h3', '必跑检查'), node('p', project.checks.map(checkLabel).join(' · '), 'muted'));
  grid.append(scope, tasks);
  return grid;
}

function revisionChanges(previous, current) {
  const section = node('section', undefined, 'notice');
  section.append(node('h3', '相对第 ' + previous.draftVersion + ' 版的改动'));
  const changes = node('ul');
  const oldIds = previous.draft.tasks?.map(task => task.id) || [];
  const nextIds = current.tasks?.map(task => task.id) || [];
  if (oldIds.length === nextIds.length && oldIds.every(id => nextIds.includes(id)) &&
    oldIds.some((id, i) => id !== nextIds[i])) changes.append(node('li', '任务顺序 · ' + nextIds.join(' → ')));
  for (const [key, title] of Object.entries({ behaviors: '行为', tasks: '任务', cases: '用例', components: '组件' })) {
    const before = new Map((previous.draft[key] || []).map(row => [row.id, row]));
    const after = new Map((current[key] || []).map(row => [row.id, row]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      if (JSON.stringify(before.get(id)) === JSON.stringify(after.get(id))) continue;
      const action = !after.has(id) ? '移除' : before.has(id) ? '修改' : '新增';
      const value = after.get(id) || before.get(id);
      changes.append(node('li', action + title + ' · ' + (value.title || value.requirement || value.expected || id)));
    }
  }
  for (const [key, title] of Object.entries({ title: '标题', baseSha: '基线', platform: '平台', openapi: '接口规范', project: '项目' })) {
    if (JSON.stringify(previous.draft[key]) !== JSON.stringify(current[key])) changes.append(node('li', '修改' + title));
  }
  section.append(changes.children.length ? changes : node('p', '任务与验收范围未变化。'));
  const old = node('details');
  old.append(node('summary', '展开上一版开工单'), describeDraft(previous));
  section.append(old);
  return section;
}

function draftBody() {
  try { return JSON.parse($('draft-json').value); }
  catch { throw new Error('完整 JSON 格式有误，请修正后再继续。'); }
}
const draftId = () => $('draft-id').value;
const dirty = () => $('draft-json').value !== loadedDraft;
function canReplaceDraft() {
  return !dirty() || confirm('还有未保存的需求内容，确定放弃这些修改吗？');
}
let approvedTarget;
let poolMode = false, poolTimer, savingPool = false, poolEpoch = 0;

function poolAutosave() {
  clearTimeout(poolTimer);
  if (!poolMode || !dirty() || savingPool) return;
  const epoch = poolEpoch;
  const status = $('draft-info');
  status.textContent = '正在保存…';
  poolTimer = setTimeout(async () => {
    const id = draftId(), version = draftVersion, content = $('draft-json').value;
    savingPool = true;
    try {
      const draft = draftBody();
      if (!draft?.title?.trim()) throw Error('请补全需求名称');
      const result = await call('update_draft', { draftId:id, version, draft });
      if (epoch !== poolEpoch) return;
      draftVersion = result.draftVersion;
      loadedDraft = content;
      if (dirty()) return;
      invalidate();
      $('draft-summary').replaceChildren(describeDraft(result));
      status.textContent = '已保存 · 正在校验';
      await syncDrafts();
      await call('validate_draft', { draft:result.draft });
      if (epoch === poolEpoch && !dirty()) status.textContent = '已保存';
    } catch (error) {
      if (epoch === poolEpoch) status.textContent = (dirty() ? '未保存 · ' : '待完善 · ') + humanError(error).message;
    } finally {
      if (epoch === poolEpoch) {
        savingPool = false;
        if (dirty() && content !== $('draft-json').value) poolAutosave();
      }
    }
  }, 850);
}

async function previewPool(pool, container) {
  const id = draftId(), version = draftVersion;
  const auto = automaticPR.checked && automaticPR.isConnected;
  const current = () => id === draftId() && version === draftVersion && !dirty() &&
    container.isConnected && view === 'draft' && auto === (automaticPR.checked && automaticPR.isConnected);
  if (!current()) throw Error('请等待草案保存后再执行。');
  const stored = await call('get_draft', { draftId:id });
  if (stored.draftVersion !== version || !current()) throw Error('需求已更新，请重新打开后确认。');
  let result;
  try {
    result = await call('validate_draft', { draft:stored.draft, pool, ...(auto && { autoDraftPR:true }) });
  } catch (error) { throw humanError(error); }
  if (!result.pool || !current() || (auto && !result.autoDraftPR)) throw Error('任务池配置已变化，请重新校验。');
  poolConfirmation(result, stored.draft, async () => {
    if (!current()) throw Error('需求已更新，请重新打开后确认。');
    const run = await call('approve_and_start', { draftId:id, version, approval:result.revision,
      planHash:result.planHash, pool, ...(auto && { autoDraftPR:result.planHash }) });
    automaticPR.checked = false;
    choose(run.id);
  });
}
function activeDraftRun() {
  return recentRuns.find(r => r.draftId === draftId() && !r.testOnly && r.phase !== 'complete') || null;
}
function settledDraftRun() {
  const matched = recentRuns.filter(r => r.draftId === draftId() && r.draftVersion === draftVersion && !r.testOnly && r.phase === 'complete');
  return matched.find(r => !r.closed) || matched[0] || null;
}
function currentDraftRun() {
  return activeDraftRun() || settledDraftRun();
}
function runStateKey(run) {
  return run ? [run.id, run.phase, run.paused, run.reason, run.closed, run.manualAccepted].join(':') : '';
}
function runGuardNotice(run) {
  if (!run) return '';
  if (run.phase === 'complete') {
    return '该版本已完成交付并归档，如需继续迭代请「另存为新草案」或「与 Agent 调整」。';
  }
  return '当前已有进行中的交付（' + runLabel(run) + '），暂不重复开工。';
}
let lastPoolRunKey = '';
function syncPoolRunState() {
  if (dirty()) return;
  const run = currentDraftRun();
  const key = runStateKey(run);
  if (key !== lastPoolRunKey) {
    drawFields();
    if (draftVersion) $('next-step').textContent = runGuardNotice(run) || (project.isOpenHarmonyPilot ? '只测当前提交 · 无设备时仅验证构建。' : '校验计划不会修改代码。');
  }
}
function invalidate() {
  approvedTarget = null;
  approved = null;
  $('draft-start').disabled = true;
  $('draft-info').replaceChildren();
  if (poolMode && dirty()) poolAutosave();
  $('unsaved').hidden = !dirty();
  const guard = runGuardNotice(currentDraftRun());
  $('draft-validate').disabled = $('draft-test').disabled = dirty() || !draftVersion;
  $('ohos-draft').hidden = !project.isOpenHarmonyPilot || !draftVersion || dirty();
  $('draft-save').disabled = !!draftVersion && !dirty();
  $('draft-validate').classList.toggle('primary', !project.isOpenHarmonyPilot && !$('draft-validate').disabled);
  $('draft-test').classList.toggle('primary', !!project.isOpenHarmonyPilot && !$('draft-test').disabled);
  $('draft-save').classList.toggle('primary', $('draft-validate').disabled);
  $('next-step').textContent = !draftVersion || dirty() ? '保存草案后即可测试或校验。' :
    guard || (project.isOpenHarmonyPilot ? '只测当前提交 · 无设备时仅验证构建。' : '校验计划不会修改代码。');
}
function loadDraft(result) {
  clearTimeout(poolTimer);
  poolEpoch++;
  savingPool = false;
  poolMode = !!(result.draftVersion && result.draft.origin?.briefId && project.profile !== 'candidate');
  $('draft-form').classList.toggle('has-pool', poolMode);
  poolTools.hidden = !poolMode;
  $('draft-id').value = result.draftId || '';
  draftVersion = result.draftVersion;
  loadedDraft = JSON.stringify(result.draft, null, 2);
  $('draft-json').value = loadedDraft;
  $('candidate').value = project.profile === 'candidate' ? project.baseSha || '' : '';
  $('draft-summary').replaceChildren(...(draftVersion ? [describeDraft(result)] : []));
  $('draft-prior').replaceChildren();
  $('draft-history').hidden = !(draftVersion > 1);
  $('draft-fork').hidden = !draftVersion;
  $('brief-adjust').hidden = !project.hasPlanning || !draftVersion;
  $('draft-update').hidden = true;
  $('draft-editor').open = false;
  $('fields').open = !draftVersion;
  configureDelivery();
  drawFields();
  invalidate();
  if (poolMode) {
    const epoch = poolEpoch;
    call('validate_draft', { draft:result.draft }).catch(error => {
      if (epoch === poolEpoch && draftVersion === result.draftVersion && !dirty())
        $('draft-info').textContent = '待完善 · ' + humanError(error).message;
    });
  }
  if (view === 'draft') updateLocation();
  highlightLinks();
}
function showDraft() {
  navigate('draft');
}

const planner = node('section', undefined, 'task-planner');
const poolTools = node('details');
poolTools.append(node('summary', '更多操作'),
  button('只测当前提交', () => $('draft-test').click()),
  button('重试保存', () => poolAutosave()));
$('fields').before(planner, poolTools);
const deliveryOptions = node('section', undefined, 'delivery-options');
$('draft-info').before(deliveryOptions);
const automaticPR = node('input');
automaticPR.type = 'checkbox';
automaticPR.id = 'auto-draft-pr';
automaticPR.onchange = invalidate;
function configureDelivery() {
  automaticPR.checked = false;
  deliveryOptions.replaceChildren();
  if (project.qualityChecks?.length && (project.profile !== 'candidate' || project.checks?.includes('review'))) {
    deliveryOptions.append(node('h3', '开工前与交付前检查'),
      node('p', '基线与候选各检查一次 · ' + project.qualityChecks.map(checkLabel).join('、'), 'muted'));
  }
  if (project.allowAutoDraftPR && project.profile === 'delivery') {
    const label = node('label', undefined, 'opt-in');
    label.append(automaticPR, node('strong', project.simulatedPR ? '本次自动模拟创建 Draft PR' : '本次自动创建 GitHub Draft PR'));
    deliveryOptions.append(label, node('p', (project.simulatedPR ? '仅本机演练，不会上传 GitHub。' :
      '通过检查和评审后自动推送至 ' + project.repository + ' → ' + project.target + '。') +
      '改在 PR 中复核，不自动合并。', 'muted'));
  }
}

function nextTaskNumber(draft) {
  let suffix = draft.tasks.length + 1;
  while ([...draft.tasks, ...draft.behaviors, ...draft.cases].some(item =>
    ['task-', 'behavior-', 'case-'].some(prefix => item.id === prefix + suffix))) suffix++;
  return suffix;
}
function newTask(draft) {
  const suffix = nextTaskNumber(draft);
  const id = 'behavior-' + suffix;
  const owner = 'task-' + suffix;
  const check = project.caseChecks?.includes('functional') ? 'functional' : project.caseChecks?.[0] || 'functional';
  const test = { id: 'case-' + suffix, check, expected: '', owner };
  if (project.checkModes?.[check] === 'web' || project.nativeCaseChecks?.includes(check)) {
    test.steps = [{ action: 'text', testId: '', value: '' }];
  }
  draft.behaviors.push({ id, requirement: '', flow: '', api: { decision: 'none' },
    ui: { kind: 'modify_page', route: '/' }, cases: [test.id] });
  draft.tasks.push({ id: owner, title: '', paths: [], dependsOn: [], behaviors: [id] });
  draft.cases.push(test);
  return owner;
}
function blankDraft() {
  const draft = { version: 'delivery/v1', project: project.name, platform: project.platform,
    title: '', baseSha: project.baseSha, behaviors: [], cases: [], tasks: [] };
  newTask(draft);
  return draft;
}
function changeDraft(draft, redraw = false) {
  $('draft-json').value = JSON.stringify(draft, null, 2);
  $('draft-prior').replaceChildren();
  const summary = $('draft-summary');
  const details = summary.querySelector('details');
  if (details) {
    summary.querySelector('h2').textContent = draft.title || '未命名草案';
    details.querySelector('summary').textContent = draftCounts(draft);
    setOverview(details, draft);
  }
  invalidate();
  if (redraw) drawFields();
}
function formInput(label, value, placeholder, update, options) {
  const wrapper = node('label', label);
  const control = node(options ? 'select' : 'input');
  control.placeholder = placeholder;
  if (options) for (const [key, title] of Object.entries(options)) control.add(new Option(title, key));
  control.value = value ?? '';
  control.addEventListener(options ? 'change' : 'input', () => update(control.value));
  wrapper.append(control);
  return wrapper;
}
const actionTitles = { go: '访问页面', click: '点击', fill: '输入', select: '选择', reload: '刷新',
  visible: '验证可见', text: '验证文字', value: '验证控件值' };
const nativeActions = { visible: '验证可见', text: '验证文字', click: '点击', relaunch: '重启应用' };
// Rows share a single context menu. The list order is independent of task dependencies.
let editorPopup;
let activeDrag;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function closeEditorPopup(returnFocus = false) {
  if (!editorPopup) return;
  const { anchor, menu } = editorPopup;
  editorPopup = undefined;
  menu.remove();
  anchor.setAttribute('aria-expanded', 'false');
  if (returnFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
}
document.addEventListener('pointerdown', event => {
  if (editorPopup && !editorPopup.menu.contains(event.target) && !editorPopup.anchor.contains(event.target)) closeEditorPopup();
});
window.addEventListener('resize', () => closeEditorPopup());
window.addEventListener('scroll', () => {
  // A focus-induced scroll may already have completed before the click that
  // opens the menu. Ignore its queued event unless the viewport actually moved.
  if (editorPopup && Math.abs(window.scrollY - editorPopup.scrollY) > 8) closeEditorPopup();
});
document.addEventListener('focusin', event => {
  if (editorPopup && !editorPopup.menu.contains(event.target) && editorPopup.anchor !== event.target) closeEditorPopup();
});
function openEditorPopup(anchor, actions, event) {
  closeEditorPopup();
  const menu = node('div', undefined, 'editor-menu');
  editorPopup = { menu, anchor, scrollY: window.scrollY };
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', anchor.getAttribute('aria-label'));
  for (const [label, callback, disabled] of actions) {
    const item = button(label, () => { closeEditorPopup(true); return callback(); });
    item.setAttribute('role', 'menuitem');
    if (anchor.closest('.task-pool') && label === '立即执行') item.dataset.testid = 'pool.now';
    item.disabled = !!disabled;
    item.tabIndex = -1;
    if (/^(移除|删除)/.test(label)) item.className = 'destructive';
    menu.append(item);
  }
  document.body.append(menu);
  anchor.setAttribute('aria-expanded', 'true');
  const rect = anchor.getBoundingClientRect();
  const x = event?.clientX || rect.right - menu.offsetWidth;
  const y = event?.clientY || rect.bottom + 4;
  menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
  const items = [...menu.querySelectorAll('button:enabled')];
  menu.onkeydown = key => {
    if (key.key === 'Tab' || key.key === 'Escape') {
      if (key.key === 'Escape') key.preventDefault();
      closeEditorPopup(true);
      return;
    }
    const current = items.indexOf(document.activeElement);
    const next = { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: items.length - 1 }[key.key];
    if (next === undefined) return;
    key.preventDefault();
    items[(items.length + next) % items.length].focus();
  };
  items[0]?.focus({ preventScroll: true });
}
function pulseRow(row) {
  if (!reduceMotion.matches) row?.animate([{ backgroundColor: '#dfeaff' }, { backgroundColor: 'transparent' }], { duration: 420 });
}
function rowMenu(row, label, actions) {
  const more = node('button', '•••', 'row-menu');
  more.type = 'button';
  more.title = label;
  more.setAttribute('aria-label', label);
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  const open = event => {
    if (more.disabled) return;
    event?.preventDefault();
    openEditorPopup(more, actions(), event);
  };
  more.onclick = () => editorPopup?.anchor === more ? closeEditorPopup() : open();
  row.addEventListener('contextmenu', event => {
    if (!event.target.closest('input,textarea,select,[contenteditable]')) open(event);
  });
  row.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey) ||
      (event.target === more && event.key === 'ArrowDown')) open(event);
  });
  return more;
}
function endRowDrag() {
  activeDrag?.row.classList.remove('dragging');
  activeDrag?.over?.classList.remove('drop-before', 'drop-after');
  activeDrag = undefined;
}
function sortRow(row, name, items, item, move, actions, locked = false) {
  const index = () => items.indexOf(item);
  const handle = node('button', undefined, 'row-grip');
  handle.type = 'button';
  handle.title = '拖动排序，或按 ' + (appleKeys ? '⌥' : 'Alt') + ' + ↑ / ↓';
  handle.setAttribute('aria-label', '拖动排序 ' + name);
  const more = rowMenu(row, name + ' 更多操作', () => [
    ['上移', () => move(index() - 1), index() === 0],
    ['下移', () => move(index() + 1), index() === items.length - 1],
    ...actions()
  ]);
  handle.disabled = more.disabled = locked;
  if (locked) return { handle, more };
  handle.draggable = true;
  handle.onclick = () => more.click();
  handle.onkeydown = event => {
    if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      move(index() + (event.key === 'ArrowUp' ? -1 : 1));
    }
  };
  handle.ondragstart = event => {
    closeEditorPopup();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', name);
    event.dataTransfer.setDragImage(row, 12, 18);
    activeDrag = { row, items, item, move };
    requestAnimationFrame(() => { if (activeDrag?.row === row) row.classList.add('dragging'); });
  };
  handle.ondragend = endRowDrag;
  row.ondragover = event => {
    if (activeDrag?.items !== items) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    activeDrag.over?.classList.remove('drop-before', 'drop-after');
    activeDrag.over = row;
    if (activeDrag.row !== row) row.classList.add(index() > items.indexOf(activeDrag.item) ? 'drop-after' : 'drop-before');
  };
  row.ondrop = event => {
    if (activeDrag?.items !== items) return;
    event.preventDefault();
    const drag = activeDrag;
    endRowDrag();
    drag.move(index());
  };
  return { handle, more };
}
function reorderRows(container, selector, items, item, to, rerender) {
  const source = items.indexOf(item);
  if (to === source || source < 0 || to < 0 || to >= items.length) return;
  const bounds = [...container.querySelectorAll(selector)].map(row => row.getBoundingClientRect().top);
  const original = items.slice();
  items.splice(source, 1);
  items.splice(to, 0, item);
  rerender();
  const rows = [...container.querySelectorAll(selector)];
  if (!reduceMotion.matches) rows.forEach((row, index) => {
    const distance = bounds[original.indexOf(items[index])] - row.getBoundingClientRect().top;
    if (Number.isFinite(distance) && distance) row.animate([{ transform: 'translateY(' + distance + 'px)' }, { transform: 'translateY(0)' }],
      { duration: 190, easing: 'ease-out' });
  });
  rows[to]?.querySelector('.row-grip')?.focus({ preventScroll: true });
  rows[to]?.scrollIntoView({ block: 'nearest' });
  pulseRow(rows[to]);
}

const idSuggestions = node('datalist');
idSuggestions.id = 'editor-test-ids';
document.body.append(idSuggestions);
function refreshTestIds() {
  const choices = new Map();
  for (const control of project.testIds || []) {
    if (!control?.id || choices.has(control.id)) continue;
    const option = node('option');
    option.value = control.id;
    option.label = [control.label, control.kind].filter(Boolean).join(' · ') || control.id;
    choices.set(control.id, option);
  }
  idSuggestions.replaceChildren(...choices.values());
  for (const label of $('form-fields').querySelectorAll('.id-hint')) {
    label.textContent = choices.size ? choices.size + ' 个控件 ID · 可自填' : '可自填控件 ID';
  }
}
const assertionTypes = new Set(['visible', 'text', 'value', 'response']);
const targetTypes = new Set(['visible', 'text', 'value', 'click', 'fill', 'select']);
const valueTypes = new Set(['text', 'value', 'fill', 'select']);
function stepKind(action) {
  return assertionTypes.has(action) ? '断言' : '操作';
}
function stepFields(draft, test, scope) {
  const native = project.nativeCaseChecks?.includes(test.check);
  const options = native ? nativeActions : actionTitles;
  const locked = !!test.pageSource;
  const editor = node('div', undefined, 'case-steps');
  const hint = node('small', undefined, 'id-hint');
  const total = node('small');
  const info = node('div', undefined, 'section-head');
  info.append(total, hint);
  const list = node('div', undefined, 'step-list');
  const footer = node('div', undefined, 'actions step-actions');
  editor.append(info, list, footer);
  scope.append(editor);
  function apply(index, focus) {
    changeDraft(draft);
    renderSteps();
    const next = list.children[index];
    pulseRow(next);
    (next?.querySelector(focus) || footer.querySelector('button'))?.focus({ preventScroll: true });
    (next || footer).scrollIntoView({ block: 'nearest' });
  }
  function insert(index, step) {
    (test.steps ||= []).splice(index, 0, step);
    apply(index, 'input,select');
  }
  function makeRow(step, i) {
    const row = node('div', undefined, 'step-row');
    const kind = stepKind(step.action);
    row.dataset.kind = kind;
    const move = index => reorderRows(list, '.step-row', test.steps, step, index, () => {
      changeDraft(draft);
      renderSteps();
    });
    const remove = () => {
      test.steps.splice(i, 1);
      apply(Math.min(i, test.steps.length - 1), '.row-menu');
    };
    const { handle, more } = sortRow(row, '步骤 ' + (i + 1), test.steps, step, move, () => [
      ['复制此步骤', () => insert(i + 1, structuredClone(step))],
      ['下方插入操作', () => insert(i + 1, { action: 'click', testId: '' })],
      ['下方插入断言', () => insert(i + 1, { action: 'visible', testId: step.testId || '' })],
      ['移除步骤', remove]
    ], locked);
    const controls = node('div', undefined, 'step-controls');
    row.append(handle, node('span', String(i + 1).padStart(2, '0'), 'step-index'), node('span', kind, 'step-kind'), controls, more);
    if (!Object.hasOwn(options, step.action)) {
      controls.append(node('span', step.action === 'response' ?
        [step.method || 'GET', step.path, '→', step.status, step.field, step.field && JSON.stringify(step.value)].filter(Boolean).join(' ')
        : '高级 JSON · ' + step.action, 'code'));
      return row;
    }
    const select = node('select');
    select.setAttribute('aria-label', '操作 ' + (i + 1));
    select.disabled = locked;
    for (const type of ['操作', '断言']) {
      const group = node('optgroup');
      group.label = type;
      for (const [key, name] of Object.entries(options)) if (stepKind(key) === type) group.append(new Option(name, key));
      select.append(group);
    }
    select.value = step.action;
    select.onchange = () => {
      const action = select.value;
      const next = { action };
      if (targetTypes.has(action)) next.testId = step.testId || '';
      if (valueTypes.has(action)) next.value = typeof step.value === 'string' ? step.value : '';
      if (action === 'go') next.path = '/';
      test.steps[i] = next;
      apply(i, 'select');
    };
    controls.append(select);
    const prop = (key, label, example) => {
      const input = node('input');
      input.setAttribute('aria-label', label);
      input.placeholder = example;
      input.value = step[key] ?? '';
      input.disabled = locked;
      if (key === 'testId') {
        input.setAttribute('list', idSuggestions.id);
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.title = native ? 'ArkUI 控件 ID' : '页面 data-testid';
      }
      input.oninput = () => { step[key] = input.value; changeDraft(draft); };
      controls.append(input);
    };
    if (step.action === 'go') prop('path', '访问路径', '/settings');
    if (targetTypes.has(step.action)) prop('testId', '控件标识', '控件 ID');
    if (valueTypes.has(step.action)) prop('value', '内容', kind === '断言' ? '预期内容' : '输入值');
    return row;
  }
  function renderSteps() {
    const steps = test.steps || [];
    const assertions = steps.filter(step => assertionTypes.has(step.action)).length;
    total.classList.toggle('warn', !assertions);
    total.textContent = (native ? 'ArkUI' : 'Web') + ' · ' + (steps.length - assertions) + ' 个操作 · ' +
      (assertions ? assertions + ' 个断言' : '请添加断言');
    list.replaceChildren(...steps.map(makeRow));
  }
  if (!locked) footer.append(
    button('＋ 操作', () => insert(test.steps?.length || 0, { action: 'click', testId: '' })),
    button('＋ 断言', () => insert(test.steps?.length || 0, { action: 'visible', testId: '' }))
  );
  renderSteps();
}

function editTask(id) {
  $('fields').open = true;
  const row = [...$('form-fields').querySelectorAll('[data-task]')].find(el => el.dataset.task === id);
  row?.querySelector('input')?.focus();
  row?.scrollIntoView({ block: 'center' });
  pulseRow(row);
}
function splitTask(draft, task, transfer) {
  const child = { id: 'task-' + nextTaskNumber(draft), paths: [], dependsOn: [task.id], title: '',
    behaviors: transfer ? [transfer.id] : [...task.behaviors] };
  if (transfer) {
    task.behaviors = task.behaviors.filter(id => id !== transfer.id);
    child.title = transfer.requirement;
    for (const test of draft.cases) if (transfer.cases.includes(test.id)) test.owner = child.id;
  }
  draft.tasks.push(child);
  changeDraft(draft, true);
  editTask(child.id);
  notifyUser('请填写新任务的独立写入范围，必要时缩小原任务范围。');
}
function removableScope(draft, task) {
  const match = /^task-(\d+)$/.exec(task.id);
  if (!match || draft.tasks.length === 1 || draft.tasks.some(other => other.dependsOn?.includes(task.id))) return;
  const owned = draft.cases.filter(test => test.owner === task.id);
  const shared = id => draft.tasks.some(other => other !== task && other.behaviors?.includes(id));
  if (!owned.length && task.behaviors.every(shared)) return {};
  const behavior = draft.behaviors.find(item => item.id === 'behavior-' + match[1]);
  if (!behavior || task.behaviors.length !== 1 || task.behaviors[0] !== behavior.id || shared(behavior.id) ||
    behavior.ui?.bindings?.length || behavior.api?.decision !== 'none' || owned.length !== 1 || owned[0].pageSource ||
    owned[0].id !== 'case-' + match[1] || behavior.cases?.length !== 1 || behavior.cases[0] !== owned[0].id ||
    draft.behaviors.some(item => item !== behavior && item.cases?.includes(owned[0].id))) return;
  return { behavior, test: owned[0] };
}
function plannerTask(draft, task, update) {
  const row = node('section', undefined, 'planned-task');
  row.dataset.task = task.id;
  const enabled = node('label', undefined, 'opt-in');
  const check = node('input');
  check.type = 'checkbox';
  check.checked = task.execution?.mode !== 'skip';
  check.setAttribute('aria-label', '本次执行 ' + task.id);
  const name = node('strong', task.title || '未命名任务');
  enabled.append(check, name);
  const mode = node('select');
  mode.setAttribute('aria-label', task.id + ' 执行方式');
  for (const key of ['auto','manual','scheduled']) mode.add(new Option(executionLabels[key], key));
  mode.value = check.checked ? task.execution?.mode || 'auto' : 'auto';
  const picker = timePicker(task.id, task.execution?.notBefore, value => {
    task.execution = { mode: 'scheduled', notBefore: value };
    changeDraft(draft);
    update();
  });
  const status = node('small');
  const sync = () => {
    row.classList.toggle('skipped', !check.checked);
    status.textContent = [task.id,task.agent, !check.checked && '本次跳过', task.dependsOn?.length && '依赖 ' + task.dependsOn.join('、')].filter(Boolean).join(' · ');
    mode.disabled = !check.checked;
    picker.hidden = !check.checked || mode.value !== 'scheduled';
  };
  check.onchange = mode.onchange = () => {
    const selected = check.checked ? mode.value : 'skip';
    if (selected === 'auto') delete task.execution;
    else task.execution = { mode: selected };
    sync();
    if (selected === 'scheduled') picker.querySelector('input').dispatchEvent(new Event('input'));
    else { changeDraft(draft); update(); }
  };
  sync();
  const title = node('div', undefined, 'task-title');
  title.append(enabled, status);
  const tools = node('div', undefined, 'actions');
  const edit = () => editTask(task.id);
  tools.append(button('编辑任务', edit));
  let splitEditor;
  if (Array.isArray(task.behaviors) && task.behaviors.length) {
    const split = node('div', undefined, 'task-split');
    splitEditor = split;
    split.hidden = true;
    tools.append(button('拆分任务', () => {
      split.hidden = !split.hidden;
      if (!split.hidden) { pulseRow(split); split.querySelector('select').focus(); }
    }));
    const choices = draft.behaviors.filter(b => task.behaviors.length > 1 && task.behaviors.includes(b.id) &&
      b.cases?.length && b.cases.every(id => draft.cases.some(test => test.id === id && test.owner === task.id) &&
        !draft.behaviors.some(other => other !== b && other.cases?.includes(id))));
    const select = node('select');
    select.setAttribute('aria-label', task.id + ' 拆分方式');
    for (const b of choices) select.add(new Option('移出行为和用例 · ' + (b.requirement || b.id), b.id));
    select.add(new Option('共用行为，单独开发', ''));
    split.append(select, button('取消', () => { split.hidden = true; }),
      button('确认拆分', () => splitTask(draft, task, choices.find(b => b.id === select.value)), true),
      node('small', '默认依赖原任务，请分配独立文件范围。'));
    row.append(split);
  }
  const remove = removableScope(draft, task);
  const deleteTask = () => {
    if (!confirm('删除 ' + task.id + (remove.behavior ? ' 和它独有的行为、验收用例' : '') + '？保存草案后生效。')) return;
    draft.tasks = draft.tasks.filter(t => t !== task);
    if (remove.behavior) {
      draft.behaviors = draft.behaviors.filter(b => b !== remove.behavior);
      draft.cases = draft.cases.filter(test => test !== remove.test);
    }
    changeDraft(draft, true);
    planner.querySelector('.row-grip')?.focus();
  };
  if (remove) tools.append(button('删除任务', deleteTask));
  const move = index => reorderRows(planner, '.planned-task', draft.tasks, task, index, () => {
    changeDraft(draft);
    planner.replaceChildren();
    drawPlanner(draft);
    const groups = [...$('form-fields').querySelectorAll('[data-task]')];
    const after = groups.at(-1)?.nextSibling;
    const byId = new Map(groups.map(section => [section.dataset.task, section]));
    for (const item of draft.tasks) if (byId.has(item.id)) $('form-fields').insertBefore(byId.get(item.id), after);
    notifyUser(task.id + ' 已移至第 ' + (index + 1) + ' 项，依赖关系保持不变。');
  });
  const { handle, more } = sortRow(row, task.id, draft.tasks, task, move, () => {
    const test = draft.cases.find(item => item.owner === task.id);
    return [['编辑任务', edit], ['编辑验收用例', () => editCase(test.id), !test],
      [check.checked ? '本次跳过' : '恢复执行', () => check.click()],
      ['拆分任务', () => { splitEditor.hidden = false; splitEditor.querySelector('select').focus(); }, !splitEditor],
      ['删除任务', deleteTask, !remove]];
  });
  const line = node('div', undefined, 'task-line');
  line.append(handle, title, mode, tools, more);
  row.prepend(line, picker);
  return row;
}
function drawPlanner(draft) {
  if (project.profile === 'candidate') return;
  const run = currentDraftRun();
  if (poolMode || run) {
    const container = node('section', undefined, 'task-pool');
    planner.append(container);
    lastPoolRunKey = runStateKey(run);
    try { mountPool(container, draft, previewPool, run); }
    catch (error) { container.append(node('p', error.message, 'warn')); }
    return;
  }
  lastPoolRunKey = '';
  const header = node('div', undefined, 'section-head');
  const heading = node('h2');
  header.append(heading, button('＋ 添加任务', () => {
    const id = newTask(draft);
    changeDraft(draft, true);
    editTask(id);
    pulseRow(planner.querySelector('.planned-task:last-of-type'));
  }));
  const note = node('p', undefined, 'warn');
  note.setAttribute('role', 'status');
  const update = () => {
    const chosen = draft.tasks.filter(task => task.execution?.mode !== 'skip');
    const excluded = draft.tasks.filter(task => task.execution?.mode === 'skip');
    heading.textContent = '本次执行 ' + chosen.length + ' / ' + draft.tasks.length + ' 项任务';
    const missing = chosen.find(task => excluded.some(other => task.dependsOn?.includes(other.id)));
    const shared = chosen.find(task => excluded.some(other => task.behaviors?.some(id => other.behaviors?.includes(id))));
    const past = chosen.some(task => task.execution?.mode === 'scheduled' && Date.parse(task.execution.notBefore) <= Date.now());
    const invalid = chosen.find(task => task.execution?.mode === 'scheduled' && !localTimestamp(task.execution.notBefore));
    note.textContent = !chosen.length ? '至少选择一项任务。' : missing ? missing.id + ' 的前置任务已跳过，请检查依赖。' :
      shared ? shared.id + ' 与跳过的任务共用行为，请一起执行或一起跳过。' :
      invalid ? '请为 ' + invalid.id + ' 选择预约时间。' : past ? '有任务已到预约时间，开工后满足依赖即可执行。' : '';
  };
  const help = node('small', '拖动排序 · 右键或点 ••• 操作 · 依赖优先');
  heading.after(help);
  planner.append(header);
  for (const task of draft.tasks) planner.append(plannerTask(draft, task, update));
  planner.append(note);
  update();
}
function editCase(id) {
  $('fields').open = true;
  const row = [...$('form-fields').querySelectorAll('[data-case]')].find(item => item.dataset.case === id);
  (row?.querySelector('input:enabled') || row?.querySelector('button:enabled'))?.focus({ preventScroll: true });
  row?.scrollIntoView({ block: 'center' });
  pulseRow(row);
}
function addCase(draft, behavior, source) {
  const owner = source?.owner || draft.tasks.find(task => task.behaviors?.includes(behavior.id))?.id;
  if (!owner) throw new Error('请先给此行为关联开发任务。');
  let number = draft.cases.length + 1;
  while (draft.cases.some(test => test.id === 'case-' + number)) number++;
  const id = 'case-' + number;
  const check = source?.check || project.caseChecks?.find(key => key === 'functional') || project.caseChecks?.[0] || 'functional';
  const test = source ? { ...structuredClone(source), id } : { id, check, expected: '', owner };
  delete test.pageSource;
  if (!source && (project.checkModes?.[check] === 'web' || project.nativeCaseChecks?.includes(check))) {
    test.steps = [{ action: 'visible', testId: '' }];
  }
  draft.cases.push(test);
  if (source) {
    for (const linked of draft.behaviors) if (linked.cases?.includes(source.id)) linked.cases.push(id);
  } else (behavior.cases ||= []).push(id);
  changeDraft(draft, true);
  editCase(id);
}
function caseHeading(draft, test, row) {
  row.dataset.case = test.id;
  row.classList.add('case-editor');
  const head = node('div', undefined, 'section-head');
  const links = draft.behaviors.filter(behavior => behavior.cases?.includes(test.id));
  const canDelete = links.length && links.every(behavior => behavior.cases.length > 1);
  const actions = () => [
    ['复制为自定义用例', () => addCase(draft, links[0], test), !links.length],
    ['删除用例', () => {
      if (!confirm('从草案移除 ' + test.id + ' 和它的全部步骤？')) return;
      draft.cases = draft.cases.filter(item => item !== test);
      for (const behavior of links) behavior.cases = behavior.cases.filter(id => id !== test.id);
      changeDraft(draft, true);
      editCase(links[0].cases[0]);
    }, !canDelete]
  ];
  head.append(node('h3', '验收用例 · ' + test.id), node('small', [test.owner, checkLabel(test.check)].join(' / ')),
    rowMenu(head, test.id + ' 用例操作', actions));
  return head;
}
function drawFields() {
  closeEditorPopup();
  const fields = $('form-fields');
  const linked = $('component-list');
  fields.replaceChildren();
  linked.replaceChildren();
  planner.replaceChildren();
  let draft;
  try { draft = draftBody(); } catch { return; }
  if (![draft?.tasks, draft?.behaviors, draft?.cases].every(Array.isArray)) {
    fields.append(node('p', '缺少行为、用例或任务列表，请在高级 JSON 中补齐。'));
    return;
  }
  drawPlanner(draft);
  const field = (item, key, title, hint, list = false) => formInput(title, list ? (item[key] || []).join(', ') : item[key], hint, v => {
    item[key] = list ? v.split(/[,，]/).map(value => value.trim()).filter(Boolean) : v;
    changeDraft(draft);
    if (draft.tasks.includes(item) && ['title', 'dependsOn'].includes(key)) {
      planner.replaceChildren();
      drawPlanner(draft);
    }
  });
  fields.append(field(draft, 'title', '需求名称', '例如，保存告警设置后保留选择'));
  const info = node('div', undefined, 'section-head');
  info.append(node('small', '开发基线 ' + (draft.baseSha || '尚未设置').slice(0, 12)));
  if (project.baseSha && draft.baseSha !== project.baseSha) info.append(button('改用当前提交作为基线', () => {
    draft.baseSha = project.baseSha;
    changeDraft(draft, true);
  }));
  fields.append(info);
  for (const behavior of draft.behaviors) {
    const row = node('section', undefined, 'edit-group');
    row.classList.add('behavior-editor');
    const header = node('div', undefined, 'section-head');
    header.append(node('h3', '用户行为 · ' + behavior.id), button('＋ 验收用例', () => addCase(draft, behavior)));
    row.append(header,
      field(behavior, 'requirement', '要解决什么问题', '谁在什么情况下需要什么结果'),
      field(behavior, 'flow', '操作过程', '选择模式 → 点击保存 → 重新打开页面'));
    if (['modify_page', 'new_page'].includes(behavior.ui?.kind)) row.append(field(behavior.ui, 'route', '界面路径', '/'));
    if (behavior.edgeCases !== undefined) row.append(field(behavior, 'edgeCases', '异常与边界', ''));
    row.append(node('small', behavior.api?.decision === 'none' ? '无接口变更'
      : '已关联接口 ' + (behavior.api?.operations || []).join('、')));
    fields.append(row);
  }
  for (const task of draft.tasks) {
    const row = node('section', undefined, 'edit-group');
    row.dataset.task = task.id;
    row.classList.add('task-editor');
    row.append(node('h3', '开发任务 · ' + task.id), field(task, 'title', '任务内容', '例如，实现表单保存与回显'),
      field(task, 'paths', '允许修改的文件或目录（逗号分隔）', 'src/settings, tests/settings.js', true),
      node('small', '负责 ' + (task.behaviors || []).join('、')));
    if (draft.tasks.length > 1) row.append(field(task, 'dependsOn', '前置任务编号（可选）', 'task-1', true));
    if (project.developmentAgents?.length && project.profile !== 'candidate') {
      const choices = Object.fromEntries([['','默认 · '+project.defaultAgent],...project.developmentAgents.map(name=>[name,name])]);
      row.append(formInput('开发执行器',task.agent,'',name=>{
        if (name) task.agent=name;
        else delete task.agent;
        changeDraft(draft,true);
      },choices));
    }
    if (draftVersion && draft.cases.some(item=>item.owner===task.id && item.check==='functional')) {
      row.append(button('只测此任务的 UI',async()=>{
        if (dirty()) throw new Error('请先保存草案');
        const run = await call('test_draft',{draftId:draftId(),version:draftVersion,baseSha:project.baseSha,taskId:task.id});
        choose(run.id);
      }));
    }
    fields.append(row);
  }
  for (const test of draft.cases) {
    const row = node('section', undefined, 'edit-group');
    const head = caseHeading(draft, test, row);
    row.append(
      field(test, 'expected', '怎样才算通过', '重新打开页面后，仍显示刚刚保存的模式'));
    if (project.checkModes?.[test.check] === 'web' || project.nativeCaseChecks?.includes(test.check)) stepFields(draft, test, row);
    else if (project.checkModes?.[test.check] === 'arkui') row.append(node('small',
      '页面验证需要已签名的 HAP 和目标设备。请确保设备测试程序返回此用例编号的实际结果。'));
    else row.append(node('small', '交给已配置的检查程序执行，请确保报告与此用例编号对应。'));
    if (test.pageSource) {
      for (const control of row.querySelectorAll('input, select, button')) control.disabled = true;
      const detach = button('解除关联后编辑', () => detachCase(test.id, true));
      head.lastChild.before(detach);
    }
    row.prepend(head);
    fields.append(row);
  }
  fields.append(button('＋ 添加行为、任务和用例', () => { newTask(draft); changeDraft(draft, true); }));
  for (const component of draft.components || []) {
    const row = node('div', undefined, 'linked-component');
    const bindings = draft.behaviors.flatMap(b => (b.ui?.bindings || []).filter(v => v.instance === component.id)
      .map(v => b.id + ' · ' + v.event));
    row.append(node('strong', component.name || component.id), node('small', bindings.join('、') + ' · 快照 ' + component.ref.sha256.slice(0, 10)),
      button('解除关联', () => {
        draft.components = draft.components.filter(c => c.id !== component.id);
        for (const b of draft.behaviors) if (b.ui?.bindings) b.ui.bindings = b.ui.bindings.filter(v => v.instance !== component.id);
        changeDraft(draft, true);
      }));
    linked.append(row);
  }
  linked.append(button('＋ 从归档选择组件', () => navigate('requirements')));
  refreshTestIds();
  window.showCaseSource?.(draft);
}
function action(key, callback) {
  $(key).addEventListener('click', async event => {
    event.preventDefault();
    $(key).disabled = true;
    if (key !== 'draft-handoff') report(null);
    try { await callback(); } catch (error) { report(error); }
    finally {
      $(key).disabled = (key === 'draft-start' && !approved) ||
        (key === 'draft-save' && !!draftVersion && !dirty()) ||
        (key === 'draft-validate' && (dirty() || !draftVersion));
    }
  });
}
function humanError(error) {
  const hints = [
    [/excluded|skipped|shared behavior|active task/, '请检查跳过的任务，前置依赖和共用行为需要一起执行。'],
    [/notBefore|scheduled tasks|execution mode/, '请核对任务执行方式和预约时间。'],
    [/browser step|browser assertion/, '请检查验收用例的控件标识与验证内容，每个浏览器用例都要包含验证步骤。'],
    [/Draft changed|Requirements service|revision|version|changed since approval/, '草案或计划已更新。请刷新左侧列表，重新打开并核对最新版本。'],
    [/HEAD changed|baseSha|Invalid candidate commit/, '请刷新页面并核对草案基线和当前提交。'],
    [/write scope|ownership/, '任务需要独立的文件或目录范围，请填写仓库相对路径并检查有无重叠。'],
    [/requirement and flow|expected outcome|title is required/, '请填写用户行为、操作过程、任务内容和预期结果。'],
    [/case report|not scheduled|check.*executor/, '当前项目没有可执行此用例的检查程序，请查看项目配置。'],
    [/IR schema|IR node/, '请回到归档检查组件结构，重新解析并关联有效快照。']
  ];
  const hint = hints.find(([re]) => re.test(error.message))?.[1] || '请检查需求与项目配置，或复制给 Agent 诊断。';
  return new Error(hint + ' · ' + error.message);
}
action('draft-new', async () => {
  if (project.hasPlanning) return briefRoom.open(null,true);
  if (!canReplaceDraft()) return;
  await syncProject();
  loadDraft({ draft: blankDraft() });
  showDraft();
});
action('draft-fork', async () => {
  const draft = draftBody();
  draft.title = (draft.title || '未命名需求') + '（副本）';
  const result = await call('create_draft', { draft });
  loadDraft(result);
  await syncDrafts();
  notifyUser('已另存为独立草案，原草案和运行记录均保留。');
});
action('draft-history', async () => {
  const id = draftId(), version = draftVersion;
  const previous = await call('get_draft', { draftId: id, version: version - 1 });
  if (id === draftId() && draftVersion === version) $('draft-prior').replaceChildren(revisionChanges(previous, draftBody()));
});
action('draft-handoff', async () => {
  const draft = draftBody();
  const context = (dirty() || !draftVersion) ? '这是未保存的需求，请先帮助我整理，保存为独立的新草案。\n' + JSON.stringify(draft)
    : '用 get_draft 读取草案 ' + draftId() + ' 第 ' + draftVersion + ' 版，更新时核对版本，遇到其他人修改时先与我确认。';
  await copyText(['请连接 DevBaton 工作流 ' + endpoint + '。' + workspaceHint +
    (desktopId ? '使用 workflow 的 action 与 input 调用各操作，先用 project_info 核对项目 ' : '用 project_info 核对项目 ') + project.name + '。',
    context, '请帮我确认用户行为、接口与已关联的组件，拆分任务和各自写入范围，补齐可运行的验收用例。保留已有设计和快照。',
    '完成后用 validate_draft 校验，说明检查项、预算和交付目标，提供可打开的草案链接。等我确认后再开工。不要自动验收或发 PR。',
    !$('error').hidden && $('error').textContent].filter(Boolean).join('\n'));
});
$('candidate').addEventListener('input', invalidate);
$('draft-json').addEventListener('input', () => {
  $('draft-summary').replaceChildren(node('p', '完整 JSON 已修改，保存后会更新开工单。', 'muted'));
  $('draft-prior').replaceChildren();
  invalidate();
  drawFields();
});
$('draft-form').addEventListener('submit', event => event.preventDefault());
action('draft-save', async () => {
  const draft = draftBody(), id = draftId(), version = draftVersion, content = $('draft-json').value;
  if (!draft || typeof draft.title !== 'string' || !draft.title.trim()) throw new Error('请先填写需求名称。');
  if (![draft.behaviors, draft.tasks, draft.cases].every(Array.isArray)) throw new Error('请补齐行为、任务和验收用例列表。');
  invalidate();
  const result = id ? await call('update_draft', { draftId: id, version, draft }).catch(e => { throw humanError(e); })
    : await call('create_draft', { draft });
  if (content === $('draft-json').value && id === draftId() && version === draftVersion) {
    loadDraft(result);
    $('draft-info').textContent = '已保存第 ' + draftVersion + ' 版';
  } else notifyUser('编辑期间已有新改动，已将之前的内容保存到列表。');
  await syncDrafts();
});
action('draft-test', () => navigate('tests', draftId()));
action('draft-validate', async () => {
  invalidate();
  const candidate = $('candidate').value.trim();
  const input = candidate ? { candidateSha: candidate } : {};
  const auto = automaticPR.checked && automaticPR.isConnected;
  if (auto) input.autoDraftPR = true;
  const body = $('draft-json').value;
  if (!draftVersion || dirty()) throw new Error('请先保存草案修改。');
  const id = draftId();
  const stored = await call('get_draft', { draftId: id });
  if (stored.draftVersion !== draftVersion || JSON.stringify(stored.draft) !== JSON.stringify(JSON.parse(body))) throw new Error('草案已更新，请从左侧重新打开。');
  let result;
  try { result = await call('validate_draft', { draft: stored.draft, ...input }); }
  catch (error) { $('fields').open = true; throw humanError(error); }
  if (automaticPR.checked !== auto || draftVersion !== stored.draftVersion || body !== $('draft-json').value || id !== draftId() || candidate !== $('candidate').value.trim()) {
    throw new Error('草案或计划变化，请重新校验。');
  }
  approved = { draftId: id, version: stored.draftVersion, approval: result.revision, planHash: result.planHash, ...input };
  if (auto) {
    if (!result.repository || !result.target || !result.planHash) {
      invalidate();
      throw new Error('缺少发布目标，请核对仓库和分支。');
    }
    approved.autoDraftPR = result.planHash;
    approvedTarget = result.repository + ' → ' + result.target;
  }
  const policy = result.policy;
  $('draft-info').replaceChildren(node('h3', '计划可执行 · ' + (project.simulatedPR ? '本地模拟 PR' :
    result.repository ? result.repository + ' → ' + result.target : project.profile === 'candidate' ? '仅验证指定提交' : '仅本地交付')),
    node('p', [candidate || result.order.join(' → '), result.requiredChecks.map(checkLabel).join('、')].join(' · ')),
    node('p', [!candidate && result.defaultAgent && '开发 ' + result.defaultAgent, result.reviewAgent && '评审 ' + result.reviewAgent,
      '并发 ' + policy.concurrency, '每任务返修 ' + policy.maxRepairs + ' 次',
      '预算 ' + policy.maxMinutes + ' 分钟 / ' + policy.maxAttempts + ' 次派发', '接力 ' + (policy.fallbackAgents.join(', ') || '手动')].filter(Boolean).join(' · ')));
  if (result.excluded?.length) $('draft-info').append(node('p', '本次跳过 ' + result.excluded.join('、')));
  if (!candidate) {
    const steps = result.order.map(id => stored.draft.tasks.find(task => task.id === id)).filter(Boolean);
    for (const task of steps) $('draft-info').append(node('p', task.id + ' · ' + (task.title || '') + ' · ' + executionLabel(task.execution)));
  }
  if (result.qualityChecks?.length && (!candidate || result.requiredChecks.includes('review'))) $('draft-info').append(node('p', '基线与候选提交各检查一次 · ' + result.qualityChecks.map(checkLabel).join('、')));
  if (auto) $('draft-info').append(node('strong', '已选择自动' + (project.simulatedPR ? '模拟' : '') + '创建 Draft PR · ' + result.repository + ' → ' + result.target));
  const run = currentDraftRun();
  $('next-step').textContent = runGuardNotice(run) || (auto ? '评审通过后自动创建草稿 PR，请在 PR 中复核。' :
    project.profile === 'candidate' ? '确认后仅验证指定提交，完成后查看证据。'
    : '确认后按计划开发、测试和评审，最后等你验收。');
  $('draft-validate').classList.remove('primary');
  $('draft-start').disabled = !!run;
  $('draft-start').scrollIntoView({ block: 'nearest' });
});
action('draft-start', async () => {
  if (!approved) return;
  if (approved.autoDraftPR) {
    const message = project.simulatedPR ? '仅在本机演练自动创建 Draft PR。不会访问 GitHub。'
      : '确认后，测试和评审通过即自动推送至远端并创建 GitHub Draft PR，不再等待面板验收。';
    if (!confirm([message, approvedTarget, '请在草稿 PR 中人工复核。不会自动合并。确认开工？'].join('\n'))) return;
  }
  let run;
  try { run = await call('approve_and_start', approved); }
  catch (error) { invalidate(); throw humanError(error); }
  automaticPR.checked = false;
  invalidate();
  choose(run.id);
});
window.addEventListener('beforeunload', event => {
  if (loadedDraft !== undefined && dirty()) { event.preventDefault(); event.returnValue = true; }
});
