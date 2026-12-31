'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const {buildSync}=require('esbuild');

test('P14 delivery offers all pending builds independent of historical focus, filters and trace',async t=>{
  const assets=buildSync({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {FactoryPanel} from './web/src/components/FactoryPanel';
    const merged={phase:'complete',mergeResult:{status:'already-merged'}};
    const waiting={id:'ready',title:'带有很长标题的交付版本'.repeat(8),...merged,pr:{number:13},
      buildDecisions:{total:3,archived:1,returned:['A'],replaced:0}};
    const snapshot=()=>({tickets:[],briefs:[],drafts:[],runs:[
      waiting,
      {...merged,id:'past',title:'旧构建',pr:{number:12},manualAccepted:waiting.buildDecisions.archived===2},
      {...merged,id:'pending',title:'还在等 CI',mergePending:true,mergeResult:{status:'waiting'}},
      {...merged,id:'sim',title:'模拟',simulation:true},
      {...merged,id:'checks',title:'独立测试',testOnly:true},
      {id:'work',title:'未完成的工作',phase:'develop'}
    ]});
    window.finish=()=>waiting.buildDecisions.archived++;
    const source={project:{id:'p',label:'p',profile:'delivery'},initial:snapshot(),refresh:async()=>snapshot(),wf:{
      async invoke(project,action,{runId}){return {id:runId,tasks:[{id:'A',title:'返修'},{id:'B',title:'已归档'},{id:'C',title:'待验收'}],
        units:{A:{state:'PASS'},B:{state:'PASS'},C:{state:'PASS'}}}}
    }};
    window.opened=[];
    window.addEventListener('devbaton:acceptance',e=>window.opened.push(e.detail));
    createRoot(document.getElementById('root')).render(<FactoryPanel source={source} startRunId="past" startOnBoard/>);
  `},bundle:true,write:false,outfile:'board.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1024,height:640},reducedMotion:'reduce'});
  const errors=[];
  p.setDefaultTimeout(4500);
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>'}));
  await p.goto('http://127.0.0.1:47115/');
  for(const asset of assets)if(asset.path.endsWith('.css'))await p.addStyleTag({content:asset.text});
  await p.addScriptTag({content:assets.find(a=>a.path.endsWith('.js')).text});
  const q=id=>p.getByTestId(id);
  const header=q('accept.open');
  const target={projectId:'p',runId:'ready'};
  await q('node.B').click();
  await q('filter.running').click();
  await header.click();
  assert.deepEqual(await p.evaluate(()=>opened),[]);
  await q('accept.build.past').click();
  assert.deepEqual(await p.evaluate(()=>opened.splice(0)),[{projectId:'p',runId:'past'}]);
  await header.click();
  await q('accept.buildCurrent').click();
  assert.deepEqual(await p.evaluate(()=>opened),[target]);
  await q('factory.all').click();
  const card=q('task.ready');
  assert.match(await card.textContent(),/PR #13/);
  const accept=card.getByRole('button',{name:/去验收/}),trace=card.getByRole('button',{name:/查看轨迹/});
  for(const [theme,width,height] of [['light',1024,640],['dark',1440,900]]){
    await p.setViewportSize({width,height});
    await p.evaluate(detail=>window.dispatchEvent(new CustomEvent('devbaton:theme',{detail})),theme);
    await accept.click();
    assert.equal(await p.getByRole('dialog').count(),0);
    assert.ok(await card.evaluate(el=>el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1));
    const primary=await accept.boundingBox(),secondary=await trace.boundingBox();
    assert.ok(secondary.x+secondary.width<=primary.x);
  }
  await trace.click();
  await p.getByRole('dialog').waitFor();
  assert.deepEqual(await p.evaluate(()=>opened),[target,target,target]);
  await p.keyboard.press('Escape');
  await p.evaluate(()=>finish());
  await q('events.sync').click();
  await card.waitFor({state:'detached'});
  assert.equal(await header.isDisabled(),true);
  assert.match(await header.getAttribute('title'),/暂无待验收/);
  assert.equal(await p.getByRole('button',{name:/去验收/}).count(),0);
  assert.deepEqual(errors,[]);
});
