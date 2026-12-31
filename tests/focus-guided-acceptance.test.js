'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createAcceptance}=require('../delivery/studio/acceptance.cjs');
const {launchBrowser}=require('../packages/verifier/playwright-collector');

test('external acceptance keeps the board out of the trial, scopes decisions and returns to the updated task list',async t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'guided-accept-'));
  t.after(()=>fs.rmSync(state,{force:true,recursive:true}));
  const run={id:'r1',project:'demo',round:1,title:'看板更新',candidateSha:'a'.repeat(40),units:{T01:{state:'PASS'},T02:{state:'PASS'},T03:{state:'PASS'}},
    tasks:[{id:'T01',title:'任务筛选'},{id:'T02',title:'状态回显'},{id:'T03',title:'设置页'}],
    caseExpectations:[{owner:'T01',id:'C01',expected:'刷新后仍保留筛选项'},{owner:'T02',id:'C02',expected:'不展示其他任务的结果'}],
    mergeResult:{sha:'b'.repeat(40),status:'merged'},pr:{number:7,candidateSha:'a'.repeat(40)}};
  const env={verified:true,receipt:'f'.repeat(64),environment:'preview',url:'http://127.0.0.1:5180/',
    project:run.project,runId:run.id,pr:7,round:1,build:'dev-1234',commit:run.mergeResult.sha,sourceSha:run.candidateSha,
    digest:'d'.repeat(64),smoke:'通过'};
  let exercised=false;
  const create=(storage,desktopPlatform)=>createAcceptance({state:storage,repo:state,project:run.project,getRun:async()=>run,
    config:{acceptanceEnvironment:{presentation:'external',trialHint:'在任务看板应用筛选后刷新。'}},
    rework:async(_,args)=>({count:1,status:'待准备',feedback:args.note,canResume:true}),
    deployment:async()=>({...env,desktopPlatform}),verifyTrial:async()=>exercised});
  let service=create(state);
  const assets=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:path.resolve(__dirname,'..'),contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {EnvironmentAcceptance} from './web/src/components/EnvironmentAcceptance';
    const root=createRoot(document.getElementById('app'));
    window.show=(task="T01")=>root.render(<EnvironmentAcceptance projectId="demo" runId="r1" taskId={task} onTask={id=>window.selected=id} close={()=>root.render(null)}/>);
    window.show();
  `},write:false,bundle:true,outfile:'guide.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1040,height:620}});
  page.setDefaultTimeout(5000);
  let swapped=false;
  const q=id=>page.getByTestId(id),calls=[],errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.context().route('**/*',async route=>{
    const req=route.request();
    if(req.url()==='http://localhost/')return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="app"></div>'});
    if(req.url()===env.url)return route.fulfill({contentType:'text/html',body:'<!doctype html><p>Application</p>'});
    if(req.url()!=='http://localhost/studio/project')return route.abort();
    const {action,args}=req.postDataJSON();
    calls.push([action,args.taskId]);
    try{
      const result=await service(action,args,{actor:'tester',canRun:true});
      if(swapped&&action==='accept.open')result.receipt='e'.repeat(64);
      return route.fulfill({json:result});
    }catch(error){return route.fulfill({status:409,json:{error:error.message}})}
  });
  await page.goto('http://localhost/');
  for(const asset of assets)if(asset.path.endsWith('.css'))await page.addStyleTag({content:asset.text});
  await page.addScriptTag({content:assets.find(a=>a.path.endsWith('.js')).text});
  await q('trial.external').waitFor();
  for (const [colorScheme,width,height] of [['light',1366,768],['dark',1040,620]]){
    await page.emulateMedia({colorScheme,reducedMotion:'reduce'});
    await page.setViewportSize({width,height});
    const guide=page.locator('.ea-guide');
    assert.ok(await guide.evaluate(el=>el.scrollWidth===el.clientWidth&&document.body.scrollHeight<=innerHeight));
    for(const id of ['accept.exit','trial.external','trial.record','accept.return','accept.confirm']){
      const box=await q(id).boundingBox();
      assert.ok(box.x>=0&&box.x+box.width<=width&&box.y>=0&&box.y+box.height<=height,id);
    }
  }
  assert.equal(await page.locator('iframe').count(),0);
  assert.match(await page.locator('.ea-body').innerText(),/刷新后仍保留筛选项/);
  assert.doesNotMatch(await page.locator('.ea-body').innerText(),/不展示其他任务的结果/);
  assert.ok((await q('accept.exit').boundingBox()).x>900);
  assert.ok(await q('accept.confirm').isDisabled());
  // A broken environment must still be returnable with explicit feedback (C56).
  await q('accept.return').click();
  assert.ok(await q('return.submit').isDisabled());
  await page.keyboard.press('Escape');
  await q('accept.evidence').click();
  await q('evidence.build').waitFor();
  await page.keyboard.press('Escape');
  await q('trial.external').waitFor();
  const [trial]=await Promise.all([page.waitForEvent('popup'),q('trial.external').click()]);
  await trial.waitForLoadState();
  assert.equal(trial.url(),env.url);
  assert.equal(await trial.evaluate(()=>window.opener===null),true);
  await trial.close();
  assert.deepEqual(calls,[['accept.open','T01'],['accept.groups',undefined]]);
  await q('trial.record').click();
  await page.getByRole('alert').waitFor();
  assert.ok(await q('accept.confirm').isDisabled());
  exercised=true;
  await q('trial.record').click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="accept.confirm"]')?.disabled===false);
  assert.equal(await page.locator('iframe').count(),0);
  await q('accept.return').click();
  await q('return.note').fill('暂不提交');
  await page.keyboard.press('Escape');
  assert.match(await q('accept.completed').innerText(),/0\s*\/\s*3/);
  await q('accept.confirm').dblclick();
  await page.getByText('状态回显',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.selected),'T02');
  assert.match(await q('accept.completed').innerText(),/1\s*\/\s*3/);
  assert.ok(await q('accept.confirm').isDisabled());
  assert.match(await q('trial.record').innerText(),/核对已有体验/);
  assert.deepEqual(calls.slice(-2),[['accept.confirm','T01'],['accept.open','T02']]);
  await q('accept.tasks').click();
  const rows=page.locator('.ea-results button');
  await rows.filter({hasText:'T01'}).click();
  await q('archive.state').waitFor();
  await q('accept.tasks').click();
  await q('accept.taskFilter').waitFor();
  assert.ok(calls.at(-1)[1]===undefined);
  assert.match(await rows.first().innerText(),/T02[\s\S]*待体验/);
  assert.match(await rows.last().innerText(),/T01[\s\S]*已归档/);
  await rows.first().click();
  await q('trial.external').waitFor();
  assert.ok(await q('accept.confirm').isDisabled());
  await q('accept.return').click();
  assert.equal(await q('return.note').inputValue(),'');
  await q('return.note').fill('状态未保留');
  await q('return.submit').click();
  await q('repair.feedback').waitFor();
  assert.equal(await q('repair.feedback').innerText(),'状态未保留');
  assert.ok(await q('repair.resume').isVisible());
  assert.match(await q('accept.completed').innerText(),/2\s*\/\s*3/);
  swapped=true;
  await q('accept.next').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await q('repair.feedback').innerText(),'状态未保留');
  swapped=false;
  await q('accept.next').click();
  await page.getByText('设置页',{exact:true}).waitFor();
  assert.match(await q('trial.record').innerText(),/核对已有体验/);
  assert.equal(await page.locator('iframe').count(),0);
  assert.ok(await q('accept.confirm').isDisabled());
  assert.deepEqual(calls.filter(([a,id])=>a==='accept.trial'&&id!=='T01'),[]);
  exercised=false;
  await q('trial.record').click();
  await page.getByRole('alert').waitFor();
  assert.ok(await q('accept.confirm').isDisabled());
  exercised=true;
  await q('trial.record').click();
  await q('accept.confirm').click();
  await q('archive.state').waitFor();
  assert.match(await q('accept.completed').innerText(),/3\s*\/\s*3/);
  assert.equal(await q('accept.next').count(),0);
  await page.keyboard.press('Escape');
  await q('accept.taskFilter').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.ea-root').waitFor({state:'detached'});
  assert.deepEqual(calls.filter(([action])=>['accept.confirm','accept.return'].includes(action)),[['accept.confirm','T01'],['accept.return','T02'],['accept.confirm','T03']]);
  exercised=false;
  calls.length=0;
  for(const [platform,label] of [['darwin','macOS'],['win32','Windows'],['linux','Linux']]){
    service=create(path.join(state,platform),platform);
    await page.evaluate(()=>window.show());
    await q('trial.external').waitFor();
    assert.ok((await q('trial.external').innerText()).includes(label));
    assert.match(await page.locator('.ea-steps').innerText(),/应用.*回传/);
    assert.equal(await page.locator('iframe').count(),0);
    assert.doesNotMatch(await q('trial.record').innerText(),/已有体验/);
    await q('trial.record').click();
    await page.getByRole('alert').waitFor();
    assert.ok(await q('accept.confirm').isDisabled());
    assert.ok(await q('accept.return').isEnabled());
    await q('accept.exit').click();
    await page.locator('.ea-root').waitFor({state:'detached'});
  }
  assert.deepEqual(calls,Array(3).fill([['accept.open','T01'],['accept.groups',undefined],['accept.trial','T01']]).flat());
  // P14 — a real local acceptance store, with a 100-task build and one stale case.
  const ids=Array.from({length:100},(_,i)=>'F'+(i+1));
  run.units=Object.fromEntries(ids.map(id=>[id,{state:'PASS'}]));
  run.tasks=ids.map(id=>({id,title:'功能 '+id}));
  run.platform='web';
  run.caseExpectations=ids.map(owner=>({owner,id:'C'+owner,check:'functional',expected:'ready'}));
  run.evidence=[{version:require('../delivery/protocol.cjs').VERSION,platform:'web',candidateSha:run.candidateSha,
    check:'functional',status:'PASS',cases:ids.slice(0,99).map(id=>({id:'C'+id,status:'PASS',trace:{sha256:'c'.repeat(64)}}))}];
  const groups=[{feature:'看板',platform:'web',path:'/board',tasks:ids.slice(0,3)},
    {feature:'详情',platform:'web',path:'/details',tasks:ids.slice(3,99)},
    {feature:'历史',platform:'web',path:'/old',tasks:ids.slice(-1)}];
  service=createAcceptance({state:path.join(state,'groups'),repo:state,project:run.project,getRun:async()=>run,
    config:{acceptanceEnvironment:{presentation:'external',groups}},deployment:async()=>env,
    verifyTrial:async(e,g,actor)=>exercised&&g.path==='/board'&&actor==='tester',
    rework:async(_,args)=>({count:1,status:'待准备',feedback:args.note,canResume:true})});
  await page.evaluate(()=>window.show(null));
  await q('accept.selectEligible').click();
  assert.equal(await q('accept.selection').innerText(),'已选 3 项');
  await q('accept.taskFilter').fill('F100');
  assert.equal(await q('accept.selection').count(),0);
  assert.ok(await page.getByRole('checkbox',{name:'勾选 功能 F100'}).isDisabled());
  await q('accept.taskFilter').fill('');
  await q('accept.selectEligible').click();
  await page.getByRole('checkbox',{name:'勾选 功能 F2',exact:true}).click();
  assert.equal(await q('accept.selection').innerText(),'已选 2 项');
  await q('accept.batchTrial').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await q('accept.batchConfirm').count(),0);
  exercised=true;
  await q('accept.batchTrial').click();
  await q('accept.batchConfirm').click();
  await page.waitForFunction(()=>window.selected==='F2');
  assert.match(await q('accept.completed').innerText(),/2\s*\/\s*100/);
  assert.equal(await q('accept.selection').count(),0);
  await q('accept.return').click();
  await q('return.note').fill('任务信息不准确');
  await q('return.submit').click();
  assert.match(await q('repair.feedback').innerText(),/任务信息不准确[\s\S]*board[\s\S]*CF2/);
  await q('accept.next').click();
  await page.waitForFunction(()=>window.selected==='F4');
  await q('accept.exit').click();
  await page.locator('.ea-root').waitFor({state:'detached'});
  await page.evaluate(()=>window.show(null));
  await q('accept.selectEligible').waitFor();
  assert.match(await page.locator('.ea-member[aria-current=true]').innerText(),/功能 F4/);
  assert.match(await q('accept.completed').innerText(),/3\s*\/\s*100/);
  await page.evaluate(()=>window.show('F99'));
  await page.waitForFunction(()=>window.selected==='F99');
  await q('accept.selectEligible').click();
  assert.equal(await q('accept.selection').innerText(),'已选 96 项');
  assert.deepEqual(errors,[]);
});
