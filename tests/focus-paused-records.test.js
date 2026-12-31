'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const {buildSync}=require('esbuild');

test('only obsolete idle pauses can be tucked away, by project and run revision, without resuming work',async t=>{
  const assets=buildSync({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {FactoryPanel} from './web/src/components/FactoryPanel';
    const root=createRoot(document.getElementById('root'));
    const old={phase:'review',paused:true,active:[],reason:'PLAN_CHANGED',draftVersion:2,round:1};
    window.log=[];
    window.renderProject=(id,round=1)=>{
      const snapshot=()=>({tickets:[],briefs:[],drafts:[{id:'D',title:'新版计划',version:3}],runs:[
        {...old,id:'stale',draftId:'D',title:'旧版皮肤迁移',round},
        {...old,id:'busy',active:['QA'],title:'尚未停稳'},
        {...old,id:'quota',reason:'QUOTA',title:'额度不足'},
        {...old,id:'candidate',phase:'complete',pr:{number:10},mergePending:true,mergeResult:{status:'waiting',code:'CI_FAILED'},title:'PR 待核对'}
      ]});
      const source={project:{id,label:id,profile:'delivery'},initial:snapshot(),refresh:async()=>snapshot(),
        open:(kind,id)=>log.push([kind,id]),wf:{async invoke(project,action,{runId}){
          log.push(action);return {id:runId,tasks:[],units:{}};
        }}};
      root.render(<FactoryPanel key={id+round} source={source} startOnBoard/>);
    };
    renderProject('p');
  `},bundle:true,write:false,outfile:'board.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1024,height:640},reducedMotion:'reduce'});
  p.setDefaultTimeout(4500);
  await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>'}));
  async function load(){
    await p.goto('http://127.0.0.1:47115/');
    for(const asset of assets)if(asset.path.endsWith('.css'))await p.addStyleTag({content:asset.text});
    await p.addScriptTag({content:assets.find(a=>a.path.endsWith('.js')).text});
  }
  await load();
  const q=id=>p.getByTestId(id),dialog=p.getByRole('dialog');
  const close=()=>p.keyboard.press('Escape');
  const checkCount=async n=>assert.match(await q('paused.open').textContent(),new RegExp(String(n)+'$'));
  await checkCount(3);
  assert.match(await q('task.candidate').textContent(),/CI 未通过/);
  await q('paused.open').click();
  assert.match(await q('pause.current').textContent(),/当前阻塞 1/);
  assert.match(await dialog.locator('.fb-pause-row').first().textContent(),/额度/);
  assert.match(await dialog.textContent(),/审批.*重新校验/);
  assert.match(await dialog.textContent(),/额度.*执行器/);
  assert.match(await dialog.textContent(),/仍有.*执行/);
  assert.equal(await dialog.getByRole('button',{name:'收起',exact:true}).count(),1);
  await q('pause.hide.stale').click();
  await checkCount(2);
  assert.doesNotMatch(await dialog.textContent(),/旧版皮肤迁移/);
  await load();await checkCount(2);
  await q('archive.open').click();
  assert.match(await dialog.textContent(),/已收起.*旧版皮肤迁移/);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await close();
  await p.evaluate(()=>renderProject('other'));
  await q('factory.panel').and(p.locator('[data-project=other]')).waitFor();
  await checkCount(3);
  await p.evaluate(()=>renderProject('p',2));
  await q('factory.panel').and(p.locator('[data-project=p]')).waitFor();
  await checkCount(3);
  await load();await q('archive.open').click();
  await q('pause.restore.stale').click();
  await close();await checkCount(3);
  await load();await checkCount(3);
  await q('paused.open').click();
  await dialog.getByRole('button',{name:'核对计划'}).click();
  assert.deepEqual(await p.evaluate(()=>log.filter(x=>x!=='run_status')),[['draft','D']]);
});
