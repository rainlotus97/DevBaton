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
