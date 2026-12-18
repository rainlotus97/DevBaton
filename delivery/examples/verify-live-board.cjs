'use strict';
// Opt-in only: starts a real developer, QA and reviewer. No remote, no acceptance.
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {setTimeout: wait} = require('node:timers/promises');
const {Client} = require('../mcp.cjs');
const {pilot} = require('./local-pilot.cjs');
const {bridge} = require('../desktop.cjs');
const {launchBrowser} = require('../../packages/verifier/playwright-collector');

async function main() {
  assert.equal(process.argv[2], '--codex', 'Pass --codex to authorize real CLI usage in an isolated project');
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket,'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  // --pi additionally authorizes sending the synthetic fixture to DeepSeek.
  const usePi=process.argv[3]==='--pi';
  const piDeveloper=usePi&&process.argv.includes('--pi-dev');
  const dsh=usePi&&process.argv.includes('--dsh-packets');
  const piChecks=usePi&&process.argv.includes('--pi-checks');
  const host = await pilot({port, agent:'codex', board:true,modelCenter:usePi});
  const work = path.dirname(host.config);
  console.log('Isolated workspace',work);
  let browser, server;
  try {
    const client = new Client(host.mcp,host.instance);
    const call = (name,args={}) => client.call(name,args);
    const info = await call('project_info');
    if(usePi){
      const store=require('../model-store.cjs');
      const config=JSON.parse(fs.readFileSync(host.config,'utf8'));
      info.modelPolicyFile=store.policyPath(config);
      const roles=store.snapshot(config);
      if(dsh)for(const role of ['developer','qa','review'])roles[role]={provider:'dsh',model:'deepseek-flash',effort:'off'};
      await store.modelCenter({resolve:async()=>({info})},{projectId:info.project,roles,
        version:'initial',piDeveloper,piChecks,piLead:{provider:'deepseek',model:'deepseek-flash'}});
      assert.deepEqual((await call('list_briefs')).planners,['devbaton-pi']);
    }
    const {draftId} = host;
    const initial=await call('get_draft',{draftId});
    const followUp=[
      {id:'invalid-mode',expected:'非法模式返回 INVALID_MODE，刷新后仍为关闭，不能改写版本',steps:[
        {action:'response',method:'PATCH',path:'/fixture/reset',body:{mode:'off',revision:1},status:200},
        {action:'reload'},{action:'value',testId:'mode',value:'off'},
        {action:'response',path:'/api/settings',status:200,field:'revision',value:1},
        {action:'response',method:'PATCH',path:'/api/settings',body:{mode:'unknown',revision:1},status:400,field:'code',value:'INVALID_MODE'},
        {action:'response',path:'/api/settings',status:200,field:'revision',value:1},
        {action:'reload'},{action:'text',testId:'current',value:'当前模式：关闭'},{action:'value',testId:'mode',value:'off'}]},
      {id:'retry-after-refresh',expected:'冲突后刷新，重新选择关闭并保存，重新进入仍为关闭',steps:[
        ...initial.draft.cases[1].steps,
        {action:'select',testId:'mode',value:'off'},{action:'click',testId:'save'},
        {action:'text',testId:'state',value:'已保存'},{action:'reload'},
        {action:'text',testId:'current',value:'当前模式：关闭'},{action:'value',testId:'mode',value:'off'}]}
    ];
    await call('test_assets',{action:'save',revision:0,suite:{version:'uiforge/page-cases/v1',cases:followUp}});
    const {briefId}=await call('create_brief',{input:{draftId,version:initial.draftVersion,
      note:'继续当前草案。核对冲突保护、持久化与错误恢复，保留全部原有任务、风险、接口与两条用例。只用 changes.attachCases 追加两项关联。为 save-mode 追加 invalid-mode，风险为 persistence 和 boundary；为 reject-stale-save 追加 retry-after-refresh，风险为 conflict 和 recovery。读取项目库核对步骤，每项仅传 behavior、projectCaseId、owner（settings）和 risks，禁止重写步骤。无需提问，说明验证要点。'}});
    const entry = {id:info.project,label:initial.draft.title,profile:'local',online:true};
    server = bridge({list:async()=>[entry],resolve:async id=>{
      assert.equal(id,entry.id);
      return {...entry,base:host.panel,info,call};
    },tasks:{call:()=>({items:[],total:0})}},0);
    await once(server,'listening');
    browser = await launchBrowser(require('playwright-core').chromium);
    const page = await browser.newPage({viewport:{width:1440,height:950}});
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const url='http://127.0.0.1:'+server.address().port+'/?projectId='+entry.id;
    try {
      await page.goto(url+'&view=plan&brief='+briefId);
      await page.getByTestId('planner.send').click();
      await page.getByTestId('planner.running').waitFor();
      await page.screenshot({path:path.join(work,'discussion.png')});
      await page.getByTestId('planner.running').waitFor({state:'hidden',timeout:240000});
      const proposal=await call('get_brief',{briefId});
      console.log('Planner',proposal.error,JSON.stringify(proposal.messages.at(-1)));
      assert.ok(proposal.proposed && !proposal.error);
      if(usePi)assert.equal(proposal.messages.at(-1).usage.provider,'pi');
      const gaps=proposal.testCoverage.groups.flatMap(g=>g.required.map(reason=>g.id+' '+reason));
      assert.deepEqual(gaps,[],'Planning needs additional risk evidence: '+gaps.join(', '));
      assert.equal(proposal.testCoverage.unique,4);
      for(const [id,risks] of Object.entries({'save-mode':['persistence','boundary'],'reject-stale-save':['conflict','recovery']})){
        const row=proposal.plan.behaviors.find(b=>b.id===id);
        for(const risk of risks)assert.ok(row?.risks?.includes(risk),id+' missing risk '+risk);
      }
      assert.equal(proposal.plan.cases.filter(c=>c.projectCaseSource).length,2);
      assert.equal(proposal.sourceCards.settings.entries[0].path,'host.cjs');
      assert.deepEqual(proposal.plan.tasks,initial.draft.tasks);
      await page.getByTestId('source.card').locator('summary').click();
      await page.screenshot({path:path.join(work,'proposal.png')});
      await page.getByTestId('plan.adopt').click();
      await page.getByTestId('draft.validate').waitFor();
    } catch(e) {
      console.log((await page.locator('body').innerText()).slice(-1100),errors);
      await page.screenshot({path:path.join(work,'error.png')});
      throw e;
    }
    const {draft,draftVersion} = await call('get_draft',{draftId});
    const plan = await call('validate_draft',{draft});
    assert.equal(plan.profile,'local');
    assert.deepEqual(plan.requiredChecks,['build','functional','qa','review']);
    assert.equal(draft.tasks[0].execution.mode,'manual');
    console.log('Validated', draft.title, plan.order, plan.requiredChecks, plan.planHash);
    const {id:runId} = await call('approve_and_start',{draftId,version:draftVersion,approval:plan.revision,planHash:plan.planHash});
    assert.equal(draft.cases.length,4);
    await page.goto(url+'&view=home');
    await page.getByTestId('board.open').click();
    const start = page.getByTestId('board.start.settings');
    await start.waitFor();
    assert.ok(await start.isEnabled());
    const [card] = (await call('task_board',{action:'list'})).cards;
    assert.equal(card.runId,runId);
    assert.equal((await call('run_brief',{runId})).prompts.count,0);
    await page.screenshot({path:path.join(work,'ready.png')});
    if(usePi&&process.argv.includes('--confirm')){
      await page.reload();
      await page.getByTestId('assistant.open').click();
      await page.getByTestId('assistant.access').click();
      const note=page.getByTestId('assistant.note');
      await note.fill('测试持久化时须校验重新进入后的当前模式。');
      await page.getByTestId('assistant.permission').check();
      await page.getByTestId('assistant.remember').click();
      await page.getByText('已保存，下次提问生效').waitFor();
      await page.getByTestId('assistant.access').click();
      await page.getByTestId('assistant.question').fill('请先读取项目记忆并查询看板，使用派发工具建议启动第一个可开始的任务，等我确认。');
      await page.getByTestId('assistant.ask').click();
      const confirm=page.getByTestId('assistant.confirm');
      await confirm.waitFor({timeout:65000});
      assert.ok((await call('task_board',{action:'list'})).cards[0].ready);
      assert.match(await page.getByTestId('assistant.answer').textContent(),/读取项目记忆/);
      await page.screenshot({path:path.join(work,'suggestion.png')});
      await confirm.click();
    }else await start.click();
    await page.getByText(/已加入执行队列/).waitFor();
    await assert.rejects(call('task_board',{action:'start',runId,unitId:card.id,revision:card.revision}),/任务状态已变化/);
    // Reopen the result in a fresh browser so closing a tab cannot own the job.
    await browser.close();
    let previous='';
    for (let i=0; i<390; i++) {
      const state = await call('run_brief',{runId});
      const status = JSON.stringify([state.phase,state.tasks,state.checks,state.hold,state.tokenSummary.total.total]);
      if (status!==previous) console.log(status);
      previous=status;
      if (state.paused || state.phase==='awaiting_acceptance') break;
      await wait(2000);
    }
    const result=await call('run_status',{runId});
    console.log('Usage',JSON.stringify(result.promptHistory));
    fs.writeFileSync(path.join(work,'result.json'),JSON.stringify(result,null,2),{mode:0o600});
    assert.equal(result.phase,'awaiting_acceptance',JSON.stringify(result.hold));
    browser=await launchBrowser(require('playwright-core').chromium);
    const detail=await browser.newPage({viewport:{width:1440,height:950}});
    detail.on('pageerror',e=>errors.push(e.message));
    await detail.goto(url+'&view=plan&run='+runId);
    const accept=detail.getByRole('button',{name:/验收通过，保留本地|Accept Locally/});
    await accept.waitFor();
    assert.ok(await accept.isEnabled());
    await detail.locator('[data-stage="review"]').click();
    const review=detail.getByTestId('stage.detail.review');
    await review.locator('summary').first().click();
    await review.getByText(/完整评审/).first().waitFor();
    await detail.evaluate(()=>document.fonts.ready);
    await detail.screenshot({path:path.join(work,'result.png')});
    assert.equal(result.promptHistory.find(p=>p.role==='developer')?.contextMode,'edit');
    assert.equal(result.phase,'awaiting_acceptance',JSON.stringify(result.hold));
    assert.notEqual(result.candidateSha,draft.baseSha);
    for(const check of plan.requiredChecks) {
      const rows = result.evidence.filter(item=>item.check===check);
      assert.equal(rows.length,1);
      assert.equal(rows[0].candidateSha,result.candidateSha);
      assert.equal(rows[0].status,'PASS');
    }
    for(const role of ['developer','qa','review']) assert.ok(result.promptHistory.some(p=>p.role===role && p.provider===(dsh?'dsh':(role==='developer'?piDeveloper:piChecks)?'pi':'codex') && p.tokens?.input>0));
    const cases=result.evidence.find(e=>e.check==='functional').cases;
    assert.equal(cases.length,4);
    for(const row of cases) assert.ok(row.status==='PASS' && row.trace && row.frames?.length && row.assertions>1);
    assert.deepEqual(errors,[]);
    const usage=await call('project_usage');
    console.log('Project usage',JSON.stringify(usage.stages));
    assert.ok(usage.stages.developer.total>0&&usage.stages.planner.total>0);
    assert.equal(usage.total.total,Object.values(usage.stages).reduce((sum,row)=>sum+row.total,0));
    await detail.goto(url+'&view=home');
    await detail.getByTestId('workspace.more').click();
    await detail.getByTestId('usage.open').click();
    await detail.getByTestId('usage.calendar').waitFor();
    assert.ok((await detail.locator('#usageBody').innerText()).includes(usage.total.total.toLocaleString('en-US')));
    await detail.locator('#usagePanel').screenshot({path:path.join(work,'usage.png')});
    console.log('Verified',runId,result.candidateSha);
  } finally {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
    execFileSync(process.execPath,[path.join(__dirname,'../cli.cjs'),'down','-c',host.config]);
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
