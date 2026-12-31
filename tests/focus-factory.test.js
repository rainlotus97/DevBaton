'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const {buildSync}=require('esbuild');
const assets=buildSync({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {FactoryPanel} from './web/src/components/FactoryPanel';
  const root=createRoot(document.getElementById('mount'));
  window.openProject=id=>{
    const src={project:{id,label:id},initial:window.snapshot(),open(){},refresh:async()=>window.snapshot(),wf:{
      async invoke(project,action,{runId}){
        if(action==='run_status')return {id:runId,...window.flow};
        if(action==='get_brief')return {briefId:'pending',original:{note:'尚未拆分'}};
      }
    }};
    root.render(<FactoryPanel key={id} source={src} startOnBoard/>)
  };
  window.openProject('projectA');
`},bundle:true,write:false,outfile:'factory.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
async function board(t,{state='RUNNING',tickets=4,flow=true}={}){
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  p.setDefaultTimeout(6000);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await p.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><body><div id="mount"></div></body></html>'}));
  await p.goto('http://127.0.0.1:46662/?view=factory');
  async function load(){
    await p.evaluate(({state,tickets,flow})=>{
      window.flow=flow?{phase:'develop',tasks:[{id:'A',title:'完成输入'},{id:'B',title:'同步状态'},{id:'C',title:'合流',dependsOn:['A','B']},{id:'D',title:'独立流程'}],
        units:{A:{state:'PASS'},B:{state},C:{state:'READY'},D:{state:'RUNNING'}}}:undefined;
      window.tickets=Array.from({length:tickets},(_,i)=>({taskId:String.fromCharCode(65+i),title:'待确认 '+i,status:'todo'}));
      window.snapshot=()=>({briefs:[],runs:flow?[{id:'R',title:'合流',phase:'develop'}]:[],drafts:[],tickets:[...ticketsList(),...window.tickets]});
      function ticketsList(){return [{taskId:'K',title:'开发项目 K',status:'doing'},{taskId:'Q',title:'开发项目 Q',status:'doing'}]}
    },{state,tickets,flow});
    for(const a of assets)if(a.path.endsWith('.css'))await p.addStyleTag({content:a.text});
    await p.addScriptTag({content:assets.find(a=>a.path.endsWith('.js')).text});
  }
  await load();
  return {p,load,q:id=>p.getByTestId(id)};
}
test('C10 a join remains blocked until both prerequisites pass',async t=>{
  const {p,q}=await board(t);
  await q('node.C').click();
  assert.equal(await q('deps.progress').textContent(),'1/2');
  assert.equal(await q('task.run').isDisabled(),true);
  await p.evaluate(()=>{flow.units.B.state='PASS'});
  await q('events.sync').click();
  await p.waitForFunction(()=>document.querySelector('[data-testid="deps.progress"]')?.textContent==='2/2');
  assert.equal(await q('task.state').textContent(),'就绪');
});
test('C11 paging a full column preserves selection in other columns',async t=>{
  const {p,q}=await board(t,{flow:false});
  await p.locator('[data-card="tickets-K"]').click();
  await q('lane.next').click();
  assert.equal(await q('lane.first').textContent(),'D');
  assert.equal(await q('lane.page').textContent(),'2/2');
  assert.equal(await q('task.selected').textContent(),'K');
  assert.equal(await q('lane.next').isDisabled(),true);
});
test('C12 failed dependencies do not stop independent work',async t=>{
  const {q}=await board(t,{state:'FAIL',tickets:2});
  await q('node.C').click();
  assert.equal(await q('lane.next').isDisabled(),true);
  assert.equal(await q('task.run').isDisabled(),true);
  assert.equal(await q('task.blocker').textContent(),'B');
  assert.equal(await q('node.D.state').textContent(),'运行中');
});
test('C65 C66 project-scoped selection and filter restore on reload, deletion does not auto-select a neighbour',async t=>{
  const {p,q,load}=await board(t,{flow:false});
  await q('filter.running').click();
  await q('task.Q').click();
  await p.reload();await load();
  assert.equal(await q('task.Q').getAttribute('aria-selected'),'true');
  assert.equal(await q('task.selected').textContent(),'Q');
  assert.equal(await q('filter.active').textContent(),'运行中');
  await p.evaluate(()=>window.openProject('projectB'));
  await p.waitForFunction(()=>document.querySelector('[data-testid="project.current"]')?.textContent==='projectB');
  assert.equal(await q('task.selected').textContent(),'无');
  await q('lane.next').click();
  await q('task.D').click();
  await p.evaluate(()=>window.tickets.pop());
  await q('events.sync').click();
  await p.waitForFunction(()=>document.querySelector('[data-testid="task.selected"]')?.textContent==='无');
  assert.equal(await q('task.detail').textContent(),'已清空');
});

async function receiptBoard(t){
  const ui=await board(t,{tickets:0});
  const {p,q}=ui;
  await p.route('**/studio/project',async route=>{
    const {projectId,action,args}=route.request().postDataJSON();
    assert.equal(projectId,'projectA');
    if(action==='roles.get')return route.fulfill({json:{}});
    assert.equal(action,'task.history');
    assert.equal(args.runId,'R');
    const rounds=args.taskId==='legacy'?[{round:1,runId:'R',build:null,verifiedSource:false}]:[
      {round:1,runId:'first',build:'441',verifiedSource:true,draftVersion:7},
      {round:2,runId:'R',build:'443',verifiedSource:true,draftVersion:8}
    ];
    await route.fulfill({json:{project:projectId,taskId:args.taskId,draftId:'D28',briefId:'R28',
      current:rounds.length,rounds,sessionId:'S28'}});
  });
  await p.evaluate(()=>{
    window.originCalls=[];
    window.addEventListener('devbaton:discuss',e=>originCalls.push(e.detail));
    window.flow={...flow,tasks:[{id:'legacy',title:'旧数据'},{id:'T02',title:'归档附带构建'}],
      units:{legacy:{state:'RUNNING'},T02:{state:'PASS'}}};
  });
  await q('events.sync').click();
  await q('task.legacy').waitFor();
  return ui;
}
test('C01 C62 switch build history without changing current round, then resume only the linked session',async t=>{
  const {q,p}=await receiptBoard(t);
  await q('task.T02').click();
  await q('task.receipts').click();
  assert.equal(await q('task.brief').textContent(),'R28');
  assert.equal(await q('task.rounds').textContent(),'2');
  await q('round.1').click();
  assert.equal(await q('build.id').textContent(),'441');
  assert.equal(await q('round.current').textContent(),'2');
  await q('round.2').click();
  assert.equal(await q('task.build').textContent(),'443');
  await q('task.origin').click();
  assert.deepEqual(await p.evaluate(()=>originCalls),[{projectId:'projectA',session:'S28'}]);
  assert.equal(await p.getByRole('dialog').count(),0);
});
test('C02 unverified legacy sources offer no acceptance and foreign records never render',async t=>{
  const {q,p}=await receiptBoard(t);
  await q('task.legacy').click();
  assert.equal(await q('build.state').textContent(),'未验证');
  assert.equal(await q('accept.confirm').isDisabled(),true);
  await q('task.history').click();
  assert.equal(await q('build.id').textContent(),'—');
  await p.keyboard.press('Escape');
  await p.route('**/studio/project',route=>route.fulfill({json:{project:'other',taskId:'T02',current:3,
    rounds:[{runId:'R',round:3,build:'forbidden',verifiedSource:true}],sessionId:'hidden'}}));
  await q('task.T02').click();
  await q('task.history').click();
  await q('history.retry').waitFor();
  assert.equal(await q('task.origin').count(),0);
  assert.doesNotMatch(await p.getByRole('dialog').textContent(),/forbidden/);
});

test('C63 demo is isolated and live task count, selection and discussion origin survive exit',async t=>{
  const {q,p}=await board(t,{tickets:5,flow:false});
  await q('task.K').click();
  await p.evaluate(()=>{
    window.discussionCalls=[];
    window.addEventListener('devbaton:discuss',e=>discussionCalls.push(e.detail));
  });
  await q('demo.play').click();
  assert.equal(await q('merge.submit').isDisabled(),true);
  await p.keyboard.press('/');
  assert.equal(await p.evaluate(()=>discussionCalls.length),0);
  await q('demo.exit').click();
  assert.equal(await q('factory.liveCount').textContent(),'7');
  assert.equal(await q('factory.source').textContent(),'真实项目');
  assert.equal(await q('task.selected').textContent(),'K');
  await q('talk.open').click();
  assert.equal(await p.evaluate(()=>discussionCalls[0].projectId),'projectA');
});

test('a long flow title cannot collapse a task id, current execution is localized, shortcuts remain project scoped',async t=>{
  const {p,q}=await board(t,{tickets:0});
  await p.evaluate(()=>{
    const snap=window.snapshot;
    window.snapshot=()=>({...snap(),runs:[{id:'R',title:'会话与验收的交付工作流完整计划'.repeat(9),phase:'develop'}]});
    flow.tasks=[{id:'T19',title:'最终验收',agent:'current-session'}];
    flow.units={T19:{state:'RUNNING'}};
    window.requests=[];
    for(const type of ['devbaton:discuss','devbaton:settings'])window.addEventListener(type,e=>requests.push(e.detail));
  });
  await q('events.sync').click();
  const id=q('task.T19').locator('small [title=T19]');
  await id.waitFor();
  assert.equal(await id.evaluate(n=>n.scrollWidth<=n.clientWidth),true);
  assert.match(await q('task.T19').textContent(),/当前会话/);
  await q('talk.current').click();
  await q('quick.input').fill('需求');
  await q('quick.talk').click();
  await q('settings.open').click();
  for(const id of ['models.open','settings.review','settings.mcp']){
    await q('settings.shortcuts').click();
    await q(id).click();
  }
  const calls=await p.evaluate(()=>requests);
  assert.equal(calls.length,6);
  assert.ok(calls.every(c=>c.projectId==='projectA'));
  assert.equal(calls[1].text,'需求');
  assert.deepEqual(calls.slice(2).map(c=>c.tab),[undefined,'models','review','mcp']);
  assert.ok(calls.slice(3).every(c=>c.runId==='R'));
});

test('Live five-lane board remembers the project view, keeps history reachable, and exposes settings',async t=>{
  const {p,q,load}=await board(t,{tickets:18});
  await q('node.C').waitFor();
  assert.equal(await q('settings.open').innerText(),'设置');
  await q('board.lanes').click();
  assert.equal(await p.locator('.fb-column:visible').count(),5);
  assert.deepEqual(await p.locator('.fb-colhead strong').allTextContents(),['待开始','开发中','测试中','评审中','交付']);
  assert.equal(await p.locator('[data-lane=end]').count(),0);
  await q('archive.open').click();
  await p.locator('.fb-list button').filter({hasText:'完成输入'}).click();
  await p.keyboard.press('Escape');
  assert.equal(await q('task.selected').textContent(),'A');
  await q('lane.next').click();
  assert.equal(await q('task.selected').textContent(),'A');
  for(const width of [1100,1360]){
    await p.setViewportSize({width,height:760});
    assert.equal(await p.evaluate(()=>document.body.scrollHeight<=innerHeight&&document.querySelector('.fb-columns').scrollWidth<=innerWidth),true);
  }
  await p.evaluate(()=>window.openProject('projectB'));
  await p.waitForFunction(()=>document.querySelector('[data-testid="project.current"]').textContent==='projectB');
  assert.equal(await q('board.overview').getAttribute('aria-pressed'),'true');
  await p.reload();await load();
  await q('board.lanes').waitFor();
  assert.equal(await q('board.lanes').getAttribute('aria-pressed'),'true');
  await q('board.overview').click();
  await q('node.C').waitFor();
  await p.evaluate(()=>window.addEventListener('devbaton:settings',e=>window.opened=e.detail.projectId));
  await p.keyboard.press('Control+,');
  assert.equal(await p.evaluate(()=>window.opened),'projectA');
});

test('role overview surfaces concurrent work, demo opens the map and drills into the board',async t=>{
  const {p,q}=await board(t,{flow:false});
  const developer=q('role.developer');
  await developer.waitFor({timeout:3000});
  assert.match(await developer.textContent(),/开发项目 K/);
  assert.match(await developer.textContent(),/2/);
  await developer.click();
  assert.equal(await q('board.lanes').getAttribute('aria-pressed'),'true');
  assert.equal(await q('task.K').isVisible(),true);
  await q('demo.play').click();
  await q('factory.map').waitFor();
  await q('factory.map').locator('.ff-lead').click();
  await q('factory.back').waitFor();
  assert.deepEqual(await p.locator('.ff-lane>.ff-line strong').allTextContents(),['待开始','开发中','测试中','评审中','交付']);
  await q('demo.history').click();
  const history=p.locator('.ff-history-list button').last();
  await history.click();assert.equal(await history.getAttribute('aria-pressed'),'true');
  await q('demo.history').click();
  await q('demo.exit').click();
  await p.evaluate(()=>{window.opened=[];window.addEventListener('devbaton:discuss',e=>opened.push(e.detail))});
  await q('settings.open').focus();
  await p.keyboard.press('Space');
  assert.deepEqual(await p.evaluate(()=>opened),[]);
  await p.evaluate(()=>document.activeElement.blur());
  await p.keyboard.press('/');
  assert.deepEqual(await p.evaluate(()=>opened),[]);
  await p.keyboard.press('Space');
  assert.deepEqual(await p.evaluate(()=>opened),[{projectId:'projectA'}]);
});

test('blocked work keeps its stage and reason, published changes wait in delivery',async t=>{
 const {p,q}=await board(t,{flow:false,tickets:0});
 await p.evaluate(()=>{
   window.snapshot=()=>({briefs:[],drafts:[],tickets:[],runs:[
     {id:'paused',title:'保留轨迹',phase:'review',paused:true,reason:'PLAN_CHANGED'},
     {id:'checking',title:'开始测试',phase:'test'},
     {id:'staged',title:'等待体验',phase:'complete',mergeResult:{status:'merged'}},
     {id:'released',title:'已经归档',phase:'complete',manualAccepted:true,mergeResult:{status:'merged'}}]});
 });
 await q('events.sync').click();
 await q('board.lanes').click();
 await p.locator('[data-lane=review]').getByText('保留轨迹').waitFor();
 assert.match(await p.locator('[data-lane=review]').textContent(),/计划已更新/);
 assert.match(await p.locator('[data-lane=test]').textContent(),/开始测试/);
 assert.match(await p.locator('[data-lane=delivery]').textContent(),/等待体验/);
 assert.doesNotMatch(await p.locator('.fb-columns').textContent(),/已经归档/);
 await q('filter.running').click();
 assert.equal(await q('factory.running').textContent(),'1');
 assert.doesNotMatch(await p.locator('.fb-columns').textContent(),/保留轨迹|等待体验/);
});

test('idle outdated versions are tucked away, CI waits in delivery, build decisions update live',async t=>{
 const {p,q}=await board(t,{flow:false,tickets:0});
 await p.evaluate(()=>{
   window.snapshot=()=>({briefs:[],drafts:[],tickets:[],runs:[
     {id:'old',draftVersion:2,round:4,title:'旧版记录',phase:'test',paused:true,reason:'PLAN_CHANGED',active:[]},
     {id:'pr',pr:{number:13},title:'等待检查',phase:'complete',mergePending:true,dualPassed:true,mergeResult:{status:'waiting'}},
     ...['partial','returned','done'].map((id,i)=>({id,title:['部分验收','已退回','整批结束'][i],phase:'complete',mergeResult:{status:'merged'},
      buildDecisions:{total:2,archived:i===2?2:1,replaced:0,returned:i===1?['T02']:[]}}))]});
 });
 await q('events.sync').click();await q('board.lanes').click();
 await p.locator('[data-lane=delivery]').getByText('等待检查').waitFor();
 assert.doesNotMatch(await p.locator('.fb-columns').textContent(),/整批结束|旧版记录/);
 assert.match(await p.locator('[data-lane=delivery]').textContent(),/已归档 1\/2/);
 assert.match(await p.locator('[data-lane=build]').textContent(),/T02/);
 assert.equal(await q('task.pr').getAttribute('data-hold'),'false');
 await q('paused.open').click();
 assert.match(await p.getByRole('dialog').textContent(),/旧版记录.*计划已更新/);
});

test('partial return preserves other delivery work, CI blockers and parked task inspection',async t=>{
 const {p,q}=await board(t,{flow:false,tickets:0});
 await p.evaluate(()=>{
   window.flow={tasks:[{id:'A',title:'第一项'},{id:'B',title:'第二项'}],units:{A:{state:'PASS'},B:{state:'PASS'}}};
   window.snapshot=()=>({briefs:[],drafts:[],tickets:[],runs:[
     {id:'partial',title:'部分返修',phase:'complete',mergeResult:{status:'merged'},buildDecisions:{total:2,archived:0,returned:['A'],replaced:0}},
     {id:'pr',pr:{number:15},title:'失败的交付',phase:'complete',mergePending:true,dualPassed:true,mergeResult:{status:'waiting',code:'CI_FAILED'}},
     {id:'old',title:'暂停的流程',phase:'develop',active:[],reason:'PLAN_CHANGED',paused:true}]});
 });
 await q('events.sync').click();await q('board.lanes').click();
 await q('task.pr').waitFor();
 assert.match(await q('task.pr').textContent(),/CI 未通过/);
 assert.equal(await q('task.pr').getAttribute('data-hold'),'true');
 await p.locator('[data-lane=build]').getByText('第一项').waitFor();
 assert.match(await p.locator('[data-lane=delivery]').textContent(),/部分返修/);
 await q('board.overview').click();await q('flow.select').click();
 await q('flow.menu').getByRole('button',{name:/历史/}).click();
 await q('flow.menu').getByText('暂停的流程').click();
 await q('node.A').click();await p.waitForTimeout(300);
 assert.equal(await q('node.A').getAttribute('aria-pressed'),'true');
});

test('capture viewer keeps its close control at the top right and returns to the visual evidence',async t=>{
  const {p,q}=await board(t,{flow:false,tickets:0});
  await p.evaluate(()=>{
    const img='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="900"/>');
    window.flow={phase:'test',candidateSha:'current',revision:'rev',requiredChecks:['visual'],
      evidence:[{check:'visual',candidateSha:'current',revision:'rev',status:'PASS',
        visualDiff:{truthDataUrl:img,actualDataUrl:img,diffDataUrl:img}}]};
    window.snapshot=()=>({briefs:[],drafts:[],tickets:[],runs:[{id:'R',title:'视觉核对',...window.flow}]});
  });
  await q('events.sync').click();
  await q('task.R').dblclick();
  await q('trace.visual').click();
  await p.getByRole('button',{name:/查看截图/}).click();
  const enlarge=p.getByRole('button',{name:'放大截图'});
  for(const [theme,width,height] of [['light',1440,900],['dark',1024,640]]){
    await p.setViewportSize({width,height});
    await p.evaluate(detail=>window.dispatchEvent(new CustomEvent('devbaton:theme',{detail})),theme);
    await enlarge.click();
    const viewer=p.locator('.ff-captures[open]'),close=viewer.getByRole('button',{name:/关闭截图/});
    await viewer.locator('img').nth(2).waitFor();
    const bounds=await viewer.boundingBox(),button=await close.boundingBox();
    assert.ok(bounds.x+bounds.width-button.x-button.width<=24,'close button must align to right edge');
    assert.ok(button.y-bounds.y<=20);
    assert.ok(button.y+button.height<=(await viewer.locator('img').first().boundingBox()).y);
    const positions=await viewer.locator('img').evaluateAll(imgs=>imgs.map(img=>img.getBoundingClientRect().top));
    assert.equal(new Set(positions).size,1,'all three captures fit side by side');
    // All three images are interactive, including when they share identical pixels.
    const title=q('capture.title'),stage=q('capture.canvas'),photo=stage.locator('img');
    for(const [id,name] of [['truth','基准'],['actual','实际'],['diff','热力图']]){
      const trigger=viewer.getByTestId('capture.open.'+id);
      await trigger.click();
      await photo.waitFor();
      assert.equal(await title.innerText(),name);
      const area=await stage.boundingBox(),fit=await photo.boundingBox();
      assert.ok(fit.width<=area.width+1 && fit.height<=area.height+1);
      assert.ok(fit.width>button.width*10);
      if(id==='diff'){
        await q('capture.actualSize').click();
        assert.equal((await photo.boundingBox()).width,1440);
        await q('capture.zoomIn').click();
        const zoomed=await photo.boundingBox();
        assert.ok(zoomed.width>1440);
        await p.mouse.move(area.x+area.width/2,area.y+area.height/2);
        await p.mouse.down();await p.mouse.move(area.x+area.width/2+36,area.y+area.height/2+42);
        await p.mouse.up();
        const moved=await photo.boundingBox();
        assert.ok(moved.x>zoomed.x && moved.y>zoomed.y);
        await p.keyboard.press('ArrowLeft');
        assert.equal(await title.innerText(),'实际');
        assert.deepEqual(await photo.boundingBox(),moved);
        await q('capture.select.truth').click();
        assert.equal(await title.innerText(),'基准');
        assert.deepEqual(await photo.boundingBox(),moved);
        await q('capture.fit').click();
        assert.deepEqual(await photo.boundingBox(),fit);
        await stage.hover();
        await p.mouse.wheel(0,-120);
        await p.waitForFunction(w=>document.querySelector('[data-testid="capture.canvas"] img').getBoundingClientRect().width>w,fit.width);
        await p.keyboard.press('0');
        assert.deepEqual(await photo.boundingBox(),fit);
      }
      if(id==='actual')await q('capture.close').click();else await p.keyboard.press('Escape');
      await q('capture.viewer').waitFor({state:'hidden'});
      assert.ok(await viewer.isVisible());
      assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    }
    if(theme==='light')await close.click();else await p.keyboard.press('Escape');
    await viewer.waitFor({state:'hidden'});
    assert.equal(await q('trace.visual').getAttribute('aria-pressed'),'true');
    assert.ok(await enlarge.evaluate(el=>el===document.activeElement));
    await q('capture.thumbnail.diff').click();await stage.waitFor();
    assert.equal(await viewer.count(),0);
    assert.equal(await title.innerText(),'热力图');
    await p.keyboard.press('Escape');
    await stage.waitFor({state:'hidden'});
    assert.ok(await q('capture.thumbnail.diff').evaluate(el=>el===document.activeElement));
  }
});

test('desktop response embeds the complete single-capture layout without external stylesheets', async t=>{
  const html=require('../delivery/desktop.cjs').html();
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1024,height:640}});
  // Use only styles from the shipped HTML, not the esbuild test bundle.
  await p.setContent([...html.matchAll(/<style[^>]*>[\s\S]*?<\/style>/gi)].map(m=>m[0]).join('\n')+
    '<dialog class="cv-viewer"><header class="cv-head"></header><div class="cv-canvas"></div><footer class="cv-tools"></footer></dialog>');
  const geometry=await p.locator('dialog').evaluate(el=>{
    el.showModal();
    return [getComputedStyle(el).display,el.offsetWidth,el.offsetHeight,el.querySelector('.cv-canvas').offsetHeight];
  });
  assert.equal(geometry[0],'grid');
  assert.ok(geometry[1]>960 && geometry[2]>590 && geometry[3]>450,JSON.stringify(geometry));
});
