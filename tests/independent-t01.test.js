'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {artifacts}=require('../delivery/protocol.cjs');
const {planningTools}=require('../delivery/planning.cjs');
const {requirementTools}=require('../delivery/requirements.cjs');
const {exampleTasks}=require('../delivery/examples/demo/draft.cjs');
const key=({briefId,version})=>({briefId,version});

function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'t01-'));
  const db=new DatabaseSync(':memory:');
  const blobs=artifacts(dir);
  const drafts=requirementTools(db,blobs);
  const config={repo:process.cwd(),project:'t01-isolated',platform:'web',requiredChecks:['functional','review'],defaultAgent:'dev',reviewAgent:'critic',agents:{dev:{provider:'codex'},critic:{role:'review',provider:'codex'}}};
  const planning=planningTools(db,config,blobs,{service:()=>({call:async(name,args)=>drafts[name].call(args)}),verifyComponents:()=>{},importComponent:async()=>{throw Error('unexpected import');}});
  t.after(()=>{planning.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const call=async(name,args)=> (planning.tools[name]||drafts[name]).call(args);
  call.listen=planning.listen;
  return call;
}

test('partial answers persist and stale replies cannot overwrite newer decisions',async t=>{
  const call=setup(t);
  const start=await call('create_brief',{input:{note:'需求'}});
  const questions=await call('answer_brief',{...key(start),reply:{message:'请确认',openQuestions:['一','二','三']}});
  const saved=await call('brief_turn',{...key(questions),answered:['一','二'],decisions:['答案一','仅 GitHub']});
  assert.deepEqual(saved.openQuestions,['三']);
  assert.deepEqual(saved.decisions,['答案一','仅 GitHub']);
  await assert.rejects(call('brief_turn',{...key(questions),answered:['一'],decisions:['旧答案']}),/已更新/);
  const latest=await call('get_brief',{briefId:start.briefId});
  assert.deepEqual(latest.decisions,saved.decisions);
  assert.deepEqual(latest.openQuestions,['三']);
});

test('adoption only saves a draft and a changed draft rejects the old approval',async t=>{
  const call=setup(t);
  const start=await call('create_brief',{input:{note:'需求'}});
  const plan=exampleTasks(start.original.baseSha);
  const proposal=await call('answer_brief',{...key(start),reply:{message:'建议',plan}});
  assert.equal((await call('list_drafts',{})).drafts.length,0);
  const saved=await call('adopt_plan',key(proposal));
  const approval=(await call('validate_draft',{draft:saved.draft})).revision;
  const changed=await call('update_draft',{draftId:saved.draftId,version:saved.draftVersion,draft:{...saved.draft,title:'修改后'}});
  await assert.rejects(call('freeze_draft',{draftId:saved.draftId,version:saved.draftVersion,approval}),/changed since approval/);
  await assert.rejects(call('freeze_draft',{draftId:saved.draftId,version:changed.draftVersion,approval}),/current revision hash/);
  assert.equal((await call('list_drafts',{})).drafts.length,1);
});


test('A01 open panel observes partial external answers without refresh',async t=>{
  const {EventEmitter}=require('node:events');
  const {chromium}=require('playwright-core');
  const {launchBrowser}=require('../packages/verifier/playwright-collector');
  const call=setup(t);
  const start=await call('create_brief',{input:{note:'需求'}});
  const questions=await call('answer_brief',{...key(start),reply:{message:'请确认',openQuestions:['一','二','三']}});
  const streams=new Set();
  t.after(()=>{for(const stream of streams)stream.emit('close');});
  let browser;
  try { browser=await launchBrowser(chromium); }
  catch(error) { if(/Executable doesn't exist|Failed to launch Chromium/.test(error.message)) return t.skip('本机未安装可用的浏览器'); throw error; }
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.exposeFunction('backendCall',(name,args)=>call(name,args));
  await page.setContent('<!doctype html><title>brief test</title>');
  let connected;
  const ready=new Promise(resolve=>{connected=resolve;});
  await page.exposeFunction('subscribeBrief',()=>{
    const stream=new EventEmitter();stream.writableLength=0;stream.writeHead=()=>{};
    stream.write=data=>{const line=data.split('\n').find(row=>row.startsWith('data: '));if(line)void page.evaluate(value=>window.deliverBriefEvent(value),line.slice(6)).catch(()=>{});};
    stream.end=()=>stream.emit('close');streams.add(stream);call.listen(start.briefId,stream);connected();
  });
  await page.evaluate(()=>{
    const ids=['brief-message','brief-agent','brief-thread','brief-upload','brief-save','brief-send','brief-stop','brief-adjust','brief-stamp','brief-state','brief-compose','brief-preview','brief-library','brief-title','brief-hint','brief-recent','brief-reset','brief-manual','brief','brief-history','brief-drop','brief-files','brief-svg','picker-search','picker-done'];
    for(const id of ids){const el=document.createElement(id==='brief-agent'||id==='brief-recent'?'select':id==='brief-message'?'textarea':'div');el.id=id;document.body.append(el);}
    window.EventSource=class {constructor(){this.readyState=1;window.activeStream=this;window.subscribeBrief();} close(){this.readyState=2;if(window.activeStream===this)window.activeStream=null;}};
    window.deliverBriefEvent=data=>window.activeStream?.onmessage?.({data});
    window.$=id=>document.getElementById(id);
    window.node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
    window.button=(label,fn)=>{const el=node('button',label);el.onclick=()=>Promise.resolve(fn()).catch(report);return el;};
    window.referenceComposer=()=>({dismiss(){},reset(){},values(){return [];}});
    window.action=()=>{};window.project={};window.draftVersion=0;window.view='brief';
    window.navigate=v=>{window.view=v;};window.updateLocation=()=>{};
    window.call=(name,args)=>window.backendCall(name,args);
    window.report=e=>{if(e)console.error(e);};window.deskIcon=()=>node('span');
  });
  const discussion=fs.readFileSync(path.join(__dirname,'../delivery/panel/discussion.js'),'utf8');
  await page.addScriptTag({content:discussion.slice(discussion.indexOf('function discussionStream('))});
  await page.addScriptTag({content:fs.readFileSync(path.join(__dirname,'../delivery/panel/brief.js'),'utf8')+'\nwindow.testBriefRoom=briefRoom;'});
  await page.evaluate(id=>window.testBriefRoom.open(id),start.briefId);
  await ready;
  await page.waitForFunction(()=>window.activeStream?.onmessage);
  const pending=page.getByTestId('brief.pendingCount'), answered=page.getByTestId('brief.answeredCount');
  await pending.waitFor({state:'visible'});
  assert.equal(await answered.isVisible(),true);
  assert.equal(await pending.textContent(),'3');
  assert.equal(await answered.textContent(),'0');
  await call('brief_turn',{...key(questions),answered:['一','二'],decisions:['答案一','答案二']});
  await page.waitForFunction(()=>document.querySelector('[data-testid="brief.pendingCount"]')?.textContent==='1');
  await pending.waitFor({state:'visible'});
  await answered.waitFor({state:'visible'});
  assert.equal(await pending.textContent(),'1');
  assert.equal(await answered.textContent(),'2');
  assert.match(await page.locator('#brief-thread').innerText(),/三/);

  // A02: an outdated write is rejected; explicitly observe the refreshed DOM.
  const current=await call('get_brief',{briefId:start.briefId});
  await call('brief_turn',{...key(current),answered:['三'],decisions:['答案一','仅 GitHub']});
  await assert.rejects(call('brief_turn',{...key(current),answered:['三'],decisions:['旧答案']}),/已更新/);
  await page.waitForFunction(()=>document.querySelector('[data-testid="brief.pendingCount"]')?.textContent==='0');
  const oldReceipt=await pending.elementHandle();
  await page.getByTestId('brief.refresh').click();
  await page.waitForFunction(el=>!el.isConnected,oldReceipt);
  const latest=page.getByTestId('brief.latestChoice');
  await latest.waitFor({state:'visible'});
  await pending.waitFor({state:'visible'});
  assert.equal(await latest.textContent(),'仅 GitHub');
  assert.equal(await pending.textContent(),'0');
});
