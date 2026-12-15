import {
  t, bi, formatStamp, formatDate, labelProgress, runDisplayStatus, fmtTokens
} from './i18n.js';

const kinds = () => ({
  task: bi('任务', 'Task'),
  ui: bi('UI 改动', 'UI Change'),
  bug: bi('Bug 修复', 'Bug Fix'),
  tech: bi('技术改动', 'Tech')
});

export function createArchiveView({ $, element, call, wf, go, store }) {
  let version = 0;

  function renderRunDetail(box, run, project) {
    box.replaceChildren();
    const head = element('div', '', 'wb-card-head');
    head.append(
      element('h2', run.title || run.id),
      element('span', runDisplayStatus(run), 'wb-pill')
    );
    const meta = element('small', [
      run.draftVersion && ('v' + run.draftVersion),
      run.candidateSha && run.candidateSha.slice(0, 10),
      formatStamp(run.createdAt, run.updatedAt)
    ].filter(Boolean).join(' · '), 'wb-sub');
    box.append(head, meta);

    if (run.pr?.url || run.decision) {
      const note = run.pr?.number
        ? bi('已创建草稿 PR #', 'Draft PR #') + run.pr.number
        : run.decision?.action === 'closed'
          ? bi('已终止归档', 'Closed without release')
          : bi('已验收并保留本地提交', 'Accepted locally');
      box.append(element('p', note, 'wb-sub'));
    }

    if (run.tokenSummary?.total?.hasUsage) {
      const ts = run.tokenSummary.total;
      box.append(element('small', bi('Token 消耗：', 'Tokens: ') + fmtTokens(ts.total) +
        ' (' + fmtTokens(ts.input) + ' in / ' + fmtTokens(ts.output) + ' out)', 'wb-sub'));
    }

    const actions = element('div', '', 'wb-actions');
    const openInPlan = element('button', bi('在任务编排中查看完整证据 →', 'Open Full Evidence in Planning →'), 'primary');
    openInPlan.onclick = () => {
      store.state.planSelection = { kind: 'run', id: run.id };
      go('plan', project.id);
    };
    actions.append(openInPlan);
    box.append(actions);
  }

  function renderTicketDetail(box, project, item, onReload) {
    box.replaceChildren();
    const kMap = kinds();
    const head = element('div', '', 'wb-card-head');
    head.append(element('h2', item.title || item.taskId), element('span', labelProgress(item.status), 'wb-pill'));
    const meta = element('small', [item.taskId, 'v' + item.version, kMap[item.kind] || item.kind, formatStamp(item.createdAt, item.updatedAt)].filter(Boolean).join(' · '), 'wb-sub');
    box.append(head, meta);

    const descParts = [
      item.briefId && bi('需求 v', 'Brief v') + item.briefVersion + ' · ' + item.briefId,
      item.dependsOn?.length && bi('前置任务：', 'Depends on: ') + item.dependsOn.join('、'),
      item.note && item.note !== item.title && item.note,
      item.expected && bi('预期结果\n', 'Expected\n') + item.expected,
      item.designs?.length && bi('关联设计稿：', 'Designs: ') + item.designs.map(d => d.name || d.id).join('、'),
      item.draftId && bi('关联草案：', 'Draft: ') + item.draftId
    ].filter(Boolean);
    if (descParts.length) {
      const pre = element('pre', descParts.join('\n\n'), 'wb-pre');
      box.append(pre);
    }

    const form = element('div', '', 'wb-form');
    const msgInput = document.createElement('textarea');
    msgInput.rows = 2;
    msgInput.placeholder = bi('补充进展、反馈或验收结果', 'Add progress, feedback, or acceptance notes');
    const statusSelect = document.createElement('select');
    for (const s of ['open', 'doing', 'verify', 'done']) {
      statusSelect.append(new Option(labelProgress(s), s, false, item.status === s));
    }
    const statusLine = element('small', '', 'wb-sub');
    const saveBtn = element('button', bi('保存更新', 'Save Update'), 'primary');
    saveBtn.onclick = async () => {
      const nextStatus = statusSelect.value;
      const msg = msgInput.value.trim();
      if (!msg && (nextStatus === 'done' || nextStatus === item.status)) {
        statusLine.textContent = nextStatus === 'done' ? bi('完成任务需填写验收结果。', 'Acceptance note required when marking Done.') : bi('请填写反馈或更改状态。', 'Enter a note or change status.');
        return msgInput.focus();
      }
      saveBtn.disabled = true;
      statusLine.textContent = bi('保存中…', 'Saving…');
      try {
        const updated = await call('task', {
          projectId: project.id, action: 'update', taskId: item.taskId, version: item.version, status: nextStatus, message: msg
        });
        await onReload(updated);
      } catch (e) {
        statusLine.textContent = e.message;
        saveBtn.disabled = false;
      }
    };

    const copyBtn = element('button', bi('复制交接指令', 'Copy Handoff Prompt'), 'subtle');
    copyBtn.onclick = async () => {
      const text = '请用 DevBaton task 获取 ' + JSON.stringify({ projectId: project.id, action: 'get', taskId: item.taskId }) +
        ' 的最新记录（当前 v' + item.version + '），核对进度与验收反馈后继续处理。未经确认暂不开工或发布。';
      try {
        await navigator.clipboard.writeText(text);
        statusLine.textContent = bi('已复制到剪贴板。', 'Copied to clipboard.');
      } catch {
        statusLine.textContent = text;
      }
    };

    const row = element('div', '', 'wb-actions');
    row.append(statusSelect, saveBtn, copyBtn);
    form.append(msgInput, row, statusLine);
    box.append(form);

    if (item.history?.length) {
      const hist = element('details', '', 'wb-details');
      hist.open = true;
      hist.append(element('summary', bi('变更记录 · ', 'History · ') + item.history.length));
      const list = element('ol', '');
      list.id = 'taskHistory';
      for (const entry of [...item.history].reverse()) {
        const li = element('li', '');
        li.append(element('small', ['v' + entry.version, labelProgress(entry.status), formatDate(entry.at)].filter(Boolean).join(' · ')));
        const txt = [entry.message || (entry.action === 'create' ? bi('创建任务', 'Created') : ''), entry.draftId && bi('关联草案 · ', 'Draft · ') + entry.draftId].filter(Boolean).join('\n');
        if (txt) li.append(element('div', txt));
        list.append(li);
      }
      hist.append(list);
      box.append(hist);
    }
  }

  async function render(project) {
    const requestId = ++version;
    const container = $('archiveContent');
    if (!project || !project.online) {
      container.replaceChildren(element('div', t('home.offline'), 'wb-empty'));
      return;
    }
    container.replaceChildren(element('p', t('common.loading'), 'wb-sub'));
    const filter = store.state.archiveFilter;
    const inbox = project.profile === 'inbox';
    try {
      const [ticketRes, runRes] = await Promise.all([
        call('task', { projectId: project.id, action: 'list', limit: 100 }).catch(() => ({ items: [] })),
        inbox ? Promise.resolve({ runs: [] }) : wf.invoke(project.id, 'list_runs').catch(() => ({ runs: [] }))
      ]);
      if (requestId !== version) return;

      const allTickets = ticketRes.items || [];
      const settledRuns = (runRes.runs || []).filter(r => !r.testOnly && r.profile !== 'candidate' && r.phase === 'complete');

      const layout = element('div', '', 'wb-split');
      const leftCard = element('section', '', 'wb-card');
      const rightCard = element('section', '', 'wb-card');

      const tabBar = element('div', '', 'wb-tabs');
      const kindTabs = inbox
        ? [['tickets', t('archive.tickets')]]
        : [['all', t('archive.all')], ['tickets', t('archive.tickets')], ['runs', t('archive.runs')]];
      if (!kindTabs.some(([k]) => k === filter.kind)) filter.kind = kindTabs[0][0];
      for (const [key, label] of kindTabs) {
        const b = element('button', label);
        b.setAttribute('aria-pressed', String(filter.kind === key));
        b.onclick = () => { filter.kind = key; drawList(); };
        tabBar.append(b);
      }

      const searchInput = document.createElement('input');
      searchInput.type = 'search';
      searchInput.placeholder = t('archive.searchPlaceholder');
      searchInput.value = filter.query || '';

      const statusSelect = document.createElement('select');
      statusSelect.append(new Option(bi('全部状态', 'All Statuses'), ''));
      for (const s of ['open', 'doing', 'verify', 'done']) {
        statusSelect.append(new Option(labelProgress(s), s, false, filter.status === s));
      }

      const listBox = element('div', '', 'wb-list');
      leftCard.append(tabBar, searchInput, statusSelect, listBox);

      async function openSelection(entry) {
        filter.selected = { type: entry.type, id: entry.id };
        for (const btn of listBox.querySelectorAll('.wb-list-item')) {
          btn.setAttribute('aria-current', String(btn.dataset.key === entry.type + ':' + entry.id));
        }
        rightCard.replaceChildren(element('p', t('common.loading'), 'wb-sub'));
        try {
          if (entry.type === 'ticket') {
            const detail = await call('task', { projectId: project.id, action: 'get', taskId: entry.id });
            if (requestId !== version) return;
            renderTicketDetail(rightCard, project, detail, () => render(project));
          } else {
            const run = await wf.invoke(project.id, 'run_status', { runId: entry.id });
            if (requestId !== version) return;
            renderRunDetail(rightCard, run, project);
          }
        } catch (e) {
          if (requestId === version) rightCard.replaceChildren(element('p', e.message, 'wb-sub'));
        }
      }

      function drawList() {
        const tabs = [...tabBar.querySelectorAll('button')];
        tabs.forEach((btn, i) => btn.setAttribute('aria-pressed', String(kindTabs[i][0] === filter.kind)));
        statusSelect.hidden = filter.kind === 'runs';

        const q = (filter.query || '').trim().toLowerCase();
        const entries = [];
        if (filter.kind !== 'runs') {
          for (const item of allTickets) {
            if (filter.status && item.status !== filter.status) continue;
            if (q && !(item.title + ' ' + item.taskId).toLowerCase().includes(q)) continue;
            entries.push({
              type: 'ticket',
              id: item.taskId,
              title: item.title || item.taskId,
              meta: [item.taskId, labelProgress(item.status), formatStamp(item.createdAt, item.updatedAt)].filter(Boolean).join(' · ')
            });
          }
        }
        if (filter.kind !== 'tickets') {
          for (const run of settledRuns) {
            if (filter.status && filter.status !== 'done') continue;
            if (q && !(run.title + ' ' + run.id).toLowerCase().includes(q)) continue;
            entries.push({
              type: 'run',
              id: run.id,
              title: run.title || run.id,
              meta: [runDisplayStatus(run), run.draftVersion && ('v' + run.draftVersion), formatStamp(run.createdAt, run.updatedAt)].filter(Boolean).join(' · ')
            });
          }
        }

        listBox.replaceChildren();
        if (!entries.length) {
          listBox.append(element('p', t('archive.empty'), 'wb-sub'));
          rightCard.replaceChildren(element('p', t('archive.selectPrompt'), 'wb-sub'));
          return;
        }
        for (const entry of entries) {
          const btn = element('button', '', 'wb-list-item');
          btn.dataset.key = entry.type + ':' + entry.id;
          if (filter.selected?.type === entry.type && filter.selected?.id === entry.id) {
            btn.setAttribute('aria-current', 'true');
          }
          btn.append(element('b', entry.title), element('small', entry.meta));
          btn.onclick = () => openSelection(entry);
          listBox.append(btn);
        }
        const match = entries.find(e => e.type === filter.selected?.type && e.id === filter.selected?.id) || entries[0];
        if (match) openSelection(match);
      }

      searchInput.oninput = () => { filter.query = searchInput.value; drawList(); };
      statusSelect.onchange = () => { filter.status = statusSelect.value; drawList(); };
      drawList();
      layout.append(leftCard, rightCard);
      container.replaceChildren(layout);
    } catch (e) {
      if (requestId === version) container.replaceChildren(element('div', e.message, 'wb-empty'));
    }
  }

  return { render };
}
