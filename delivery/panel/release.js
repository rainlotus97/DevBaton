'use strict';

// Shared with the real acceptance form. Trying a title must never rewrite a commit.
function releaseSubjectPreview(preview, inspect) {
  const form = node('form', undefined, 'stack');
  const label = node('label', '试填提交标题');
  const field = traceId(node('input'), 'release.subject');
  field.placeholder = preview.commit.template || '{type}({scope}): {description}';
  field.maxLength = 256;
  field.required = true;
  label.append(field);
  const result = node('div');
  result.setAttribute('aria-live', 'polite');
  let version = 0;
  field.addEventListener('input', () => { version++; result.replaceChildren(); });
  const check = traceId(button('校验标题', async () => {
    if (!field.reportValidity()) return;
    const subject = field.value;
    const request = ++version;
    result.replaceChildren();
    const row = await inspect(subject);
    if (!form.isConnected || request !== version || field.value !== subject) return;
    if (row.error) throw new Error(row.error);
    if (row.subjectValid === false) {
      result.append(traceId(node('p', '提交格式不符合规则', 'warn'), 'release.issue'));
    } else if (row.subjectValid) {
      result.append(node('p', '标题符合规则'));
    }
    if (row.head && row.base !== row.head) {
      result.append(traceId(node('p', '目标分支已有其他变更，请更新基线后复测。', 'warn'), 'release.unrelatedChanges'));
    }
  }), preview.sandbox ? 'release.preview' : 'release.checkSubject');
  form.addEventListener('submit', event => { event.preventDefault(); check.click(); });
  form.append(label, check, result);
  return form;
}

function showReleaseExercise(detail, run) {
  const { releaseExercise: model } = run;
  const box = node('section', undefined, 'card');
  const status = node('div');
  status.setAttribute('aria-live', 'polite');
  const controls = node('div', undefined, 'actions');
  const tag = (name, text) => traceId(node('span', text), 'release.' + name);
  let version = 0;
  function render(row) {
    const focused = controls.contains(document.activeElement);
    status.replaceChildren();
    controls.replaceChildren();
    const line = (label, name, text) => {
      const p = node('p', label + ' · ');
      p.append(tag(name, text));
      status.append(p);
    };
    const states = { 'return-to-developer': '冲突待修复', waiting: '等待审批', 'already-merged': '已合并',
      merged: '已合并', 'base-changed': '基线已变化', manual: '手动处理', ready: '等待核对', draft: '草稿已创建' };
    if (row.state) line('状态', 'state', states[row.state] || row.state);
    if (row.owner) line('退回开发', 'owner', row.owner);
    if (row.retest) line('复测', 'retest', stateLabel(row.retest));
    if (row.prCount !== undefined) line('草稿 PR', 'prCount', row.prCount);
    if (row.mergeCount !== undefined) line('合并次数', 'mergeCount', row.mergeCount);
    if (row.pushCount !== undefined) line('推送分支', 'pushCount', row.pushCount);
    line('策略', 'mode', row.autoMerge ? '自动合并' : '手动合并');
    const actions = { createDraft: '创建草稿 PR', retry: '重试创建', refresh: row.owner ? '修复并复测' : '核对合并状态' };
    for (const op of row.actions || []) {
      controls.append(traceId(button(actions[op], () => execute(op), true), 'release.' + op));
    }
    if (focused) {
      const next = controls.querySelector('button');
      if (next) next.focus();
      else { status.tabIndex = -1; status.focus(); }
    }
  }
  async function execute(operation, subject) {
    const request = ++version;
    const row = await call('release_exercise', { runId: run.id, operation, subject });
    if (box.isConnected && request === version) render(row);
    return row;
  }
  box.append(node('h2', run.title), node('small', '隔离验证 · 仅使用临时 Git 仓库与本地 GitHub 模拟服务'));
  if (model.commit) box.append(releaseSubjectPreview({ commit: model.commit, sandbox: true },
    subject => execute('preview', subject)));
  box.append(status, controls);
  detail.append(box);
  execute('status').catch(error => { if (box.isConnected) report(error); });
}
