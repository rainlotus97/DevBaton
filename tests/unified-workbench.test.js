const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { launchBrowser } = require('../packages/verifier/playwright-collector');
const { serve, tool, record } = require('../delivery/mcp.cjs');
const { panel } = require('../delivery/panel.cjs');
const { bridge, session, uri, mimeType } = require('../delivery/desktop.cjs');
const { createRunner } = require('../delivery/runner.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { revisionFor, evidence } = require('../delivery/protocol.cjs');
const { traceFixture, passingCase } = require('./delivery-trace-fixture.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');

test('unified workbench embeds panel cleanly, hides duplicate nav/brand and active execution buttons, opens modals and fits 320px width', { timeout: 60000 }, async t => {
  const workspaceKey = 'a'.repeat(64);
  const fs = require('node:fs'), path = require('node:path');
  const modelsDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'db-role-sync-'));
  t.after(() => fs.rmSync(modelsDir, {recursive:true, force:true}));
  const modelPolicyFile = path.join(modelsDir,'roles.json');
  const frozen = {developer:{provider:'codex',model:'frozen-dev',effort:'high'}};
  const { original: sampleDraft } = drafts('b'.repeat(40));
  const poolDraft = { ...sampleDraft, origin: { briefId: 'brief-active' } };
  const activeRunId = 'run-' + 'c'.repeat(24);
  let runPhase = 'develop';
  const reviewSnapshot=()=>runPhase==='review'?{candidateSha:'e'.repeat(40)}:{};
  const decisions=[];
  const factoryReads=[];
  let previewStops=0;
  let draftVersion=1;
  let checks=['build','functional','qa','review'];
  const preview=bridge({previewProject:'sample',list:async()=>[
    {id:'sample',label:'Isolated candidate',profile:'inbox',online:true,preview:true}
  ],tasks:{call:()=>({items:[]})},resolve:async()=>({info:{profile:'inbox'}})},0);
  await once(preview,'listening');
  t.after(()=>{preview.closeAllConnections();preview.close()});
  const config = {
    project: 'devbaton', platform: 'web', profile: 'local',
    agents: { dev: {}, qa: {}, review: {} },
    defaultAgent: 'dev', qaAgent: 'qa', reviewAgent: 'review',
    requiredChecks: ['build', 'functional', 'qa', 'review']
  };
  const info = {
    ...config, workspaceKey, hasPlanning: true, baseSha: 'b'.repeat(40), hasTestIds: false,
    agents: ['dev', 'qa', 'review'], testChecks: ['build', 'functional'], caseChecks: ['functional'],
    checkModes: { build: 'command', functional: 'web' }, developmentAgents: ['dev'], qaAgents: ['qa'], reviewAgents: ['review'],
    policy: { concurrency: 2, maxAttempts: 32, maxRepairs: 3, maxMinutes: 90, fallbackAgents: [] }
  };
  const handlers = {
    start_preview: ({candidateSha})=>({url:'http://127.0.0.1:'+preview.address().port+'/?projectId=sample',candidateSha,simulation:true}),
    stop_preview: ()=>{previewStops++; return {stopped:true}},
    accept_candidate: input=>{decisions.push(input);return {ok:true};},
    project_info: () => info,
    read_run_artifact: ({runId,ref,offset})=>{
      factoryReads.push([runId,ref.sha256,offset]);
      const png=require('../packages/verifier/png-diff.js').encodePng(4,3,Buffer.alloc(48,255));
      return {offset,size:png.length,nextOffset:null,base64:png.toString('base64')};
    },
    list_runs: () => ({ runs: [{ id: activeRunId, title: poolDraft.title, draftId: 'draft-active', draftVersion: 1, phase: runPhase, paused: false, profile: 'local', round: 1, attempts: 0, requiredChecks: checks, ...reviewSnapshot() }] }),
    run_status: ({ runId }) => ({ id: runId, modelRoles:frozen, title: poolDraft.title, draftId: 'draft-active', draftVersion: 1, phase: runPhase, paused: false, profile: 'local', platform: 'web', round: 1, attempts: 0, revision: 'r'.repeat(64), requiredChecks: checks, qualityChecks: [], order: poolDraft.tasks.map(t => t.id), tasks: poolDraft.tasks, units: Object.fromEntries(poolDraft.tasks.map(t => [t.id, { state: runPhase === 'complete' ? 'PASS' : 'RUNNING', attempts: [] }])), evidence: [], jobs: {}, events: [], caseExpectations: [],
      ...(runPhase==='review'?{...reviewSnapshot(),requiredChecks:[...checks,'visual'],events:[
        {at:'2026-12-13T10:11:00Z',kind:'TESTED',data:{summary:'已完成按钮对比度检查'}}
      ],caseExpectations:[{id:'contrast',check:'functional',expected:'文字达到验收要求'}],evidence:[
        {check:'visual',status:'FAIL',candidateSha:'e'.repeat(40),visualDiff:{diffPercent:3.5,
          images:{aligned:{sha256:'1'.repeat(64),type:'image/png'},actual:{sha256:'2'.repeat(64),type:'image/png'}}}},
        {check:'functional',status:'PASS',candidateSha:'a'.repeat(40)},
        {check:'review',status:'PASS',candidateSha:'e'.repeat(40)}
      ]}:{}),
      ...(runPhase==='awaiting_acceptance'?{candidateSha:'e'.repeat(40),acceptance:{previewAvailable:true,acceptanceKey:'k'.repeat(64),actions:['local'],cases:[],behaviors:[]}}:{}) }),
    list_drafts: () => ({ drafts: [{ id: 'draft-active', title: poolDraft.title, version: draftVersion, briefId: 'brief-active', project: poolDraft.project, platform: poolDraft.platform, baseSha: poolDraft.baseSha, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' }] }),
    get_draft: () => ({ draftId: 'draft-active', draftVersion, draft: poolDraft, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' }),
    validate_draft: () => ({ revision: revisionFor(poolDraft), planHash: 'p'.repeat(64), order: poolDraft.tasks.map(t => t.id), policy: info.policy, requiredChecks: info.requiredChecks, qualityChecks: [], defaultAgent: 'dev', reviewAgent: 'review', dispatch: [] }),
    list_briefs: () => ({ briefs: [{ id: 'brief-active', title: poolDraft.title, version: 1, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' }], planners: [] }),
    list_components: () => ({ bundles: [] })
  };
  const tools = Object.fromEntries(Object.entries(handlers).map(([n, fn]) => [n, tool(n, record, fn)]));
  const wfServer = serve('unified-wf', tools, { port: 0, workspaceKey, panel: panel(config) });
  await once(wfServer, 'listening');
  const wfBase = 'http://127.0.0.1:' + wfServer.address().port;

  const projectList = [{ id: 'devbaton', label: 'DevBaton', profile: 'local', online: true }];
  const desk = bridge({
    list: async () => projectList,
    resolve: async id => {
      assert.equal(id, 'devbaton');
      return { ...projectList[0], base: wfBase, info:{...info,modelPolicyFile}, call: (name, args) => handlers[name](args || {}) };
    },
    tasks: { call: () => ({ items: [{ taskId: 'T-1234567890', title: '统一工作台验证', kind: 'task', status: 'open', version: 1, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' }], total: 1 }) }
  }, 0);
  await once(desk, 'listening');
  t.after(() => {
    desk.closeAllConnections(); desk.close();
    wfServer.closeAllConnections(); wfServer.close();
  });

  const browser = await launchBrowser(require('playwright-core').chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  // Exercise the standalone, unbound compatibility views. Bound startup is covered in desktop-workflows.
  const origin = 'http://127.0.0.1:' + desk.address().port;
  const unboundHome=origin+'/?view=home&projectId=devbaton';
  await page.goto(unboundHome);
  await page.getByTestId('workspace.home').waitFor();
  assert.equal(page.url(), unboundHome);
  assert.equal(await page.locator('#unifiedFrame').count(), 0);
  assert.equal(await page.locator('#planNav').isVisible(), true);
  assert.equal(await page.locator('#testsNav').isVisible(), true);
  assert.equal(await page.locator('#archiveNav').isVisible(), true);

  // Saving edits in one tab refreshes the project across tabs, without
  // relabelling an already approved run or persisting settings in the browser.
  const other = await page.context().newPage();
  other.setDefaultTimeout(8000);
  await other.goto(unboundHome);
  await other.getByTestId('roster.planner').filter({hasText:'Codex'}).waitFor();
  await other.getByTestId('workspace.more').click();
  await other.getByTestId('models.open').click();
  await other.getByTestId('models.advanced').click();
  await other.getByTestId('models.planner.model').waitFor();
  await page.getByTestId('workspace.more').click();
  await page.getByTestId('models.open').click();
  await page.getByTestId('models.summary').waitFor();
  assert.equal(await page.getByTestId('models.planner.model').isVisible(),false);
  await page.getByTestId('models.advanced').click();
  for(const role of ['planner','developer']){
    await page.getByTestId('models.'+role+'.provider.trigger').click();
    await page.locator('.uf-options [data-value="agy-cli"]').click();
    await page.getByTestId('models.'+role+'.model').fill('example-low');
  }
  await page.getByTestId('models.save').click();
  await page.getByTestId('models.status').filter({hasText:'已保存'}).waitFor();
  await page.getByTestId('models.cancel').click();
  await other.getByTestId('models.planner.provider.trigger').filter({hasText:'AGY CLI'}).waitFor();
  assert.equal(await other.getByTestId('models.planner.model').inputValue(),'example-low');
  await other.getByTestId('models.cancel').click();
  for(const tab of [page,other]){
    await tab.getByTestId('roster.planner').filter({hasText:'AGY CLI · example-low · low'}).waitFor();
    assert.match(await tab.getByTestId('roster.developer').innerText(), /frozen-dev/);
  }
  await other.close();

  // Bilingual switch & Dark theme work natively on the unified workbench
  await page.click('#moreMenu summary');
  await page.getByRole('radio', { name: 'English', exact: true }).check();
  assert.equal(await page.locator('#home').innerText(), 'Workspace');
  await page.getByRole('radio', { name: '中文', exact: true }).check();
  assert.equal(await page.locator('#home').innerText(), '交付工作台');
  await page.keyboard.press('Escape');

  // Active run appears on home focus card and locks draft execution controls in Planning
  await page.getByTestId('home.focusRun').waitFor();
  await page.click('#planNav');
  await page.getByTestId('workspace.plan').waitFor();
  // Opening the factory must neither duplicate the active draft nor change the workflow.
  await page.getByTestId('factory.open').click({timeout:3000});
  await page.getByTestId('factory.all').click();
  const factory = page.getByTestId('factory.panel');
  await factory.locator('[data-lane="build"] [data-card]').waitFor();
  for (const [theme, color] of [['dark','rgb(13, 14, 15)'],['light','rgb(220, 226, 233)']]) {
    await factory.getByTestId('factory.theme.'+theme).click();
    assert.equal(await factory.evaluate(el=>getComputedStyle(el).backgroundColor),color);
    assert.equal(await page.locator('#themePicker :checked').inputValue(),'auto');
    assert.equal(await page.evaluate(()=>localStorage.getItem('devbaton.factory.theme')),theme);
  }
  await factory.getByTestId('factory.theme.auto').click();
  assert.equal(await page.evaluate(()=>localStorage.getItem('devbaton.factory.theme')),'auto');
  assert.equal(await page.evaluate(()=>localStorage.getItem('devbaton.theme')),null);
  const tracking=factory.getByTestId('factory.tracking');
  await tracking.waitFor({timeout:3000});
  assert.equal(await tracking.getAttribute('data-id'),activeRunId);
  assert.equal(await factory.evaluate(node=>node.clientWidth),1280);
  assert.equal(await factory.locator('.ff-lane:visible').count(),2);
  await factory.getByTestId('factory.layout').click();
  assert.equal(await factory.locator('.ff-lanes').evaluate(node=>getComputedStyle(node).gridTemplateColumns.split(' ').length),5);
  assert.equal(await factory.locator('[data-card]').count(),2);
  assert.equal(await factory.locator('[data-card^="run-"]').count(),1);
  await factory.locator('[data-card="tickets-T-1234567890"]').waitFor();
  runPhase = 'review';
  await factory.locator('[data-lane="verify"] [data-card]').waitFor({timeout:8000});
  await factory.getByText('visual · FAIL · Δ 3.5%').waitFor({timeout:3000});
  assert.equal(await tracking.getAttribute('data-lane'),'verify');
  await tracking.getByText('已完成按钮对比度检查',{exact:false}).waitFor({timeout:3000});
  assert.match(await tracking.innerText(),/文字达到验收要求/);
  // Neither another candidate's test nor a review with no fresh agent can prove acceptance.
  const monitors=await factory.locator('.ff-screens').innerText();
  assert.doesNotMatch(monitors,/PASS/);
  assert.match(monitors,/TDD 前后对照未核验/);
  assert.deepEqual(factoryReads,[]);
  await tracking.getByRole('button',{name:/查看截图/}).click();
  await tracking.locator('img').nth(1).waitFor({timeout:5000});
  await tracking.locator('img').evaluateAll(images=>Promise.all(images.map(img=>img.decode())));
  assert.deepEqual(factoryReads.sort(),['1','2'].map(c=>[activeRunId,c.repeat(64),0]));
  runPhase = 'develop';
  await factory.getByTestId('factory.demo').click();
  await factory.getByTestId('factory.all').click();
  assert.ok(await factory.locator('[data-card]').count()>5);
  if (await factory.getAttribute('data-paused')!=='true') await factory.getByTestId('factory.pause').click();
  const sample=factory.locator('[data-lane="delivery"] [data-card]').first();
  const sampleId=await sample.getAttribute('data-card');
  await sample.click();
  assert.equal(await tracking.locator('img').count(),0);
  assert.equal(await tracking.getAttribute('data-id'),sampleId);
  assert.ok((await tracking.innerText()).includes(await sample.locator('strong').innerText()));
  await factory.getByRole('button',{name:'模拟批量确认'}).click();
  assert.equal(await factory.locator('[data-lane="delivery"] [data-card]').count(),0);
  await factory.locator('[data-testid="factory.tracking"]:is([data-lane="build"],[data-lane="verify"])').waitFor();
  await factory.getByTestId('demo.history').click();
  await factory.locator('.ff-history-list button').filter({hasText:sampleId}).click();
  assert.equal(await tracking.getAttribute('data-id'),sampleId);
  assert.equal(await tracking.getAttribute('data-lane'),'end');
  assert.match(await tracking.innerText(),/模拟完成/);
  await page.setViewportSize({width:390,height:844});
  assert.ok(await factory.evaluate(panel=>panel.scrollWidth<=panel.clientWidth));
  assert.ok(await factory.getByTestId('factory.pause').evaluate(button=>button.getBoundingClientRect().right<=innerWidth));
  assert.ok(await tracking.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
  await page.setViewportSize({width:1280,height:820});
  await factory.getByTestId('factory.demo').click();
  await factory.getByTestId('factory.new').click();
  await factory.locator('form input').fill('验证工厂草稿交接');
  await factory.getByRole('button',{name:'预览',exact:true}).click();
  await factory.getByRole('button',{name:'继续编辑'}).click();
  assert.equal(await page.locator('#planContent textarea').first().inputValue(),'验证工厂草稿交接');
  assert.deepEqual(decisions,[]);
  await page.locator('#planContent .wb-list-item[data-id="draft-active"]').click();
  await page.getByTestId('pool.viewRun').waitFor();
  assert.equal(await page.getByTestId('pool.state').innerText(), '开发中');

  // Clicking 导出 UI 测试代码 in Tests opens #uiKit dialog natively
  await page.click('#testsNav');
  await page.getByTestId('workspace.tests').waitFor();
  await page.click('#testKit');
  await page.getByTestId('uikit.dialog').waitFor({ state: 'visible' });
  await page.click('#uiKit [data-close]');
  await page.getByTestId('uikit.dialog').waitFor({ state: 'hidden' });

  // Archive view renders natively
  await page.click('#archiveNav');
  await page.getByTestId('workspace.archive').waitFor();

  // The fixture has no storage API. Its read-only status must not leak exceptions.
  await page.click('#moreMenu summary');
  await page.click('#storageOpen');
  await page.waitForSelector('#storageBody .storage-empty');
  assert.equal(await page.locator('#storageBody button').count(),0);
  await page.keyboard.press('Escape');

  // An app-level confirmation must be cancellable without spending an acceptance key.
  checks=['api','visual','review'];
  runPhase='awaiting_acceptance';
  await page.click('#planNav');
  await page.locator('#planContent .wb-list-item[data-id="draft-active"]').click();
  await page.getByTestId('accept.preview').waitFor();
  assert.equal(await page.getByTestId('pool.viewRun').count(),0);
  const accept=page.getByRole('button',{name:'验收通过，保留本地'});
  page.on('dialog',d=>{errors.push(d.message());void d.dismiss();});
  await page.getByTestId('accept.preview').click();
  await page.frameLocator('iframe[data-testid="preview.candidate"]').locator('#home').waitFor();
  assert.equal(page.context().pages().length,1);
  assert.equal(await page.locator('#planContent [data-stage="test"]').count(),0);
  for(const kind of ['api','visual'])assert.equal(await page.locator('#planContent [data-stage="'+kind+'"]').count(),1);
  await page.getByRole('button',{name:'返回验收'}).click();
  await page.getByTestId('preview.candidate').waitFor({state:'detached'});
  await page.getByRole('button',{name:'预览候选版本'}).waitFor();
  assert.equal(previewStops,1);
  assert.equal(decisions.length,0);
  await accept.click();
  await page.getByTestId('run.confirm').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(decisions.length,0);
  await accept.click();
  const accepted=page.waitForResponse(r=>r.url().endsWith('/mcp')&&r.request().postDataJSON()?.params?.name==='accept_candidate');
  await page.getByTestId('run.approve').click();
  await accepted;
  await page.getByTestId('run.confirm').waitFor({state:'hidden'});
  assert.equal(decisions.length,1);
  assert.equal(decisions[0].action,'local');
  assert.equal(decisions[0].candidateSha,'e'.repeat(40));
  await page.click('#archiveNav');

  // Completed drafts automatically fold into 已归档 · 1 and lock pool execution controls
  runPhase = 'complete';
  await page.click('#planNav');
  await page.getByTestId('draft.archive').waitFor();
  assert.equal(await page.getByTestId('draft.archive').innerText(), '已归档 · 1');
  if (!(await page.locator('.mcp-archive').evaluate(el => el.open))) await page.getByTestId('draft.archive').click();
  await page.locator('#planContent .wb-list-item[data-id="draft-active"]').click();
  await page.getByTestId('pool.viewRun').waitFor();
  assert.equal(await page.getByTestId('pool.state').innerText(), '已交付归档');
  assert.equal(await page.getByTestId('pool.viewRun').innerText(), '查看运行 →');

  // A settled draft must never be resurrected by the home page. A new version still needs planning.
  const home = await browser.newPage();
  await home.goto(unboundHome);
  await home.locator('#homeContent .db-home-columns').waitFor();
  assert.doesNotMatch(await home.locator('#homeContent').innerText(),/待排期|进入编排|编辑计划|验收用例 ·/);
  assert.equal(await home.locator('#homeContent #pipeline').count(),0);
  draftVersion=2;
  await home.reload();
  await home.locator('#homeContent #pipeline').waitFor();
  assert.match(await home.locator('#homeContent').innerText(),/待排期/);
  assert.equal(await home.locator('#homeContent [data-stage]').count(),1);
  draftVersion=1;
  await home.close();

  // Dark / light theme applies cleanly to the unified workbench with no nested white iframe
  await page.click('#moreMenu summary');
  await page.getByRole('radio', { name: '深色', exact: true }).check();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(24, 24, 24)');
  await page.getByRole('radio', { name: '浅色', exact: true }).check();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(247, 247, 247)');
  await page.keyboard.press('Escape');

  // Empty project state: no #pipeline diagram and no phantom 1/1/1 blank draft
  const emptyList = [{ id: 'emptyproj', label: 'EmptyProj', profile: 'local', online: true }];
  const emptyDesk = bridge({
    list: async () => emptyList,
    resolve: async () => ({ ...emptyList[0], info: { ...info, project: 'emptyproj' }, call: async name => (name === 'list_drafts' ? { drafts: [] } : name === 'list_runs' ? { runs: [] } : name === 'list_briefs' ? { briefs: [] } : {}) }),
    tasks: { call: () => ({ items: [], total: 0 }) }
  }, 0);
  await once(emptyDesk, 'listening');
  t.after(() => { emptyDesk.closeAllConnections(); emptyDesk.close(); });
  const emptyPage = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  await emptyPage.goto('http://127.0.0.1:' + emptyDesk.address().port + '/?view=home&projectId=emptyproj&setup=release');
  await emptyPage.getByText(/Git 与发布策略配置|Git & Release Policy/).first().waitFor();
  await emptyPage.keyboard.press('Escape');
  await emptyPage.getByTestId('home.empty').waitFor();
  assert.equal(await emptyPage.locator('#pipeline').count(), 0);
  await emptyPage.click('#planNav');
  await emptyPage.getByTestId('plan.empty').waitFor();
  assert.doesNotMatch(await emptyPage.locator('#planContent').innerText(), /1 条需求|1 项任务|1 条用例/);
  await emptyPage.close();

  // Opening a completed draft directly via ?draft=... renders 已交付归档 on initial load (no 待排 flash)
  const directPage = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  directPage.setDefaultTimeout(8000);
  await directPage.goto(origin + '/?view=plan&projectId=devbaton&draft=draft-active');
  await directPage.getByTestId('pool.state').waitFor({ state: 'visible' });
  assert.equal(await directPage.getByTestId('pool.state').innerText(), '已交付归档');
  assert.equal(await directPage.getByTestId('pool.all').count(), 0);
  await directPage.close();

  // Narrow viewport 320px has no horizontal overflow
  await page.setViewportSize({ width: 320, height: 740 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});

test('embedded MCP App side pane defaults to unified workbench, locks archived drafts, and switches modes cleanly', { timeout: 60000 }, async t => {
  const { original: sampleDraft } = drafts('b'.repeat(40));
  const poolDraft = { ...sampleDraft, title: '统一 MCP 面板验证', origin: { briefId: 'brief-active' } };
  const activeRunId = 'run-' + 'd'.repeat(24);
  const info = {
    project: 'devbaton', label: 'DevBaton', platform: 'web', profile: 'local',
    hasPlanning: true, baseSha: 'b'.repeat(40), requiredChecks: ['build', 'functional', 'qa', 'review']
  };
  const completedRun = {
    id: activeRunId, title: poolDraft.title, draftId: 'draft-active', draftVersion: 1,
    phase: 'complete', paused: false, profile: 'local', platform: 'web',
    candidateSha: 'c'.repeat(40), createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:05:00.000Z',
    tasks: poolDraft.tasks, units: Object.fromEntries(poolDraft.tasks.map(task => [task.id, { state: 'PASS' }]))
  };
  const mcpHandlers = {
    open_workspace: async () => ({
      focused: true, projectId: 'devbaton', workflowUrl: 'http://127.0.0.1:47653/',
      projects: [{ id: 'devbaton', label: 'DevBaton', profile: 'local', online: true }]
    }),
    workflow: async ({ action, input = {} }) => {
      if (action === 'project_info') return info;
      if (action === 'list_drafts') return { drafts: [{ id: 'draft-active', title: poolDraft.title, version: 1, briefId: 'brief-active', project: 'devbaton', platform: 'web', baseSha: poolDraft.baseSha, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' }] };
      if (action === 'get_draft') return { draftId: input.draftId, draftVersion: 1, draft: poolDraft, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' };
      if (action === 'list_runs') return { runs: [completedRun] };
      if (action === 'run_status') return completedRun;
      return {};
    },
    task: async ({ action }) => action === 'list'
      ? { items: [{ taskId: 'T-1', title: '任务记录', kind: 'task', status: 'done', version: 1, createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' }], total: 1 }
      : { items: [], total: 0 },
    design_catalog: async () => ({ projectId: 'devbaton', items: [], total: 0, collections: [], briefs: [] }),
    find_reference: async () => ({ items: [], total: 0 })
  };

  const registry = {
    list: async () => [{ id: 'devbaton', label: 'DevBaton', profile: 'local', online: true }],
    resolve: async () => ({ id: 'devbaton', info, call: () => ({}) }),
    tasks: { call: mcpHandlers.task }
  };
  const mcpSession = session(registry);
  await mcpSession({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } } } });
  const resource = await mcpSession({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri } });
  const cardHtml = resource.result.contents[0].text;
  assert.match(cardHtml, /mcp\.workbench/);

  const hostServer = require('node:http').createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body style="margin:0"><iframe id="mcpHost" style="width:100%;height:100vh;border:0"></iframe></body></html>');
      return;
    }
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(hostServer, 'listening');
  t.after(() => { hostServer.closeAllConnections(); hostServer.close(); });

  const browser = await launchBrowser(require('playwright-core').chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 480, height: 820 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.exposeFunction('__mcpCall', async (name, args) => mcpHandlers[name](args || {}));
  await page.goto('http://127.0.0.1:' + hostServer.address().port + '/');

  await page.evaluate(html => {
    const frame = document.getElementById('mcpHost');
    window.addEventListener('message', async event => {
      const msg = event.data;
      if (!msg || msg.jsonrpc !== '2.0') return;
      if (msg.method === 'ui/initialize') {
        frame.contentWindow.postMessage({
          jsonrpc: '2.0', id: msg.id,
          result: { protocolVersion: '2026-01-26', hostInfo: { name: 'test-host', version: '1.0' }, hostCapabilities: { openLinks: {}, serverTools: {}, message: {} }, hostContext: { theme: 'dark' } }
        }, '*');
      } else if (msg.method === 'ui/notifications/initialized') {
        const sc = await window.__mcpCall('open_workspace', {});
        frame.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'ok' }], structuredContent: sc } }, '*');
      } else if (msg.method === 'tools/call') {
        const sc = await window.__mcpCall(msg.params.name, msg.params.arguments);
        frame.contentWindow.postMessage({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'ok' }], structuredContent: sc } }, '*');
      }
    });
    frame.srcdoc = html;
  }, cardHtml);

  const frame = page.frameLocator('#mcpHost');
  await frame.getByTestId('mcp.workbench').waitFor({ state: 'visible' });
  assert.equal(await frame.locator('#board').isHidden(), true);
  assert.equal(await frame.locator('#modeWorkbench').getAttribute('aria-pressed'), 'true');
  await frame.getByTestId('mcp.draftArchive').waitFor({ state: 'visible' });
  assert.equal(await frame.getByTestId('mcp.draftArchive').innerText(), '已归档 · 1');

  // Opening an archived draft locks execution and shows 查看验收记录 →
  await frame.getByTestId('mcp.draftArchive').click();
  await frame.locator('[data-testid="mcp.workbench"] button[data-id="draft-active"]').click();
  await frame.getByTestId('mcp.poolState').waitFor();
  assert.equal(await frame.getByTestId('mcp.poolState').innerText(), '已交付归档');
  assert.equal(await frame.getByTestId('mcp.execute').count(), 0);
  await frame.getByTestId('mcp.viewRun').click();
  await frame.getByTestId('mcp.runState').waitFor();
  assert.equal(await frame.getByTestId('mcp.runState').innerText(), '已交付');

  // Switching to 新建任务 / 从需求开始 shows #board; switching back restores unified workbench
  await frame.locator('#startMode button[data-mode="task"]').click();
  assert.equal(await frame.locator('#board').isVisible(), true);
  assert.equal(await frame.getByTestId('mcp.workbench').isHidden(), true);
  await frame.locator('#modeWorkbench').click();
  assert.equal(await frame.getByTestId('mcp.workbench').isVisible(), true);
  assert.equal(await frame.locator('#board').isHidden(), true);

  // Check 360px viewport fit
  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(await frame.locator('body').evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});

test('list_drafts backfills createdAt/updatedAt for legacy drafts from runs/events without overriding existing timestamps', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { original: draft } = drafts('a'.repeat(40));
  const store = traceFixture(t);
  const legacyTimestamp = '2026-12-01T08:00:00.000Z';
  const legacyRows = [
    { id: 'draft-legacy-with-run', version: 1, title: '旧草案已运行', project: draft.project, platform: draft.platform, baseSha: draft.baseSha },
    { id: 'draft-legacy-no-run', version: 1, title: '旧草案未运行', project: draft.project, platform: draft.platform, baseSha: draft.baseSha },
    { id: 'draft-modern', version: 1, title: '新草案自带时间', project: draft.project, platform: draft.platform, baseSha: draft.baseSha, createdAt: legacyTimestamp, updatedAt: legacyTimestamp }
  ];
  const config = {
    profile: 'local', project: draft.project, platform: draft.platform,
    agents: { first: { provider: 'codex' }, reviewer: { provider: 'codex' } },
    defaultAgent: 'first', reviewAgent: 'reviewer', requiredChecks: ['functional', 'review'],
    checks: { functional: { mode: 'web', start: ['node', 's.cjs', '{port}'], origin: 'http://127.0.0.1:49000' } },
    stages: { requirements: 'req', implement: 'impl', review: 'review', test: 'test' }
  };
  const clients = new Map([
    ['req', { call: async name => name === 'list_drafts' ? { drafts: legacyRows } : { baseline: draft, revision: revisionFor(draft) } }],
    ['impl', { call: async (tool, { request } = {}) => tool === 'describe_stage'
      ? { version: draft.version, stage: 'implement', platform: 'web', project: draft.project, checks: ['functional'], contract: 'implement' }
      : { state: 'FINISHED', result: { status: 'PASS', candidateSha: 'b'.repeat(40), inputSha: draft.baseSha, ...receipt(request.agent, 'developer') } } }],
    ['test', { call: async (tool, { request } = {}) => tool === 'describe_stage'
      ? { version: draft.version, stage: 'test', platform: 'web', project: draft.project, checks: ['functional'], contract: 'test' }
      : { state: 'FINISHED', result: { status: 'PASS', checks: [evidence(request, 'functional', 'PASS', { cases: draft.cases.map(c => passingCase(c, store)) })] } } }],
    ['review', { call: async (tool, { request } = {}) => tool === 'describe_stage'
      ? { version: draft.version, stage: 'review', platform: 'web', project: draft.project, checks: ['functional'], contract: 'review' }
      : { state: 'FINISHED', result: { status: 'PASS', check: evidence(request, 'review', 'PASS', receipt(request.agent, 'review')) } } }]
  ]);
  const runner = createRunner(db, config, store, clients);
  const plan = await runner.tools.validate_draft.call({ draft });
  const started = await runner.tools.approve_and_start.call({
    draftId: 'draft-legacy-with-run', version: 1, planHash: plan.planHash, approval: plan.revision
  });

  const { drafts: listed } = await runner.tools.list_drafts.call();
  const withRun = listed.find(d => d.id === 'draft-legacy-with-run');
  const noRun = listed.find(d => d.id === 'draft-legacy-no-run');
  const modern = listed.find(d => d.id === 'draft-modern');

  assert.equal(withRun.createdAt, started.createdAt);
  assert.equal(withRun.updatedAt, started.updatedAt);
  assert.equal(noRun.createdAt, undefined);
  assert.equal(noRun.updatedAt, undefined);
  assert.equal(modern.createdAt, legacyTimestamp);
  assert.equal(modern.updatedAt, legacyTimestamp);
});

test('factory shortcut opens without a binding and switches between local projects without writes', {timeout:50000}, async t=>{
  const projects=['north','south'].map(id=>({id,label:id,profile:'inbox',online:true}));
  const calls=[];
  const desk=bridge({
    list:async()=>projects,
    resolve:async id=>({id,info:{profile:'inbox',workspaceKey:id},call:async action=>{
      calls.push(action);
      if(action==='inbox_list')return {items:[]};
      if(action==='list_briefs')return {briefs:[]};
      throw Error(action);
    }}),
    tasks:{call:({id},args)=>{
      calls.push(args.action);
      const task={taskId:'T-'+id,title:id+' 局部更新',status:'verify',version:1};
      if(args.action==='get')return {...task,expected:id+' 保留选择',note:'刷新列表',designs:[],history:[]};
      return {items:[task],total:1};
    }}
  },0);
  await once(desk,'listening');
  t.after(()=>{desk.closeAllConnections();desk.close();});
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:820},reducedMotion:'reduce',colorScheme:'light'});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(9000);
  const base='http://127.0.0.1:'+desk.address().port;
  await page.goto(base+'/?view=factory');
  const panel=page.getByTestId('factory.panel');
  await panel.waitFor();
  assert.equal(await panel.getAttribute('data-appearance'),'dark');
  assert.match(await panel.innerText(),/模拟数据/);
  const picker=panel.getByTestId('factory.projects.trigger');
  for(const id of ['north','south']){
    await picker.click();
    await page.getByRole('option',{name:id,exact:true}).click();
    const monitors=panel.getByTestId('factory.tracking');
    await monitors.getByText(id+' 保留选择').waitFor();
    assert.equal(await monitors.getAttribute('data-id'),'T-'+id);
    assert.equal(await panel.locator('[data-card]').count(),1);
    assert.equal(new URL(page.url()).searchParams.get('projectId'),id);
    assert.equal(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  }
  await panel.getByTestId('factory.close').click();
  await panel.waitFor({state:'hidden'});
  await page.getByTestId('home.factory').click();
  await panel.getByText('south 保留选择').waitFor();
  assert.deepEqual(errors,[]);
  assert.ok(calls.every(s=>['get','list','list_briefs','inbox_list'].includes(s)),JSON.stringify(calls));
});
