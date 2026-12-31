'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {projectService}=require('../delivery/desktop/http.cjs');
const {snapshot,policyPath}=require('../delivery/model-store.cjs');
const {resolveAgent}=require('../delivery/model-policy.cjs');

function workspace(t,project='A',patch={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'roles-')));
  const state=path.join(root,'state');
  const config={project,repo:root,state,modelCenter:true,platform:'web',profile:'delivery',
    requiredChecks:['functional','qa','review'],defaultAgent:'build',qaAgent:'qa',reviewAgent:'reviewer',
    agents:{build:{provider:'codex'},qa:{provider:'claude'},reviewer:{provider:'codex'}},...patch};
  const svc=projectService({project,state,repo:root,preview:false,config,client:{info:{}}});
  t.after(()=>{svc.close();fs.rmSync(root,{force:true,recursive:true})});
  return {config,get:()=>svc.call('roles.get'),save:(data)=>svc.call('roles.save',data)};
}

test('studio roles persist the real dispatch policy, retain running snapshots and isolate workspaces',async t=>{
  const a=workspace(t),b=workspace(t,'B');
  const before=await a.get();
  const pinned=snapshot(a.config);
  assert.equal(before.roles.qa.provider,'claude');
  assert.equal(before.roles.delivery.editable,false);
  assert.equal(fs.existsSync(policyPath(a.config)),false);
  const payload={version:before.version,roles:{
    planner:{provider:'claude',model:'planner-A',effort:'medium'},
    developer:{name:'实现者',description:'维护实现和测试',provider:'codex',model:'builder-A',effort:'high'},
    qa:{provider:'dsh',model:'deepseek-flash',effort:'off'},
    review:{provider:'agy-cli',model:'review-A',effort:'medium'},
    delivery:{name:'发布守卫'}
  }};
  const changed=await a.save(payload);
  assert.equal(changed.roles.developer.name,'实现者');
  assert.equal(changed.roles.delivery.name,'发布守卫');
  assert.equal((await a.get()).roles.developer.description,'维护实现和测试');
  assert.equal((await b.get()).roles.developer.name,before.roles.developer.name);
  assert.deepEqual(snapshot(b.config),pinned);
  assert.equal(pinned.developer.model,'');
  const next=snapshot(a.config);
  assert.equal(next.planner.model,'planner-A');
  assert.equal(next.qa.provider,'dsh');
  assert.equal(next.review.provider,'agy-cli');
  assert.ok(resolveAgent(a.config.agents.build,'developer',next).args.includes('builder-A'));
  await assert.rejects(a.save(payload),/更新|过期/);
  const reset=await a.save({version:changed.version,reset:true});
  assert.deepEqual(reset.roles,before.roles);
  assert.deepEqual(snapshot(a.config),pinned);
});

test('rule-based, disabled and read-only roles reject forged model edits',async t=>{
  const a=workspace(t);
  const {version}=await a.get();
  for(const roles of [{delivery:{provider:'codex'}},{other:{}},{developer:{model:'--bad'}},{qa:{command:'other'}}])
    await assert.rejects(a.save({version,roles}));
  assert.equal((await a.get()).version,version);
  const b=workspace(t,'B',{modelCenter:false});
  const locked=await b.get();
  assert.equal(locked.roles.developer.editable,false);
  await assert.rejects(b.save({version:locked.version,roles:{developer:{model:'test'}}}));
  const labels=await b.save({version:locked.version,roles:{qa:{name:'行为检查'}}});
  assert.equal(labels.roles.qa.name,'行为检查');
  assert.equal(snapshot(b.config),undefined);
  const c=workspace(t,'C',{readOnly:true});
  const view=await c.get();
  assert.equal(view.writable,false);
  await assert.rejects(c.save({version:view.version,roles:{qa:{name:'伪修改'}}}),/只读/);
});

test('additional members keep separate opt-ins and reject unsupported execution or duplicate models',async t=>{
  const a=workspace(t);
  const before=await a.get();
  const one={name:'边界审视',description:'核查异常',provider:'claude',model:'model-one'};
  const two={...one,name:'并发审视',model:'model-two'};
  const three={...one,name:'接口审视',provider:'codex',model:'model-three'};
  for(const row of Object.values(before.roles))assert.equal(row.enabled,false);
  for(const roles of [{delivery:{members:[one]}},{developer:{enabled:true,members:[one]}},
    {review:{members:[one,one]}},{review:{members:[{...one,provider:'dsh',model:'deepseek-flash'}],enabled:true}},
    {planner:{enabled:true,members:[]}},{planner:{enabled:true,members:[{...one,command:'other'}]}}]){
    await assert.rejects(a.save({version:before.version,roles}));
  }
  const saved=await a.save({version:before.version,roles:{
    review:{enabled:true,members:[one,two,three]},planner:{members:[one]},qa:{members:[three]}
  }});
  assert.equal(saved.roles.planner.enabled,false);
  assert.equal(saved.roles.qa.enabled,false);
  assert.equal(saved.roles.review.enabled,true);
  assert.deepEqual((await a.get()).roles.review.members,[one,two,three]);
  assert.equal(snapshot(a.config).review.model,'');
  await a.save({version:saved.version,roles:{review:{members:[],enabled:false}}});
  assert.deepEqual((await a.get()).roles.review.members,[]);
});

test('role editor applies a saved project profile live, keeps the other profile isolated and restores defaults',async t=>{
  const {once}=require('node:events');
  const {serveStudio}=require('../delivery/desktop/http.cjs');
  const a=workspace(t),b=workspace(t,'B');
  const registry={resolve:async id=>({id,info:{workspaceKey:id}}),
    registeredConfigs:()=>[a,b].map(({config})=>({...config,id:config.project}))};
  const studio=serveStudio(registry,projectService);
  const files=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {StudioSettings} from './web/src/components/StudioSettings';
    import {useStudioRoles} from './web/src/lib/studioRoles';
    import './web/src/styles/tokens.css';import './web/src/styles/components.css';
    function App(){
      const a=useStudioRoles('A'),b=useStudioRoles('B');
      return <><span id="a">{a.developer.name}</span><span id="b">{b.developer.name}</span>
        <StudioSettings tab="roles" projectId="A" close={()=>{}}/></>;
    }
    createRoot(document.getElementById('app')).render(<App/>);
  `},bundle:true,write:false,outfile:'roles.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
  const server=require('node:http').createServer((req,res)=>{
    if(req.url.startsWith('/studio/'))return studio(req,res);
    const file=files.find(f=>f.path.endsWith(req.url));
    if(file){res.setHeader('Content-Type',req.url.endsWith('.css')?'text/css':'text/javascript');return res.end(file.contents)}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<!doctype html><link rel="stylesheet" href="/roles.css"><div id="app"></div><script src="/roles.js"></script>');
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();studio.close()});
  const browser=await require('../packages/verifier/playwright-collector').launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:'+server.address().port);
  const q=k=>page.getByTestId('roles.'+k);
  await q('developer').waitFor();
  assert.match(await page.locator('.sr-content').textContent(),/本轮文字的前 6000 字，不发送附件或历史消息/);
  await q('developer').click();
  await q('name').fill('实现工作台');
  await q('model').fill('example-model');
  await q('review').click();
  await q('add').click();
  await q('member.model.0').fill('other-reviewer');
  await q('enabled').click();
  assert.equal(await page.locator('.ss-panel').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  assert.equal(await page.locator('.sr-content').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await q('save').click();
  await page.waitForFunction(()=>document.getElementById('a').textContent==='实现工作台');
  assert.equal(await page.locator('#b').textContent(),'开发');
  assert.equal((await a.get()).roles.review.enabled,true);
  assert.equal(snapshot(a.config).developer.model,'example-model');
  await page.reload();
  await q('developer').click();
  assert.equal(await q('name').inputValue(),'实现工作台');
  await q('delivery').click();
  assert.equal(await q('model').count(),0);
  assert.equal(await q('add').count(),0);
  assert.equal(await page.locator('.ss-overlay select').count(),0);
  await q('reset').click();
  assert.equal(snapshot(a.config).developer.model,'example-model');
  await q('save').click();
  await page.waitForFunction(()=>document.getElementById('a').textContent==='开发');
  assert.equal(snapshot(a.config).developer.model,'');
});

test('legacy model edits reject a primary already in the role roster before replacing either setting',async t=>{
  const a=workspace(t);
  const store=require('../delivery/model-store.cjs');
  const file=policyPath(a.config);
  const registry={resolve:async()=>({info:{modelPolicyFile:file}})};
  const member={name:'独立审查',description:'核对接口',provider:'codex',model:'beta'};
  const settings=await a.save({version:(await a.get()).version,roles:{
    review:{model:'alpha',members:[member],enabled:true},
    planner:{members:[{...member,provider:'dsh',model:'deepseek-flash'}]}
  }});
  const original=fs.readFileSync(file);
  const {version,roles}=store.read(file);
  const change=(key,patch)=>store.modelCenter(registry,{projectId:'A',version,roles:{
    ...roles,[key]:{...roles[key],...patch}
  }});
  await assert.rejects(change('review',{model:' BETA '}),/成员.*移除/);
  await assert.rejects(change('planner',{provider:'dsh',model:'',effort:'off'}),/成员.*移除/);
  assert.deepEqual(fs.readFileSync(file),original);
  assert.deepEqual(await a.get(),settings);
  // The same label on another provider remains a different model.
  const next=store.save(file,version,{...roles,review:{...roles.review,provider:'claude',model:'beta'}});
  const current=await a.get();
  assert.equal(current.roles.review.provider,'claude');
  assert.deepEqual(current.roles.review.members,[member]);
  await a.save({version:current.version,roles:{review:{members:[],enabled:false}}});
  assert.throws(()=>store.save(file,next.version,roles),/更新/);
  const clean=store.read(file);
  store.save(file,clean.version,{...clean.roles,review:{...clean.roles.review,provider:'codex',model:'beta'}});
  assert.equal((await a.get()).roles.review.model,'beta');
});

test('a writable project exposes the reviewer member action without enabling extra models',async t=>{
  const a=workspace(t);
  const browser=await require('../packages/verifier/playwright-collector').launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(7500);
  const assets=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {StudioRolesEditor} from './web/src/components/StudioRoles';
    createRoot(document.getElementById('target')).render(<StudioRolesEditor projectId="A"/>);
  `},bundle:true,write:false,outfile:'entry.js'}).outputFiles;
  await page.route('http://localhost/**',async route=>{
    if(route.request().url()==='http://localhost/')return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="target"></div>'});
    assert.equal(route.request().postDataJSON().action,'roles.get');
    return route.fulfill({json:await a.get()});
  });
  await page.goto('http://localhost/');
  await page.addScriptTag({content:assets.find(f=>f.path.endsWith('.js')).text});
  const q=id=>page.getByTestId(id);
  await q('roles.review').click();
  assert.equal(await q('roles.add').innerText(),'＋ 成员');
  assert(await q('roles.add').isEnabled());
  await q('roles.add').click();
  assert.equal(await q('roles.enabled').getAttribute('aria-checked'),'false');
  assert.equal((await a.get()).roles.review.members.length,0);
});

test('C11-1/2 分工仅保存，领取副本须显式确认；会话不伪报指定型号且不影响已开工任务',async t=>{
  const {config}=workspace(t);
  const {repo,state,project}=config;
  fs.writeFileSync(path.join(repo,'sample.js'),'demo');
  const runs=[];
  const client={info:{},call:async name=>name==='list_runs'?{runs}:
    {draftId:'d',draftVersion:2,draft:{project,behaviors:[],cases:[],tasks:[
      {id:'A',title:'补实现',paths:['sample.js'],behaviors:[]},
      {id:'B',title:'核对',paths:['b.js'],behaviors:[],dependsOn:['A']}
    ]}}};
  const service=projectService({project,state,repo,config,client});
  t.after(()=>service.close());
  const call=(action,extra)=>service.call('assignment.'+action,{draftId:'d',version:2,taskId:'A',...extra});
  const before=await call('get');
  assert.equal(before.resolved,'codex');
  const queue=await call('save',{engine:'agy',model:'gemini-x',revision:before.revision});
  assert.equal(queue.state,'queued');assert.equal(queue.folder,undefined);
  const session=await call('save',{engine:'session',model:'incorrect',revision:queue.revision});
  assert.equal(session.model,'');
  await assert.rejects(call('start',{revision:session.revision}),/确认/);
  const row=await call('start',{revision:session.revision,confirmed:true});
  assert.equal(row.state,'running');
  assert.notEqual(row.folder,repo);
  await assert.rejects(call('save',{engine:'agy',revision:row.revision}),/开工/);
  fs.writeFileSync(path.join(row.folder,'sample.js'),'change');
  assert.equal((await call('collect',{revision:row.revision})).state,'done');
  assert.equal(fs.readFileSync(path.join(repo,'sample.js'),'utf8'),'demo');
  const b=await call('get',{taskId:'B'});
  runs.push({draftId:'d',draftVersion:2});
  await assert.rejects(call('save',{taskId:'B',engine:'agy',revision:b.revision}),/已开工/);
});
