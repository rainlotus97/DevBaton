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
