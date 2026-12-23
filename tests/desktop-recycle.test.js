const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { projects } = require('../delivery/desktop/projects.cjs');
const { bridge } = require('../delivery/desktop.cjs');
const { focusedTools } = require('../delivery/desktop/focus.cjs');
const { workspaceKey } = require('../delivery/inbox.cjs');
const { serve, tool, object } = require('../delivery/mcp.cjs');

function fixture(t, rows=[]) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-recycle-')));
  const servers=[];
  t.after(async()=>{
    for(const server of servers){
      const closed=once(server,'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    fs.rmSync(root,{recursive:true,force:true});
  });
  const directory=path.join(root,'app'), file=path.join(root,'projects.json');
  fs.mkdirSync(directory);
  fs.writeFileSync(file,JSON.stringify({projects:rows}));
  const registry=projects(file);
  async function listen(server){
    servers.push(server);
    await once(server,'listening');
    return server.address().port;
  }
  return {directory,root,file,registry,listen};
}

test('retiring an independent project suspends existing directory bindings, preserving data and extension compatibility',async t=>{
  const {file,directory,registry}=fixture(t);
  const desk=focusedTools(registry,null,'http://127.0.0.1');
  const {projectId}=await desk.open_workspace.call({directory,mode:'task'});
  const p=await registry.resolve(projectId);
  const {binding,label}=p.info;
  const task=registry.tasks.call(p,{action:'create',kind:'tech',note:'Refactor the index'});
  const saved=await desk.compose_brief.call({local:true,note:'Requirements'});
  const other=projects(file);
  const args={action:'remove',projectId,confirm:label};
  assert.throws(()=>other.recycle({...args,confirm:'old name'}),/项目名称/);
  assert.deepEqual(other.recycle(args),{ok:true});
  assert.throws(()=>registry.recycle(args),/移除/);
  assert.deepEqual(await registry.list(),[]);
  assert.deepEqual(registry.bindings.list(),[]);
  assert.throws(()=>registry.bindings.match(directory),/失效/);
  assert.throws(()=>registry.bindings.set({directory,projectId}),/移除/);
  await assert.rejects(p.call('list_briefs'),/移除/);
  assert.throws(()=>registry.tasks.call(p,{action:'list'}),/移除/);
  await assert.rejects(desk.design_catalog.call({}),/失效/);
  await assert.rejects(focusedTools(other,null,'http://127.0.0.1').open_workspace.call({directory}),/回收站/);
  assert.deepEqual(await other.list(),[]);
  const {projects:[removed]}=registry.recycle({action:'list'});
  assert.equal(removed.registered,false);
  assert.equal(removed.id,projectId);
  assert.ok(Date.parse(removed.removed));
  assert.deepEqual(other.recycle({...args,action:'restore'}),{ok:true});
  assert.equal(registry.bindings.match(directory).projectId,projectId);
  await assert.rejects(desk.design_catalog.call({}),/绑定已变化/);
  await assert.rejects(p.call('list_briefs'),/状态已改变/);
  assert.throws(()=>registry.tasks.call(p,{action:'list'}),/状态已改变/);
  const fresh=await registry.resolve(projectId);
  assert.equal((await fresh.call('list_briefs')).briefs[0].id,saved.briefId);
  assert.equal(registry.tasks.call(fresh,{action:'get',taskId:task.taskId}).note,task.note);
  // The collector still uses the original binding-based API.
  registry.manage({action:'remove',projectId,binding});
  assert.equal(other.recycle({action:'list'}).projects.length,1);
  registry.manage({action:'restore',projectId,binding});
  assert.equal(other.recycle({action:'list'}).projects.length,0);
});

test('uninitialized registered projects can be hidden across restarts without modifying the registry',async t=>{
  const {file,registry,root}=fixture(t,[{id:'cold',label:'Offline',config:'missing.json'}]);
  const before=fs.readFileSync(file);
  const remove={action:'remove',projectId:'cold',confirm:'Offline'};
  assert.equal((await registry.list())[0].online,false);
  assert.throws(()=>registry.recycle({action:'remove',projectId:'cold'}),/确认/);
  assert.throws(()=>registry.recycle({...remove,action:'erase'}));
  registry.recycle(remove);
  const fresh=projects(file);
  assert.deepEqual(await fresh.list('cold'),[]);
  assert.equal(fresh.aliasFor(path.join(root,'missing.json')),undefined);
  await assert.rejects(fresh.resolve('cold'),/移除/);
  assert.equal(fresh.recycle({action:'list'}).projects[0].registered,true);
  assert.throws(()=>fresh.recycle(remove),/状态/);
  fresh.recycle({...remove,action:'restore'});
  assert.deepEqual(await registry.list(),[{id:'cold',label:'Offline',online:false}]);
  assert.deepEqual(fs.readFileSync(file),before);
  assert.equal(fs.existsSync(path.join(root,'missing.json')),false);
});

test('full workspace can recycle a running project, without stopping its process, losing history or reusing old sessions',async t=>{
  const {file,root,registry,directory,listen}=fixture(t,[{id:'pilot',label:'Pilot',config:'pilot.json'}]);
  const config={project:'pilot',platform:'web',repo:directory,state:path.join(root,'state')};
  const key=workspaceKey(config);
  const info={project:'pilot',platform:'web',profile:'local',workspaceKey:key};
  const port=await listen(serve('test-runner',{project_info:tool('info',object(),()=>info)},{port:0,workspaceKey:key}));
  const fileName=path.join(root,'pilot.json');
  const raw=JSON.stringify({...config,port});
  fs.writeFileSync(fileName,raw);
  const base='http://127.0.0.1:'+await listen(bridge(registry,0));
  const change=(action,origin=base)=>fetch(base+'/projects/recycle',{
    method:'POST',headers:{Origin:origin,'X-UIForge-Inbox':'1','Content-Type':'application/json'},
    body:JSON.stringify({action,projectId:'pilot',confirm:'Pilot'})
  });
  const manual=path.join(root,'other');
  fs.mkdirSync(manual);
  registry.bindings.set({directory:manual,projectId:'pilot'});
  const focus=focusedTools(registry,null,base);
  await focus.open_workspace.call({directory});
  const old=await registry.resolve('pilot');
  const task=registry.tasks.call(old,{action:'create',kind:'tech',note:'Optimize'});
  assert.equal((await change('remove','chrome-extension://'+'a'.repeat(32))).ok,false);
  assert.equal((await registry.list())[0].online,true);
  assert.deepEqual(await (await change('remove')).json(),{ok:true});
  const fresh=projects(file);
  assert.deepEqual(await fresh.list(),[]);
  assert.deepEqual(fresh.bindings.automatic(),[]);
  assert.deepEqual(fresh.bindings.list(),[]);
  for(const dir of [directory,manual])assert.throws(()=>fresh.bindings.match(dir),/回收站/);
  await assert.rejects(old.call('project_info'),/移除/);
  assert.equal((await fetch(base+'/workflows/pilot/')).ok,false);
  assert.equal((await fetch('http://127.0.0.1:'+port+'/health')).ok,true);
  assert.deepEqual(await (await change('restore')).json(),{ok:true});
  assert.equal(fresh.bindings.automatic()[0].projectId,'pilot');
  assert.equal(fresh.bindings.list()[0].projectId,'pilot');
  await assert.rejects(focus.design_catalog.call({projectId:'pilot'}),/绑定已变化/);
  assert.equal((await focus.open_workspace.call({directory})).projectId,'pilot');
  const reopened=await fresh.resolve('pilot');
  assert.equal(fresh.tasks.call(reopened,{action:'list'}).items[0].taskId,task.taskId);
  assert.equal(fs.readFileSync(fileName,'utf8'),raw);
});

test('purge checks the exact trash generation and erases only the selected standalone assets',async t=>{
  const {registry,directory}=fixture(t);
  const make=async()=>registry.resolve(registry.manage({action:'create',label:'Order'}).project.id);
  const a=await make(),b=await make();
  registry.bindings.set({directory,projectId:a.id});
  for(const p of [a,b]){
    const ticket=registry.tasks.call(p,{action:'create',note:'saved'});
    if(p===a)registry.tasks.call(p,{action:'update',taskId:ticket.taskId,version:1,status:'done',message:'verified'});
    await p.call('create_brief',{input:{note:'saved',files:[{name:'body.md',text:'keep'}]}});
  }
  const remove={action:'remove',projectId:a.id,confirm:'Order'};
  registry.recycle(remove);
  const request=()=>({...remove,action:'purge',registered:false,generation:registry.recycle({action:'list'}).projects[0].generation});
  const stale=request();
  registry.recycle({...remove,action:'restore'});registry.recycle(remove);
  assert.throws(()=>registry.recycle(stale),/批次/);
  assert.throws(()=>registry.recycle({...request(),confirm:'wrong'}),/批次/);
  assert.equal(registry.recycle(request()).remaining,0);
  assert.equal(fs.existsSync(path.join(registry.root,a.id,'artifacts')),false);
  assert.equal(fs.existsSync(directory),true);
  assert.equal(registry.tasks.call(b,{action:'list'}).items.length,1);
  assert.equal((await b.call('list_briefs')).briefs.length,1);
  assert.equal(registry.recycle({action:'list'}).projects.length,0);
  await assert.rejects(registry.resolve(a.id));
  assert.throws(()=>registry.recycle({...remove,action:'restore'}));
});

test('purging a registered project detaches it locally without modifying the manifest or checkout',async t=>{
  const {registry,file,directory}=fixture(t,[{id:'cold',config:'missing.json',label:'Offline'}]);
  const before=fs.readFileSync(file);
  const args={projectId:'cold',confirm:'Offline'};
  registry.recycle({...args,action:'remove'});
  const {generation}=registry.recycle({action:'list'}).projects[0];
  assert.ok(registry.recycle({...args,generation,registered:true,action:'purge'}).detached);
  assert.deepEqual(projects(file).recycle({action:'list'}).projects,[]);
  assert.deepEqual(await projects(file).list(),[]);
  assert.deepEqual(fs.readFileSync(file),before);
  assert.ok(fs.existsSync(directory));
  assert.throws(()=>registry.recycle({...args,action:'restore'}));
});

test('archive removal is scoped to one project and reversible without deleting receipts',async t=>{
  const {root}=fixture(t);
  const {archive}=require('../delivery/desktop/cleanup.cjs');
  const registry={root,resolve:async projectId=>({info:{workspaceKey:projectId},call:async(_,args)=>({id:args.runId,phase:args.runId==='done'?'complete':'test'})})};
  const call=(projectId,action='list',key='done',owner)=>archive(registry,{projectId,action,key,owner,type:'run'});
  const {owner}=await call('p');
  await assert.rejects(call('p','hide','active',owner),/已结束/);
  await assert.rejects(call('q','hide','done',owner),/绑定/);
  assert.deepEqual((await call('p','hide','done',owner)).hidden,['run:done']);
  assert.deepEqual((await call('q')).hidden,[]);
  assert.deepEqual((await call('p','restore','done',owner)).hidden,[]);
});

test('purge rejects unfinished work including dependencies, rolling back bindings and retaining both histories',async t=>{
  const {registry,directory}=fixture(t);
  let project=await registry.resolve(registry.manage({action:'create',label:'Demo'}).project.id);
  registry.bindings.set({directory,projectId:project.id});
  const task=args=>registry.tasks.call(project,args);
  const parent=task({action:'create',note:'parent'});
  const child=task({action:'create',note:'dependent',dependsOn:[parent.taskId]});
  const base={projectId:project.id,confirm:'Demo'};
  for(const [index,status] of ['open','doing','verify'].entries()){
    if(index)task({action:'update',taskId:child.taskId,version:index,status,message:'test'});
    registry.recycle({...base,action:'remove'});
    const {generation}=registry.recycle({action:'list'}).projects[0];
    assert.throws(()=>registry.recycle({...base,action:'purge',generation,registered:false}),/未完成/);
    registry.recycle({...base,action:'restore'});
    project=await registry.resolve(project.id);
    assert.equal(registry.bindings.match(directory).projectId,project.id);
    assert.deepEqual(task({action:'get',taskId:child.taskId}).dependsOn,[parent.taskId]);
    assert.equal(task({action:'get',taskId:child.taskId}).version,index+1);
    if(!index)task({action:'update',taskId:parent.taskId,version:1,status:'done',message:'verified'});
  }
});
