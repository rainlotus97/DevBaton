'use strict';
// Use the runner's immutable source snapshot. A form edit never silently changes a library case.
let library;
function detachCase(id, edit = false) {
  const edited = draftBody();
  const test = edited.cases.find(item => item.id === id);
  if (!test) throw new Error('用例已变化，请重新打开。');
  delete test.pageSource;
  changeDraft(edited, true);
  if (edit) editCase(id);
}
function showCaseSource(draft) {
  library = undefined;
  $('case-library').hidden = !project.hasCaseLibrary && !draft.cases.some(row => row.pageSource);
  $('read-cases').hidden = !project.hasCaseLibrary;
  $('case-picker').hidden = true;
  $('case-origin').textContent = '';
  $('bound-cases').replaceChildren();
  for (const test of draft.cases.filter(row => row.pageSource)) {
    const source = test.pageSource;
    const detach = button('解除用例关联', () => detachCase(test.id));
    const row = node('div', undefined, 'section-head');
    row.append(button(test.id, () => editCase(test.id)),
      node('small', [source.repository, source.caseId, (source.commit || source.sha256 || '').slice(0, 10)].join(' · ')), detach);
    $('bound-cases').append(row);
  }
  if ($('bound-cases').childElementCount) $('bound-cases').append(node('small', '解除关联后可编辑，原步骤保留。'));
}
function previewCase() {
  const row = library.cases.find(item => item.id === $('library-source').value);
  const labels = { ...actionTitles, ...nativeActions, response: '验证接口' };
  $('case-steps').replaceChildren(...row.steps.map(step => {
    const line = node('li');
    line.dataset.kind = stepKind(step.action);
    line.append(node('span', line.dataset.kind, 'step-kind'), node('span', labels[step.action]));
    const args = [step.testId, step.method, step.path, step.status, step.value].filter(v => v != null);
    if (args.length) line.append(node('code', args.join(' · ')));
    return line;
  }));
  if ([...$('library-target').options].some(option => option.value === row.id)) $('library-target').value = row.id;
}
$('library-source').onchange = previewCase;
action('read-cases', async () => {
  const draft = draftBody();
  const targets = draft.cases.filter(test => project.checkModes?.[test.check] === 'web' || project.nativeCaseChecks?.includes(test.check));
  if (!targets.length) throw new Error(project.platform === 'arkui' ?
    '请先添加一个已启用设备步骤的 ArkUI 验收用例。' : '请先为任务添加一个 Web 验收用例。');
  const body = $('draft-json').value;
  $('case-picker').hidden = true;
  $('case-origin').textContent = '正在读取用例库…';
  try {
    const response = await call('get_page_cases', { baseSha: draft.baseSha });
    if (body !== $('draft-json').value) throw new Error('草案已变更，请重新读取用例。');
    library = response;
    const { repository, path, commit, sha256 } = library.source;
    $('case-origin').textContent = [repository, path, (commit || sha256).slice(0, 12)].join(' · ');
    $('library-source').replaceChildren(...library.cases.map(row => new Option(row.id + ' · ' + row.expected, row.id)));
    $('library-target').replaceChildren(...targets.map(row => new Option(row.owner + ' / ' + row.id + ' · ' + row.expected, row.id)));
    $('case-picker').hidden = false;
    previewCase();
  } catch (error) { $('case-origin').textContent = ''; throw error; }
});
action('bind-case', () => {
  const draft = draftBody();
  if (!library) throw new Error('请重新读取用例库。');
  const source = library.cases.find(item => item.id === $('library-source').value);
  const target = draft.cases.find(item => item.id === $('library-target').value);
  if (!target || !source) throw new Error('请重新选择用例。');
  target.expected = source.expected;
  target.steps = structuredClone(source.steps);
  target.pageSource = { ...library.source, caseId: source.id };
  changeDraft(draft, true);
  notifyUser('已导入页面步骤，保存草案后即可测试。');
});
action('create-task-demo', async () => {
  if (!canReplaceDraft()) return;
  const previous = $('draft-json').value;
  const draft = await call('example_tasks');
  const saved = await call('create_draft', { draft });
  if ($('draft-json').value !== previous) {
    await syncDrafts();
    notifyUser('示例已加入草案列表。当前编辑内容已保留。');
    return;
  }
  loadDraft(saved);
  showDraft();
  if (project.isOpenHarmonyPilot) $('ohos-test').focus({ preventScroll: true });
  await syncDrafts();
});
