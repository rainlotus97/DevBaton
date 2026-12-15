import { requestJson } from './api.js';
import {
  t, bi, formatStamp, formatDate, fmtTokens, labelPhase, labelUnitState,
  labelCheck, labelDeliveryStatus, classifyDeliveryStatus, runDisplayStatus
} from './i18n.js';

function blankDraftSkeleton(info) {
  const check = info?.caseChecks?.includes('functional') ? 'functional' : (info?.caseChecks?.[0] || 'build');
  const draft = {
    version: 'delivery/v1',
    project: info?.project || '',
    platform: info?.platform || 'web',
    title: '',
    baseSha: info?.baseSha || '',
    behaviors: [{
      id: 'behavior-1',
      requirement: '',
      flow: '',
      api: { decision: 'none' },
      ui: { kind: 'none' },
      cases: ['case-1']
    }],
    tasks: [{
      id: 'task-1',
      kind: 'feature',
      title: '',
      paths: [],
      dependsOn: [],
      behaviors: ['behavior-1']
    }],
    cases: [{
      id: 'case-1',
      owner: 'task-1',
      check,
      expected: ''
    }]
  };
  return draft;
}

function encodeFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, base64: reader.result.split(',')[1] });
    reader.onerror = () => reject(Error(bi('无法读取 ', 'Failed to read ') + file.name));
    reader.readAsDataURL(file);
  });
}

export function createPlanView({ $, element, call, wf, go, store, tasks }) {
  let version = 0;
  let pollTimer = null;
  let draftEditorState = null; // { draftId, version, rawJson, dirty, validated, creating }

  function stopPoll() {
    clearTimeout(pollTimer);
    pollTimer = null;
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

  function renderEmptyWorkspace(workspace, project, inbox, onStartBrief, onNewDraft) {
    const box = element('div', '', 'wb-empty');
    box.dataset.testid = 'plan.empty';
    box.append(element('h2', t('plan.emptyTitle')), element('p', t('plan.emptyHint')));
    const actions = element('div', '', 'wb-actions');
    const discussBtn = element('button', t('plan.startDiscuss'), 'primary');
    discussBtn.onclick = onStartBrief;
    actions.append(discussBtn);
    if (!inbox) {
      const manualBtn = element('button', t('plan.createManual'));
      manualBtn.onclick = onNewDraft;
      actions.append(manualBtn);
    } else {
      const taskBtn = element('button', t('home.newTask'));
      taskBtn.onclick = () => go('task', project.id);
      actions.append(taskBtn);
    }
    box.append(actions);
    workspace.replaceChildren(box);
  }

  async function renderBriefDetail(workspace, project, briefId, info, reloadAll) {
    const token = version;
    const inbox = project.profile === 'inbox';
    const card = element('section', '', 'wb-card');

    if (!briefId) {
      const head = element('div', '', 'wb-card-head');
      head.append(element('h2', bi('发起新需求讨论', 'New Requirements Brief')));
      card.append(head);

      const form = element('div', '', 'wb-form');
      const note = document.createElement('textarea');
      note.rows = 5;
      note.placeholder = bi('描述需要解决的问题、业务流程、边界条件与预期结果…', 'Describe the goal, flows, edge cases, and expected behavior…');

      const uploaded = [];
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.multiple = true;
      fileInput.hidden = true;
      fileInput.accept = '.pdf,.docx,.md,.txt,.csv,.yaml,.yml,.json';
      const fileList = element('div', '', 'wb-actions');
      fileInput.onchange = () => {
        for (const f of fileInput.files) uploaded.push(f);
        fileInput.value = '';
        fileList.replaceChildren(...uploaded.map((f, idx) => {
          const chip = element('span', f.name + ' ×', 'wb-pill');
          chip.style.cursor = 'pointer';
          chip.onclick = () => { uploaded.splice(idx, 1); fileInput.onchange(); };
          return chip;
        }));
      };

      const status = element('small', '', 'wb-sub');
      const attachBtn = element('button', bi('＋ 添加文档', '+ Attach Docs'), 'subtle');
      attachBtn.onclick = () => fileInput.click();
      const submitBtn = element('button', bi('保存资料并开始讨论', 'Save & Start Brief'), 'primary');
      submitBtn.onclick = async () => {
        if (!note.value.trim() && !uploaded.length) {
          status.textContent = bi('请填写需求描述或上传文档。', 'Enter a note or attach a document.');
          return note.focus();
        }
        submitBtn.disabled = true;
        status.textContent = bi('正在保存…', 'Saving…');
        try {
          const totalBytes = uploaded.reduce((s, f) => s + f.size, 0);
          if (totalBytes > 15 * 1024 * 1024) throw Error(bi('文档合计不能超过 15 MiB', 'Attachments exceed 15 MiB'));
          const files = await Promise.all(uploaded.map(encodeFile));
          const args = inbox
            ? { projectId: project.id, local: true, note: note.value.trim(), files }
            : { input: { note: note.value.trim(), files } };
          const res = inbox
            ? await call('compose_brief', args)
            : await wf.invoke(project.id, 'create_brief', args);
          store.state.planSelection = { kind: 'brief', id: res.briefId };
          await reloadAll();
        } catch (e) {
          status.textContent = e.message;
          submitBtn.disabled = false;
        }
      };
      const bar = element('div', '', 'wb-actions');
      bar.append(attachBtn, submitBtn);
      form.append(note, fileInput, fileList, bar, status);
      card.append(form);
      workspace.replaceChildren(card);
      return;
    }

    workspace.replaceChildren(element('p', t('common.loading'), 'wb-sub'));
    const brief = inbox
      ? await call('design_context', { projectId: project.id, briefId })
      : await wf.invoke(project.id, 'get_brief', { briefId });
    if (token !== version) return;

    const head = element('div', '', 'wb-card-head');
    head.append(
      element('h2', brief.title || brief.briefId),
      element('span', brief.proposed ? bi('待确认提案', 'Proposed') : 'v' + brief.version, 'wb-pill')
    );
    card.append(head);

    if (brief.original?.note || brief.note) {
      const noteText = typeof brief.note === 'string' ? brief.note : brief.original?.note;
      if (noteText) card.append(element('pre', noteText, 'wb-pre'));
    }

    if (brief.decisions?.length) {
      const decBox = element('details', '', 'wb-details');
      decBox.open = true;
      decBox.append(element('summary', bi('已确认决策 · ', 'Confirmed Decisions · ') + brief.decisions.length));
      const ul = element('ul', '', 'wb-step-list');
      for (const d of brief.decisions) ul.append(element('li', d));
      decBox.append(ul);
      card.append(decBox);
    }

    if (brief.openQuestions?.length) {
      const qBox = element('details', '', 'wb-details');
      qBox.open = true;
      qBox.append(element('summary', bi('待确认问题 · ', 'Open Questions · ') + brief.openQuestions.length));
      const ul = element('ul', '', 'wb-step-list');
      for (const q of brief.openQuestions) ul.append(element('li', q));
      qBox.append(ul);
      card.append(qBox);
    }

    const messages = brief.messages || [];
    if (messages.length) {
      const thread = element('div', '', 'wb-chat');
      for (const m of messages) {
        const bubble = element('div', '', 'wb-bubble' + (m.role === 'user' ? ' user' : ''));
        bubble.append(
          element('small', m.role === 'user' ? bi('你', 'You') : (m.agent || bi('桌面 Agent', 'Agent'))),
          element('div', m.text || '')
        );
        thread.append(bubble);
      }
      card.append(thread);
    }

    if (brief.plan) {
      const planBox = element('details', '', 'wb-details');
      planBox.open = true;
      planBox.append(element('summary', bi('提案拆分：', 'Proposed Plan: ') + (brief.plan.title || '')));
      const ul = element('ul', '', 'wb-step-list');
      for (const task of brief.plan.tasks || []) {
        ul.append(element('li', task.id + ' · ' + (task.title || '') + (task.paths?.length ? ' (' + task.paths.join(', ') + ')' : '')));
      }
      planBox.append(ul);
      card.append(planBox);
    }

    const compose = element('div', '', 'wb-form');
    const msgBox = document.createElement('textarea');
    msgBox.rows = 3;
    msgBox.placeholder = bi('补充需求细节、回答待确认问题，或说明拆分调整要求…', 'Add details, answer open questions, or request plan adjustments…');
    const status = element('small', '', 'wb-sub');
    const actions = element('div', '', 'wb-actions');

    const saveTurnBtn = element('button', bi('保存补充', 'Save Reply'));
    saveTurnBtn.onclick = async () => {
      if (!msgBox.value.trim()) return msgBox.focus();
      saveTurnBtn.disabled = true;
      status.textContent = bi('保存中…', 'Saving…');
      try {
        if (inbox) {
          await call('design_turn', { projectId: project.id, briefId: brief.briefId, version: brief.version, message: msgBox.value.trim() });
        } else {
          await wf.invoke(project.id, 'brief_turn', { briefId: brief.briefId, version: brief.version, message: msgBox.value.trim() });
        }
        await renderBriefDetail(workspace, project, brief.briefId, info, reloadAll);
      } catch (e) {
        status.textContent = e.message;
        saveTurnBtn.disabled = false;
      }
    };
    actions.append(saveTurnBtn);

    const copyBtn = element('button', bi('复制讨论指令给当前对话', 'Copy Chat Prompt'), 'subtle');
    copyBtn.onclick = async () => {
      const cmd = '请使用 DevBaton design_context ' + JSON.stringify({ projectId: project.id, briefId: brief.briefId, version: brief.version }) +
        ' 读取需求资料并在当前对话继续澄清范围、任务依赖与验收用例，待我确认后再采纳保存。暂不开工。';
      try {
        await navigator.clipboard.writeText(cmd);
        status.textContent = bi('已复制，请粘贴到当前对话。', 'Copied to clipboard.');
      } catch {
        status.textContent = cmd;
      }
    };
    actions.append(copyBtn);

    if (!inbox && brief.plan && !brief.draftId) {
      const adoptBtn = element('button', bi('采纳为可编辑草案', 'Adopt as Editable Draft'), 'primary');
      adoptBtn.onclick = async () => {
        adoptBtn.disabled = true;
        status.textContent = bi('采纳中…', 'Adopting…');
        try {
          const adopted = await wf.invoke(project.id, 'adopt_plan', { briefId: brief.briefId, version: brief.version });
          store.state.planSelection = { kind: 'draft', id: adopted.draftId };
          await reloadAll();
        } catch (e) {
          status.textContent = e.message;
          adoptBtn.disabled = false;
        }
      };
      actions.append(adoptBtn);
    } else if (brief.draftId) {
      const jumpBtn = element('button', bi('打开已采纳草案 →', 'Open Adopted Draft →'), 'primary');
      jumpBtn.onclick = () => {
        store.state.planSelection = { kind: 'draft', id: brief.draftId };
        reloadAll();
      };
      actions.append(jumpBtn);
    }

    compose.append(msgBox, actions, status);
    card.append(compose);
    workspace.replaceChildren(card);
  }

  async function renderDraftDetail(workspace, project, draftId, info, runs, reloadAll, draftsMeta = [], briefsMeta = []) {
    const token = version;
    const creating = draftId === '__new__';
      let envelope;
      let flowFallback = null;
      if (creating) {
        if (!draftEditorState || !draftEditorState.creating) {
          const blank = blankDraftSkeleton(info);
          draftEditorState = { draftId: '', version: 0, rawJson: JSON.stringify(blank, null, 2), dirty: true, validated: null, creating: true };
        }
        envelope = { draftId: '', draftVersion: 0, draft: JSON.parse(draftEditorState.rawJson) };
      } else {
        workspace.replaceChildren(element('p', t('common.loading'), 'wb-sub'));
        const meta = draftsMeta.find(d => d.id === draftId);
        const matchedRun = runs.find(r => r.draftId === draftId && r.draftVersion === meta?.version) || runs.find(r => r.draftId === draftId);
        try {
          envelope = await wf.invoke(project.id, 'get_draft', { draftId });
        } catch {
          try {
            const flow = await requestJson('/delivery-flow', {
              projectId: project.id,
              draftId,
              version: matchedRun?.draftVersion ?? meta?.version ?? 1,
              ...(matchedRun?.id ? { runId: matchedRun.id } : {})
            });
            flowFallback = flow;
            envelope = {
              draftId,
              draftVersion: matchedRun?.draftVersion ?? meta?.version ?? 1,
              draft: {
                title: meta?.title || draftId,
                baseSha: '',
                behaviors: [],
                tasks: (flow.tasks || []).map(x => ({
                  id: x.id, title: x.title, kind: x.kind, dependsOn: x.dependsOn || [],
                  agent: x.agent, paths: [], execution: x.mode ? { mode: x.mode } : undefined
                })),
                cases: (flow.tasks || []).flatMap(x => (x.cases || []).map(c => ({ ...c, owner: x.id })))
              }
            };
          } catch {
            flowFallback = { tasks: [] };
            envelope = {
              draftId,
              draftVersion: matchedRun?.draftVersion ?? meta?.version ?? 1,
              draft: { title: meta?.title || draftId, baseSha: '', behaviors: [], tasks: [], cases: [] }
            };
          }
        }
        if (token !== version) return;
        const serverJson = JSON.stringify(envelope.draft, null, 2);
        if (!draftEditorState || draftEditorState.draftId !== envelope.draftId || (!draftEditorState.dirty && draftEditorState.version !== envelope.draftVersion)) {
          draftEditorState = { draftId: envelope.draftId, version: envelope.draftVersion, rawJson: serverJson, dirty: false, validated: null, creating: false };
        }
      }

    let draft;
    try { draft = JSON.parse(draftEditorState.rawJson); } catch { draft = envelope.draft; }

    const relatedRuns = creating ? [] : runs.filter(r => r.draftId === envelope.draftId && !r.testOnly);
    const activeRun = relatedRuns.find(r => r.phase !== 'complete');
    const settledRun = relatedRuns.find(r => r.draftVersion === envelope.draftVersion && r.phase === 'complete');
    const lockedRun = activeRun || settledRun || null;
    const lockedDone = lockedRun?.phase === 'complete';

    const card = element('section', '', 'wb-card');
    const head = element('div', '', 'wb-card-head');
    const titleBox = element('div', '');
    titleBox.append(
      element('small', creating ? bi('新建草案（尚未保存）', 'New Draft (Unsaved)') : 'v' + envelope.draftVersion + ' · ' + (draft.baseSha || '').slice(0, 10)),
      element('h2', draft.title || t('plan.noDraftTitle'))
    );
    const badgeLabel = creating ? bi('新建', 'New')
      : lockedRun ? (lockedDone ? (lockedRun.closed ? bi('已终止归档', 'Closed') : bi('已交付归档', 'Delivered')) : runDisplayStatus(lockedRun))
      : bi('待排期', 'Pending');
    const badge = element('span', badgeLabel, 'wb-pill');
    badge.dataset.testid = 'pool.state';
    head.append(titleBox, badge);
    card.append(head);

    if (lockedRun) {
      const lockBanner = element('div', '', 'wb-summary-bar');
      lockBanner.append(
        element('span', lockedDone
          ? bi('该版本已完成交付并归档，不再重复执行。如需继续迭代，请「另存为新草案」。', 'This revision is already settled. Fork a new draft for further changes.')
          : bi('当前草案已有进行中的运行（' + runDisplayStatus(lockedRun) + '），已锁定派发避免重复执行。', 'Active run in progress; execution locked to prevent duplicates.')),
        (() => {
          const btn = element('button', lockedRun.phase === 'awaiting_acceptance' ? t('home.goAccept') : t('home.viewRun'), 'primary');
          btn.dataset.testid = 'pool.viewRun';
          btn.onclick = () => {
            store.state.planSelection = { kind: 'run', id: lockedRun.id };
            reloadAll();
          };
          return btn;
        })()
      );
      card.append(lockBanner);
    }

    if (flowFallback?.run) {
      const fr = flowFallback.run;
      const summary = [fr.round && bi('第 ' + fr.round + ' 轮', 'Round ' + fr.round),
        fr.pr && bi('已创建 PR #' + fr.pr, 'Draft PR #' + fr.pr),
        fr.local && bi('本地验收', 'Local'),
        labelPhase(fr.phase)].filter(Boolean).join(' · ');
      card.append(element('div', summary, 'wb-summary-bar'));
    }

    // Task topology & execution mode list
    const taskListBox = element('div', '', 'wb-list');
    const tasksArr = draft.tasks || [];
    const flowTaskMap = new Map((flowFallback?.tasks || []).map(x => [x.id, x]));
    const nameMap = new Map(tasksArr.map(x => [x.id, x.title || x.id]));
    for (const task of tasksArr) {
      const ft = flowTaskMap.get(task.id);
      const row = element('div', '', 'wb-list-item');
      row.append(
        element('b', task.id + ' · ' + (task.title || bi('未填写任务标题', 'Untitled task')) + (ft?.state ? ' [' + labelUnitState(ft.state) + ']' : '')),
        element('small', [
          (task.paths || []).join(', ') || (!flowFallback ? bi('未设置路径', 'No paths') : ''),
          task.dependsOn?.length ? bi('依赖 ', 'Depends: ') + task.dependsOn.map(id => nameMap.get(id) || id).join('、') : bi('无前置依赖', 'Independent'),
          task.agent || info?.defaultAgent,
          ft?.repairs ? bi('自动打回 ' + ft.repairs + ' 次', 'Auto repairs: ' + ft.repairs) : '',
          ft?.returned?.length ? bi('验收打回 ' + ft.returned.join('、'), 'Returned: ' + ft.returned.join(', ')) : ''
        ].filter(Boolean).join(' · '))
      );
      for (const c of ft?.cases || []) {
        row.append(element('small', [labelCheck(c.check, info), c.id, labelUnitState(c.status || 'NOT_RUN')].join(' · ')));
      }
      if (!lockedRun && project.profile !== 'candidate') {
        const modeRow = element('div', '', 'wb-actions');
        const modeSel = document.createElement('select');
        for (const [m, lbl] of [['auto', bi('自动执行', 'Auto')], ['manual', bi('等我放行', 'Manual')], ['skip', bi('本次跳过', 'Skip')]]) {
          modeSel.append(new Option(lbl, m, false, (task.execution?.mode || 'auto') === m));
        }
        modeSel.onchange = () => {
          task.execution = { ...(task.execution || {}), mode: modeSel.value };
          draftEditorState.rawJson = JSON.stringify(draft, null, 2);
          draftEditorState.dirty = true;
          draftEditorState.validated = null;
          jsonArea.value = draftEditorState.rawJson;
        };
        modeRow.append(element('small', bi('排期：', 'Mode: ')), modeSel);
        row.append(modeRow);
      }
      taskListBox.append(row);
    }
    card.append(taskListBox);

    // Collapsible form editor
    const formDetails = element('details', '', 'wb-details');
    formDetails.open = creating;
    formDetails.append(element('summary', bi('编辑需求、任务与验收用例', 'Edit Title, Tasks & Cases')));
    const formBody = element('div', '', 'wb-form');
    const titleInput = document.createElement('input');
    titleInput.value = draft.title || '';
    titleInput.placeholder = bi('需求名称，例如：统一工作台重构', 'Draft title');
    const titleLabel = element('label', bi('需求名称', 'Title'));
    titleLabel.append(titleInput);
    formBody.append(titleLabel);

    const syncJsonFromDraft = () => {
      draftEditorState.rawJson = JSON.stringify(draft, null, 2);
      draftEditorState.dirty = true;
      draftEditorState.validated = null;
      jsonArea.value = draftEditorState.rawJson;
    };
    titleInput.oninput = () => { draft.title = titleInput.value; syncJsonFromDraft(); };

    for (const task of tasksArr) {
      const tTitle = document.createElement('input');
      tTitle.value = task.title || '';
      tTitle.placeholder = bi('任务内容', 'Task title');
      tTitle.oninput = () => { task.title = tTitle.value; syncJsonFromDraft(); };
      const tPaths = document.createElement('input');
      tPaths.value = (task.paths || []).join(', ');
      tPaths.placeholder = bi('允许修改的相对路径（逗号分隔）', 'Allowed repo-relative paths');
      tPaths.oninput = () => {
        task.paths = tPaths.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
        syncJsonFromDraft();
      };
      const wrap = element('div', '', 'wb-details');
      wrap.append(element('small', bi('任务 · ', 'Task · ') + task.id), tTitle, tPaths);
      formBody.append(wrap);
    }

    for (const c of draft.cases || []) {
      const cExp = document.createElement('input');
      cExp.value = c.expected || '';
      cExp.placeholder = bi('验收预期结果', 'Expected outcome');
      cExp.oninput = () => { c.expected = cExp.value; syncJsonFromDraft(); };
      const wrap = element('div', '', 'wb-details');
      wrap.append(element('small', bi('用例 · ', 'Case · ') + c.id), cExp);
      formBody.append(wrap);
    }
    formDetails.append(formBody);
    card.append(formDetails);

    // Collapsible JSON editor
    const jsonDetails = element('details', '', 'wb-details');
    jsonDetails.append(element('summary', bi('高级 · 编辑完整 JSON', 'Advanced · Edit Raw JSON')));
    const jsonArea = document.createElement('textarea');
    jsonArea.rows = 12;
    jsonArea.spellcheck = false;
    jsonArea.value = draftEditorState.rawJson;
    jsonArea.oninput = () => {
      draftEditorState.rawJson = jsonArea.value;
      draftEditorState.dirty = true;
      draftEditorState.validated = null;
    };
    jsonDetails.append(jsonArea);
    card.append(jsonDetails);

    const statusLine = element('div', '', 'wb-sub');
    statusLine.setAttribute('role', 'status');
    if (draftEditorState.validated) {
      const v = draftEditorState.validated;
      statusLine.textContent = bi('校验通过：', 'Validated: ') + v.order.join(' → ') + ' · ' + (v.requiredChecks || []).map(c => labelCheck(c, info)).join('、');
    }

    const actions = element('div', '', 'wb-actions');
    if (flowFallback) {
      const flowDraft = draftsMeta.find(d => d.id === draftId);
      if (flowDraft?.briefId) {
        const bMeta = briefsMeta.find(b => b.id === flowDraft.briefId);
        if (bMeta) card.insertBefore(element('small', bi('来源需求 · ', 'Brief · ') + bMeta.title, 'wb-sub'), taskListBox);
      }
      if (flowFallback.run) {
        const matchedRun = runs.find(r => r.draftId === draftId && r.draftVersion === envelope.draftVersion);
        if (matchedRun) {
          const runLink = document.createElement('a');
          runLink.href = '/workflows/' + encodeURIComponent(project.id) + '/?run=' + encodeURIComponent(matchedRun.id) + '#status';
          runLink.textContent = bi('查看运行详情 →', 'View Run →');
          actions.append(runLink);
        }
      }
      if (flowDraft && flowDraft.version !== envelope.draftVersion) {
        const switchLatest = element('button', bi('查看草案 v' + flowDraft.version, 'View Draft v' + flowDraft.version), 'subtle');
        switchLatest.onclick = async () => {
          const latestFlow = await requestJson('/delivery-flow', { projectId: project.id, draftId, version: flowDraft.version });
          draftEditorState = {
            draftId, version: flowDraft.version,
            rawJson: JSON.stringify({
              title: flowDraft.title, baseSha: '', behaviors: [],
              tasks: (latestFlow.tasks || []).map(x => ({ id: x.id, title: x.title, dependsOn: x.dependsOn || [] })),
              cases: []
            }, null, 2),
            dirty: false, validated: null, creating: false
          };
          renderDraftDetail(workspace, project, draftId, info, [], reloadAll, draftsMeta, briefsMeta);
        };
        actions.append(switchLatest);
      }
    }
    const saveBtn = element('button', bi('保存草案', 'Save Draft'));
    saveBtn.hidden = !!flowFallback;
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      statusLine.textContent = bi('保存中…', 'Saving…');
      try {
        const parsed = JSON.parse(jsonArea.value);
        if (!parsed.title?.trim()) throw Error(bi('请填写需求名称', 'Draft title is required'));
        const res = creating
          ? await wf.invoke(project.id, 'create_draft', { draft: parsed })
          : await wf.invoke(project.id, 'update_draft', { draftId: envelope.draftId, version: envelope.draftVersion, draft: parsed });
        draftEditorState = {
          draftId: res.draftId, version: res.draftVersion, rawJson: JSON.stringify(res.draft, null, 2),
          dirty: false, validated: null, creating: false
        };
        store.state.planSelection = { kind: 'draft', id: res.draftId };
        await reloadAll();
      } catch (e) {
        statusLine.textContent = e.message;
        saveBtn.disabled = false;
      }
    };
    actions.append(saveBtn);

    if (!creating) {
      const forkBtn = element('button', bi('另存为新草案', 'Fork New Draft'), 'subtle');
      forkBtn.onclick = async () => {
        forkBtn.disabled = true;
        try {
          const parsed = JSON.parse(jsonArea.value);
          parsed.title = (parsed.title || t('plan.noDraftTitle')) + bi('（副本）', ' (Copy)');
          const res = await wf.invoke(project.id, 'create_draft', { draft: parsed });
          draftEditorState = null;
          store.state.planSelection = { kind: 'draft', id: res.draftId };
          await reloadAll();
        } catch (e) {
          statusLine.textContent = e.message;
          forkBtn.disabled = false;
        }
      };
      actions.append(forkBtn);

      if (!lockedRun && project.profile !== 'candidate') {
        const validateBtn = element('button', bi('校验并预览', 'Validate Plan'));
        validateBtn.onclick = async () => {
          if (draftEditorState.dirty) {
            statusLine.textContent = bi('请先保存草案修改。', 'Save draft changes first.');
            return;
          }
          validateBtn.disabled = true;
          statusLine.textContent = bi('正在校验…', 'Validating…');
          try {
            const stored = await wf.invoke(project.id, 'get_draft', { draftId: envelope.draftId });
            const res = await wf.invoke(project.id, 'validate_draft', { draft: stored.draft });
            draftEditorState.validated = { ...res, draftId: stored.draftId, version: stored.draftVersion };
            statusLine.textContent = bi('校验通过：', 'Validated: ') + res.order.join(' → ') + ' · ' + (res.requiredChecks || []).map(c => labelCheck(c, info)).join('、');
            startCliBtn.disabled = false;
          } catch (e) {
            statusLine.textContent = e.message;
          } finally {
            validateBtn.disabled = false;
          }
        };

        const sessionBtn = element('button', bi('启动当前会话执行', 'Start Session Run'), 'primary');
        sessionBtn.onclick = async () => {
          if (draftEditorState.dirty) {
            statusLine.textContent = bi('请先保存草案修改。', 'Save draft changes first.');
            return;
          }
          sessionBtn.disabled = true;
          statusLine.textContent = bi('正在启动会话运行…', 'Starting session run…');
          try {
            const run = await wf.invoke(project.id, 'start_session_run', { draftId: envelope.draftId, version: envelope.draftVersion });
            store.state.planSelection = { kind: 'run', id: run.id };
            await reloadAll();
          } catch (e) {
            statusLine.textContent = e.message;
            sessionBtn.disabled = false;
          }
        };

        const startCliBtn = element('button', bi('后台 CLI 开工', 'Start CLI Run'));
        startCliBtn.disabled = !draftEditorState.validated;
        startCliBtn.onclick = async () => {
          const v = draftEditorState.validated;
          if (!v) return;
          startCliBtn.disabled = true;
          try {
            const run = await wf.invoke(project.id, 'approve_and_start', {
              draftId: v.draftId, version: v.version, approval: v.revision, planHash: v.planHash
            });
            store.state.planSelection = { kind: 'run', id: run.id };
            await reloadAll();
          } catch (e) {
            statusLine.textContent = e.message;
            startCliBtn.disabled = false;
          }
        };
        actions.append(validateBtn, sessionBtn, startCliBtn);
      }

      const testBtn = element('button', bi('去测试中心', 'Open in Tests'), 'subtle');
      testBtn.onclick = () => go('tests', project.id);
      actions.append(testBtn);
    }

    card.append(statusLine, actions);
    workspace.replaceChildren(card);
  }

  async function loadArtifactInto(target, project, runId, ref, label) {
    const existing = [...target.querySelectorAll('figure')].find(f => f.dataset.ref === ref.sha256);
    if (existing) { existing.remove(); return; }
    const chunks = [];
    let offset = 0;
    do {
      const chunk = await wf.invoke(project.id, 'read_run_artifact', { runId, ref, offset });
      chunks.push(Uint8Array.from(atob(chunk.base64), c => c.charCodeAt(0)));
      offset = chunk.nextOffset;
    } while (offset !== null);
    const blob = new Blob(chunks, { type: ref.type || 'application/octet-stream' });
    if (ref.type?.startsWith('image/')) {
      const fig = document.createElement('figure');
      fig.dataset.ref = ref.sha256;
      const img = document.createElement('img');
      img.src = URL.createObjectURL(blob);
      img.alt = label;
      fig.append(img, element('figcaption', label));
      target.append(fig);
    } else {
      const text = await blob.text();
      const pre = element('pre', text.slice(0, 16000), 'wb-pre');
      const wrap = document.createElement('figure');
      wrap.dataset.ref = ref.sha256;
      wrap.append(element('figcaption', label), pre);
      target.append(wrap);
    }
  }

  async function renderRunDetail(workspace, project, runId, info, reloadAll, draftsMeta = [], runsMeta = []) {
    const token = version;
    let run;
    try {
      run = await wf.invoke(project.id, 'run_status', { runId });
    } catch {
      const rMeta = runsMeta.find(r => r.id === runId);
      if (rMeta?.draftId) {
        return renderDraftDetail(workspace, project, rMeta.draftId, info, runsMeta, reloadAll, draftsMeta, []);
      }
      throw Error(bi('无法读取运行详情', 'Cannot load run status'));
    }
    if (token !== version) return;

    const wrap = element('div', '', 'wb-col');
    const headCard = element('section', '', 'wb-card');
    const head = element('div', '', 'wb-card-head');
    const titleWrap = element('div', '');
    titleWrap.append(
      element('small', [run.sessionMode ? bi('当前会话运行', 'Session Run') : bi('CLI 运行', 'CLI Run'), run.draftVersion && ('v' + run.draftVersion), formatStamp(run.createdAt, run.updatedAt)].filter(Boolean).join(' · ')),
      element('h2', run.title || run.id)
    );
    const pill = element('span', runDisplayStatus(run), 'wb-pill' + (run.paused || run.reason ? ' danger' : ''));
    head.append(titleWrap, pill);
    headCard.append(head, renderRail(run));

    const metaParts = [
      run.candidateSha && (bi('候选提交 ', 'Candidate ') + run.candidateSha.slice(0, 10)),
      run.tokenSummary?.total?.hasUsage && (bi('Token ', 'Tokens ') + fmtTokens(run.tokenSummary.total.total))
    ].filter(Boolean);
    if (metaParts.length) headCard.append(element('small', metaParts.join(' · '), 'wb-sub'));

    const ctrlMsg = element('small', '', 'wb-sub');
    const ctrlBar = element('div', '', 'wb-actions');
    if (run.phase !== 'complete') {
      if (!run.sessionMode) {
        const toggleBtn = element('button', run.paused ? bi('恢复派发', 'Resume') : bi('暂停派发', 'Pause'));
        toggleBtn.onclick = async () => {
          toggleBtn.disabled = true;
          try {
            await wf.invoke(project.id, run.paused ? 'resume_run' : 'pause_run', { runId: run.id });
            await renderRunDetail(workspace, project, runId, info, reloadAll);
          } catch (e) { ctrlMsg.textContent = e.message; toggleBtn.disabled = false; }
        };
        ctrlBar.append(toggleBtn);
      }
      const closeBtn = element('button', bi('终止并归档', 'Close Run'), 'danger');
      closeBtn.onclick = async () => {
        if (!confirm(bi('确认终止此运行并归档？不会修改仓库提交。', 'Close and archive this run?'))) return;
        closeBtn.disabled = true;
        try {
          await wf.invoke(project.id, 'close_run', { runId: run.id, reason: 'Closed from workbench' });
          await reloadAll();
        } catch (e) { ctrlMsg.textContent = e.message; closeBtn.disabled = false; }
      };
      ctrlBar.append(closeBtn);
    }
    if (run.draftId) {
      const draftBtn = element('button', bi('查看关联草案', 'View Draft'), 'subtle');
      draftBtn.onclick = () => {
        store.state.planSelection = { kind: 'draft', id: run.draftId };
        reloadAll();
      };
      ctrlBar.append(draftBtn);
    }
    if (ctrlBar.childElementCount) headCard.append(ctrlBar, ctrlMsg);
    wrap.append(headCard);

    // Acceptance card when awaiting_acceptance
    if (run.acceptance && run.phase === 'awaiting_acceptance') {
      const acc = run.acceptance;
      const key = { runId: run.id, candidateSha: run.candidateSha, acceptanceKey: acc.acceptanceKey };
      const accCard = element('section', '', 'wb-card');
      const accHead = element('div', '', 'wb-card-head');
      accHead.append(element('h3', bi('候选验收与发布', 'Candidate Acceptance')), element('span', bi('第 ', 'Round ') + acc.round + bi(' 轮', ''), 'wb-pill'));
      accCard.append(accHead);

      for (const b of acc.behaviors || []) {
        const bDiv = element('div', '', 'wb-details');
        bDiv.append(element('strong', b.requirement), element('div', b.flow, 'wb-sub'));
        for (const c of (acc.cases || []).filter(item => b.cases?.includes(item.id))) {
          bDiv.append(element('div', '[' + c.status + '] ' + c.expected, 'wb-sub'));
        }
        accCard.append(bDiv);
      }

      const accStatus = element('small', '', 'wb-sub');
      const accActions = element('div', '', 'wb-actions');
      if (acc.previewAvailable) {
        const previewBtn = element('button', bi('打开在线预览', 'Start Preview'));
        previewBtn.onclick = async () => {
          previewBtn.disabled = true;
          try {
            const { url } = await wf.invoke(project.id, 'start_preview', key);
            window.open(url, '_blank', 'noopener,noreferrer');
          } catch (e) { accStatus.textContent = e.message; }
          finally { previewBtn.disabled = false; }
        };
        accActions.append(previewBtn);
      }

      const acceptLocal = element('button', bi('验收通过，保留本地', 'Accept Locally'), 'primary');
      acceptLocal.onclick = async () => {
        if (!confirm(bi('确认验收通过并归档到本地？', 'Accept candidate and archive locally?'))) return;
        acceptLocal.disabled = true;
        try {
          await wf.invoke(project.id, 'accept_candidate', { ...key, action: 'local' });
          await reloadAll();
        } catch (e) { accStatus.textContent = e.message; acceptLocal.disabled = false; }
      };
      accActions.append(acceptLocal);

      if (run.profile === 'delivery' && acc.repository && acc.target) {
        const acceptPr = element('button', bi('通过并创建 Draft PR', 'Accept & Create Draft PR'));
        acceptPr.onclick = async () => {
          if (!confirm(bi('确认推送候选提交并创建 Draft PR？', 'Push candidate and create Draft PR?'))) return;
          acceptPr.disabled = true;
          try {
            await wf.invoke(project.id, 'accept_candidate', { ...key, action: 'draft_pr' });
            await reloadAll();
          } catch (e) { accStatus.textContent = e.message; acceptPr.disabled = false; }
        };
        accActions.append(acceptPr);
      }

      // Return for changes fold
      const retFold = element('details', '', 'wb-details');
      retFold.append(element('summary', bi('按用例退回修复', 'Request Changes')));
      const cSel = document.createElement('select');
      for (const c of acc.cases || []) cSel.append(new Option(c.id + ' · ' + c.expected, c.id));
      const fb = document.createElement('textarea');
      fb.rows = 2;
      fb.placeholder = bi('描述未通过的现象与预期结果', 'Describe the issue and expected behavior');
      const retBtn = element('button', bi('提交退回', 'Send Changes'));
      retBtn.onclick = async () => {
        if (!fb.value.trim()) return fb.focus();
        retBtn.disabled = true;
        try {
          await wf.invoke(project.id, 'request_changes', { ...key, caseId: cSel.value, feedback: fb.value.trim() });
          await renderRunDetail(workspace, project, runId, info, reloadAll);
        } catch (e) { accStatus.textContent = e.message; retBtn.disabled = false; }
      };
      const retForm = element('div', '', 'wb-form');
      retForm.append(cSel, fb, retBtn);
      retFold.append(retForm);

      accCard.append(accActions, accStatus, retFold);
      wrap.append(accCard);
    }

    // Tasks card
    if (run.tasks?.length && run.profile !== 'candidate') {
      const taskCard = element('section', '', 'wb-card');
      taskCard.append(element('div', '', 'wb-card-head'));
      taskCard.firstChild.append(element('h3', bi('任务单元', 'Task Units')));
      const list = element('div', '', 'wb-list');
      for (const tId of run.order || []) {
        const task = run.tasks.find(x => x.id === tId);
        const unit = run.units?.[tId];
        if (!task || !unit) continue;
        const row = element('div', '', 'wb-list-item');
        row.append(
          element('b', task.id + ' · ' + (task.title || '') + ' [' + labelUnitState(unit.state) + ']'),
          element('small', [(task.paths || []).join(', '), unit.agent, bi('尝试 ', 'Attempts ') + (unit.attempts?.length || 0)].filter(Boolean).join(' · '))
        );
        list.append(row);
      }
      taskCard.append(list);
      wrap.append(taskCard);
    }

    // Evidence card
    const evCard = element('section', '', 'wb-card');
    evCard.append(element('div', '', 'wb-card-head'));
    evCard.firstChild.append(element('h3', bi('检查与证据', 'Checks & Evidence')));
    const imgGrid = element('div', '', 'wb-img-grid');
    for (const checkName of run.requiredChecks || []) {
      const latest = [...(run.evidence || [])].reverse().find(e => e.check === checkName);
      const row = element('div', '', 'wb-details');
      row.append(element('summary', labelCheck(checkName, info) + ' · ' + labelUnitState(latest?.status || 'NOT_RUN')));
      if (latest?.summary) row.append(element('p', latest.summary, 'wb-sub'));
      for (const c of latest?.cases || []) {
        row.append(element('div', '[' + c.status + '] ' + c.id + (c.summary ? ' · ' + c.summary : ''), 'wb-sub'));
      }
      const btnBar = element('div', '', 'wb-actions');
      if (latest?.log) {
        const b = element('button', bi('查看日志', 'View Log'), 'subtle');
        b.onclick = () => loadArtifactInto(imgGrid, project, run.id, latest.log, checkName + ' log');
        btnBar.append(b);
      }
      if (latest?.report) {
        const b = element('button', bi('查看报告', 'View Report'), 'subtle');
        b.onclick = () => loadArtifactInto(imgGrid, project, run.id, latest.report, checkName + ' report');
        btnBar.append(b);
      }
      for (const c of latest?.cases || []) {
        if (c.screenshot) {
          const b = element('button', c.id + bi(' 截图', ' Screenshot'), 'subtle');
          b.onclick = () => loadArtifactInto(imgGrid, project, run.id, c.screenshot, c.id);
          btnBar.append(b);
        }
      }
      if (btnBar.childElementCount) row.append(btnBar);
      evCard.append(row);
    }
    evCard.append(imgGrid);
    wrap.append(evCard);

    // Timeline card
    if (run.events?.length) {
      const timeCard = element('details', '', 'wb-details');
      timeCard.append(element('summary', bi('事件时间线 · ', 'Timeline · ') + run.events.length));
      const ol = element('ol', '');
      ol.id = 'taskHistory';
      for (const ev of [...run.events].reverse()) {
        const li = element('li', '');
        li.append(element('small', formatDate(ev.at) + ' · ' + ev.kind));
        if (ev.data?.summary || ev.data?.unit) {
          li.append(element('div', [ev.data.unit, ev.data.status, ev.data.summary].filter(Boolean).join(' · ')));
        }
        ol.append(li);
      }
      timeCard.append(ol);
      wrap.append(timeCard);
    }

    workspace.replaceChildren(wrap);

    if (run.phase !== 'complete') {
      pollTimer = setTimeout(() => {
        if (token === version && store.state.view === 'plan') {
          renderRunDetail(workspace, project, runId, info, reloadAll).catch(() => {});
        }
      }, 2500);
    }
  }

  function renderTicketsWorkspace(workspace, project, tickets) {
    const card = element('section', '', 'wb-card');
    const head = element('div', '', 'wb-card-head');
    head.append(element('h2', t('plan.groupTickets')));
    const newBtn = element('button', t('home.newTask'), 'subtle');
    newBtn.onclick = () => go('task', project.id);
    head.append(newBtn);
    card.append(head);

    const selected = new Map();
    const list = element('div', '', 'wb-list');
    const copyOut = document.createElement('textarea');
    copyOut.rows = 4;
    copyOut.readOnly = true;
    copyOut.hidden = true;
    const status = element('small', '', 'wb-sub');
    const copyBtn = element('button', bi('复制编排指令给当前对话', 'Copy Planning Prompt'), 'primary');
    copyBtn.disabled = true;

    const sync = () => {
      copyBtn.disabled = !selected.size;
      status.textContent = bi('已选 ', 'Selected ') + selected.size + ' / ' + tickets.length;
    };

    for (const item of tickets) {
      const row = element('div', '', 'wb-list-item');
      const wrap = element('div', '', 'wb-card-head');
      const label = document.createElement('label');
      label.style.display = 'flex';
      label.style.alignItems = 'center';
      label.style.gap = '8px';
      label.style.cursor = 'pointer';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.onchange = () => {
        if (cb.checked) selected.set(item.taskId, { taskId: item.taskId, version: item.version });
        else selected.delete(item.taskId);
        sync();
      };
      label.append(cb, element('b', item.title || item.taskId));
      const viewBtn = element('button', bi('详情', 'Details'), 'subtle');
      viewBtn.onclick = () => tasks(project.id, item.taskId);
      wrap.append(label, viewBtn);
      row.append(wrap, element('small', [item.taskId, formatStamp(item.createdAt, item.updatedAt)].filter(Boolean).join(' · ')));
      list.append(row);
    }

    copyBtn.onclick = async () => {
      const prompt = [
        '请使用 DevBaton。先核对当前目录绑定，项目不符或任务版本变化时停止。只读取以下任务及必要引用：',
        JSON.stringify({ projectId: project.id, tasks: [...selected.values()] }),
        '按依赖编排所选任务，给出并行组、写入路径、执行方式和可观察验收用例。仅给出方案等待确认，暂不开工。'
      ].join('\n');
      try {
        await navigator.clipboard.writeText(prompt);
        status.textContent = bi('已复制指令，请粘贴到当前对话。', 'Copied to clipboard.');
      } catch {
        copyOut.hidden = false;
        copyOut.value = prompt;
        copyOut.select();
      }
    };

    sync();
    const bar = element('div', '', 'wb-actions');
    bar.append(copyBtn, status);
    card.append(list, bar, copyOut);
    workspace.replaceChildren(card);
  }

  async function render(project) {
    stopPoll();
    const requestId = ++version;
    const container = $('planContent');
    const topActions = $('planTopActions');
    const scopeBadge = $('planScopeBadge');
    topActions.replaceChildren();

    if (!project || !project.online) {
      scopeBadge.hidden = true;
      container.replaceChildren(element('div', t('home.offline'), 'wb-empty'));
      return;
    }

    const inbox = project.profile === 'inbox';
    scopeBadge.hidden = false;
    scopeBadge.textContent = inbox ? t('project.inbox') : (project.profile === 'candidate' ? t('project.candidate') : t('project.connected'));

    const refreshBtn = element('button', t('common.refresh'), 'subtle');
    refreshBtn.onclick = () => render(project);
    const newBriefBtn = element('button', t('plan.newBrief'), 'subtle');
    newBriefBtn.onclick = () => {
      store.state.planSelection = { kind: 'brief', id: '' };
      render(project);
    };
    topActions.append(newBriefBtn);
    if (!inbox) {
      const newDraftBtn = element('button', t('plan.newDraft'), 'primary');
      newDraftBtn.onclick = () => {
        draftEditorState = null;
        store.state.planSelection = { kind: 'draft', id: '__new__' };
        render(project);
      };
      topActions.append(newDraftBtn);
    }
    topActions.append(refreshBtn);

    container.replaceChildren(element('p', t('common.loading'), 'wb-sub'));
    try {
      const [ticketRes, snap] = await Promise.all([
        call('task', { projectId: project.id, action: 'list', limit: 100 }).catch(() => ({ items: [] })),
        inbox
          ? call('design_catalog', { projectId: project.id, limit: 1 })
              .then(r => ({ info: null, briefs: r.briefs || [], drafts: [], runs: [] }))
              .catch(() => ({ info: null, briefs: [], drafts: [], runs: [] }))
          : wf.snapshot(project.id).catch(() => ({ info: null, briefs: [], drafts: [], runs: [] }))
      ]);
      if (requestId !== version) return;

      const { info, briefs, drafts, runs } = snap;
      const deliveryRuns = runs.filter(r => !r.testOnly && r.profile !== 'candidate');
      const openTickets = (ticketRes.items || []).filter(item => !item.draftId && item.status !== 'done');

      const entries = [];
      for (const d of drafts) {
        const related = deliveryRuns.filter(r => r.draftId === d.id);
        const activeRun = related.find(r => r.phase !== 'complete');
        const versionRun = related.find(r => r.draftVersion === d.version && r.phase === 'complete');
        const run = activeRun || versionRun || null;
        const status = classifyDeliveryStatus(d, run);
        entries.push({
          kind: 'draft',
          id: d.id,
          draftId: d.id,
          runId: run?.id || '',
          title: d.title || d.id,
          settled: status === 'DONE' || status === 'ARCHIVED',
          meta: [labelDeliveryStatus(status), 'v' + d.version, formatStamp(d.createdAt, run?.updatedAt || d.updatedAt)].filter(Boolean).join(' · ')
        });
      }
      for (const r of deliveryRuns) {
        if (r.draftId && drafts.some(d => d.id === r.draftId)) continue;
        const status = classifyDeliveryStatus(null, r);
        entries.push({
          kind: 'run',
          id: r.id,
          runId: r.id,
          title: r.title || r.id,
          settled: status === 'DONE' || status === 'ARCHIVED',
          meta: [labelDeliveryStatus(status), r.draftVersion && ('v' + r.draftVersion), formatStamp(r.createdAt, r.updatedAt)].filter(Boolean).join(' · ')
        });
      }

      const activeEntries = entries.filter(e => !e.settled);
      const archivedEntries = entries.filter(e => e.settled);
      const openBriefs = briefs.filter(b => !drafts.some(d => d.briefId === b.id));

      // Auto-select default if nothing selected
      let sel = store.state.planSelection;
      if (!sel) {
        if (activeEntries[0]) sel = { kind: activeEntries[0].kind, id: activeEntries[0].id };
        else if (openBriefs[0]) sel = { kind: 'brief', id: openBriefs[0].id };
        else if (openTickets.length) sel = { kind: 'tickets', id: 'tickets' };
        else if (archivedEntries[0]) sel = { kind: archivedEntries[0].kind, id: archivedEntries[0].id };
        store.state.planSelection = sel;
      }

      const layout = element('div', '', 'wb-split');
      const sidebar = element('aside', '', 'wb-card');
      const workspace = element('div', '', 'wb-col');

      const paintListItem = (item, kind, id, title, meta) => {
        const btn = element('button', '', 'wb-list-item');
        btn.dataset.id = item?.draftId || id;
        if (item?.runId) btn.dataset.runId = item.runId;
        const isCurrent = sel && sel.kind === kind && sel.id === id;
        if (isCurrent) btn.setAttribute('aria-current', 'true');
        btn.append(element('b', title), element('small', meta));
        btn.onclick = () => {
          store.state.planSelection = { kind, id };
          render(project);
        };
        return btn;
      };

      if (openBriefs.length) {
        const gh = element('div', '', 'wb-group-head');
        gh.append(element('span', t('plan.groupBriefs')), element('span', String(openBriefs.length)));
        sidebar.append(gh);
        const list = element('div', '', 'wb-list');
        for (const b of openBriefs) {
          const meta = [b.proposed ? bi('待确认提案', 'Proposed') : bi('讨论中', 'Discussing'), formatStamp(b.createdAt, b.updatedAt)].filter(Boolean).join(' · ');
          list.append(paintListItem(b, 'brief', b.id, b.planTitle || b.title || b.id, meta));
        }
        sidebar.append(list);
      }

      if (activeEntries.length || sel?.id === '__new__') {
        const gh = element('div', '', 'wb-group-head');
        gh.append(element('span', t('plan.groupDrafts')), element('span', String(activeEntries.length)));
        sidebar.append(gh);
        const list = element('div', '', 'wb-list');
        for (const e of activeEntries) {
          list.append(paintListItem(e, e.kind, e.id, e.title, e.meta));
        }
        sidebar.append(list);
      }

      if (openTickets.length) {
        const gh = element('div', '', 'wb-group-head');
        gh.append(element('span', t('plan.groupTickets')), element('span', String(openTickets.length)));
        sidebar.append(gh);
        sidebar.append(paintListItem(null, 'tickets', 'tickets', bi('勾选单任务复制编排指令', 'Select Tickets to Plan'), openTickets.length + bi(' 项待处理', ' open')));
      }

      if (archivedEntries.length) {
        const fold = element('details', '', 'mcp-archive');
        if (sel && archivedEntries.some(e => e.kind === sel.kind && e.id === sel.id)) fold.open = true;
        const sum = element('summary', t('plan.archived') + ' · ' + archivedEntries.length);
        sum.dataset.testid = 'draft.archive';
        fold.append(sum);
        for (const e of archivedEntries) {
          fold.append(paintListItem(e, e.kind, e.id, e.title, e.meta));
        }
        sidebar.append(fold);
      }

      if (!sidebar.childElementCount) {
        renderEmptyWorkspace(
          container, project, inbox,
          () => { store.state.planSelection = { kind: 'brief', id: '' }; render(project); },
          () => { draftEditorState = null; store.state.planSelection = { kind: 'draft', id: '__new__' }; render(project); }
        );
        return;
      }

      layout.append(sidebar, workspace);
      container.replaceChildren(layout);

      try {
        if (!sel) {
          renderEmptyWorkspace(
            workspace, project, inbox,
            () => { store.state.planSelection = { kind: 'brief', id: '' }; render(project); },
            () => { draftEditorState = null; store.state.planSelection = { kind: 'draft', id: '__new__' }; render(project); }
          );
        } else if (sel.kind === 'brief') {
          await renderBriefDetail(workspace, project, sel.id, info, () => render(project));
        } else if (sel.kind === 'draft') {
          await renderDraftDetail(workspace, project, sel.id, info, runs, () => render(project), drafts, briefs);
        } else if (sel.kind === 'run') {
          await renderRunDetail(workspace, project, sel.id, info, () => render(project), drafts, runs);
        } else if (sel.kind === 'tickets') {
          renderTicketsWorkspace(workspace, project, openTickets);
        }
      } catch (err) {
        if (requestId === version) workspace.replaceChildren(element('div', err.message, 'wb-card'));
      }
    } catch (e) {
      if (requestId === version) container.replaceChildren(element('div', e.message, 'wb-empty'));
    }
  }

  return { render, stopPoll };
}
