'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const {buildSync}=require('esbuild');
const assets=buildSync({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import './delivery/desktop/workbench.css';
  import {FactoryPanel} from './web/src/components/FactoryPanel';
  const snapshot=()=>({briefs:[],drafts:[],runs:window.flow?[{id:'R',phase:'develop',title:'项目'}]:[],tickets:window.tickets.slice()});
  const src={project:{id:'devbaton',label:'DevBaton'},initial:snapshot(),open(){},refresh:async()=>snapshot(),wf:{
    async invoke(){return structuredClone(window.flow)}
  }};
  createRoot(document.getElementById('mount')).render(<FactoryPanel source={src} startOnBoard/>);
`},bundle:true,write:false,outfile:'factory.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
async function fixture(t,{flow=false,motion=false,clock=false}={}){
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:motion?'no-preference':'reduce'});
  p.setDefaultTimeout(5000);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await p.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><body><div id="mount"></div><div id="top"><nav id="workspaceNav">DevBaton</nav></div></body></html>'}));
  await p.goto('http://127.0.0.1:46662/?view=factory&projectId=devbaton');
  if(clock){
    await p.clock.install({time:new Date('2026-01-02T10:00:00Z')});
    await p.clock.pauseAt(new Date('2026-01-02T10:00:10Z'));
  }
  await p.evaluate(flow=>{
    window.flow=flow?{id:'R',tasks:[{id:'B',title:'就绪'},{id:'A',title:'处理',dependsOn:['B']}],
      units:{A:{state:'READY'},B:{state:'RUNNING'}}}:null;
    window.tickets=flow?[]:[{taskId:'K',title:'开发 K',status:'doing'},...Array.from({length:12},(_,i)=>({taskId:'T-'+i,title:'未开始 '+i,status:'todo'}))];
  },flow);
  for(const a of assets)if(a.path.endsWith('.css'))await p.addStyleTag({content:a.text});
  await p.addScriptTag({content:assets.find(a=>a.path.endsWith('.js')).text});
  const q=id=>p.getByTestId(id);
  await q('factory.panel').waitFor();
  return {p,q,mode:()=>q('display.mode').textContent(),event:(name,detail)=>p.evaluate(({name,detail})=>window.dispatchEvent(new CustomEvent('devbaton:'+name,{detail})),{name,detail})};
}

test('C13 presentation has zero navigation, restores page and selection, keyboard can reveal transient tools',async t=>{
  const {p,q,mode,event}=await fixture(t);
  await q('task.K').click();
  await q('lane.next').click();
  assert.equal(await q('lane.page').textContent(),'2/4');
  await q('factory.present').click();
  assert.equal(await mode(),'展示');
  assert.equal(await q('layout.navigationHeight').textContent(),'0');
  await q('display.exit').click();
  await q('lane.page').filter({hasText:'2/4'}).waitFor();
  assert.equal(await q('task.selected').textContent(),'K');
  assert.equal(await q('lane.page').textContent(),'2/4');
  await p.keyboard.press('f');
  await p.mouse.move(400,400);
  await q('display.exit').waitFor({state:'hidden'});
  for(const [width,height] of [[1024,640],[1280,720],[1366,768],[1440,900],[1536,864],[1920,1080]]){
    await p.setViewportSize({width,height});
    for(const theme of ['light','dark']){
      await event('theme',theme);
      assert.deepEqual(await p.evaluate(()=>[
        ...Array.from(document.querySelectorAll('#top,#workspaceNav,.fb-head,.fb-input,.fb-toolbar'),n=>n.offsetHeight),
        document.documentElement.scrollHeight-innerHeight,document.documentElement.scrollWidth-innerWidth,
        document.querySelector('.fb-root').scrollHeight-innerHeight
      ]),[0,0,0,0,0,0,0,0]);
    }
  }
  await p.keyboard.press('Tab');
  assert.equal(await q('display.fullscreen').isVisible(),true);
  await p.keyboard.press('Escape');
  assert.equal(await mode(),'日常');
});
test('C14 foreground deadline, idle setting disabled, focus suspended and resumed',async t=>{
  const {p,mode,event}=await fixture(t,{clock:true});
  await p.clock.fastForward(119000);
  assert.equal(await mode(),'日常');
  await p.clock.fastForward(1000);
  assert.equal(await mode(),'展示');
  assert.equal(await p.evaluate(()=>!!document.fullscreenElement),false);
  await p.keyboard.press('Escape');
  await event('idle',0);
  await p.clock.fastForward(301000);
  assert.equal(await mode(),'日常');
  await event('idle',10);
  await p.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await p.clock.fastForward(11000);
  assert.equal(await mode(),'日常');
  await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await p.clock.fastForward(10000);
  assert.equal(await mode(),'展示');
});
test('C15 non-empty quick entry survives even when blurred',async t=>{
  const {q,p,mode}=await fixture(t,{clock:true});
  await p.clock.fastForward(119000);
  await q('quick.input').fill('还有一项');
  await q('quick.input').blur();
  await p.clock.fastForward(121000);
  assert.equal(await mode(),'日常');
  assert.equal(await q('quick.input').inputValue(),'还有一项');
});
test('C16 running conversation prevents idle entry until it finishes, without pausing factory',async t=>{
  const {p,mode,event,q}=await fixture(t,{clock:true});
  await event('busy',true);
  await p.evaluate(()=>{window.tickets[0].title='后台任务已更新'});
  await p.clock.fastForward(121000);
  assert.equal(await mode(),'日常');
  assert.equal(await q('factory.running').textContent(),'1');
  await q('task.K').filter({hasText:'后台任务已更新'}).waitFor();
  await event('busy',false);
  await p.clock.fastForward(120000);
  assert.equal(await mode(),'展示');
});
test('C17 dependency completion moves A to development immediately in reduced motion',async t=>{
  const {p,q}=await fixture(t,{flow:true});
  assert.match(await q('task.A').textContent(),/等待 B/);
  await p.evaluate(()=>{flow.units.B.state='PASS';flow.units.A.state='RUNNING'});
  await q('events.sync').click();
  await p.locator('[data-lane=build] [data-testid="task.A"]').waitFor();
  assert.match(await q('task.A').textContent(),/开发中/);
  assert.equal(await q('motion.active').textContent(),'0');
  assert.equal(await p.locator('.ff-flight').count(),0);
});
test('completed cards fold into the archive and an interrupted animation leaves no duplicates',async t=>{
  const {p,q}=await fixture(t,{motion:true});
  await q('task.K').waitFor();
  await p.evaluate(()=>{tickets[0]={...tickets[0],status:'done'}});
  await q('events.sync').click();
  await p.locator('.ff-flight[data-arrival="archive"]').waitFor();
  await p.emulateMedia({reducedMotion:'reduce'});
  await p.locator('.ff-flight').waitFor({state:'detached'});
  assert.equal(await q('motion.active').textContent(),'0');
  assert.equal(await q('task.K').count(),0);
  assert.match(await q('archive.open').textContent(),/1/);
});

test('F and Space restore the workspace exactly once, a text editor owns its own shortcuts',async t=>{
  const {q,p,mode}=await fixture(t);
  await p.evaluate(()=>{
    window.opened=[];
    window.addEventListener('devbaton:discuss',e=>opened.push(e.detail));
  });
  await q('quick.input').focus();
  await p.keyboard.type('f/');
  assert.equal(await q('quick.input').inputValue(),'f/');
  await q('quick.input').fill('');
  await q('quick.input').blur();
  await p.keyboard.press('f');
  assert.equal(await mode(),'展示');
  await p.mouse.move(400,3);
  await q('display.fullscreen').click();
  await p.waitForFunction(()=>document.fullscreenElement===document.documentElement);
  await p.evaluate(()=>document.activeElement.blur());await p.keyboard.press('Space');
  await p.waitForFunction(()=>!document.fullscreenElement);
  assert.equal(await mode(),'日常');
  assert.deepEqual(await p.evaluate(()=>opened),[{projectId:'devbaton'}]);
});
test('ime composition and open task details prevent idle presentation, Escape dismisses only the drawer',async t=>{
  const {p,q,mode}=await fixture(t,{clock:true});
  await p.evaluate(()=>window.dispatchEvent(new CompositionEvent('compositionstart')));
  await p.clock.fastForward(121000);
  assert.equal(await mode(),'日常');
  await p.evaluate(()=>window.dispatchEvent(new CompositionEvent('compositionend')));
  await q('task.K').click();
  await q('task.K').click();
  await p.getByRole('dialog').waitFor();
  await p.clock.fastForward(121000);
  assert.equal(await mode(),'日常');
  await p.keyboard.press('Escape');
  assert.equal(await p.getByRole('dialog').count(),0);
  assert.equal(await mode(),'日常');
});

test('manual presentation leaves time to reach exit, then hides tools until top-edge movement',async t=>{
  const {p,q}=await fixture(t,{clock:true});
  await q('factory.present').click();
  await p.mouse.move(400,400);
  await p.clock.fastForward(3000);
  assert.equal(await q('display.exit').isVisible(),true);
  await p.clock.fastForward(2100);
  assert.equal(await q('display.exit').isVisible(),false);
  await p.mouse.move(500,2);
  await q('display.exit').click();
  assert.equal(await q('display.mode').textContent(),'日常');
});
