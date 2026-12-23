'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const { once } = require('node:events');
const path = require('node:path');
const os = require('node:os');
const { artifacts, verifyGate, VERSION } = require('../delivery/protocol.cjs');
const { verifiedBlock } = require('../delivery/gates.cjs');
const { runCases } = require('../delivery/uitest.cjs');
const { webCases, testing } = require('../delivery/testing.cjs');
const { validateNative, validateWeb, checkedTrace } = require('../delivery/blackbox.cjs');
const { encodePng } = require('../packages/verifier/png-diff.js');
const { git } = require('../delivery/git.cjs');
const jobs = require('../delivery/jobs.cjs');

const sha = 'c'.repeat(40);
const steps = [
  { action: 'click', target: 'switch' },
  { action: 'assertChecked', target: 'switch', expected: false },
  { action: 'relaunch' },
  { action: 'assertChecked', target: 'switch', expected: false },
  { action: 'assertEnabled', target: 'disabled', expected: false }
];
const approved = { id: 'TC-3', check: 'functional', steps };
Object.freeze(steps);
steps.forEach(Object.freeze);

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-steps-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const store = artifacts(path.join(cwd, 'blobs'));
  const context = { signal: AbortSignal.timeout(120000), cwd, candidateSha: sha,
    evidence: { screenshots: 'all', recording: 'off', screenshotUnavailable: 'allow_verified_controls' } };
  return { cwd, store, context };
}

async function native(t, mode) {
  const { store, context, cwd } = fixture(t);
  if (mode === 'block') context.evidence.screenshotUnavailable = 'block';
  const calls = [], files = new Set();
  let on = true;
  const exec = async (exe, args) => {
    assert.equal(exe, 'hdc');
    assert.deepEqual(args.slice(0, 2), ['-t', 'board1']);
    calls.push(args);
    if (args[3] === 'pidof') return {code:0, stdout:'1234', stderr:''};
    if (args[3] === 'hilog') return {code:0, stderr:'', stdout:
      '12-16 10:52:30.444 1234 5678 I C03924/UI: error: PRIVATE\n12-16 10:52:30.448 8765 4321 I C00001/OTHER: failed'};
    if (args[4] === 'screenCap' && ['denied','block','mismatch'].includes(mode)) {
      return { code: 1, stdout: '', stderr: 'screenCap: Permission denied' };
    }
    if (args[4] === 'uiInput' && mode !== 'mismatch') on = false;
    if (args[3] === 'recv') {
      assert.ok(!files.has(args[4]));
      files.add(args[4]);
      if (args[4].endsWith('.png')) fs.writeFileSync(args[5], mode === 'corrupt' ? 'invalid' :
        encodePng(8, 8, Buffer.alloc(8*8*4, on ? 10 : 200)));
      else fs.writeFileSync(args[5], JSON.stringify({ children: [
        { attributes: { id: 'switch', enabled: 'true', checked: String(on), bounds: '[0,0][4,4]' } },
        { attributes: { id: 'disabled', enabled: false, bounds: '[4,4][8,8]' } },
        { attributes: { id: 'private', text: 'PRIVATE' } }
      ] }));
    }
    return { code: 0, stdout: 'success', stderr: '' };
  };
  const result = await runCases('board1', 'example.app', 'Main', [approved], context, cwd, store, exec);
  assert.deepEqual(fs.readdirSync(cwd), ['blobs']);
  assert.equal(calls.some(args => args.includes('record')), false);
  assert.equal(calls.filter(args => args[4] === 'uiInput').length, 1);
  return { result, store, row: result.cases[0], calls };
}

test('OpenHarmony works without video, verifies fresh controls and deduplicates screenshot bytes', async t => {
  const { result, row, store } = await native(t, 'images');
  assert.equal(result.status, 'PASS');
  assert.equal(row.frames.length, 2);
  const trace = checkedTrace(approved, row, 'arkui', store, sha);
  assert.deepEqual(trace.map(r => r.frame), [1,1,1,1,1]);
  assert.notEqual(trace[1].control.snapshotId, trace[3].control.snapshotId);
  assert.ok(trace.every(r => r.durationMs >= 0 && r.at));
  assert.doesNotMatch(store.get(row.trace).toString(), /PRIVATE/);
  assert.doesNotMatch(JSON.stringify(result), /base64/);
  assert.match(store.get(row.log).toString(), /checked switch OK/);
  assert.match(store.get(row.log).toString(), /HiLog .* I C03924/);
  assert.doesNotMatch(store.get(row.log).toString(), /PRIVATE|OTHER|C00001/);
  assert.throws(() => checkedTrace(approved, row, 'arkui', store, 'a'.repeat(40)), /版本/);
  trace[1].control.unique = false;
  assert.throws(() => checkedTrace(approved, { ...row, trace: store.put('uitest/steps',trace) }, 'arkui', store, sha), /唯一/);
});

test('OpenHarmony explicit screenshot denial permits controlled assertion PASS, strict policy BLOCK', async t => {
  const { row, store, calls } = await native(t,'denied');
  assert.equal(row.status, 'PASS');
  assert.equal(calls.filter(args => args[4] === 'screenCap').length, 1);
  assert.deepEqual(row.frames, []);
  assert.match(row.summary, /无截图/);
  checkedTrace(approved, row, 'arkui', store, sha);
  const strict = await native(t,'block');
  assert.equal(strict.result.status, 'BLOCK');
  assert.equal(verifiedBlock(strict.row, sha, strict.store), true);
  assert.equal(verifiedBlock(strict.row, 'd'.repeat(40), strict.store), false);
});

test('OpenHarmony corrupt image cannot downgrade, wrong assertion despite permission denial fails', async t => {
  const { row } = await native(t,'corrupt');
  assert.equal(row.status, 'NOT_RUN');
  assert.equal(row.category, 'CAPTURE_ERROR');
  const wrong = await native(t,'mismatch');
  assert.equal(wrong.result.status, 'FAIL');
  assert.equal(wrong.row.observed, 'true');
  assert.equal(wrong.row.expected, 'false');
});

test('unsupported actions, extra fields, invalid values and cross-client false positives fail preflight', () => {
  for (const step of [
    { action: 'fill', target: 'switch', value: 'hello;anything' },
    { action: 'open', path: '/web' },
    { action: 'scroll', target: 'switch', direction: 'side' },
    { action: 'assertChecked', target: 'switch', expected: 'other' },
    { action: 'click', target: 'switch', client: 'secondary' },
    { action: 'click', target: 'switch', command: 'shell' }
  ]) assert.throws(() => validateNative({ steps:[step, steps[1]] }));
  assert.throws(() => validateWeb({ steps:[steps[0], { ...steps[1], client:'secondary' }] }), /断言/);
});

test('Chromium performs real actions, fresh page persistence, second client and per-step screenshot replay', async t => {
  const { cwd, store, context } = fixture(t);
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const html = `<!doctype html><input type=checkbox data-testid=switch>
    <button disabled data-testid=disabled aria-describedby="reason">Disabled</button><p id="reason" data-public-description="true">Waiting for prerequisite</p>
    <div role=tab aria-selected=true data-testid=tab>Active</div>
    <p data-testid=state aria-describedby="help"></p><p data-public-description="true" id="help">Visible public help</p><span data-testid=settled aria-busy=true>old</span><script>
    if(location.pathname==='/busy') setTimeout(()=>{const el=document.querySelector('span');el.textContent='ready';el.ariaBusy='false'},400);
    const box = document.querySelector('input');
    box.checked = localStorage.off !== 'true';
    (box.onchange = () => {
      localStorage.off = !box.checked;
      document.querySelector('[data-testid=state]').innerText = box.checked ? 'on' : 'off';
    })();
    console.log("PRIVATE");
    </script>`;
  fs.writeFileSync(path.join(cwd, 'serve.cjs'), `
    require('node:http').createServer((req, res) => res.end(${JSON.stringify(html)}))
      .listen(Number(process.argv[2]), '127.0.0.1');`);
  const flow = { ...approved, steps: [...steps,
    { action: 'assertSelected', target: 'tab', expected: true },
    { action: 'assertText', target: 'state', expected: 'off' },
    { action: 'assertText', target: 'state', expected: 'on', client: 'secondary' }
  ] };
  const result = await webCases({ origin: 'http://127.0.0.1:' + port, stepTimeoutMs:2500, start: ['node', 'serve.cjs', '{port}'] },
    [flow,{id:'busy',check:'functional',steps:[{action:'go',path:'/busy'},{action:'text',testId:'settled',value:'old'}]}], context, store);
  assert.equal(result.cases[1].status,'FAIL');
  assert.equal(result.cases[1].observed,'ready');
  const row = result.cases[0];
  assert.equal(row.status, 'PASS', JSON.stringify(row));
  assert.ok(row.frames.length >= 2 && row.frames.length < flow.steps.length);
  const trace = checkedTrace(flow, row, 'web', store, sha);
  assert.equal(trace.at(-1).client, 'secondary');
  assert.equal(trace.at(-1).control.publicDescription,'Visible public help');
  const prompt=require('../delivery/context.cjs').qaPrompt({platform:'web',cases:[flow]},[{check:'functional',cases:[row]}],store,'',true);
  assert.match(prompt,/Visible public help/);
  assert.match(prompt,/Waiting for prerequisite/);
  assert.equal(trace.at(-1).frame, row.capture.initial);
  assert.equal(trace[0].control.checked, true);
  assert.equal(trace[1].control.checked, false);
  assert.doesNotMatch(store.get(row.log).toString(), /PRIVATE/);
});

test('a pinned missing board produces verified BLOCK, independent checks still execute', async t => {
  const { cwd, context, store } = fixture(t);
  const repo = path.join(cwd,'repo');
  fs.mkdirSync(repo);
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['commit', '--allow-empty', '-m', 'initial']);
  const candidateSha = await git(repo, ['rev-parse','HEAD']);
  const local = jobs.runProcess;
  t.mock.method(jobs, 'runProcess', (command, args, options) => {
    if (command !== 'hdc') return local(command, args, options);
    assert.deepEqual(args,['list','targets']);
    return { code:0, stdout:'[Empty]', stderr:'' };
  });
  const checks = ['functional','lint'];
  const config = { project:'test', platform:'arkui', repo, v3:{testing:{evidence:context.evidence}},
    arkui:{ device:'real-board', bundle:'test.app', ability:'Main', hap:'app.hap', build:['node','build.js'] },
    checks:{ functional:{mode:'arkui',uiTest:true}, lint:{mode:'command',command:['node','-e','console.log(1)']} } };
  const run = testing(config, path.join(cwd,'state'), store);
  const request = { project:config.project, platform:config.platform, version:VERSION, checks, cases:[approved],
    revision:'a'.repeat(64), candidateSha, baseSha:candidateSha, includeQA:false };
  const first = await run(request, {key:'probe',signal:context.signal});
  assert.equal(first.status, 'BLOCK', JSON.stringify(first));
  assert.deepEqual(first.checks.map(row => row.status), ['BLOCK','PASS']);
  assert.deepEqual(verifyGate(request, first.checks, checks), []);
  assert.ok(verifiedBlock(first.checks[0].cases[0], candidateSha, store));
  config.checks.lint.command = ['node','-e','process.exit(1)'];
  const second = await run({ ...request, checks:['lint','functional'] }, {key:'failure',signal:context.signal});
  assert.equal(second.status,'FAIL');
  assert.deepEqual(second.checks.map(row => row.status), ['FAIL','BLOCK']);
});

test('timeline in Chromium lazily reads traces, preserves original screenshots and changes steps', async t => {
  const { store, row } = await native(t, 'images');
  const { launchBrowser } = require('../packages/verifier/playwright-collector.js');
  const browser = await launchBrowser(require('playwright-core').chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const reads = [];
  await page.exposeFunction('readStep', ref => {
    reads.push(ref.type);
    return ref.type === 'image/png' ? { url:'data:image/png;base64,' + store.get(ref).toString('base64') }
      : { text:store.get(ref).toString() };
  });
  await page.setContent('<div id="root"></div>');
  const bundle = require('esbuild').buildSync({ bundle:true, write:false, platform:'browser',
    define:{'process.env.NODE_ENV':'"production"'},
    stdin:{ resolveDir:path.resolve(__dirname,'..'), loader:'tsx', contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {StepTimeline} from './web/src/components/StepTimeline.tsx';
      const root=createRoot(document.getElementById('root'));
      const cases=${JSON.stringify([row,{...row,id:'other'}])};
      window.showCase=(id,count=cases.length)=>root.render(<StepTimeline runId="fixture" cases={cases.slice(0,count)} replay={id?{id}:undefined} loadArtifact={window.readStep}/>);
      window.showCase();
    ` } });
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const scope = page.getByTestId('steps.timeline');
  await scope.waitFor();
  assert.deepEqual(reads, []);
  await scope.locator(':scope > summary').click();
  await scope.locator('svg circle').waitFor();
  assert.deepEqual(reads, ['uitest/steps','image/png']);
  await scope.getByRole('button', { name:/前后对比|Compare/ }).click();
  await scope.locator('img').nth(1).waitFor();
  await scope.getByRole('button', { name:/下一步|Next/ }).click();
  await scope.getByText('checked switch', {exact:true}).waitFor();
  await scope.getByText(/操作日志|Operation log/).click();
  await scope.locator('pre').filter({hasText:'checked switch OK'}).waitFor();
  assert.equal(reads.at(-1), 'test/log');
  await scope.getByTestId('steps.expand').click();
  const viewer = page.getByTestId('steps.viewer');
  await viewer.getByText('checked switch', {exact:true}).waitFor();
  await viewer.getByRole('button',{name:/^放大$|Zoom in/}).click();
  await viewer.getByText('150%',{exact:true}).waitFor();
  await page.keyboard.press('ArrowLeft');
  await viewer.locator('svg circle').waitFor();
  await viewer.getByRole('button',{name:/^播放$|^Play$/}).click();
  await viewer.getByText('checked switch', {exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await viewer.waitFor({state:'detached'});
  await scope.getByText('checked switch', {exact:true}).waitFor();
  await scope.locator('img').last().click();
  await viewer.getByRole('button',{name:/关闭回放|Close replay/}).click();
  await viewer.waitFor({state:'detached'});
  await scope.locator(':scope > summary').click();
  await page.evaluate(()=>window.showCase('other'));
  await scope.locator('svg circle').waitFor();
  assert.equal(await scope.getByRole('combobox',{name:/选择用例|Select case/}).inputValue(),'other');

  // Include the actual workbench enhancer. A native-only test cannot see
  // stale sibling buttons left behind by unmounting a conditional select.
  await page.addStyleTag({path:path.resolve(__dirname,'../extensions/svg-inbox/select.css')});
  await page.addScriptTag({path:path.resolve(__dirname,'../extensions/svg-inbox/select.js')});
  const picker=scope.getByRole('combobox',{name:/选择用例|Select case/});
  const header=scope.locator(':scope > summary');
  for(let i=0;i<5;i++){
    await header.click();
    await scope.getByTestId('steps.expand').waitFor({state:'detached'});
    assert.equal(await scope.locator('button.uf-select').count(),0);
    await header.click();
    await picker.waitFor();
    assert.equal(await picker.count(),1);
    assert.match(await picker.innerText(),/other/);
  }
  await picker.click();
  await page.getByRole('option').first().click();
  await scope.locator('svg circle').waitFor();
  assert.ok((await picker.innerText()).includes(row.id));
  await page.evaluate(()=>window.showCase(undefined,1));
  await scope.getByText(row.id,{exact:true}).waitFor();
  assert.equal(await picker.count(),0);
  assert.equal(await scope.getByRole('combobox',{name:/跳转步骤|Jump to step/}).count(),1);
});

test('API 18 synthetic root can have empty opacity, explicit zero still hides children', () => {
  const { locate } = require('../delivery/uitest.cjs');
  const node = { attributes:{id:'power',bounds:'[769,96][887,237]',visible:'true',opacity:'1.000000'} };
  for (const opacity of ['', ' ', undefined, null, '1.000000']) {
    assert.deepEqual(locate({attributes:{opacity},children:[node]},'power').bounds,[769,96,887,237]);
  }
  for (const opacity of ['0.000000', 0]) {
    assert.match(locate({attributes:{opacity},children:[node]},'power').reason,/不可见/);
  }
});

test('board skill example is executable and rejects ambiguous targets, visibility-only checks and invalid inputs', () => {
  const {validate,pickTarget} = require('../delivery/verify/board.cjs');
  const md = require('node:fs').readFileSync(require('node:path').join(__dirname,'../skills/devbaton-board/SKILL.md'),'utf8');
  const config = JSON.parse(md.split('```json')[1].split('```')[0]);
  validate(config);
  assert.throws(()=>validate({...config,bundle:'a/../b'}));
  assert.throws(()=>validate({...config,cases:[{id:'one',steps:[{action:'visible',testId:'x'}]}]}));
  assert.throws(()=>validate({...config,cases:config.cases.concat(config.cases)}));
  assert.throws(()=>pickTarget('[Empty]'));
  assert.throws(()=>pickTarget('one\ntwo'));
  assert.equal(pickTarget('one\ntwo','two'),'two');
  assert.equal(pickTarget('one\n'),'one');
});

test('isolated workbench observer captures stage-specific evidence without modifying the approved navigation',async t=>{
  const {store,context}=fixture(t);
  const socket=net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(done=>socket.close(done));
  const flow={id:'walkthrough',check:'functional',expected:'阶段与证据可见',steps:[
    {action:'click',testId:'nav.plan'},{action:'visible',testId:'workspace.plan'},
    {action:'click',testId:'nav.tests'},{action:'visible',testId:'workspace.tests'}]};
  const result=await webCases({origin:'http://127.0.0.1:'+port,start:['node','delivery/examples/independent-pilot.cjs','{port}'],stepTimeoutMs:12000},
    [flow,{id:'restore',check:'functional',steps:[
      {action:'click',testId:'nav.archive'},{action:'click',testId:'archive.fixture.hide'},
      {action:'click',testId:'archive.restore'},{action:'text',testId:'archive.fixture.count',value:'1'}]},
      {id:'reject',check:'functional',steps:[{action:'click',testId:'nav.plan'},
        {action:'click',testId:'review.fixture.stale'},{action:'text',testId:'review.evidence.status',value:'提交不匹配'}]},
      {id:'trash',check:'functional',steps:[
        {action:'click',testId:'workspace.more'},{action:'click',testId:'trash.open'},
        {action:'click',testId:'trash.fixture.cleanup'},{action:'enabled',testId:'trash.confirm',value:false}]}],
    {...context,cwd:process.cwd()},store);
  const [row,restore,reject,trash]=result.cases;
  assert.equal(trash.status,'PASS',trash.summary);
  assert.deepEqual(trash.supplement.nameConfirmation.samples.map(s=>[s.nonempty,s.exactMatch,s.enabled]),
    [[false,false,false],[true,false,false],[true,true,true],[true,false,false]]);
  assert.equal(restore.status,'PASS',restore.summary);
  assert.equal(reject.status,'PASS',reject.summary);
  const changes=restore.supplement.archiveChanges;
  assert.deepEqual(changes.map(c=>c.visibleCount),['1','0','1']);
  assert.deepEqual(changes[0].visibleIDs,changes[2].visibleIDs);
  assert.deepEqual(changes[1].visibleIDs,[]);
  assert.deepEqual(reject.supplement.isolatedService.map(c=>[c.phase,c.links,c.queued,c.agentInvocations]),
    [['before',0,0,0],['after',0,0,0]]);
  assert.equal(row.status,'PASS',row.summary);
  assert.equal(checkedTrace(flow,row,'web',store,sha).length,4);
  const inspection=row.supplement.stageInspection;
  assert.ok(!inspection.unavailable,inspection.unavailable);
  assert.deepEqual(inspection.differences,[]);
  assert.equal(inspection.sourceChecks.find(c=>c.check==='review').hasFreshReceipt,false);
  assert.ok(row.supplement.testCenter.visibleCases.length);
  assert.ok(row.supplement.testCenter.visibleGate);
  assert.ok(row.supplement.testCenter.draft);
  assert.deepEqual(inspection.observations.map(o=>o.clicked),['quality','test','review']);
  assert.ok(inspection.visibleChecks.length);
  assert.ok(inspection.observations[0].keys.includes('build'));
  assert.match(inspection.observations[0].rows[inspection.observations[0].keys.indexOf('build')],/构建|Build/);
  assert.ok(inspection.observations[1].keys.includes('functional'));
  assert.match(inspection.observations[1].rows[inspection.observations[1].keys.indexOf('functional')],/功能验证|Functional/);
  for(const o of inspection.observations)assert.ok(store.get(o.screenshot).length>100);
});

test('supplement requires intact independent traces, matching candidate and fresh explicit approval', async t=>{
  const {manage}=require('../delivery/review-evidence.cjs');
  const {result,store,row}=await native(t,'images');
  const shared={jobs:{},project:'app',platform:'arkui',candidateSha:sha,settings:'frozen',round:1,
    baseline:{cases:[{...approved,expected:'修改设置并重启后保持关闭'}]}};
  const source={...shared,id:'test',phase:'complete',testOnly:true,profile:'candidate',revision:'v1',
    requiredChecks:['functional'],evidence:[{...result,candidateSha:sha,revision:'v1',check:'functional'}]};
  const run={...shared,id:'review',phase:'review',requiredChecks:['functional','review'],paused:true,
    hold:{stage:'review',result:{status:'REVIEW',findings:[{summary:'请验证持久化'}]}},
    evidence:[...source.evidence,{check:'review'}],attempts:3,policy:{maxAttempts:4},deadline:Date.now()+60000};
  const events=[];
  const op=(input={})=>manage({store,load:id=>structuredClone(id==='review'?run:source),
    save:(r,event)=>{Object.assign(run,r);events.push(event)},settingsFor:()=>shared.settings,
    gaps:()=>[],syncBudget:()=>{}},{action:'attach',runId:run.id,candidateSha:sha,caseId:approved.id,sourceId:source.id,...input});
  for(const bad of [{project:'other'},{candidateSha:'0'.repeat(40)},{settings:'stale'},{phase:'test'},
    {testOnly:false},{simulation:true},{decision:{action:'closed'}},{paused:true}]){
    const old={...source};
    Object.assign(source,bad);
    assert.throws(()=>op());
    Object.assign(source,old,{paused:false,decision:undefined,simulation:false});
  }
  assert.throws(()=>op({caseId:'missing'}),/原始验收/);
  const log=row.log;
  row.log={...log,sha256:'b'.repeat(64)};
  assert.throws(()=>op());
  row.log=log;
  assert.deepEqual(events,[]);
  const {revision}=op();
  assert.equal(op().added,false);
  assert.equal(run.paused,true);
  const receipt=run.reviewSupplements[0].rows[0];
  assert.equal(receipt.steps,5);
  assert.deepEqual(receipt.observations.map(r=>r.action),['click','checked','relaunch','checked','enabled']);
  assert.deepEqual(receipt.observations.filter(r=>r.action==='checked').map(r=>[r.testId,r.expected,r.observed]),
    [['switch','false','false'],['switch','false','false']]);
  assert.deepEqual(receipt.traceRef,row.trace);
  assert.equal(JSON.parse(store.get(receipt.traceRef)).length,5);
  const input=JSON.parse(require('../delivery/context.cjs').reviewInput(
    {candidateSha:sha,deliveryHistory:{supplements:run.reviewSupplements}},'',[]));
  assert.deepEqual(input.deliveryHistory.supplements[0].rows[0].observations,
    JSON.parse(JSON.stringify(receipt.observations)));
  assert.deepEqual(events,['REVIEW_EVIDENCE_ATTACHED']);
  const retry={action:'review',revision,confirmed:true};
  assert.throws(()=>op({...retry,confirmed:false}),/明确确认/);
  assert.throws(()=>op({...retry,revision:'stale'}),/明确确认/);
  row.log=null;
  assert.throws(()=>op(retry));
  row.log=log;
  const notes=run.hold.result.findings;
  for(let i=0;i<7;i++)notes.push({severity:'note',summary:'检查 '+i});
  notes.push({severity:'blocking',behavior:'persist',path:'settings.js',line:30,summary:'校验'.repeat(200)+'保存失败'});
  assert.equal(op(retry).queued,true);
  assert.equal(run.phase,'review');
  assert.equal(run.paused,false);
  assert.equal(run.evidence.length,1);
  assert.equal(run.evidence[0].check,'functional');
  const packet=JSON.parse(require('../delivery/context.cjs').reviewInput(
    {candidateSha:sha,deliveryHistory:{previousNotes:run.previousReviewNotes}},'',[]));
  assert.deepEqual(packet.deliveryHistory.previousNotes,notes);
  assert.throws(()=>op(retry));
  assert.equal(events.length,2);
});
