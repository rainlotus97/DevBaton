'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const {buildSync}=require('esbuild');

test('workflow picker distinguishes equal titles, keeps project and pending delivery, and isolates stale runs',async t=>{
  const bundle=buildSync({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {FactoryPanel} from './web/src/components/FactoryPanel';
    const initial={tickets:[],briefs:[],drafts:[],runs:[
      {id:'run-fedcba9876543210',title:'流程进度',phase:'test',draftVersion:5,round:2},
      {id:'run-3333333333333333',title:'已合入变更',phase:'complete',mergeResult:{status:'merged'}},
      {id:'run-1111111111111111',title:'同名流程',phase:'develop',reason:'PLAN_CHANGED',paused:true,active:[],draftVersion:3,round:1},
      {id:'run-2222222222222222',title:'同名流程',phase:'complete',manualAccepted:true,draftVersion:4,round:2},
      ...Array.from({length:20},(_,i)=>({id:'run'+i,phase:'complete',title:'较长且相似的标题'.repeat(10)}))
    ]};
    const source={project:{id:'demo',label:'demo'},initial,refresh:async()=>initial,wf:{
      async invoke(_,action,{runId}){
        window.actions.push(action);
        return {id:runId,tasks:[{id:'A',title:runId}],units:{A:{state:'PASS'}}};
      }
    }};
    window.actions=[];
    createRoot(document.body).render(<FactoryPanel source={source} startOnBoard/>);
  `},bundle:true,write:false,outfile:'flow.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  for(const theme of ['light','dark']){
    const p=await browser.newPage({viewport:{width:1024,height:640},reducedMotion:'reduce'});
    p.setDefaultTimeout(4000);
    await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><body></body></html>'}));
    await p.goto('http://127.0.0.1:47115/');
    await p.evaluate(theme=>localStorage.setItem('devbaton.factory.theme',theme),theme);
    for(const asset of bundle)if(asset.path.endsWith('.css'))await p.addStyleTag({content:asset.text});
    await p.addScriptTag({content:bundle.find(a=>a.path.endsWith('.js')).text});
    const select=p.getByTestId('flow.select'), menu=p.getByTestId('flow.menu');
    assert.match(await select.textContent(),/查看流程/);
    await select.click();
    assert.match(await menu.textContent(),/进度.*依赖/);
    assert.match(await menu.textContent(),/已合入变更/);
    assert.doesNotMatch(await menu.textContent(),/同名流程/);
    await menu.getByRole('button',{name:/历史/}).click();
    const rows=menu.getByRole('option');
    assert.match(await rows.first().textContent(),/同名流程.*v3.*1.*#111111/);
    assert.match(await rows.nth(1).textContent(),/同名流程.*v4.*2.*#222222/);
    assert.ok(await rows.first().evaluate(el=>el.parentElement.clientHeight%el.offsetHeight===0));
    await rows.first().focus();
    await p.keyboard.press('End');
    assert.equal(await rows.last().evaluate(el=>el===document.activeElement),true);
    const bounds=await menu.boundingBox();
    assert.ok(bounds.y+bounds.height<=640&&bounds.x+bounds.width<=1024);
    assert.ok(await rows.last().evaluate(el=>el.getBoundingClientRect().bottom<=el.parentElement.getBoundingClientRect().bottom+1));
    await p.keyboard.press('Home');await p.keyboard.press('ArrowDown');await p.keyboard.press('Enter');
    assert.match(await select.textContent(),/同名流程.*v4/);
    assert.equal(await menu.count(),0);
    await p.keyboard.press('ArrowDown');
    await menu.getByRole('option',{selected:true}).waitFor();
    await p.keyboard.press('Escape');
    assert.equal(await select.evaluate(el=>el===document.activeElement),true);
    assert.equal(await p.getByTestId('project.current').textContent(),'demo');
    assert.ok(await p.evaluate(()=>document.body.scrollHeight<=innerHeight&&actions.every(a=>a==='run_status')));
    await p.close();
  }
});

test('desktop bundle includes the popover styles even when the JS loader excludes CSS',()=>{
  const html=require('../delivery/desktop.cjs').html();
  assert.equal(/\.fb-pick-menu\s*\{\s*position:absolute/.test(html),true);
});
