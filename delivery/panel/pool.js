'use strict';

// A pool lives on one adopted revision. Changing selection, priority or start
// time never writes to the requirements document or dispatches a job.
function mountPool(container, draft, preview, draftRun) {
  const done = draftRun?.phase === 'complete';
  const closed = !!draftRun?.closed;
  const lockedLabel = !draftRun ? '' : done ? (closed ? '已终止归档' : draftRun.manualAccepted ? '已人工归档' : '已交付归档') : runLabel(draftRun);
  const tasks = draft.tasks.filter(t => t.execution?.mode !== 'skip');
  const byId = new Map(tasks.map(t => [t.id, t]));
  const groups = DevBatonGraph.graph(tasks);
  const chosen = new Set();
  const chains = groups.filter(group => group.ids.length > 1);
  const title = node('h2', '任务池');
  const count = node('small', draftRun ? lockedLabel : '待排');
  count.dataset.testid = 'pool.state';
  const head = node('div', undefined, 'section-head');
  head.append(title, count);
  const list = node('div', undefined, 'pool-list');
  const note = node('p', undefined, 'muted pool-note');
  note.setAttribute('aria-live', 'polite');
  let notBefore;
  const schedule = node('details');
  schedule.append(node('summary','预约'), timePicker('本批任务', undefined, value => { notBefore = value; }));
  const bar = node('div', undefined, 'pool-bar');
  const names = group => group.ids.map(key => byId.get(key).title || key).join(' → ');
  const selectable = group => group.dependsOn.length <= 1;
  const selected = () => groups.filter(g => chosen.has(g.key)).map(g => g.key);
  const launch = async ids => {
    if (!ids.length) throw Error('请先选择可执行的任务组');
    DevBatonGraph.batch(tasks, ids);
    const pool = { selected:ids };
    if (schedule.open) {
      if (!notBefore || Date.parse(notBefore) <= Date.now()) throw Error('请选择未来的预约时间');
      pool.notBefore = notBefore;
    }
    await preview(pool, container);
  };
  const all = button('执行全部', () => launch(groups.filter(selectable).map(g => g.key)), true);
  all.dataset.testid = 'pool.all';
  const run = button('执行所选', () => launch(selected()), true);
  run.dataset.testid = 'pool.selected';
  if (draftRun) {
    const jumpLabel = done ? (closed ? '查看归档记录 →' : '查看验收记录 →')
      : draftRun.phase === 'awaiting_acceptance' ? '去验收 →' : '查看运行进度 →';
    const jump = button(jumpLabel, () => choose(draftRun.id), true);
    jump.dataset.testid = 'pool.viewRun';
    bar.append(jump);
  } else {
    bar.append(schedule, all, run);
  }
  container.append(head, list, note, bar);
  function update() {
    if (draftRun) {
      count.textContent = lockedLabel;
      note.textContent = done
        ? (closed ? '该版本运行已终止归档，无需重复执行。如需继续迭代，请点击右上角「另存为新草案」或「与 Agent 调整」。'
          : '该版本需求已完成交付并归档' + (draftRun.candidateSha ? '（候选 ' + draftRun.candidateSha.slice(0, 8) + '）' : '') + '，无需重复执行。如需继续迭代，请点击右上角「另存为新草案」或「与 Agent 调整」。')
        : '当前草案已有进行中的交付（' + lockedLabel + '），已隐藏执行操作以避免重复派发。';
      return;
    }
    run.hidden = !chosen.size;
    all.classList.toggle('primary', !chosen.size);
    count.textContent = chosen.size ? '已选 ' + chosen.size + ' 组' : '待排';
    note.textContent = '';
    if (!chosen.size) return;
    try {
      const { released } = DevBatonGraph.batch(tasks, selected());
      note.textContent = '本批 ' + released.length + ' / ' + tasks.length + ' 项，含依赖满足后自动执行的任务。';
    } catch (err) { note.textContent = err.message; }
  }
  function render() {
    list.replaceChildren();
    for (const group of groups) {
      const row = node('div', undefined, 'pool-row');
      const key = group.key;
      row.dataset.testid = 'pool.' + key + '.row';
      const info = node('div', undefined, 'pool-info');
      const meta = [group.key];
      if (group.dependsOn.length) meta.push('等待 ' + group.dependsOn.join('、'));
      if (group.ids.length > 1) {
        const prefix = chains.length === 1 ? 'pool.group' : 'pool.' + key;
        const chain = node('details');
        const expand = node('summary');
        expand.dataset.testid = prefix + '.expand';
        expand.append(node('strong', names(group)));
        const order = node('small', group.ids.join(' → '));
        order.dataset.testid = prefix + '.order';
        const lock = node('small', '整组执行');
        lock.dataset.testid = prefix + '.lock';
        chain.append(expand, order, lock);
        info.append(chain);
        meta.push(group.ids.length + ' 项 · 顺序锁定');
      } else info.append(node('strong', names(group)));
      info.append(node('small', meta.join('  ·  ')));
      if (!selectable(group)) {
        row.classList.add('pool-join');
        row.append(node('span','↳'), info, node('small','依赖汇合'));
      } else if (draftRun) {
        row.append(info, node('small', done ? (closed ? '已终止' : '已完成') : lockedLabel));
      } else {
        const check = node('input');
        check.type = 'checkbox';
        check.checked = chosen.has(key);
        check.dataset.testid = 'pool.' + key + '.select';
        check.setAttribute('aria-label', '选择 ' + names(group));
        check.onchange = () => {
          if (check.checked) chosen.add(key);
          else chosen.delete(key);
          update();
        };
        const move = target => {
          const index = groups.indexOf(group);
          if (target < 0 || target >= groups.length || target === index) return;
          const next = groups.slice();
          next.splice(index,1);
          next.splice(target,0,group);
          const rank = new Map(next.map((item,i) => [item.key, i]));
          if (next.some((item,i) => item.dependsOn.some(dep => rank.get(dep) >= i))) {
            note.textContent = '只能调整并行组的优先级，依赖顺序已锁定。';
            return;
          }
          groups.splice(0, groups.length, ...next);
          render();
          pulseRow(list.children[target]);
        };
        const { handle, more } = sortRow(row, key, groups, group, move, () => [
          ['立即执行', () => { schedule.open = false; return launch([key]); }],
          ['预约执行', () => {
            chosen.clear(); chosen.add(key); render();
            schedule.open = true; schedule.querySelector('input').focus();
          }],
          ['优先执行', () => move(0), !groups.indexOf(group)]
        ]);
        more.dataset.testid = 'pool.' + key + '.menu';
        row.append(handle, check, info, more);
      }
      list.append(row);
    }
    update();
  }
  render();
}

function poolConfirmation(result, draft, confirmStart) {
  const modal = node('dialog', undefined, 'pool-confirm');
  modal.setAttribute('aria-label', '确认执行范围');
  const { released, execution } = result.pool;
  const title = execution.mode === 'scheduled' ? '确认预约' : '确认执行';
  const scope = released.map(id => draft.tasks.find(task => task.id === id)?.title || id);
  modal.append(node('h2', title + ' · ' + released.length + ' 项任务'),
    node('p', scope.join('、')));
  if (execution.notBefore) modal.append(node('p', executionLabel(execution)));
  const pending = result.order.length - released.length;
  if (pending) modal.append(node('p', pending + ' 项保持待排。全部任务完成后才进入集成验收。','warn'));
  modal.append(node('small', ['并发 ' + result.policy.concurrency, '最多 ' + result.policy.maxAttempts + ' 次派发',
    result.policy.maxMinutes + ' 分钟', '每项最多返修 ' + result.policy.maxRepairs + ' 次'].join(' · ')),
    node('small', result.requiredChecks.map(checkLabel).join('、')),
    node('p', result.autoDraftPR ? '将自动推送并创建草稿 PR · ' + result.repository + ' → ' + result.target : '完成后等待人工验收，不自动发布。'));
  const controls = node('div', undefined, 'actions');
  const start = button(title, async () => {
    if (execution.notBefore && Date.parse(execution.notBefore) <= Date.now()) {
      modal.close();
      throw Error('预约时间已过，请重新选择');
    }
    modal.close();
    await confirmStart();
  }, true);
  const dispatch = result.dispatch || [];
  for (const row of dispatch) {
    const role = {developer:'开发',qa:'独立 QA',review:'评审'}[row.role];
    const mode = row.type === 'embedded' ? '内置 Pi · 单文件 · '+row.model : row.type === 'cli' ? row.provider + ' CLI · ' + (row.model || '默认模型')
      : row.type === 'desktop' ? '桌面接管' + (row.offline ? ' · 离线' : ' · 在线') : row.name;
    modal.append(node('small', role + ' · ' + mode, row.offline ? 'warn' : ''));
  }
  if (dispatch.some(row => row.offline)) {
    start.disabled = true;
    modal.append(node('p','桌面端接力监听未开启（浏览器无法直接唤醒空闲对话窗口）。请复制下方接力指令发给当前桌面会话接管执行，或在「Agent 与模型」绑定 CLI 后重新校验。'));
    const relayRow = node('div', undefined, 'actions');
    const relayNote = node('small', '', 'muted');
    const copyRelay = button('复制桌面接力指令', async () => {
      const instruction = [
        '请在当前桌面会话中通过 DevBaton 桌面接力通道接管并执行项目「' + (project?.label || draft.project) + '」的草案。',
        JSON.stringify({ project: draft.project, draftId: draftId(), draftVersion, tasks: released }),
        '请先确认桌面接力心跳在线，按该草案校验并执行（develop -> integrate -> test -> review -> awaiting_acceptance），完成后提醒我验收。'
      ].join('\n');
      try {
        await navigator.clipboard.writeText(instruction);
        relayNote.textContent = '已复制，粘贴到桌面会话即可接管。';
      } catch {
        relayNote.textContent = instruction;
      }
    });
    copyRelay.dataset.testid = 'pool.copyRelay';
    const copySchedule = button('复制定时执行指令 (/schedule)', async () => {
      const when = execution.notBefore ? '到点时间 ' + execution.notBefore + ' 后' : '在预定时间或闲时';
      const instruction = [
        '/schedule 定时巡检并执行 DevBaton 项目「' + (project?.label || draft.project) + '」的已分配任务：',
        '请通过 workflow(action: "pending_work") 获取到期或待处理任务（目标草案 ' + draftId() + ' v' + draftVersion + '，范围 ' + released.join(',') + '）。',
        when + '自动按任务顺序推进 develop -> integrate -> test -> review，全部完成后汇总进入 awaiting_acceptance 等待人工验收（不自动合并受保护主干）。'
      ].join('\n');
      try {
        await navigator.clipboard.writeText(instruction);
        relayNote.textContent = '已复制 /schedule 指令，在 Antigravity 对话中发送即可建立定时巡检。';
      } catch {
        relayNote.textContent = instruction;
      }
    });
    copySchedule.dataset.testid = 'pool.copySchedule';
    const link = node('a','配置 CLI');
    link.href = '/?view=plan&models=1&projectId=' + encodeURIComponent(draft.project);
    if (window.parent !== window) {
      link.addEventListener('click', event => {
        event.preventDefault();
        window.parent.postMessage({ type: 'devbaton:openModels' }, location.origin);
      });
    }
    relayRow.append(copyRelay, copySchedule, link);
    modal.append(relayRow, relayNote);
  }
  start.dataset.testid = 'pool.confirm';
  controls.append(button('取消', () => modal.close()), start);
  modal.append(controls);
  modal.onclose = () => modal.remove();
  document.body.append(modal);
  modal.showModal();
}
