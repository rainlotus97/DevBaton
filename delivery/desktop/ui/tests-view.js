import { t, bi, formatStamp, labelCheck, labelUnitState, runDisplayStatus } from './i18n.js';
import { requestJson, downloadBase64File } from './api.js';

export function createTestsView({ $, element, call, wf, go, store }) {
  let version = 0;

  async function render(project) {
    const requestId = ++version;
    const container = $('deliveryContent');
    $('testKit').hidden = false;
    $('deliveryScope').hidden = !project;
    $('deliveryRefresh').onclick = () => $('refresh').click();

    if (!project) {
      container.replaceChildren();
      return;
    }

    const inbox = project.profile === 'inbox';
    $('connection').textContent = project.example ? t('project.demo')
      : !project.online ? t('project.offline')
      : inbox ? t('project.inbox')
      : project.profile === 'candidate' ? t('project.candidate')
      : t('project.connected');

    if (!project.online) {
      container.replaceChildren(element('div', t('home.offline'), 'wb-empty'));
      return;
    }

    container.replaceChildren(element('p', t('common.loading'), 'wb-sub'));
    try {
      const snap = inbox
        ? { info: null, drafts: [], runs: [] }
        : await wf.snapshot(project.id, { includeBriefs: false }).catch(() => ({ info: null, drafts: [], runs: [] }));
      if (requestId !== version) return;

      const { info, drafts, runs } = snap;

      if (!drafts.length) {
        const empty = element('div', '', 'wb-empty');
        empty.append(
          element('h2', t('tests.title')),
          element('p', inbox
            ? bi('独立项目可在此导出 UI 测试代码，或接入本地仓库后自动运行黑盒用例与导出 .xlsx 测试单。', 'Standalone projects can export UI test code here, or connect a local Git repo to run automated checks and export .xlsx.')
            : t('tests.empty'))
        );
        const bar = element('div', '', 'wb-actions');
        const goPlan = element('button', bi('前往任务编排', 'Open Planning'), 'primary');
        goPlan.onclick = () => go('plan', project.id);
        const goTask = element('button', t('home.newTask'));
        goTask.onclick = () => go('task', project.id);
        bar.append(goPlan, goTask);
        empty.append(bar);
        container.replaceChildren(empty);
        return;
      }

      const card = element('section', '', 'wb-card');
      const sourceSel = document.createElement('select');
      for (const d of drafts) {
        sourceSel.append(new Option(d.title + ' (v' + d.version + ')', d.id));
      }
      const headBar = element('div', '', 'wb-card-head');
      const leftLabel = document.createElement('label');
      leftLabel.style.display = 'flex';
      leftLabel.style.alignItems = 'center';
      leftLabel.style.gap = '8px';
      leftLabel.append(element('strong', bi('选择草案：', 'Draft: ')), sourceSel);
      const envMeta = element('small', [
        info?.baseSha && (bi('基线 ', 'HEAD ') + info.baseSha.slice(0, 10)),
        ...(info?.testChecks || []).map(c => labelCheck(c, info))
      ].filter(Boolean).join(' · '), 'wb-sub');
      headBar.append(leftLabel, envMeta);

      const toolBar = element('div', '', 'wb-actions');
      const statusMsg = element('small', '', 'wb-sub');
      const blankBtn = element('button', t('tests.exportBlank'));
      const resBtn = element('button', t('tests.exportResults'));
      const uiBtn = element('button', t('tests.exportUi'));
      const runBtn = element('button', t('tests.runHead'), 'primary');
      runBtn.disabled = !info?.baseSha;
      toolBar.append(blankBtn, resBtn, uiBtn, runBtn, statusMsg);

      const summaryBar = element('div', '', 'wb-summary-bar');
      const caseList = element('div', '');
      const runsBox = element('div', '', 'wb-col');
      card.append(headBar, toolBar, summaryBar, caseList);

      async function loadDraftCases(draftId) {
        const subToken = ++version;
        caseList.replaceChildren(element('p', t('common.loading'), 'wb-sub'));
        const meta = drafts.find(d => d.id === draftId);
        const [full, stored] = await Promise.all([
          wf.invoke(project.id, 'get_draft', { draftId }).catch(async () => {
            try {
              const flow = await requestJson('/delivery-flow', { projectId: project.id, draftId, version: meta?.version || 1 });
              return {
                draftId, draftVersion: meta?.version || 1,
                draft: {
                  title: meta?.title || draftId,
                  tasks: (flow.tasks || []).map(x => ({ id: x.id, title: x.title })),
                  cases: (flow.tasks || []).flatMap(x => (x.cases || []).map(c => ({ ...c, owner: x.id })))
                }
              };
            } catch {
              return { draftId, draftVersion: meta?.version || 1, draft: { title: meta?.title || draftId, tasks: [], cases: [] } };
            }
          }),
          requestJson('/case-results', { projectId: project.id, draftId, action: 'get' }).catch(() => ({ results: {} }))
        ]);
        if (subToken !== version) return;

        const cases = (full.draft?.cases || []).filter(c => {
          const ownerTask = full.draft?.tasks?.find(t => t.id === c.owner);
          return ownerTask?.execution?.mode !== 'skip';
        });
        const verdicts = stored.results || {};
        const latestRun = runs.find(r => r.draftId === draftId && r.draftVersion === full.draftVersion)
          || runs.find(r => r.draftId === draftId);
        let runDetail = null;
        if (latestRun) {
          runDetail = await wf.invoke(project.id, 'run_status', { runId: latestRun.id }).catch(() => null);
          if (subToken !== version) return;
        }

        const refreshSummary = () => {
          let pass = 0, fail = 0, block = 0, pending = 0;
          for (const c of cases) {
            const s = verdicts[c.id]?.status;
            if (s === 'PASS') pass++;
            else if (s === 'FAIL') fail++;
            else if (s === 'BLOCK') block++;
            else pending++;
          }
          const gate = fail > 0 ? bi('存在 FAIL 需修改', 'Has FAIL')
            : (pass + block > 0 && pending === 0) ? bi('PASS + BLOCK 可通过', 'Ready (PASS+BLOCK)')
            : bi('待测试', 'Pending');
          summaryBar.textContent = bi(
            '汇总：' + pass + ' 通过 · ' + block + ' 阻塞 · ' + fail + ' 失败 · ' + pending + ' 未测（' + gate + '）',
            'Summary: ' + pass + ' PASS · ' + block + ' BLOCK · ' + fail + ' FAIL · ' + pending + ' Pending (' + gate + ')'
          );
        };
        refreshSummary();

        const runExport = async (mode, btn) => {
          btn.disabled = true;
          statusMsg.textContent = bi('正在生成 .xlsx…', 'Exporting .xlsx…');
          try {
            const res = await requestJson('/export-xlsx', { projectId: project.id, draftId, runId: latestRun?.id, mode });
            downloadBase64File(res);
            statusMsg.textContent = bi('已导出 ', 'Exported ') + res.filename + ' (' + res.count + ')';
          } catch (e) {
            statusMsg.textContent = e.message;
          } finally {
            btn.disabled = !cases.length;
          }
        };
        blankBtn.disabled = !cases.length;
        resBtn.disabled = !cases.length;
        blankBtn.onclick = () => runExport('blank', blankBtn);
        resBtn.onclick = () => runExport('with_results', resBtn);

        uiBtn.onclick = () => {
          const rows = cases.filter(r => r.steps?.length).map(({ id, expected, steps }) => ({ id, expected, steps }));
          if (rows.length) {
            $('caseInput').value = JSON.stringify({ cases: rows }, null, 2);
            $('exportSummary').textContent = bi('已带入 ', 'Loaded ') + rows.length + bi(' 条用例，请选择导出格式。', ' cases. Choose output format.');
          } else {
            $('caseInput').value = '';
            $('exportSummary').textContent = '';
          }
          $('testKit').click();
        };

        runBtn.onclick = async () => {
          if (!info?.baseSha) return;
          runBtn.disabled = true;
          statusMsg.textContent = bi('正在启动当前提交测试…', 'Starting test run…');
          try {
            const run = await wf.invoke(project.id, 'test_draft', {
              draftId, version: full.draftVersion, baseSha: info.baseSha
            });
            store.state.planSelection = { kind: 'run', id: run.id };
            go('plan', project.id);
          } catch (e) {
            statusMsg.textContent = e.message;
            runBtn.disabled = false;
          }
        };

        caseList.replaceChildren();
        if (!cases.length) {
          caseList.append(element('p', bi('当前草案暂无用例。', 'No cases in this draft.'), 'wb-sub'));
        }
        for (const c of cases) {
          const det = document.createElement('details');
          det.className = 'wb-case-item';
          const sum = document.createElement('summary');
          const saved = verdicts[c.id];
          const autoCase = runDetail?.evidence?.findLast(e => e.check === c.check)?.cases?.find(item => item.id === c.id);
          sum.append(element('span', c.id + ' · ' + (c.expected || bi('待补充预期结果', 'No expected text'))));
          if (autoCase?.status) sum.append(element('span', bi('机测 ', 'Auto ') + labelUnitState(autoCase.status), 'wb-pill'));
          const manualBadge = element('span', saved?.status || '', 'wb-pill' + (saved?.status === 'FAIL' ? ' danger' : ''));
          manualBadge.hidden = !saved?.status;
          sum.append(manualBadge, element('small', labelCheck(c.check, info) + (c.steps?.length ? ' · ' + c.steps.length + bi(' 步', ' steps') : '')));
          det.append(sum);

          if (c.steps?.length) {
            const ol = element('ol', '', 'wb-step-list');
            for (const s of c.steps) {
              const li = document.createElement('li');
              li.append(element('code', s.action));
              if (s.testId || s.path) li.append(' ', element('code', s.testId || s.path));
              if (s.value !== undefined) li.append(' ', element('strong', String(s.value)));
              ol.append(li);
            }
            det.append(ol);
          }

          const bar = element('div', '', 'wb-verdict');
          const sel = document.createElement('select');
          for (const [val, lbl] of [['', bi('未测', 'Pending')], ['PASS', 'PASS'], ['FAIL', 'FAIL'], ['BLOCK', 'BLOCK']]) {
            sel.append(new Option(lbl, val, false, saved?.status === val));
          }
          const remark = document.createElement('input');
          remark.placeholder = bi('备注（BLOCK/FAIL 必填原因）', 'Remark (required for BLOCK/FAIL)');
          remark.value = saved?.remark || '';
          const rowMsg = element('small', '', 'wb-sub');
          const saveBtn = element('button', bi('保存打标', 'Save Verdict'), 'subtle');
          saveBtn.onclick = async () => {
            saveBtn.disabled = true;
            rowMsg.textContent = bi('保存中…', 'Saving…');
            try {
              const res = await requestJson('/case-results', {
                projectId: project.id, draftId, action: 'set', caseId: c.id, status: sel.value, remark: remark.value
              });
              Object.assign(verdicts, res.results);
              if (!sel.value) delete verdicts[c.id];
              const next = verdicts[c.id];
              manualBadge.hidden = !next?.status;
              manualBadge.textContent = next?.status || '';
              manualBadge.className = 'wb-pill' + (next?.status === 'FAIL' ? ' danger' : '');
              refreshSummary();
              rowMsg.textContent = t('common.saved');
            } catch (e) {
              rowMsg.textContent = e.message;
            } finally {
              saveBtn.disabled = false;
            }
          };
          bar.append(sel, remark, saveBtn, rowMsg);
          det.append(bar);
          caseList.append(det);
        }

        // Recent runs for this draft or testOnly runs
        runsBox.replaceChildren();
        const relatedRuns = runs.filter(r => r.draftId === draftId || r.testOnly);
        if (relatedRuns.length) {
          const runCard = element('section', '', 'wb-card');
          runCard.append(element('div', '', 'wb-card-head'));
          runCard.firstChild.append(element('h3', t('tests.recentRuns')));
          const list = element('div', '', 'wb-list');
          for (const r of relatedRuns.slice(0, 10)) {
            const btn = element('button', '', 'wb-list-item');
            btn.append(
              element('b', (r.title || r.id) + (r.testOnly ? bi('（仅测试）', ' (Test-only)') : '')),
              element('small', [runDisplayStatus(r), r.candidateSha?.slice(0, 10), formatStamp(r.createdAt, r.updatedAt)].filter(Boolean).join(' · '))
            );
            btn.onclick = () => {
              store.state.planSelection = { kind: 'run', id: r.id };
              go('plan', project.id);
            };
            list.append(btn);
          }
          runCard.append(list);
          runsBox.append(runCard);
        }
      }

      sourceSel.onchange = () => loadDraftCases(sourceSel.value).catch(e => { statusMsg.textContent = e.message; });
      const wrap = element('div', '', 'wb-col');
      wrap.append(card, runsBox);
      container.replaceChildren(wrap);
      await loadDraftCases(sourceSel.value);
    } catch (e) {
      if (requestId === version) container.replaceChildren(element('div', e.message, 'wb-empty'));
    }
  }

  return { render };
}
