const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {discussion}=require('../delivery/studio/conversation.cjs');
function open(t,run){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'discussion-'));
 const d=discussion({project:'work',repo:dir,state:dir,runNative:run});
 t.after(()=>{d.close();fs.rmSync(dir,{recursive:true,force:true})});return d;
}
test('C23 C25 slash text is ordinary input, restore the draft, preserve the original thread and send only this turn',async t=>{
 let calls=[];
 const d=open(t,async (turn,{onEvent})=>{calls.push(turn);onEvent({type:'status',text:'运行中'});return {thread:'t1',text:'已回复'}});
 let s=d.call('talk.create',{});const id=s.id;
 for(const draft of ['/docs/start','追加']){
  s=d.call('talk.save',{id,version:s.version,draft});
  assert.equal(d.call('talk.get',{id}).draft,draft);
  const running=d.call('talk.send',{id,version:s.version});assert.equal(running.status,'running');
  assert.throws(()=>d.call('talk.send',{id,version:s.version}));
  await d.wait(id);s=d.call('talk.get',{id});
 }
 assert.equal(calls.length,2);assert.equal(calls[1].thread,'t1');
 assert.equal(JSON.stringify(calls[1]).includes('/docs/start'),false);
 assert.equal(s.messages.length,4);assert.equal(s.messages[0].text,'/docs/start');
});
test('C24 cancel invalidates late response without dropping the attached file or draft',async t=>{
 let release;
 const d=open(t,()=>new Promise(r=>release=r));
 let s=d.call('talk.create',{});const id=s.id;
 s=d.attach(id,{version:s.version,bytes:Buffer.from('data'),name:'F.txt'});
 s=d.call('talk.send',{id,version:s.version});
 await new Promise(setImmediate);s=d.call('talk.cancel',{id,version:s.version});
 release({text:'too late',thread:'t1'});await d.wait(id);
 const result=d.call('talk.get',{id});
 assert.equal(result.status,'idle');assert.equal(result.files[0].name,'F.txt');
 assert.equal(result.messages.length,0);assert.equal(result.error,'已取消');
});

test('取消后立即重试不被旧进程阻塞，运行轮询不重复发送历史',async t=>{
 const pending=[];
 const d=open(t,async (_turn,opts)=>new Promise(ok=>pending.push({opts,ok})));
 let s=d.call('talk.create',{});const {id}=s;
 s=d.call('talk.save',{id,version:s.version,draft:'只发一次'});
 s=d.call('talk.send',{id,version:s.version});
 await new Promise(setImmediate);
 s=d.call('talk.cancel',{id,version:s.version});
 s=d.call('talk.send',{id,version:s.version});await new Promise(setImmediate);
 pending[0].ok({text:'旧回复',thread:'wrong'});
 await new Promise(setImmediate);
 pending[1].opts.onEvent({type:'tool',name:'read',status:'running'});
 const poll=d.call('talk.get',{id,ifVersion:s.version});
 assert.equal(poll.messages,undefined);assert.equal(poll.unchanged,true);assert.deepEqual(poll.progress,['read · running']);
 const end=d.wait(id);
 pending[1].ok({text:'新回复',thread:'right'});await end;
 const done=d.call('talk.get',{id,ifVersion:s.version});
 assert.equal(done.messages.length,2);assert.equal(done.messages.at(-1).text,'新回复');
});

async function browserUI(t){
 const {launchBrowser}=require('../packages/verifier/playwright-collector');
 const browser=await launchBrowser(require('playwright-core').chromium);
 t.after(()=>browser.close());
 const page=await browser.newPage({reducedMotion:'reduce'});
 page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 t.after(()=>assert.deepEqual(errors,[]));
 const calls=[];
 const d=open(t,async turn=>{calls.push(turn);return {text:'已回复',thread:'S28'}});
 const bundle=require('esbuild').buildSync({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QuickDiscussion} from './web/src/components/QuickDiscussion';
  import {BriefStudio} from './web/src/views/BriefStudio';
  const root=createRoot(document.getElementById('root'));
  window.EventSource=undefined;
  window.discuss=()=>root.render(<QuickDiscussion opening={{projectId:'work'}} close={()=>root.render(null)} plan={()=>{}}/>);
  window.brief=(id='b')=>root.render(<BriefStudio key={id} briefId={id} project={{id:'work'}} info={{}}
    deps={{store:{state:{}},wf:{invoke:(_,act,args)=>window.invoke(act,args)}}} onReload={()=>window.adopted=true}/>);
 `},bundle:true,write:false,outfile:'focus.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
 const code=bundle.find(a=>a.path.endsWith('.js')).text;
 const css=bundle.filter(a=>a.path.endsWith('.css')).map(a=>a.text).join('\n');
 await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.pathname==='/studio/project'){
     const {action,args}=req.postDataJSON();
     try{return await route.fulfill({json:await d.call(action,args)})}
     catch(e){return route.fulfill({status:409,json:{error:e.message}})}
   }
   if(url.pathname==='/studio/file'){
     const h=req.headers();
     const result=d.attach(h['x-session'],{name:decodeURIComponent(h['x-name']),version:+h['x-version'],bytes:req.postDataBuffer()});
     return route.fulfill({json:result});
   }
   if(url.pathname==='/studio/preview'){
     const {id,fileId}=req.postDataJSON(),f=d.preview(id,fileId);
     return route.fulfill({body:f.bytes,contentType:f.mime});
   }
   if(url.pathname==='/app.js')return route.fulfill({body:code,contentType:'text/javascript; charset=utf-8'});
   return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="zh-CN"><style>${css}</style><div id="root"></div><script src="/app.js"></script></html>`});
 });
 await page.goto('http://127.0.0.1:47865/');
 const q=id=>page.getByTestId(id);
 return {page,d,q,calls};
}

test('C07、C23、C25 在防抖期立即刷新恢复原文，预览退出不关闭会话',async t=>{
 const {page,q,calls}=await browserUI(t);
 await page.evaluate(()=>window.discuss());
 await q('talk.input').fill('/docs/start');
 assert.equal(await q('talk.newCount').textContent(),'1');
 await q('talk.expand').click();
 await page.reload();
 await page.evaluate(()=>window.discuss());
 await q('talk.input').waitFor();
 await page.waitForFunction(()=>!document.querySelector('textarea').disabled);
 assert.equal(await q('talk.input').inputValue(),'/docs/start');
 assert.equal(await q('talk.mode').textContent(),'完整会话');
 assert.equal(await q('talk.draftCount').textContent(),'1');
 assert.equal(await q('talk.fileCount').textContent(),'0');
 const file=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
 await page.locator('input[type=file]').setInputFiles({name:'设计稿.png',mimeType:'image/png',buffer:file});
 await page.getByLabel('预览图片').click();
 await page.keyboard.press('Escape');
 await page.getByLabel('关闭预览').waitFor({state:'hidden'});
 assert.equal(await q('talk.input').isVisible(),true);
 assert.equal(await q('talk.input').inputValue(),'/docs/start');
 await q('talk.send').click();
 await q('message.file').waitFor();
 assert.equal(await q('message.file').textContent(),'设计稿.png');
 assert.equal(await q('message.attachmentCount').textContent(),'1');
 assert.equal(await q('request.fileMode').textContent(),'文件引用');
 await q('file.previous').click();
 await q('talk.file').waitFor();
 await q('talk.send').click();
 await page.waitForFunction(()=>document.querySelectorAll('article[data-role="assistant"]').length===2);
 assert.equal(calls.length,2);assert.equal(calls[1].files.length,1);
 assert.equal(calls[1].files[0].path,calls[0].files[0].path);
 assert.equal(calls[1].text,'');
 assert.equal(await q('message.file').textContent(),'设计稿.png');
});

test('C26–C28 旧提案禁止覆写，刷新恢复新版，未决问题禁止采纳',async t=>{
 const {page,q}=await browserUI(t);
 await page.evaluate(()=>{
   const current={briefId:'b',title:'原版',version:1,proposed:true,plan:{title:'原版',tasks:[],behaviors:[],cases:[]}};
   window.simulateExternal=()=>Object.assign(current,{title:'新版',version:2});
   window.invoke=async(act,args)=>{
     if(act==='list_briefs')return {planners:[]};
     if(act==='get_brief')return args.briefId==='unresolved'?{briefId:'unresolved',version:1,title:'待补充',openQuestions:['删除后如何处理']}:{...current};
     if(args.version!==current.version)throw Error('需求对话已更新，请重新打开');
     if(act==='brief_turn')return Object.assign(current,{title:args.title,version:current.version+1});
     if(act==='adopt_plan')return {draftId:'D1'};
     throw Error('unexpected action');
   };
   window.brief();
 });
 await q('brief.confirm').waitFor();
 await page.evaluate(()=>window.simulateExternal());
 await q('brief.confirm').click();
 await q('brief.status').waitFor();assert.equal(await q('brief.status').textContent(),'版本冲突');
 assert.equal(await q('plan.active').textContent(),'0');
 await q('brief.refresh').click();
 await page.waitForFunction(()=>document.querySelector('[data-testid="brief.title"]').value==='新版');
 await q('brief.title').fill('新标题');
 await q('brief.save').click();
 await page.waitForFunction(()=>document.querySelector('[data-testid="brief.version"]').textContent==='3');
 await q('plan.adopt').click();
 await page.waitForFunction(()=>window.adopted);
 await page.evaluate(()=>window.brief('unresolved'));
 await q('brief.refine').click();
 assert.equal(await q('brief.question').textContent(),'删除后如何处理');
 assert.equal(await q('brief.confirm').isEnabled(),false);
 assert.equal(await q('plan.taskCount').textContent(),'0');
});

test('C08 历史文件已撤销，重新关联即拒绝，不再次调用执行器',async t=>{
 const {page,d,q,calls}=await browserUI(t);
 const first=d.call('talk.create',{});
 const attached=d.attach(first.id,{version:first.version,bytes:Buffer.from('authorized'),name:'资料.txt'});
 d.call('talk.send',{id:first.id,version:attached.version});
 await d.wait(first.id);
 fs.unlinkSync(calls[0].files[0].path);
 await page.evaluate(()=>window.discuss());
 await q('file.relink').click();
 await q('file.state').waitFor();
 assert.equal(await q('file.state').textContent(),'拒绝访问');
 assert.equal(await q('talk.send').isEnabled(),false);
 assert.equal(await q('talk.sent').textContent(),'0');
 assert.equal(calls.length,1);
 assert.deepEqual(d.call('talk.get',{id:first.id}).files,[]);
});

test('project discussions keep blank starts local and show named drafts, never session IDs',async t=>{
 const {page,q,d}=await browserUI(t);
 const old=d.call('talk.create',{engine:'codex'});
 d.call('talk.create',{engine:'codex'});
 await page.evaluate(()=>window.discuss());
 await q('talk.input').waitFor();
 await page.waitForFunction(()=>!document.querySelector('textarea').disabled);
 assert.doesNotMatch(await page.locator('.qd').innerText(),/[\da-f]{8}-[\da-f]{4}-/i);
 await q('talk.new').click();
 assert.equal(d.call('talk.list').length,2);
 await q('talk.input').fill('修复列表过滤条件');
 await q('talk.new').click();
 await q('talk.expand').click();
 const history=page.locator('.qd-history [data-session]');
 await history.first().waitFor();
 assert.equal(await history.count(),1);
 assert.match(await history.first().textContent(),/修复列表过滤条件/);
 await history.first().click();
 await page.waitForFunction(()=>document.querySelector('textarea').value==='修复列表过滤条件');
 assert.ok(d.call('talk.get',{id:old.id}));
 await page.keyboard.press('Escape');
 await page.locator('.qd').waitFor({state:'hidden'});
});
