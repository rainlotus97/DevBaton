const test=require('node:test');
const assert=require('node:assert/strict');
const {fromTalk,route}=require('../delivery/studio/requirements.cjs');

test('handoff pins a single completed revision without replaying long discussions or hidden paths',()=>{
 const talk={id:'session1',version:12,title:'收纳',status:'idle',draft:'',messages:[
   {role:'user',text:'old'},{role:'assistant',text:'过期方案'},
   {role:'user',text:'保留当前选择',files:[{id:'a',name:'原图.png',path:'/private/file'}]},
   {role:'assistant',text:'恢复选择'}]};
 const input=fromTalk(talk,12);
 assert.match(input.note,/恢复选择/);
 assert.match(input.note,/原图.png/);
 assert.doesNotMatch(input.note,/private|过期方案/);
 assert.throws(()=>fromTalk(talk,11),/版本/);
 assert.throws(()=>fromTalk({...talk,draft:'仍在修改'},12),/草稿/);
 assert.throws(()=>fromTalk({...talk,status:'running'},12),/讨论/);
});
test('route exposes UI guidance only for tasks that touch UI, never a mandatory browser test for native code',()=>{
 const tasks=[{id:'A',behaviors:['s']},{id:'B',behaviors:['ui']}];
 const behaviors=[{id:'s',ui:{kind:'none'}},{id:'ui',ui:{kind:'modify_page'}}];
 const r=route({tasks,behaviors,platform:'web'});
 assert.deepEqual(r.uiTasks,['B']);
 assert.deepEqual(r.roles,['requirements','implementation','verification','review']);
 assert.ok(r.guidance.includes('devbaton-web'));
 assert.ok(!route({tasks,behaviors,platform:'arkui'}).guidance.includes('devbaton-web'));
 assert.deepEqual(route({tasks,behaviors:behaviors.slice(0,1)}).guidance,[]);
});

async function adoption(t){
 const {DatabaseSync}=require('node:sqlite');
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const {git}=require('../delivery/git.cjs'),{artifacts}=require('../delivery/protocol.cjs');
 const {planningTools}=require('../delivery/planning.cjs'),{requirementTools}=require('../delivery/requirements.cjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-adopt-'));
 const repo=path.join(dir,'repo');
 const db=new DatabaseSync(':memory:');
 t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
 await git(dir,['init','-b','main',repo]);await git(repo,['commit','--allow-empty','-m','seed']);
 const plan=require('../delivery/examples/demo/draft.cjs').exampleTasks(await git(repo,['rev-parse','HEAD']));
 const [guide,settings]=plan.tasks;
 plan.tasks=[
   {...guide,id:'A',title:'定义设置规则',paths:['rules.md']},
   {...guide,id:'B',dependsOn:['A']},{...settings,id:'C',dependsOn:['A']},
   {...settings,id:'D',title:'核对冲突回显',paths:['checks.md'],dependsOn:['B','C']}];
 plan.cases[0].owner='B';plan.cases[1].owner='C';
 const cfg={repo,project:plan.project,platform:'web',requiredChecks:['functional','review'],
   defaultAgent:'dev',reviewAgent:'critic',agents:{dev:{provider:'codex'},critic:{role:'review',provider:'codex'}}};
 const blobs=artifacts(path.join(dir,'artifacts')),drafts=requirementTools(db,blobs);
 const actions=[];
 const planning=planningTools(db,cfg,blobs,{verifyComponents:()=>{},service:name=>{
   assert.equal(name,'requirements');
   return {call:async(action,args)=>{actions.push(action);return drafts[action].call(args)}};
 }});
 t.after(()=>planning.close());
 const call=async(action,args={})=>{
   actions.push(action);
   return (planning.tools[action]||drafts[action]).call(args);
 };
 const create=async(openQuestions=[])=>{
   const item=await call('create_brief',{input:{note:'保留原有的设置并显示冲突'}});
   return call('answer_brief',{briefId:item.briefId,version:item.version,reply:{message:'核对方案',plan:structuredClone(plan),openQuestions}});
 };
 return {create,call,actions,project:plan.project};
}

test('C26 C27 C28 two independent clients adopt a versioned four-task DAG only after open questions are resolved',async t=>{
 const {create,call,actions,project}=await adoption(t);
 const original=await create();
 const {launchBrowser}=require('../packages/verifier/playwright-collector');
 const browser=await launchBrowser(require('playwright-core').chromium);
 t.after(()=>browser.close());
 const output=require('esbuild').buildSync({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
   import React from 'react';
   import {createRoot} from 'react-dom/client';
   import {BriefStudio} from './web/src/views/BriefStudio';
   import {DraftDetail} from './web/src/views/DraftDetail';
   window.EventSource=undefined;
   const root=createRoot(document.querySelector('#app'));
   const project={id:${JSON.stringify(project)},profile:'local',online:true};
   const deps={store:{state:{}},wf:{invoke:(_,action,args)=>window.invoke(action,args)}};
   function reload(){
     root.render(<DraftDetail draftId={deps.store.state.planSelection.id} project={project} info={{}}
       runs={[]} draftsMeta={[]} briefsMeta={[]} deps={deps} onReload={reload}/>);
   }
   window.show=id=>root.render(<BriefStudio key={id} briefId={id} project={project} info={{}} deps={deps} onReload={reload}/>);
 `},bundle:true,write:false,outfile:'adopt.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
 const script=output.find(f=>f.path.endsWith('.js')).text,errors=[];
 async function session(){
   const page=await browser.newPage({reducedMotion:'reduce'});
   page.setDefaultTimeout(7000);
   page.on('pageerror',e=>errors.push(e.message));
   await page.exposeFunction('invoke',call);
   await page.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><div id="app"></div><script>'+script+'</script>'}));
   await page.goto('http://127.0.0.1:47863/');
   await page.evaluate(id=>window.show(id),original.briefId);
   await page.getByTestId('brief.confirm').waitFor();
   return page;
 }
 const [a,b]=await Promise.all([session(),session()]);
 const q=k=>a.getByTestId(k);
 await b.getByTestId('brief.title').fill('新版');
 await b.getByTestId('brief.save').click();
 await b.waitForFunction(v=>Number(document.querySelector('[data-testid="brief.version"]').textContent)===v,original.version+1);
 await q('brief.confirm').click();
 await a.waitForFunction(()=>document.querySelector('[data-testid="brief.status"]')?.textContent==='版本冲突');
 assert.equal(await q('plan.active').textContent(),'0');
 assert.deepEqual((await call('list_drafts')).drafts,[]);
 await q('brief.refresh').click();
 await a.waitForFunction(()=>document.querySelector('[data-testid="brief.title"]')?.value==='新版');
 const unresolved=await create(['删除后如何处理']);
 await b.evaluate(id=>window.show(id),unresolved.briefId);
 await b.getByTestId('brief.refine').click();
 assert.equal(await b.getByTestId('brief.question').textContent(),'删除后如何处理');
 assert.equal(await b.getByTestId('brief.confirm').isEnabled(),false);
 assert.equal(await b.getByTestId('plan.taskCount').textContent(),'0');
 await assert.rejects(call('adopt_plan',{briefId:unresolved.briefId,version:unresolved.version}),/未决问题/);
 assert.deepEqual((await call('list_drafts')).drafts,[]);
 await q('brief.confirm').click();await q('plan.parallel').waitFor();
 for(const [key,value] of [['plan.taskCount','4'],['plan.parallel','B、C'],['plan.active','0'],['skills.ui','已启用']]){
   assert.equal(await q(key).textContent(),value);
 }
 const saved=(await call('list_drafts')).drafts;
 assert.equal(saved.length,1);assert.equal(saved[0].title,'新版');
 const {draft}=await call('get_draft',{draftId:saved[0].id});
 assert.deepEqual(draft.tasks.map(t=>[t.id,t.dependsOn]),[['A',[]],['B',['A']],['C',['A']],['D',['B','C']]]);
 assert.ok(route(draft).guidance.includes('devbaton-web'));
 assert.equal(actions.filter(a=>a==='create_draft').length,1);
 assert.ok(!actions.some(a=>/dispatch|start_run|start_session|execute/.test(a)));
 assert.deepEqual(errors,[]);
});
