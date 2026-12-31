'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const {serveStudio}=require('../delivery/desktop/http.cjs');
const {discussion}=require('../delivery/studio/conversation.cjs');
async function host(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'工厂 project '));
  let offline=false,binding='bound';
  const registry={root:dir,registeredConfigs:()=>[{id:'A',project:'A',repo:dir,state:dir}],
    resolve:async id=>{if(offline)throw Error('离线');return {id,info:{workspaceKey:binding,project:id}}}};
  const studio=serveStudio(registry,p=>discussion(p));
  const server=require('node:http').createServer(studio);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.close();studio.close();fs.rmSync(dir,{recursive:true,force:true})});
  const url='http://127.0.0.1:'+server.address().port;
  const post=(action,args={},projectId='A',origin=url)=>fetch(url+'/studio/project',{method:'POST',
    headers:{Origin:origin,'X-UIForge-Inbox':'1','Content-Type':'application/json'},body:JSON.stringify({action,projectId,args})});
  return {post,url,setOffline:v=>offline=v,change:()=>binding='replaced'};
}
test('project service re-resolves the current binding; failure and other projects never inherit an account',async t=>{
  const h=await host(t);
  const s=await (await h.post('talk.create')).json();
  assert.ok(s.id);
  assert.equal((await h.post('talk.get',{id:s.id},'B')).status,403);
  assert.equal((await h.post('talk.create',{},'A','https://example.org')).status,403);
  h.setOffline(true);assert.equal((await h.post('talk.get',{id:s.id})).status,503);
  h.setOffline(false);assert.equal((await (await h.post('talk.get',{id:s.id})).json()).id,s.id);
  h.change();assert.equal((await h.post('talk.get',{id:s.id})).status,409);
});
test('file transfer and preview are binary, session scoped and read back identical bytes',async t=>{
  const {url,post}=await host(t);
  const row=await (await post('talk.create')).json();
  const data=Buffer.from('文件内容');
  const saved=await (await fetch(url+'/studio/file',{method:'POST',body:data,headers:{Origin:url,'X-UIForge-Inbox':'1','X-Project':'A','X-Session':row.id,
    'X-Version':String(row.version),'X-Name':encodeURIComponent('截图 测试.txt'),'Content-Type':'application/octet-stream'}})).json();
  const image=await fetch(url+'/studio/preview',{method:'POST',headers:{Origin:url,'X-UIForge-Inbox':'1','Content-Type':'application/json'},
    body:JSON.stringify({projectId:'A',id:row.id,fileId:saved.files[0].id})});
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),data);
  assert.equal(image.headers.get('cache-control'),'no-store');
});
test('desktop project services never promote browser frames, even with forged management flags',async t=>{
  const {projectService}=require('../delivery/desktop/http.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'本地面板-'));
  const client={info:{},call:async()=>{throw Error('no workflow access')}};
  const service=projectService({project:'desktop',repo:dir,state:dir,client,config:{},preview:true});
  t.after(()=>{service.close();fs.rmSync(dir,{recursive:true,force:true})});
  assert.equal((await service.call('baseline.list',{})).canManage,false);
  await assert.rejects(service.call('baseline.stage',{canStage:true}),/不允许/);
  await assert.rejects(service.call('baseline.confirm',{canManage:true}),/权限/);
  await assert.rejects(service.call('requirements.prepare',{}),/预览/);
  assert.equal((await service.call('review.settings',{})).cross,false);
  await assert.rejects(service.call('review.save',{cross:true}),/权限/);
});
test('workbench embeds custom discussion styles even when the card bundle excludes css',()=>{
  const html=require('../delivery/desktop.cjs').html();
  for(const style of ['.qd-layer{','.studio-picker{'])assert.ok(html.includes(style));
});
test('a local isolated reference editor cannot authorize review or model calls',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fixture-pair-'));
 const studio=require('../delivery/desktop/http.cjs').projectService({project:'pilot',repo:dir,state:dir,
   client:{info:{}},preview:true,previewBaselines:true});
 t.after(()=>{studio.close();fs.rmSync(dir,{recursive:true,force:true})});
 assert.equal((await studio.call('baseline.list')).canManage,true);
 await assert.rejects(studio.call('review.save',{cross:true}),/权限/);
 await assert.rejects(studio.call('talk.send',{id:'x'}),/只读/);
});

/** Isolated workspaces with real local MCP transport, registry and desktop bridge. */
async function workspace(t,ids=['devbaton']){
  const {Client,serve,tool,record}=require('../delivery/mcp.cjs');
  const {bridge}=require('../delivery/desktop.cjs');
  const {destination}=require('../delivery/desktop/open.cjs');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'db-workspace-')));
  const servers=[],rows=[],offline=new Set(),revoked=new Set();
  t.after(async()=>{
    await Promise.all(servers.map(s=>new Promise(resolve=>{s.close(resolve);s.closeAllConnections()})));
    fs.rmSync(root,{recursive:true,force:true});
  });
  const directory=id=>path.join(root,id+' 目录');
  for(const id of ids){
    const repo=directory(id);fs.mkdirSync(repo);
    const cfg={project:id,profile:'local',platform:'web',repo,state:path.join(root,'state-'+id),readOnly:id==='B'};
    const key=require('../delivery/inbox.cjs').workspaceKey(cfg);
    const info={project:id,profile:'local',platform:'web',workspaceKey:key,agents:[],requiredChecks:[],checkModes:{},readOnly:id==='C'};
    const operations={
      project_info:()=>{if(offline.has(id))throw Error('offline');return {...info,readOnly:info.readOnly||revoked.has(id)}},
      list_runs:()=>({runs:[]}),list_drafts:()=>({drafts:[]}),list_briefs:()=>({briefs:[],planners:[]}),list_components:()=>({bundles:[]})
    };
    const tools=Object.fromEntries(Object.entries(operations).map(([n,fn])=>[n,tool(n,record,fn)]));
    const workflow=serve('test-'+id,tools,{port:0,workspaceKey:key,panel:require('../delivery/panel.cjs').panel(cfg)});
    servers.push(workflow);await once(workflow,'listening');
    const config=path.join(root,id+'.json');fs.writeFileSync(config,JSON.stringify({...cfg,port:workflow.address().port}));
    rows.push({id,label:id,config});
  }
  const file=path.join(root,'projects.json');fs.writeFileSync(file,JSON.stringify({projects:rows}));
  const registry=require('../delivery/desktop/projects.cjs').projects(file);
  const app=bridge(registry,0);servers.push(app);await once(app,'listening');
  const origin='http://127.0.0.1:'+app.address().port;
  const post=(action,args={},projectId='devbaton')=>fetch(origin+'/studio/project',{method:'POST',
    headers:{Origin:origin,'X-UIForge-Inbox':'1','Content-Type':'application/json'},body:JSON.stringify({action,args,projectId})});
  const mcp=(name='open_workspace',id='devbaton')=>new Client(origin+'/mcp').call(name,{directory:directory(id)});
  const open=(id='devbaton')=>destination(['factory','--directory',directory(id)],origin);
  return {registry,directory,mcp,open,post,offline,revoked};
}
test('C03 repeated directory entry reuses one registered workspace across clients',async t=>{
  const {registry,open,mcp}=await workspace(t);
  const first=await open();
  assert.equal(new URL(first.url).searchParams.get('projectId'),'devbaton');
  assert.equal(new URL(first.url).searchParams.get('view'),'factory');
  assert.equal((await mcp('check_workspace')).projectId,'devbaton');
  assert.equal((await mcp()).projectId,'devbaton');
  assert.equal((await open()).url,first.url);
  assert.deepEqual((await registry.list()).map(r=>r.id),['devbaton']);
  assert.equal(registry.bindings.list().length,0);
});
test('C05 unavailable directory cannot create or replace a workspace',async t=>{
  const {registry,open,mcp,directory}=await workspace(t,['A']);
  const before=await open('A'),repo=directory('A');
  fs.renameSync(repo,repo+'.offline');
  try{
    await assert.rejects(mcp('open_workspace','A'),/不可访问|目录/);
    await assert.rejects(open('A'));
  }finally{fs.renameSync(repo+'.offline',repo)}
  assert.equal((await open('A')).url,before.url);
  assert.deepEqual((await registry.list()).map(r=>r.id),['A']);
  assert.equal(registry.bindings.list().length,0);
});
test('C60 desktop MCP access follows both project and workflow permissions',async t=>{
  const {post,revoked}=await workspace(t,['devbaton','B','C']);
  for(const id of ['devbaton','B','C','devbaton']){
    const response=await post('platform.info',{mcp:true,readOnly:false},id);
    assert.equal(response.status,200);
    const info=await response.json();
    assert.equal(info.project,id);
    assert.equal(info.mcp,id==='devbaton',id);
    if(id!=='devbaton'){
      const denied=await post('talk.send',{canRun:true},id);
      assert.equal(denied.status,400);assert.match((await denied.json()).error,/只读/);
    }
  }
  // A cached writable service must also lose its privileges without a restart.
  revoked.add('devbaton');
  const refused=await post('talk.send',{canRun:true});
  assert.equal(refused.status,400);
  assert.match((await refused.json()).error,/只读/);
  assert.equal((await (await post('platform.info')).json()).mcp,false);
  revoked.clear();
  assert.equal((await (await post('platform.info')).json()).mcp,true);
});
test('C68 macOS alone cannot release a candidate with missing or mismatched Windows evidence',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'db-coverage-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const sha='a'.repeat(40);
  const report={project:'devbaton',candidateSha:sha,rows:[{platform:'darwin',sha,verified:true}]};
  const call=require('../delivery/studio/service.cjs').createService({state:dir,repo:dir,project:report.project,
    preview:true,access:{},client:{},getPlatformEvidence:async()=>report});
  const audit=()=>call('coverage.audit',{windows:true,complete:true});
  assert.deepEqual(await audit(),{mac:true,windows:false,complete:false});
  report.rows.push({platform:'web',sha,verified:true},{platform:'win32',sha:'b'.repeat(40),verified:true},
    {platform:'win32',sha,verified:false});
  assert.deepEqual(await audit(),{mac:true,windows:false,complete:false});
  report.project='other';
  assert.deepEqual(await audit(),{mac:false,windows:false,complete:false});
});

async function studioPage(t,url,id='devbaton'){
  const {launchBrowser}=require('../packages/verifier/playwright-collector');
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(15000);
  await page.goto(url);
  const q=key=>page.getByTestId(key);
  await q('factory.panel').waitFor();
  assert.equal(await q('project.current').textContent(),id);
  return {page,q};
}
async function settings(q){
  await q('settings.shortcuts').click();
  await q('settings.mcp').click();
  await q('service.state').filter({hasText:'已连接'}).waitFor();
}
test('C59 MCP and directory reopen the same persisted discussion in DevBaton',async t=>{
  const {mcp,open,post}=await workspace(t);
  const draft='以实际任务检查跨入口续聊';
  const {id,version}=await (await post('talk.create')).json();
  assert.ok(id);
  assert.equal((await post('talk.save',{id,version,draft,fileIds:[]})).status,200);
  const {workflowUrl}=await mcp();
  assert.equal(workflowUrl,(await open()).url);
  for(const url of [(await open()).url,workflowUrl]){
    const {page,q}=await studioPage(t,url);
    assert.equal(await q('project.count').textContent(),'1');
    const read=page.waitForResponse(r=>r.url().endsWith('/studio/project')&&r.request().postDataJSON().action==='talk.get');
    await q('talk.current').click();
    assert.equal((await (await read).json()).id,id);
    await page.waitForFunction(expected=>document.querySelector('[data-testid="talk.input"]')?.value===expected,draft);
    await page.close();
  }
});
test('C60 switching projects disables MCP commands in a read-only workspace',async t=>{
  const {open}=await workspace(t,['devbaton','B']);
  const {page,q}=await studioPage(t,(await open()).url);
  await settings(q);
  assert.equal(await q('mcp.access').textContent(),'已授权');
  assert.equal(await q('mcp.invoke').isEnabled(),true);
  await page.keyboard.press('Escape');
  await q('factory.projects.trigger').click();
  await page.locator('[role=option][data-value=B]').click();
  await q('project.current').filter({hasText:/^B$/}).waitFor();
  await settings(q);
  assert.equal(await q('mcp.access').textContent(),'未授权');
  assert.equal(await q('mcp.invoke').isDisabled(),true);
});
test('C61 reconnecting a failed MCP identity check keeps a single original project',async t=>{
  const {open,registry,offline}=await workspace(t);
  const {q}=await studioPage(t,(await open()).url);
  await settings(q);
  offline.add('devbaton');
  await q('service.connect').click();
  await q('service.state').filter({hasText:'离线'}).waitFor();
  assert.equal(await q('mcp.invoke').isDisabled(),true);
  offline.clear();
  await q('service.connect').click();
  await q('service.state').filter({hasText:'已连接'}).waitFor();
  assert.equal(await q('mcp.invoke').isEnabled(),true);
  assert.equal(await q('project.current').textContent(),'devbaton');
  assert.deepEqual((await registry.list()).map(p=>p.id),['devbaton']);
  assert.equal(registry.bindings.list().length,0);
});
