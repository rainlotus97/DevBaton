import {
  t, bi, formatStamp, labelProgress, labelPhase, labelCheck,
  runDisplayStatus, classifyDeliveryStatus, labelDeliveryStatus
} from './i18n.js';

export function createHomeView({ $, element, call, wf, go, store, tasks, refresh, openModels, openBindings }) {
  let version = 0;
  let activeTab = 'drafts';

  function scopeText(project, info) {
    if (!project.online) return t('project.offline');
    if (project.example || info?.simulatedPR) return t('project.demo');
    if (project.profile === 'inbox') return t('project.inbox');
    if (project.profile === 'candidate') return t('project.candidate');
    const mode = project.profile === 'delivery' ? t('project.delivery') : t('project.local');
    const sha = (info?.baseSha || '').slice(0, 8);
    const branch = info?.git?.branch;
    return [mode, branch, sha].filter(Boolean).join(' · ');
  }

  function renderRail(run) {
    const rail = element('ol', '', 'flowRail');
    const only = run.testOnly || run.profile === 'candidate';
    const keys = [];
    if (run.qualityChecks?.length && (!only || run.requiredChecks?.includes('review'))) keys.push('preflight');
    if (!only) keys.push('develop', 'integrate');
    keys.push('test');
    if (run.requiredChecks?.includes('review')) keys.push('review');
    if (!only && !run.autoDraftPR) keys.push('awaiting_acceptance');
    if (run.pr || run.phase === 'publish' || run.autoDraftPR) keys.push('publish');
    keys.push('complete');
    const cur = Math.max(0, keys.indexOf(run.phase));
    const blocked = !!(run.paused || run.hold || run.reason);
    keys.forEach((k, i) => {
      const li = element('li', '', i < cur ? 'passed' : i === cur ? (blocked ? 'blocked' : 'current') : '');
      if (i === cur) li.setAttribute('aria-current', 'step');
      li.append(element('b', i < cur ? '✓' : String(i + 1)), element('span', labelPhase(k)));
      rail.append(li);
    });
    return rail;
  }

  function renderEmpty(container, project, info) {
    const inbox = project.profile === 'inbox';
    const box = element('div', '', 'wb-empty');
    box.dataset.testid = 'home.empty';
    box.append(
      element('h2', t('home.emptyTitle')),
      element('p', inbox ? t('home.emptyInbox') : t('home.emptyRepo'))
    );
    const actions = element('div', '', 'wb-actions');
    const briefBtn = element('button', t('home.newBrief'), 'primary');
    briefBtn.onclick = () => go('brief', project.id);
    const taskBtn = element('button', t('home.newTask'));
    taskBtn.onclick = () => go('task', project.id);
    const assetBtn = element('button', t('home.importSvg'), 'subtle');
    assetBtn.onclick = () => go('assets', project.id);
    actions.append(briefBtn, taskBtn, assetBtn);
    if (inbox && openBindings) {
      const bindBtn = element('button', t('home.connectRepo'), 'subtle');
      bindBtn.onclick = () => openBindings();
      actions.append(bindBtn);
    }
    box.append(actions);
    if (!inbox && info?.baseSha) {
      box.append(element('small', [(info.git?.branch || 'HEAD'), info.baseSha.slice(0, 10),
        (info.requiredChecks || []).map(c => labelCheck(c, info)).join(' · ')].filter(Boolean).join(' · ')));
    }
    container.replaceChildren(box);
  }

  function renderFocusRun(run, project) {
    const card = element('section', '', 'wb-card');
    card.dataset.testid = 'home.focusRun';
    const head = element('div', '', 'wb-card-head');
    const left = element('div', '');
    left.append(element('small', t('home.focusRun')), element('h2', run.title || run.id));
    const pill = element('span', runDisplayStatus(run), 'wb-pill' + (run.paused || run.reason ? ' danger' : ''));
    head.append(left, pill);
    card.append(head, renderRail(run));
    const footer = element('div', '', 'wb-actions');
    const label = run.phase === 'awaiting_acceptance' || run.phase === 'manual'
      ? t('home.goAccept') : (run.paused || run.reason) ? t('home.handleBlock') : t('home.viewRun');
    const btn = element('button', label, 'primary');
    btn.onclick = () => {
      store.state.planSelection = { kind: 'run', id: run.id };
      go('plan', project.id);
    };
    footer.append(btn);
    if (run.candidateSha) footer.append(element('small', bi('候选 ', 'Candidate ') + run.candidateSha.slice(0, 10)));
    card.append(footer);
    return card;
  }

  function renderBoardCard(project, { drafts, runs, briefs, tickets }) {
    const inbox = project.profile === 'inbox';
    const card = element('section', '', 'wb-card');
    const deliveryRuns = runs.filter(r => !r.testOnly && r.profile !== 'candidate');
    const activeItems = [];
    for (const d of drafts) {
      const related = deliveryRuns.filter(r => r.draftId === d.id);
      const activeRun = related.find(r => r.phase !== 'complete');
      const doneRun = related.find(r => r.draftVersion === d.version && r.phase === 'complete');
      const run = activeRun || doneRun || null;
      const status = classifyDeliveryStatus(d, run);
      if (status === 'DONE' || status === 'ARCHIVED') continue;
      activeItems.push({
        kind: activeRun ? 'run' : 'draft',
        id: activeRun ? activeRun.id : d.id,
        title: d.title || d.id,
        meta: [labelDeliveryStatus(status), 'v' + d.version, formatStamp(d.createdAt, run?.updatedAt || d.updatedAt)].filter(Boolean).join(' · ')
      });
    }
    for (const b of briefs) {
      if (drafts.some(d => d.briefId === b.id)) continue;
      activeItems.push({
        kind: 'brief',
        id: b.id,
        title: b.planTitle || b.title || b.id,
        meta: [b.proposed ? bi('待确认提案', 'Proposed') : bi('讨论中', 'Discussing'), formatStamp(b.createdAt, b.updatedAt)].filter(Boolean).join(' · ')
      });
    }
    const openTickets = tickets.filter(item => !item.draftId && item.status !== 'done');
    const doneCount = tickets.filter(item => item.status === 'done').length;

    const tabs = [];
    if (!inbox || activeItems.length > 0) tabs.push(['drafts', t('home.tabDrafts') + (activeItems.length ? ' · ' + activeItems.length : '')]);
    tabs.push(['tickets', t('home.tabTickets') + (openTickets.length ? ' · ' + openTickets.length : '')]);
    if (!tabs.some(([k]) => k === activeTab)) activeTab = tabs[0][0];

    const tabBar = element('div', '', 'wb-tabs');
    for (const [key, label] of tabs) {
      const btn = element('button', label);
      btn.setAttribute('aria-pressed', String(activeTab === key));
      btn.onclick = () => { activeTab = key; paintBoard(); };
      tabBar.append(btn);
    }
    const allBtn = element('button', t('home.allRecords'), 'subtle');
    allBtn.style.marginLeft = 'auto';
    allBtn.onclick = () => go('archive', project.id);
    tabBar.append(allBtn);
    card.append(tabBar);

    const body = element('div', '', 'wb-list');
    function paintBoard() {
      for (const btn of tabBar.querySelectorAll('button[aria-pressed]')) {
        const idx = [...tabBar.querySelectorAll('button[aria-pressed]')].indexOf(btn);
        btn.setAttribute('aria-pressed', String(tabs[idx]?.[0] === activeTab));
      }
      body.replaceChildren();
      if (activeTab === 'drafts') {
        if (!activeItems.length) {
          const msg = element('p', bi('暂无待办草案，可在「任务编排」发起需求讨论或新建草案。', 'No active drafts. Start a brief or create a draft in Planning.'), 'wb-sub');
          const openPlan = element('button', bi('前往任务编排 →', 'Open Planning →'), 'subtle');
          openPlan.onclick = () => go('plan', project.id);
          body.append(msg, openPlan);
          return;
        }
        for (const item of activeItems) {
          const btn = element('button', '', 'wb-list-item');
          btn.append(element('b', item.title), element('small', item.meta));
          btn.onclick = () => {
            store.state.planSelection = { kind: item.kind, id: item.id };
            go('plan', project.id);
          };
          body.append(btn);
        }
      } else {
        if (!openTickets.length) {
          body.append(element('p', doneCount
            ? bi('当前没有待处理单任务（已完成 ' + doneCount + ' 项可在归档记录查看）。', 'No open tickets (' + doneCount + ' completed in Archive).')
            : bi('暂无单任务记录。点右上角「＋ 新建 → 新建任务」创建。', 'No tickets yet. Use + New → New Task.'), 'wb-sub'));
          return;
        }
        for (const item of openTickets) {
          const btn = element('button', '', 'wb-list-item');
          btn.append(
            element('b', item.title || item.taskId),
            element('small', [item.taskId, labelProgress(item.status), formatStamp(item.createdAt, item.updatedAt)].filter(Boolean).join(' · '))
          );
          btn.onclick = () => tasks(project.id, item.taskId);
          body.append(btn);
        }
      }
    }
    paintBoard();
    card.append(body);
    return card;
  }

  function renderEnvCard(project, info) {
    const card = element('section', '', 'wb-card');
    const head = element('div', '', 'wb-card-head');
    head.append(element('h3', t('home.envTitle')));
    if (project.profile !== 'inbox' && openModels && !$('modelsOpen').hidden) {
      const cfg = element('button', t('home.configModels'), 'subtle');
      cfg.onclick = () => openModels();
      head.append(cfg);
    }
    card.append(head);
    const kv = element('div', '', 'wb-kv');
    const addRow = (k, v) => {
      const row = element('div', '', 'wb-kv-row');
      row.append(element('small', k), element('span', v));
      kv.append(row);
    };
    if (project.profile === 'inbox') {
      addRow(bi('项目模式', 'Mode'), t('project.inbox'));
      addRow(bi('仓库接入', 'Repository'), bi('未绑定本地 Git 仓库', 'Not connected'));
      card.append(kv);
      if (openBindings) {
        const btn = element('button', t('home.connectRepo'), 'subtle');
        btn.onclick = () => openBindings();
        card.append(btn);
      }
      return card;
    }
    if (info?.git?.branch || info?.baseSha) {
      addRow(bi('基线提交', 'Baseline'), [info.git?.branch, info.baseSha?.slice(0, 10)].filter(Boolean).join(' · '));
    }
    if (info?.requiredChecks?.length) {
      addRow(bi('必跑检查', 'Checks'), info.requiredChecks.map(c => labelCheck(c, info)).join(' · '));
    }
    if (project.profile !== 'candidate') {
      const conc = info?.policy?.concurrency ?? info?.concurrency;
      addRow(bi('默认执行', 'Execution'), [
        bi('当前会话 / CLI', 'Session / CLI'),
        info?.defaultAgent ? info.defaultAgent : null,
        conc ? bi('并发 ', 'Concurrency ') + conc : null
      ].filter(Boolean).join(' · '));
    }
    card.append(kv);
    return card;
  }

  async function render(project) {
    const requestId = ++version;
    const container = $('homeContent');
    const notice = $('homeNotice');
    const badge = $('homeScopeBadge');
    const connectBtn = $('homeConnectRepo');
    notice.textContent = '';
    $('liveRun').hidden = true;
    $('liveRun').replaceChildren();
    $('taskHeadingRow').hidden = true;
    $('homeLanes').hidden = true;
    $('homeLanes').replaceChildren();

    badge.textContent = scopeText(project, null);
    badge.hidden = false;
    connectBtn.hidden = project.profile !== 'inbox';
    connectBtn.onclick = () => openBindings?.();
    $('newAction').hidden = !project.online;

    if (!project.online) {
      const box = element('div', '', 'wb-empty');
      box.append(element('h2', project.label || project.id), element('p', t('home.offline')));
      const retry = element('button', t('home.refresh'), 'primary');
      retry.onclick = refresh;
      box.append(retry);
      container.replaceChildren(box);
      return;
    }

    container.replaceChildren(element('p', t('common.loading'), 'wb-sub'));
    const inbox = project.profile === 'inbox';
    try {
      const [ticketRes, snap] = await Promise.all([
        call('task', { projectId: project.id, action: 'list', limit: 100 }).catch(() => ({ items: [], total: 0 })),
        inbox
          ? call('design_catalog', { projectId: project.id, limit: 1 })
              .then(r => ({ info: null, briefs: r.briefs || [], drafts: [], runs: [] }))
              .catch(() => ({ info: null, briefs: [], drafts: [], runs: [] }))
          : wf.snapshot(project.id).catch(() => ({ info: null, briefs: [], drafts: [], runs: [] }))
      ]);
      if (requestId !== version) return;

      const { info, briefs, drafts, runs } = snap;
      badge.textContent = scopeText(project, info);
      const tickets = ticketRes.items || [];
      const deliveryRuns = runs.filter(r => !r.testOnly && r.profile !== 'candidate');
      const openTickets = tickets.filter(item => !item.draftId && item.status !== 'done');
      const doneTickets = tickets.filter(item => item.status === 'done');

      if (!drafts.length && !deliveryRuns.length && !openTickets.length && !briefs.length && !doneTickets.length) {
        renderEmpty(container, project, info);
        return;
      }

      const activeRuns = deliveryRuns.filter(r => r.phase !== 'complete');
      const focus = activeRuns.find(r => r.phase === 'awaiting_acceptance' || r.phase === 'manual')
        || activeRuns.find(r => r.paused || r.reason)
        || activeRuns[0];

      const grid = element('div', '', 'wb-home-grid');
      const mainCol = element('div', '', 'wb-col');
      const sideCol = element('div', '', 'wb-col');

      if (focus) mainCol.append(renderFocusRun(focus, project));
      mainCol.append(renderBoardCard(project, { drafts, runs, briefs, tickets }));
      sideCol.append(renderEnvCard(project, info));

      const settledCount = deliveryRuns.filter(r => r.phase === 'complete').length + doneTickets.length;
      if (settledCount > 0) {
        const archiveCard = element('section', '', 'wb-card');
        const head = element('div', '', 'wb-card-head');
        head.append(element('h3', t('nav.archive')), element('span', String(settledCount), 'wb-pill'));
        const openArch = element('button', bi('查看归档与历史 →', 'Browse Archive →'), 'subtle');
        openArch.onclick = () => go('archive', project.id);
        archiveCard.append(head, openArch);
        sideCol.append(archiveCard);
      }

      grid.append(mainCol, sideCol);
      container.replaceChildren(grid);
    } catch (e) {
      if (requestId === version) {
        container.replaceChildren();
        notice.textContent = e.message || bi('未读取到项目状态，请刷新重试。', 'Failed to load workspace.');
      }
    }
  }

  return { render };
}
