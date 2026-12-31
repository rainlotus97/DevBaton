const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {discussion}=require('../delivery/studio/conversation.cjs');
function open(t,run,project='work'){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'discussion-'));
 const d=discussion({project,repo:dir,state:dir,runNative:run});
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

async function browserUI(t,{run,model}={}){
 const {launchBrowser}=require('../packages/verifier/playwright-collector');
 const browser=await launchBrowser(require('playwright-core').chromium);
 t.after(()=>browser.close());
 const page=await browser.newPage({reducedMotion:'reduce'});
 page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 t.after(()=>assert.deepEqual(errors,[]));
 const calls=[],requests=[];
 const execute=async(turn,opts)=>{calls.push(turn);return run?run(turn,opts):{text:'已回复',thread:'S28'}};
 const d=open(t,execute),other=open(t,execute,'B');
 const bundle=require('esbuild').buildSync({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QuickDiscussion} from './web/src/components/QuickDiscussion';
  import {BriefStudio} from './web/src/views/BriefStudio';
  import {StudioSettings} from './web/src/components/StudioSettings';
  const root=createRoot(document.getElementById('root'));
  window.EventSource=undefined;
  window.settings=()=>root.render(<StudioSettings projectId="work" tab="models" close={()=>root.render(null)}/>);
  window.discuss=(projectId='work')=>root.render(<QuickDiscussion key={projectId} opening={{projectId}} close={()=>root.render(null)} plan={()=>{}}/>);
  window.brief=(id='b')=>root.render(<BriefStudio key={id} briefId={id} project={{id:'work'}} info={{}}
    deps={{store:{state:{}},wf:{invoke:(_,act,args)=>window.invoke(act,args)}}} onReload={()=>window.adopted=true}/>);
 `},bundle:true,write:false,outfile:'focus.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
 const code=bundle.find(a=>a.path.endsWith('.js')).text;
 const css=bundle.filter(a=>a.path.endsWith('.css')).map(a=>a.text).join('\n');
 await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.pathname==='/studio/project'){
     const {action,args,projectId}=req.postDataJSON();
     requests.push({action,args,projectId});
     const project=projectId==='B'?other:d;
     try{
       if(/^(native|provider)\./.test(action)){
         if(!model)throw Error('No real client probes in browser fixtures');
         return await route.fulfill({json:await model(action,args)});
       }
       return await route.fulfill({json:await project.call(action,args)});
     }
     catch(e){return route.fulfill({status:409,json:{error:e.message}})}
   }
   if(url.pathname==='/studio/file'){
     const h=req.headers();
     const result=(h['x-project']==='B'?other:d).attach(h['x-session'],{name:decodeURIComponent(h['x-name']),version:+h['x-version'],bytes:req.postDataBuffer()});
     return route.fulfill({json:result});
   }
   if(url.pathname==='/studio/preview'){
     const {id,fileId,projectId}=req.postDataJSON(),f=(projectId==='B'?other:d).preview(id,fileId);
     return route.fulfill({body:f.bytes,contentType:f.mime});
   }
   if(url.pathname==='/app.js')return route.fulfill({body:code,contentType:'text/javascript; charset=utf-8'});
   return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="zh-CN"><style>${css}</style><div id="root"></div><script src="/app.js"></script></html>`});
 });
 await page.goto('http://127.0.0.1:47865/');
 const q=id=>page.getByTestId(id);
 return {page,d,q,calls,requests,other};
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

test('C07 reload and switch projects preserve the draft and attachment only in the originating discussion',async t=>{
 const {page,q,d,other,calls}=await browserUI(t);
 await page.evaluate(()=>window.discuss());
 await q('talk.input').fill('保留任务筛选');
 await page.reload();
 await page.evaluate(()=>window.discuss());
 await page.waitForFunction(()=>document.querySelector('textarea')?.value==='保留任务筛选');
 await page.locator('input[type=file]').setInputFiles({name:'F',mimeType:'text/plain',buffer:Buffer.from('A')});
 await q('talk.file').waitFor();
 const original=d.call('talk.list')[0];
 assert.equal(original.files.length,1);
 await page.evaluate(()=>window.discuss('B'));
 await page.waitForFunction(()=>document.querySelector('.qd-project-name')?.textContent==='B'&&!document.querySelector('textarea').disabled);
 assert.equal(await q('talk.input').inputValue(),'');
 assert.equal(await q('talk.fileCount').textContent(),'0');assert.equal(await q('talk.draftCount').textContent(),'0');
 assert.deepEqual(other.call('talk.list'),[]);
 assert.throws(()=>other.preview(original.id,original.files[0].id),/会话/);
 await page.evaluate(()=>window.discuss('work'));
 await q('talk.file').waitFor();
 assert.equal(await q('talk.input').inputValue(),'保留任务筛选');
 assert.equal(await q('talk.file').textContent(),'F');
 assert.equal(calls.length,0);
});

test('C24 stop an active turn from the discussion, retain its file and reject late completion without dispatch',async t=>{
 let finish,signal;
 const {d,page,q,calls,requests}=await browserUI(t,{run:(_,opts)=>new Promise(resolve=>{signal=opts.signal;finish=resolve})});
 const first=d.call('talk.create'),id=first.id;
 const s=d.attach(id,{name:'F',version:first.version,bytes:Buffer.from('pending')});
 d.call('talk.send',{id,version:s.version});
 const response=d.wait(id);
 await page.evaluate(()=>window.discuss());
 await q('talk.cancel').click();
 await page.waitForFunction(()=>document.querySelector('[data-testid="talk.progress"]')?.textContent==='已取消');
 assert.equal(await q('talk.file').textContent(),'F');assert.equal(signal.aborted,true);
 finish({text:'late',thread:'S28'});await response;
 const next=d.call('talk.get',{id});
 assert.deepEqual(next.messages,[]);assert.equal(next.files[0].id,s.files[0].id);
 assert.equal(calls.length,1);
 assert.equal(requests.filter(r=>r.action==='talk.cancel').length,1);
 assert.ok(requests.every(r=>['talk.get','talk.list','talk.cancel','roles.get'].includes(r.action)));
});

test('C19 C21 C22 settings refuse a logged-out client and persist a standalone provider only on explicit save',async t=>{
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'test-harness-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const probes=[],modelCalls=[];
 const open=()=>require('../delivery/studio/harness.cjs').openHarness({project:'work',state,env:{},fetch:async(url,options)=>{
   probes.push({url,method:options.method});
   if(probes.length===1)throw Error('timeout');
   return Response.json({data:[{id:'deepseek-chat'}]});
 }});
 const model=(action,args)=>{
   if(action==='native.probe')return require('../delivery/studio/native.cjs').probeNative(args.engine,{cwd:state,execute:async(engine,params)=>{
     if(params[0]==='--version')return {code:0,stdout:'1.2.3'};
     if(params.includes('--help'))return {code:0,stdout:'resume --sandbox --json'};
     if(params[0]==='login')return {code:1,stdout:'Not logged in'};
     modelCalls.push(engine);throw Error('unexpected command');
   }});
   const method={'provider.get':'get','provider.test':'test','provider.save':'save'}[action];
   if(!method)throw Error('unexpected action');
   return open()[method](args);
 };
 const {page,q,requests}=await browserUI(t,{model});
 const status=(field,value)=>page.waitForFunction(([k,v])=>document.querySelector('[data-testid="'+k+'"]')?.textContent===v,[field,value]);
 await page.evaluate(()=>window.settings());
 await q('models.reload').click();await status('agent.login','未登录');
 assert.equal(await q('agent.run').isEnabled(),false);assert.equal(await q('request.count').textContent(),'0');
 assert.deepEqual(modelCalls,[]);assert.deepEqual(probes,[]);
 const url='https://model.test/v1';
 await q('provider.url').fill(url);await q('provider.save').click();await status('provider.saved','已保存');
 await page.reload();await page.evaluate(()=>window.settings());
 await q('provider.url').waitFor();assert.equal(await q('provider.url').inputValue(),url);
 assert.equal(await q('engine.kind').textContent(),'自管');assert.equal(await q('engine.bridge').textContent(),'无');
 const saved=fs.readFileSync(open().settingsFile,'utf8');
 await q('provider.test').click();await status('provider.status','连接失败');
 await q('provider.test').click();await status('provider.status','已连接');
 assert.equal(await q('provider.saved').textContent(),'未修改');
 assert.deepEqual(probes,Array(2).fill({url:url+'/models',method:'GET'}));
 assert.equal(fs.readFileSync(open().settingsFile,'utf8'),saved);
 assert.equal(requests.filter(r=>r.action==='provider.save').length,1);
 assert.equal(requests.some(r=>r.action==='talk.send'),false);
});

test('C18 C20 after 50 turns a disconnected isolated CLI resumes S28 with one new input and no duplicate messages',async t=>{
 const {runNative}=require('../delivery/studio/native.cjs');
 const {spawnSync}=require('node:child_process');
 const repo=fs.mkdtempSync(path.join(os.tmpdir(),'test-discussion-cli-'));
 t.after(()=>fs.rmSync(repo,{recursive:true,force:true}));
 const executable=path.join(repo,'isolated.cjs');
 // Real subprocess and stdin framing, with a deterministic CLI double. No user login or inherited credentials.
 fs.writeFileSync(executable,`
  const fs=require('node:fs'),args=process.argv.slice(2);
  if(args[0]==='--version')console.log('codex 1.2.3');
  else if(args.includes('--help'))console.log('resume --json --sandbox --image');
  else if(args[0]==='login')console.log('Logged in');
  else{
    fs.appendFileSync('attempts',JSON.stringify({args,text:fs.readFileSync(0,'utf8')})+'\\n');
    console.log(JSON.stringify({type:'thread.started',thread_id:'S28'}));
    if(!fs.existsSync('ready'))process.exit(1);
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已完成'}}));
    console.log(JSON.stringify({type:'turn.completed'}));
  }`);
 const execute=async(engine,args,{input,onStdout})=>{
   assert.equal(engine,'codex');
   const proc=spawnSync(process.execPath,[executable,...args],{cwd:repo,encoding:'utf8',input,env:{},timeout:4500});
   if(proc.error)throw proc.error;
   onStdout?.(proc.stdout);
   return {code:proc.status,stdout:proc.stdout,stderr:proc.stderr};
 };
 const {d,page,q,calls}=await browserUI(t,{run:(turn,opt)=>turn.text==='继续'?runNative(turn,{...opt,execute}):{thread:'S28',text:'历史答复'}});
 const {id}=d.call('talk.create',{engine:'codex'});
 for(let i=0;i<50;i++){
   const stored=d.call('talk.save',{id,version:d.call('talk.get',{id}).version,draft:'历史问题'+i});
   d.call('talk.send',{id,version:stored.version});await d.wait(id);
 }
 await page.evaluate(()=>window.discuss());
 await q('talk.input').fill('继续');await q('talk.send').click();
 await page.waitForFunction(()=>document.querySelector('[data-testid="talk.progress"]')?.textContent.includes('连接失败'));
 const interrupted=d.call('talk.get',{id});
 assert.equal(interrupted.messages.length,100);assert.equal(interrupted.thread,'S28');
 assert.equal(await q('talk.input').inputValue(),'继续');
 fs.writeFileSync(path.join(repo,'ready'),'1');
 await q('talk.send').click();
 await page.waitForFunction(()=>document.querySelectorAll('article[data-role="assistant"]').length===51);
 const current=d.call('talk.get',{id});
 assert.equal(current.status,'idle');assert.equal(current.messages.at(-1).text,'已完成');
 assert.equal(current.thread,'S28');assert.equal(current.messages.length,102);
 assert.equal(current.messages.filter(m=>m.text==='继续').length,1);
 const attempts=fs.readFileSync(path.join(repo,'attempts'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(attempts.length,2);assert.equal(calls.length,52);
 for(const {args,text} of attempts){
   assert.ok(args.includes('resume')&&args.includes('S28'));
   assert.equal(text.split('继续').length-1,1);
   assert.doesNotMatch(text,/历史|base64/);
 }
});

test('quick chat follows short exchanges without growing to a blank panel, then expands for a long reply',async t=>{
 const {page,q,calls,d}=await browserUI(t,{run:async turn=>({thread:'quick',text:turn.text==='细节'?'详细验收步骤与说明。'.repeat(80):'范围已记录。'})});
 await page.evaluate(()=>window.discuss());
 const box=page.locator('section.qd'),editor=q('talk.input');
 await editor.fill('目标');
 await editor.press('Space');
 assert.equal(await editor.inputValue(),'目标 ');
 await editor.press('Enter');
 await page.locator('article[data-role=assistant]').waitFor();
 await page.waitForFunction(()=>document.activeElement===document.querySelector('[data-testid="talk.input"]'));
 assert.equal(await q('talk.mode').textContent(),'快速讨论');
 const small=await box.boundingBox();
 const {width,height}=page.viewportSize();
 assert.ok(small.height<height*.62,'a short reply leaves the board in view');
 assert.ok(Math.abs(2*small.y+small.height-height)<2&&Math.abs(2*small.x+small.width-width)<2);
 await editor.fill('细节');await editor.press('Enter');
 await page.locator('article[data-role=assistant]').nth(1).waitFor();
 await page.locator('.qd.expanded').waitFor();
 assert.equal((await box.boundingBox()).height,height);
 assert.equal(calls[1].thread,'quick');
 assert.equal(d.call('talk.list').length,1);
 assert.equal(await page.locator('.qd-log').evaluate(n=>n.scrollHeight-n.scrollTop-n.clientHeight<3),true);
 assert.equal(await page.evaluate(()=>document.getAnimations().length),0);
 await q('talk.expand').click();
 await editor.fill('下一步');
 assert.equal(await q('talk.mode').textContent(),'快速讨论');
 assert.equal(await page.locator('.qd-log').evaluate(n=>n.scrollHeight>n.clientHeight),true);
 assert.equal(calls.length,2);
 await page.keyboard.press('Escape');
 await page.locator('.qd').waitFor({state:'detached'});
 await page.evaluate(()=>window.discuss());
 await page.waitForFunction(()=>document.querySelector('textarea')?.value==='下一步');
 assert.equal(await q('talk.mode').textContent(),'快速讨论','a previous long answer should not force every new launch full screen');
});

test('long drafts expand after composition, manual shrink sticks and explicit close resets the next launcher',async t=>{
 const {page,q,d,calls}=await browserUI(t);
 await page.evaluate(()=>window.discuss());
 const editor=q('talk.input'),draft='独立验证\n'.repeat(10);
 await editor.fill('需求');
 await editor.dispatchEvent('compositionstart');
 await editor.fill(draft);
 await editor.dispatchEvent('keydown',{key:'Enter',isComposing:true});
 assert.equal(await q('talk.mode').textContent(),'快速讨论');
 await editor.dispatchEvent('compositionend');
 await page.locator('.qd.expanded').waitFor();
 assert.equal(await editor.inputValue(),draft);
 await q('talk.expand').click();
 await editor.fill(draft+'保留');
 await page.waitForFunction(()=>document.querySelector('.qd-actions small')?.textContent==='草稿已保存');
 assert.equal(await q('talk.mode').textContent(),'快速讨论');
 await editor.fill('继续细化');
 await q('talk.expand').click();
 await page.keyboard.press('Escape');
 await page.locator('.qd').waitFor({state:'detached'});
 await page.evaluate(()=>window.discuss());
 await page.waitForFunction(()=>document.querySelector('textarea')?.value==='继续细化');
 assert.equal(await q('talk.mode').textContent(),'快速讨论');
 assert.equal(d.call('talk.list').length,1);
 assert.equal(calls.length,0);
});
