'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {buildSync}=require('esbuild');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const build = contents => buildSync({
  stdin:{loader:'tsx',resolveDir:process.cwd(),contents}, logLevel:'silent',
  bundle:true,write:false,outfile:'shell.js',define:{'process.env.NODE_ENV':'"production"'}
}).outputFiles;
async function pageOf(t){
  const browser = await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const p=await browser.newPage();
  p.setDefaultTimeout(3500);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  return p;
}

test('custom settings controls support keyboard selection and explicit cancellation',async t=>{
  const assets=build(`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {StudioSelect,StudioSwitch} from './web/src/components/StudioControls';
    function App(){
      const [value,change]=useState('dark'),[on,toggle]=useState(false);
      return <><StudioSelect label="Theme" testId="theme" value={value} onChange={change} items={[{value:"dark",label:"Dark"},{value:"light",label:"Light"}]}/>
      <StudioSwitch testId="cross" checked={on} onChange={toggle} label="Review"/></>}
    createRoot(document.body).render(<App/>);`);
  const p=await pageOf(t);
  await p.setContent('<!doctype html><html><body></body></html>');
  for(const asset of assets) if(asset.path.endsWith('.css'))await p.addStyleTag({content:asset.text});
  await p.addScriptTag({content:assets.find(a=>a.path.endsWith('.js')).text});
  const selector=p.getByTestId('theme');
  await selector.click();
  await p.keyboard.press('End');await p.keyboard.press('Escape');
  assert.equal(await selector.textContent(),'Dark');
  await selector.press('Enter');await p.keyboard.press('End');await p.keyboard.press('Enter');
  assert.equal(await selector.textContent(),'Light');
  assert.equal(await p.locator('select').count(),0);
  await p.getByTestId('cross').press('Space');
  assert.equal(await p.getByTestId('cross').getAttribute('aria-checked'),'true');
});

test('C03 C05 reconnect reuses a known project, access denial does not apply',async t=>{
  const p=await pageOf(t);
  const html=fs.readFileSync('delivery/desktop/card.html','utf8');
  const body=html.match(/<dialog id="bindings"[^]*?<\/dialog>/)[0];
  const base='http://127.0.0.1:25080';
  let forbidden=true;
  const posts=[];
  const {text}=build(`import {enableBindings} from './delivery/desktop/bindings.js';
    enableBindings(id=>document.getElementById(id),(tag,msg,css)=>Object.assign(document.createElement(tag),{textContent:msg,className:css||''}),new URLSearchParams(),true);`).find(a=>a.path.endsWith('js'));
  await p.route('**/*',r=>{
    const path=new URL(r.request().url()).pathname;
    if(path==='/bindings')return r.fulfill({json:{bindings:[{projectId:'devbaton',directory:'/work/目录 项目',automatic:true}],projects:[{id:'devbaton',online:true}]}});
    if(path==='/onboard-project'){
      posts.push(r.request().postDataJSON());
      return forbidden?r.fulfill({status:403,json:{error:'拒绝访问'}}):r.fulfill({json:{alreadyRegistered:true,projectId:'devbaton'}});
    }
    return r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><body><button id="openBindings">目录</button>'+body+'</body></html>'});
  });
  await p.goto(base+'/?projectId=devbaton');
  await p.addScriptTag({content:text});
  await p.locator('#openBindings').click();
  const choose=p.getByTestId('bindings.choose'),onboard=p.getByTestId('bindings.onboard');
  await choose.click();
  await p.getByText('拒绝访问',{exact:true}).waitFor();
  assert.equal(await onboard.isDisabled(),true);
  assert.equal(new URL(p.url()).searchParams.get('projectId'),'devbaton');
  forbidden=false;
  await choose.click();
  await p.waitForFunction(()=>!document.getElementById('onboardRepo').disabled);
  await onboard.click();
  await p.waitForURL('**/?view=factory&projectId=devbaton');
  assert.ok(posts.length>=2 && posts.every(x=>!x.apply&&!x.start&&x.directory==='/work/目录 项目'));
});
