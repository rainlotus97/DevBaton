'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {openHarness}=require('../delivery/studio/harness.cjs');
function fixture(t,options={}){
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'baton-model-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  return {project:'demo',state,...options};
}
const config={url:'https://model.test/v1',model:'example',keyEnv:'DEVBATON_MODEL_TEST'};
test('C21 reopen isolated endpoint and keep provider keys and Pi out of the conversation',async t=>{
  const a=fixture(t,{env:{DEVBATON_MODEL_TEST:'model-secret'}});
  const h=openHarness(a);
  assert.equal(h.get().url,'');
  assert.throws(()=>h.save({...config,url:'https://model.test?token=abc'}));
  assert.throws(()=>h.save({...config,keyEnv:'GITHUB_TOKEN'}));
  h.save(config);
  assert.equal(openHarness(a).get().url,config.url);
  assert.equal(openHarness({...a,project:'other'}).get().url,'');
  assert.equal(fs.readFileSync(h.settingsFile,'utf8').includes('model-secret'),false);
  assert.equal(h.get().bridge,'none');
  assert.equal(Object.keys(require.cache).some(k=>k.endsWith('/pi/runtime.mjs')),false);
});
test('C22 transient failure and successful retry do not change saved endpoint',async t=>{
  let calls=0;
  const h=openHarness(fixture(t,{fetch:async(url,o)=>{
    assert.equal(o.redirect,'error');assert.equal(url,'https://model.test/v1/models');
    if(!calls++)throw Error('timeout');return Response.json({data:[{id:'example'}]})
  },env:{DEVBATON_MODEL_TEST:'temp'}}));
  await assert.rejects(h.test(config),/连接失败/);
  assert.equal((await h.test(config)).status,'已连接');
  assert.equal(h.get().url,'');
});
test('harness caps history, isolates thread on model changes, rejects silent file transfer',async t=>{
  let packet;
  const h=openHarness(fixture(t,{fetch:async(u,o)=>{
    packet=JSON.parse(o.body);return new Response('data: {"choices":[{"delta":{"content":"继续"}}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
  }}));
  h.save({...config,keyEnv:''});
  const turn={id:'a',text:'当前',files:[]};
  const out=await h.run(turn,{history:Array.from({length:100},(_,i)=>({role:'user',text:'历史'+i}))});
  assert.equal(out.text,'继续');assert.equal(packet.messages.at(-1).content,'当前');assert.ok(packet.messages.length<20);
  await assert.rejects(h.run({...turn,files:[{name:'f.png',path:'/tmp/f.png'}]}),/附件/);
  h.save({...config,model:'other',keyEnv:''});
  await assert.rejects(h.run({...turn,thread:out.thread}),/新讨论/);
});
test('DSH integration uses isolated packet transport, not the Pi runtime',async t=>{
  let payload='';
  const h=openHarness(fixture(t,{packet:async input=>{payload=input;return {answer:'问题已澄清'}}}));
  h.save({mode:'dsh'});
  assert.equal((await h.run({id:'s',text:'讨论需求'})).text,'问题已澄清');
  assert.match(payload,/讨论需求/);
});

test('dedicated provider keys stay out of worker and probe child environments',async()=>{
  const {filteredEnvironment,runProcess}=require('../delivery/jobs.cjs');
  const source={DEVBATON_MODEL_A:'only-in-host',devbaton_model_mixed:'never-export',SAFE:'yes'};
  assert.deepEqual(filteredEnvironment(source),{SAFE:'yes'});
  assert.equal(source.DEVBATON_MODEL_A,'only-in-host');
  const child=await runProcess(process.execPath,['-e',
    'console.log(process.env.SAFE,Object.keys(process.env).some(k=>/^DEVBATON_MODEL_/i.test(k)))'],
    {cwd:__dirname,processEnv:source});
  assert.equal(child.code,0);
  assert.equal(child.stdout.trim(),'yes false');
});
