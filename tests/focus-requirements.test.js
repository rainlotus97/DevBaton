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
