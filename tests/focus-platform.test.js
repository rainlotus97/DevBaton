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
