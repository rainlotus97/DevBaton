'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {once}=require('node:events');
const {bridge}=require('../delivery/desktop.cjs');
const {tasks}=require('../delivery/desktop/tasks.cjs');
const {launchBrowser}=require('../packages/verifier/playwright-collector');

async function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-task-'));
  const store=tasks(root),briefs=[];
  const project={id:'alpha',info:{profile:'local',workspaceKey:'alpha'},
    async call(action,args){
      if(action==='create_brief'){
        assert.equal(args.input.files[0].name,'screen.png');
        const brief={briefId:'B1',version:1,original:{sources:[{id:'png1',name:'screen.png',type:'png'}]}};
        briefs.push(args.input);return brief;
      }
      if(action==='list_briefs')return {briefs:[{id:'B1',version:1,createdAt:new Date().toISOString()}]};
      throw Error('unexpected '+action);
    }};
  const server=bridge({tasks:store,resolve:id=>{assert.equal(id,'alpha');return project}},0);
  await once(server,'listening');
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(async()=>{await browser.close();server.close();server.closeAllConnections();fs.rmSync(root,{recursive:true,force:true})});
  const output=require('esbuild').buildSync({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import './web/src/styles/factory.css';
    import {StudioTask} from './web/src/components/StudioTask';
    const root=createRoot(document.querySelector('.fb-root'));
    const close=()=>root.render(null);
    window.show=(projectId='alpha')=>root.render(<StudioTask projectId={projectId} close={close}
      discuss={(text,files)=>{window.discussion={text,files};close()}}
      created={id=>{window.created=id;close()}}/>);
    window.show();
  `},bundle:true,write:false,outfile:'test.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
  const js=output.find(f=>f.path.endsWith('.js')).text;
  const css=output.find(f=>f.path.endsWith('.css')).text;
  const page=await browser.newPage({viewport:{width:1080,height:720},reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  const url='http://127.0.0.1:'+server.address().port+'/?view=factory&projectId=alpha';
  await page.route(url,route=>route.fulfill({contentType:'text/html; charset=utf-8',
    body:'<!doctype html><style>body{margin:0}'+css+'</style><div class="ff-shell fb-root"></div><script>'+js+'</script>'}));
  const requests=[];
  page.on('request',request=>{if(request.url().endsWith('/card'))requests.push(request.postDataJSON())});
  await page.goto(url);
  return {page,requests,briefs,url,q:k=>page.getByTestId('studioTask.'+k),list:()=>store.call(project,{action:'list'}),
    get:taskId=>store.call(project,{action:'get',taskId})};
}
async function imageInput(page,paste=true){
  await page.evaluate(paste=>{
    const canvas=document.createElement('canvas');canvas.width=48;canvas.height=32;
    const ctx=canvas.getContext('2d');ctx.fillStyle='royalblue';ctx.fillRect(0,0,48,32);
    const data=new DataTransfer();
    return new Promise(done=>canvas.toBlob(blob=>{
      data.items.add(new File([blob],'screen.png',{type:'image/png'}));
      const target=document.querySelector('[data-testid="studioTask.note"]');
      target.dispatchEvent(paste?new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}):
        new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));done();
    }));
  },paste);
}
test('StudioTask inherits both themes, keeps per-project drafts and passes binary screenshots to discussion without navigation',async t=>{
  const {page,q,url,requests,list}=await setup(t);
  await q('note').fill('刷新后保留筛选');
  await q('expected').fill('显示上次的选项');
  await q('files').setInputFiles({name:'wrong.txt',mimeType:'text/plain',buffer:Buffer.from('not an image')});
  await q('error').waitFor();
  assert.equal(await q('image').count(),0);assert.equal(requests.length,0);
  await imageInput(page);
  await q('image').waitFor();
  await page.keyboard.press('Escape');
  await q('dialog').waitFor({state:'hidden'});
  await page.evaluate(()=>window.show('beta'));
  assert.equal(await q('note').inputValue(),'');
  await q('close').click();
  await page.reload();
  await q('image').waitFor();
  assert.equal(await q('note').inputValue(),'刷新后保留筛选');
  assert.equal(await q('expected').inputValue(),'显示上次的选项');
  for(const [theme,expected] of [['dark','rgb(25, 27, 30)'],['light','rgb(255, 255, 255)']]){
    await page.evaluate(theme=>{document.querySelector('.fb-root').dataset.appearance=theme},theme);
    const dialog=await q('dialog').evaluate(n=>({color:getComputedStyle(n).backgroundColor,width:n.offsetWidth,overflow:document.body.scrollHeight>innerHeight}));
    assert.equal(dialog.color,expected);assert.ok(dialog.width>=595&&dialog.width<=645);assert.equal(dialog.overflow,false);
    if(process.env.STUDIO_TASK_CAPTURE)await page.screenshot({path:path.join(process.env.STUDIO_TASK_CAPTURE,'studio-task-'+theme+'.png')});
  }
  assert.equal(await q('dialog').evaluate(n=>getComputedStyle(n).animationName),'none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  assert.equal(await q('dialog').evaluate(n=>getComputedStyle(n).animationName),'st-show');
  await q('remove').click();await q('image').waitFor({state:'hidden'});
  await imageInput(page,false);await q('image').waitFor();await q('discuss').click();
  const info=await page.evaluate(()=>({text:window.discussion.text,files:window.discussion.files.map(f=>[f instanceof File,f.name])}));
  assert.match(info.text,/刷新后保留筛选/);assert.match(info.text,/显示上次的选项/);
  assert.deepEqual(info.files,[[true,'screen.png']]);
  assert.equal(page.url(),url);assert.equal(list().total,0);assert.equal(requests.length,0);
});
test('StudioTask saves on the same board and retries a lost create reply without duplicating the task or screenshot',async t=>{
  const {page,q,url,requests,list,get,briefs}=await setup(t);
  assert.equal(await q('save').isEnabled(),false);
  await q('note').fill('修复筛选');await q('expected').fill('关闭再开保持');
  await imageInput(page,false);await q('image').waitFor();
  let lost=true;
  await page.route('**/card',async route=>{
    if(route.request().postDataJSON().name!=='task'||!lost)return route.continue();
    lost=false;await route.fetch();await route.abort('failed');
  });
  await q('save').evaluate(n=>{n.click();n.click()});
  await q('error').waitFor();
  assert.equal(list().total,1);assert.equal(requests.filter(r=>r.name==='task').length,1);
  await page.reload();await q('save').click();
  await page.waitForFunction(()=>!!window.created);
  const task=get(await page.evaluate(()=>window.created));
  assert.equal(list().total,1);assert.equal(briefs.length,1);
  assert.equal(task.note,'修复筛选');assert.equal(task.expected,'关闭再开保持');
  assert.equal(task.briefId,'B1');assert.equal(task.briefVersion,1);
  const calls=requests.filter(r=>r.name==='task');
  assert.equal(calls.length,2);assert.equal(calls[0].arguments.requestId,calls[1].arguments.requestId);
  assert.ok(calls[0].arguments.requestId);assert.doesNotMatch(JSON.stringify(calls),/base64/);
  assert.equal(page.url(),url);
  await page.evaluate(()=>window.show());
  assert.equal(await q('note').inputValue(),'');
  await q('note').fill('无图任务');await page.keyboard.press('Control+Enter');
  await q('dialog').waitFor({state:'hidden'});
  assert.equal(list().total,2);assert.equal(briefs.length,1);
});
