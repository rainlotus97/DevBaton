'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
const {launchBrowser} = require('../packages/verifier/browser');
const {chromium} = require('playwright-core');

test('Mac workspace is operable before any discussion and after entering presentation', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  for (const ready of [true, false]) {
    const p = await browser.newPage({viewport:{width:860,height:520},colorScheme:ready?'dark':'light',reducedMotion:'reduce'});
    const errors = [];
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(3500);
    await p.addInitScript(ready => {
      const project = {name:'Workspace long name '.repeat(6),tasks:[],repo:{},members:[],env:{}};
      window.webkit = {messageHandlers:{devbaton:{postMessage({id,method,params}) {
        const result = {state:{p:project,active:'p',projects:[project],theme:'auto'},appInfo:{version:'test'},
          detect:{engine:params.engine,ready:ready&&params.engine==='codex'},models:[]};
        if (!(method in result)) throw Error('Unexpected RPC '+method);
        queueMicrotask(()=>window.devbatonReceive({id,result:result[method]}));
      }}}};
    },ready);
    await p.goto(pathToFileURL(path.resolve(__dirname,'../macos/DevBaton/ui/index.html')).href);
    const action = key => p.locator('[data-act="'+key+'"]:visible').first();
    await action('settings').click();
    await p.keyboard.press('Escape');
    await action('show').click();
    assert.equal(await p.locator('header').isVisible(),false);
    assert.ok(await action('settings').isVisible(),'presentation hides all settings');
    assert.ok(await action('new').isVisible(),'no way to create a local task');
    await action('settings').click();
    await p.getByText('外观',{exact:true}).waitFor();
    await p.keyboard.press('Escape');
    await p.getByRole('button',{name:/返回工作区/}).click();
    assert.ok(await p.locator('header').isVisible());
    await action('new').click();
    await p.fill('#job0','f task');
    await p.keyboard.press('Escape');
    await p.keyboard.press('f');
    await p.keyboard.press('Escape');
    assert.ok(await p.locator('header').isVisible());
    assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth && document.body.scrollHeight<=innerHeight));
    assert.deepEqual(errors,[]);
    await p.close();
  }
});

test('review shows recipients and only saves the Codex session on explicit request',async t=>{
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:860,height:520},colorScheme:'dark',reducedMotion:'reduce'});
  p.setDefaultTimeout(4000);
  await p.addInitScript(()=>{
    const members=[{name:'A',model:'model-A',provider:'codex',review:true},{name:'B',model:'model-B',provider:'agy-cli',review:true}];
    const job={id:'j1',round:1,text:'计数',engine:'session',state:'returned',paths:['count.js'],depends:[],result:{source:'session'}};
    const project={name:'P',tasks:[job],members,repo:{},env:{}};
    const state={p:project,active:'p',projects:[project],theme:'dark'};
    window.requestsSent=[];
    window.webkit={messageHandlers:{devbaton:{postMessage({id,method,params}){
      if(method==='review'){
        window.requestsSent.push(params.retainReview);
        job.result.review={status:'PASS',crossVerified:params.retainReview,
          votes:members.map(member=>({member,status:'PASS',modelSource:params.retainReview?'reported':'configured',findings:[]}))};
      }
      const result={state,review:state,appInfo:{version:'test'},detect:{engine:params.engine,ready:false}};
      queueMicrotask(()=>window.devbatonReceive({id,result:structuredClone(result[method])}));
    }}}};
  });
  await p.goto(pathToFileURL(path.resolve(__dirname,'../macos/DevBaton/ui/index.html')).href);
  const act=key=>p.locator('[data-act="'+key+'"]:visible').first().click();
  await act('detail');
  for(const key of ['review','verifiedReview']){
    await act('reviewOptions');
    for(const text of ['model-A','model-B','保存本次只读评审会话'])await p.getByText(text).first().waitFor();
    await act(key);
    await p.getByText(key==='review'?'未核实':'已核实跨模型').first().waitFor();
  }
  assert.deepEqual(await p.evaluate(()=>window.requestsSent),[false,true]);
});
