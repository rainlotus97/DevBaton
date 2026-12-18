// Exercise only the panel with local in-memory MCP responses. No agents, GitHub, or external project.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
const { serve, tool, record } = require('../mcp.cjs');
const { panel } = require('../panel.cjs');
const { validateBaseline } = require('../requirements.cjs');
const { drafts } = require('./demo/draft.cjs');

async function verifyTaskEditing(page, parseForm) {
  const added = page.locator('.planned-task[data-task="task-2"]');
  const prior = page.locator('.planned-task[data-task="settings"]');
  const order = async () => (await parseForm()).tasks.map(item => item.id);
  const menu = name => page.getByRole('menuitem', { name, exact: true });
  const original = ['settings', 'task-2'];
  const moved = ['task-2', 'settings'];
  await added.locator('.row-grip').dragTo(prior);
  assert.deepEqual(await order(), moved);
  await added.locator('.row-grip').press('Alt+ArrowDown');
  assert.deepEqual(await order(), original);
  await added.locator('.task-title').click({ button: 'right' });
  await menu('上移').click();
  assert.deepEqual(await order(), moved);
  await added.locator('.row-menu').press('Enter');
  await page.keyboard.press('Escape');
  assert.ok(await added.locator('.row-menu').evaluate(el => document.activeElement === el));
  await added.locator('.row-menu').click();
  await menu('下移').click();
  assert.deepEqual(await order(), original);
  const test = page.locator('[data-case="case-2"]');
  const steps = test.locator('.step-row');
  const stepData = async () => (await parseForm()).cases.find(item => item.id === 'case-2').steps;
  const id = steps.first().getByLabel('控件标识');
  assert.deepEqual(await id.evaluate(el => [...el.list.options].map(o => o.value)), ['save', 'current']);
  await id.fill('new-stable-id');
  await steps.first().locator('select').selectOption('visible');
  assert.deepEqual(await stepData(), [{ action: 'visible', testId: 'new-stable-id' }]);
  await test.getByRole('button', { name: '＋ 操作' }).click();
  await steps.last().getByLabel('控件标识').fill('save');
  await steps.last().locator('.row-menu').press('Shift+F10');
  await menu('上移').click();
  assert.deepEqual(await stepData(), [{ action: 'click', testId: 'save' }, { action: 'visible', testId: 'new-stable-id' }]);
  assert.deepEqual(await test.locator('.step-kind').allTextContents(), ['操作', '断言']);
  await steps.first().locator('.row-menu').click();
  await menu('复制此步骤').click();
  assert.equal((await stepData()).length, 3);
  await steps.nth(1).locator('.row-menu').click();
  await menu('移除步骤').click();
  assert.equal((await stepData()).length, 2);
  await test.getByRole('button', { name: 'case-2 用例操作' }).click();
  await menu('复制为自定义用例').click();
  const duplicate = (await parseForm()).cases.at(-1);
  assert.equal(duplicate.owner, 'task-2');
  assert.deepEqual(duplicate.steps, await stepData());
  await page.getByRole('button', { name: duplicate.id + ' 用例操作' }).click();
  await menu('删除用例').click();
  assert.equal((await parseForm()).cases.some(row => row.id === duplicate.id), false);
}

async function verify() {
  const base = 'a'.repeat(40);
  const { original, evolved } = drafts(base);
  const config = { project: evolved.project, platform: 'web', profile: 'local', agents: { demo: {}, handoff: {} },
    requiredChecks: ['build', 'functional', 'review'] };
  const policy = { concurrency: 2, maxRepairs: 2, maxMinutes: 120, maxAttempts: 60, fallbackAgents: [] };
  const packet = {
    acceptanceKey: 'key-1', actions: ['local'], round: 1, previewAvailable: true, behaviors: evolved.behaviors,
    cases: evolved.cases.map(row => ({ ...row, status: 'PASS' })),
    checks: config.requiredChecks.map(check => ({ check, status: 'PASS' }))
  };
  const run = { id: 'demo', draftId: 'sample', profile: 'local', policy, attempts: 3, canRetest: true, revision: base, candidateSha: base, platform: 'web', title: evolved.title,
    order: ['settings'], units: { settings: { state: 'PASS', attempts: [] } }, tasks: evolved.tasks, jobs: {}, events: [],
    evidence: packet.checks, requiredChecks: config.requiredChecks, phase: 'awaiting_acceptance', acceptance: packet };
  let started = false;
  let starts = 0;
  let validatedAuto;
  let requestedAuto;
  let version = 2, saved = evolved;
  const schedules = [];
  const library = { source: { repository: 'openharmony-settings', path: 'test/page-cases.json', commit: base, sha256: '1'.repeat(64) },
    cases: require('./arkui-pilot/test/page-cases.json').cases };
  const nativeExample = { ...original, project: 'openharmony-settings', platform: 'arkui', title: 'OpenHarmony · 告警设置与重启保存',
    cases: [{ ...library.cases[0], pageSource: { ...library.source, caseId: library.cases[0].id }, check: 'functional', owner: 'settings' }] };
  let retests = 0;
  let published = 0;
  const machineChecks = ['build', 'functional'];
  const testIds = [{ id: 'save', kind: 'button', label: '保存' }, { id: 'current', kind: 'text', label: '当前模式' }];
  const actions = {
    list_drafts: () => ({ drafts: [{ id: 'sample', title: saved.title, version, project: config.project, platform: config.platform, baseSha: base }] }),
    list_components: () => ({ bundles: [] }),
    get_test_ids: () => ({ items: testIds, baseSha: base }),
    project_info: () => ({ ...config, hasTestIds: true, baseSha: base, agents: Object.keys(config.agents), policy, defaultAgent: 'demo', reviewAgent: 'demo',
      testChecks: machineChecks, caseChecks: ['functional'], checkModes: config.checkModes || { build: 'command', functional: 'web' } }),
    example_tasks: () => nativeExample,
    create_draft: ({ draft }) => {
      assert.deepEqual(draft, nativeExample);
      saved = draft;
      return { draftId: 'sample', draftVersion: ++version, draft };
    },
    get_page_cases: ({ baseSha }) => { assert.equal(baseSha, base); return library; },
    test_draft: args => {
      assert.deepEqual(args, { draftId: 'sample', version, baseSha: base });
      started = true;
      Object.assign(run, { platform: 'arkui', testOnly: true, profile: 'candidate', phase: 'test', paused: true, canRetest: true,
        requiredChecks: machineChecks, qualityChecks: [], preflightEvidence: [], title: nativeExample.title, autoDraftPR: false,
        hold: { code: 'DEVICE_UNAVAILABLE', stage: 'test', status: 'UNAVAILABLE' }, excluded: [],
        evidence: [{ check: 'build', status: 'PASS', metrics: { durationMs: 1500, peakRssMiB: 330.7, size: 4096 },
          hap: { type: 'application/vnd.openharmony.hap', sha256: 'b'.repeat(64) } },
          { check: 'functional', status: 'UNAVAILABLE', category: 'DEVICE_UNAVAILABLE', summary: '尚未选择设备' }] });
      delete run.pr;
      return run;
    },
    list_runs: () => ({ runs: started ? [run] : [] }),
    get_draft: ({ version: selected }) => ({ draftId: 'sample', draftVersion: selected || version, draft: selected === 1 ? original : saved }),
    update_draft: args => {
      assert.equal(args.version, version);
      saved = args.draft;
      return { draftId: 'sample', draftVersion: ++version, draft: saved };
    },
    validate_draft: ({ autoDraftPR, draft }) => {
      validatedAuto = autoDraftPR;
      return { ...config, agents: Object.keys(config.agents), revision: base, order: run.order, planHash: base,
        excluded: draft.tasks.filter(task => task.execution?.mode === 'skip').map(task => task.id), policy };
    },
    approve_and_start: ({ planHash, autoDraftPR }) => {
      assert.equal(planHash, base);
      requestedAuto = autoDraftPR;
      started = true;
      starts++;
      return run;
    },
    schedule_task: ({ runId, unitId, mode, notBefore }) => {
      assert.equal(runId, 'demo');
      assert.equal(unitId, 'settings');
      schedules.push({ mode, notBefore });
      run.units.settings.execution = { mode, notBefore };
      run.waiting = mode === 'manual' ? { manual: [unitId], scheduled: [] } :
        mode === 'scheduled' ? { manual: [], scheduled: [unitId], nextAt: notBefore } : undefined;
      return run;
    },
    run_status: () => ({ ...run, tick: Date.now() }),
    start_preview: () => ({ url: 'http://127.0.0.1:'+candidate.address().port+'/' }),
    retest_candidate: args => {
      assert.equal(args.runId, run.id);
      assert.equal(args.candidateSha, base);
      assert.equal(args.acceptanceKey, run.acceptance?.acceptanceKey);
      retests++;
      if (run.acceptance) {
        run.acceptance.round++;
        run.acceptance.acceptanceKey = 'key-retest';
      }
      return run;
    },
    reassign: ({ unitId, agent }) => {
      assert.equal(unitId, 'settings');
      assert.equal(agent, 'handoff');
      run.units.settings.agent = agent;
      run.units.settings.state = 'READY';
      return run;
    },
    stop_attempt: ({ runId, jobId }) => {
      assert.equal(runId, 'demo');
      assert.equal(jobId, 'active-attempt');
      assert.equal(run.paused, true);
      delete run.jobs[jobId];
      run.units.settings = { state: 'HELD', attempts: [{ result: { worktree: '/tmp/example-worktree' } }] };
      return run;
    },
    pause_run: () => { run.paused = true; return run; },
    resume_run: () => { run.paused = false; return run; },
    request_changes: ({ caseId, feedback }) => {
      assert.equal(caseId, 'stale-save-protected');
      assert.equal(feedback, '保留选择');
      packet.round++;
      packet.acceptanceKey = 'key-2';
      return run;
    },
    accept_candidate: ({ acceptanceKey, action }) => {
      if (action === 'draft_pr') published++;
      assert.equal(acceptanceKey, 'key-retest');
      assert.equal(action, 'local');
      run.phase = 'complete';
      run.decision = { action };
      delete run.acceptance;
      return run;
    }
  };
  const tools = Object.fromEntries(Object.entries(actions).map(([key, call]) => [key, tool(key, record, call)]));
  const candidate = require('node:http').createServer((req,res)=>res.end('Candidate ready'));
  candidate.listen(0,'127.0.0.1');
  await once(candidate,'listening');
  const server = serve('panel-test', tools, { port: 0, panel: panel(config) });
  let browser, page;
  try {
    await once(server, 'listening');
    browser = await require('../../packages/verifier/playwright-collector').launchBrowser(chromium);
    page = await browser.newPage({ viewport: { width: 1400, height: 940 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    let allowDialog = true;
    let lastDialog = '';
    page.on('dialog', dialog => {
      lastDialog = dialog.message();
      return allowDialog ? dialog.accept() : dialog.dismiss();
    });
    page.on('pageerror', error => errors.push(error.message));
    const completeAction = async (name, action) => {
      const [response] = await Promise.all([
        page.waitForResponse(reply => {
          const request = reply.request();
          return reply.url().endsWith('/mcp') && request.method() === 'POST' && request.postDataJSON()?.params?.name === name;
        }),
        action()
      ]);
      const result = (await response.json()).result;
      assert.ok(!result.isError, result.content[0]?.text);
    };
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const fit = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.goto('http://127.0.0.1:' + server.address().port + '/?draft=sample');
    await click('查看上一版');
    await page.getByText('相对第 1 版的改动').waitFor();
    await click('校验并预览');
    await fit();
    assert.equal(validatedAuto, undefined);
    await click('确认并执行');
    await page.getByTestId('accept.preview').waitFor();
    assert.equal(await page.getByText('本次不可提交', { exact: true }).count(),0);
    assert.equal(await page.locator('#detail .run-summary').isVisible(),false);
    assert.equal(requestedAuto, undefined);
    await click('打开在线预览');
    await page.getByTestId('preview.candidate').waitFor();
    await fit();
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByTestId('accept.checks').click();
    await click('选择测试范围');
    await page.locator('#test-brief li').first().waitFor();
    assert.equal(await page.locator('#test-source').inputValue(), 'sample');
    await fit();
    await page.locator('#test-runs button').first().click();
    await page.getByTestId('preview.candidate').waitFor();
    await page.getByText('退回修复或调整需求').click();
    await page.getByLabel('退回用例').selectOption('stale-save-protected');
    await page.getByLabel('退回原因').fill('保留选择');
    await page.waitForTimeout(1800);
    await fit();
    await click('按用例退回修复');
    await page.getByText('第 2 轮交付').waitFor();
    assert.equal(await page.getByRole('button', { name: '通过并创建 Draft PR' }).count(), 0);
    if (!await page.locator('#detail .run-tests').isVisible()) await page.getByTestId('accept.checks').click();
    await click('重新测试此提交');
    await page.getByText('第 3 轮交付').waitFor();
    assert.equal(retests, 1);
    assert.match(lastDialog, /当前验收将失效/);
    await page.locator('.acceptance[data-key="key-retest"]').waitFor();
    await click('验收通过，保留本地');
    await page.getByTestId('accept.confirm').click();
    await page.locator('.review-summary').getByText('已验收并保留本地提交').waitFor();
    await page.getByTestId('accept.timeline').click();
    await page.getByTestId('archive.timeline').waitFor();
    const visit = async () => {
      await page.goto('http://127.0.0.1:' + server.address().port + '/?run=demo');
      await page.locator('.run-summary').waitFor({ state:'attached' });
    };
    delete run.decision;
    Object.assign(run, { testOnly: true, profile: 'candidate', phase: 'complete', requiredChecks: machineChecks });
    await visit();
    await page.getByText('仅测试模式只检查已选提交，不开发、不推送。').waitFor();
    await completeAction('retest_candidate', () => click('重新测试此提交'));
    assert.equal(retests, 2);
    await fit();
    run.requiredChecks = config.requiredChecks;
    run.profile = 'local';
    run.phase = 'develop';
    run.testOnly = run.canRetest = false;
    run.units.settings = { state: 'READY', attempts: [], execution: { mode: 'manual' } };
    run.waiting = { manual: ['settings'], scheduled: [] };
    await visit();
    await page.locator('.next-step').getByText(/等待你放行/).waitFor();
    await completeAction('schedule_task', () => click('放行此任务'));
    await completeAction('schedule_task', () => click('改为等我放行'));
    const schedule = page.locator('.reschedule');
    await schedule.getByText('预约执行', { exact: true }).click();
    await schedule.getByLabel('settings 预约时间').fill('2099-05-07T12:30');
    await page.waitForTimeout(1650);
    await completeAction('schedule_task', () => click('保存预约'));
    await schedule.getByText('调整预约', { exact: true }).waitFor();
    assert.deepEqual(schedules.map(entry => entry.mode), ['auto', 'manual', 'scheduled']);
    assert.equal(schedules[2].notBefore, await page.evaluate(() => new Date('2099-05-07T12:30').toISOString()));
    await fit();
    await completeAction('schedule_task', () => click('取消预约并自动执行'));
    run.jobs['active-attempt'] = { unit: 'settings', state: 'RUNNING' };
    run.units.settings = { state: 'RUNNING', attempts: [] };
    await visit();
    await completeAction('pause_run', () => click('暂停后续派发'));
    await page.getByRole('button', { name: '恢复派发' }).waitFor();
    await completeAction('stop_attempt', () => click('停止当前尝试'));
    await page.getByText('/tmp/example-worktree', { exact: true }).waitFor();
    await fit();
    await page.getByLabel('接力 Agent').selectOption('handoff');
    await completeAction('reassign', () => click('指定接力'));
    assert.equal(run.paused, true);
    await completeAction('resume_run', () => click('恢复派发'));
    assert.equal(run.units.settings.agent, 'handoff');
    assert.equal(run.paused, false);
    run.hold = { code: 'QUOTA', agent: 'demo', units: ['settings'] };
    run.quotaAgents = ['demo'];
    run.paused = true;
    run.units.settings.state = 'HELD';
    await visit();
    await page.getByText('额度不足的执行器 · demo').waitFor();
    await page.getByLabel('接力 Agent').selectOption('handoff');
    await completeAction('reassign', () => click('指定接力'));
    assert.ok(run.paused);
    await completeAction('resume_run', () => click('恢复派发'));
    delete run.hold;
    delete run.quotaAgents;
    config.profile = run.profile = 'delivery';
    config.github = { api: 'http://127.0.0.1:1234', testRemote: 'local' };
    run.phase = 'awaiting_acceptance';
    run.acceptance = { ...packet, actions: ['local', 'draft_pr'], repository: 'demo/test', target: 'main' };
    allowDialog = false;
    await visit();
    await page.getByTestId('evidence.toggle').click();
    await page.getByText('仅本机演练，不会推送到 GitHub。').waitFor();
    await click('通过并模拟创建 Draft PR');
    assert.match(lastDialog, /本机模拟/);
    assert.equal(published, 0);
    await fit();
    delete config.github;
    await visit();
    await click('通过并创建 Draft PR');
    assert.ok(lastDialog.includes('demo/test → main') && lastDialog.includes(base));
    assert.equal(published, 0);
    // The next scenario edits an unstarted draft. The preceding approval fixture
    // would correctly lock its task editor and prevent a second dispatch.
    started = false;
    Object.assign(config, { allowAutoDraftPR: true, repository: 'demo/test', target: 'main', qualityChecks: ['build'] });
    await page.goto('http://127.0.0.1:' + server.address().port + '/?draft=sample');
    const optIn = page.locator('#auto-draft-pr');
    assert.equal(await optIn.isChecked(), false);
    if(!await page.locator('#form-fields').isVisible())await page.getByText('编辑需求、任务与验收用例',{exact:true}).click();
    await click('＋ 添加任务');
    const parseForm = async () => JSON.parse(await page.locator('#draft-json').inputValue());
    assert.equal((await parseForm()).tasks.length, 2);
    allowDialog = true;
    await verifyTaskEditing(page, parseForm);
    await page.getByLabel('本次执行 task-2').uncheck();
    assert.equal((await parseForm()).tasks[1].execution.mode, 'skip');
    allowDialog = true;
    await click('删除任务');
    assert.deepEqual(await parseForm(), evolved);
    await page.getByText('拆分任务', { exact: true }).click();
    await page.getByLabel('settings 拆分方式').selectOption('reject-stale-save');
    await click('确认拆分');
    const child = page.locator('#form-fields [data-task="task-2"]');
    await child.getByLabel('允许修改的文件').fill('src/alert-view.js');
    await page.getByLabel('task-2 执行方式').selectOption('scheduled');
    await page.getByLabel('task-2 预约时间').fill('2099-05-07T12:30');
    await page.getByLabel('settings 执行方式').selectOption('manual');
    const split = await parseForm();
    assert.equal(split.tasks[1].execution.notBefore, schedules[2].notBefore);
    assert.equal(split.tasks[0].execution.mode, 'manual');
    assert.equal(split.cases[1].owner, 'task-2');
    assert.deepEqual(split.tasks[1].dependsOn, ['settings']);
    validateBaseline(split);
    await page.getByLabel('本次执行 task-2').uncheck();
    await fit();
    await completeAction('update_draft', () => click('保存草案'));
    await click('校验并预览');
    await page.getByText('本次跳过 task-2').waitFor();
    await optIn.check();
    assert.ok(await page.locator('#draft-start').isDisabled());
    await click('校验并预览');
    await page.locator('#draft-start:enabled').waitFor();
    assert.equal(validatedAuto, true);
    allowDialog = false;
    await click('确认并执行');
    assert.match(lastDialog, /自动推送.*GitHub/);
    assert.ok(lastDialog.includes('demo/test → main'));
    assert.equal(starts, 1);
    delete run.acceptance;
    Object.assign(run, { phase: 'preflight', autoDraftPR: true, repository: 'demo/test', target: 'main',
      qualityChecks: ['build'], preflightEvidence: [], evidence: [], excluded: ['task-2'] });
    allowDialog = true;
    await completeAction('approve_and_start', () => click('确认并执行'));
    await page.locator('.run-controls').getByText(/正在检查开工基线/).waitFor();
    assert.equal(requestedAuto, base);
    assert.equal(starts, 2);
    assert.equal(await optIn.isChecked(), false);
    run.preflightEvidence = [{ check: 'build', status: 'PASS', summary: '基线分数 85' }];
    run.evidence = packet.checks.map(row => row.check === 'build' ? { ...row, summary: '候选分数 96' } : row);
    run.phase = 'complete';
    run.pr = { url: 'http://127.0.0.1:1234/pull/1', number: 1 };
    await visit();
    await page.getByText('基线分数 85', { exact: true }).waitFor();
    await page.getByText('候选分数 96', { exact: true }).waitFor();
    await page.locator('.pr-status').getByText(/请在 PR 中人工复核/).waitFor();
    await fit();
    config.demo = true;
    const home = 'http://127.0.0.1:' + server.address().port;
    await page.goto(home + '/#pr');
    await page.locator('.pr-status').getByText(/请在 PR 中人工复核/).waitFor();
    await page.goto(home + '/#review');
    await page.locator('[data-source^="review:"]').first().waitFor();
    await page.goto(home);
    await page.locator('#resume h2').waitFor();
    assert.equal(await page.locator('#ohos-entry,#peer').count(), 0);
    const navigation = await page.locator('#tabs').innerText();
    await fit();
    Object.assign(config, { demo: false, project: nativeExample.project, profile: 'candidate', platform: 'arkui', isOpenHarmonyPilot: true,
      hasCaseLibrary: true, hasExampleTasks: true, nativeCaseChecks: ['functional'], arkuiDevice: '', requiredChecks: machineChecks,
      checkModes: { build: 'arkui-build', functional: 'arkui' }, agents: {}, allowAutoDraftPR: false, qualityChecks: [] });
    saved = nativeExample;
    started = false;
    await page.goto(home);
    await click('新建示例');
    assert.equal(await page.locator('#tabs').innerText(), navigation);
    await page.locator('#ohos-test').waitFor();
    assert.equal(await page.locator('#draft-start').isVisible(), false);
    await page.locator('#case-library summary').click();
    await click('解除用例关联');
    await page.locator('#fields summary').click();
    assert.equal(await page.locator('.step-row select').nth(6).inputValue(), 'relaunch');
    assert.equal(await page.locator('.step-row').nth(6).locator('input').count(), 0);
    assert.equal(await page.locator('.step-row option[value=go]').count(), 0);
    await click('读取页面用例');
    await page.locator('#case-steps').getByText('重启应用', { exact: true }).waitFor();
    await click('使用这条用例');
    assert.deepEqual((await parseForm()).cases[0], nativeExample.cases[0]);
    assert.ok(await page.locator('.step-row select').first().isDisabled());
    await fit();
    if (await page.locator('#draft-save').isEnabled()) await completeAction('update_draft', () => click('保存草案'));
    await click('去测试当前版本');
    await page.locator('#arkui-test-guide').getByText('尚未指定测试设备').waitFor();
    await completeAction('test_draft', () => click('运行测试'));
    await page.locator('.run-tests .badge.PASS').filter({ hasText: 'HAP 构建' }).waitFor();
    await page.locator('.run-tests .badge.UNAVAILABLE').filter({ hasText: '设备页面测试 · 设备不可用' }).waitFor();
    assert.equal(await page.locator('.run-tests .badge.PASS').count(), 1);
    assert.equal(await page.locator('.hap-digest').textContent(), 'b'.repeat(64));
    assert.match(await page.locator('.hap-metrics').textContent(), /Hvigor 构建耗时 1,500 ms · 构建峰值 RSS 330.7 MiB · HAP 大小 4 KiB/);
    assert.equal(await page.locator('.acceptance').count(), 0);
    await fit();
    await click('查看设备接入步骤');
    assert.match(await page.locator('#arkui-setup').innerText(), /hdc list targets/);
    await fit();
    Object.assign(config, { isOpenHarmonyPilot: false, hasExampleTasks: false, arkuiDevice: 'test-device-1' });
    await visit();
    await page.locator('.run-tests summary').filter({ hasText: '接入设备与复测' }).click();
    await page.locator('.run-tests').getByText(/原设备 test-device-1/).waitFor();
    await completeAction('retest_candidate', () => click('重新测试此提交'));
    assert.equal(retests, 3);
    assert.equal(starts, 2);
    assert.deepEqual(errors, []);
    console.log('Panel verified at 1400px and 360px');
  } catch (error) {
    if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(0, 1600));
    throw error;
  } finally {
    await browser?.close();
    candidate.closeAllConnections(); candidate.close();
    server.closeAllConnections();
    server.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
