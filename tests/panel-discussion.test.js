'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {discussion}=require('../delivery/studio/conversation.cjs');
const members=['alpha','beta','gamma'].map((model,i)=>({name:'顾问'+i,model,provider:i===2?'claude':'codex',description:'边界'}));
function setup(t,options){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'team-')),sent=[];
 const d=discussion({project:'work',repo:dir,state:dir,runNative:async turn=>{sent.push(turn);return {thread:'thread1',text:'综合建议'}},...options});
 t.after(()=>{d.close();fs.rmSync(dir,{recursive:true,force:true})});
 let s=d.call('talk.create',{});const id=s.id;
 return {sent,d,id,async send(draft,consultants){
   s=d.call('talk.save',{id,version:s.version,draft});
   d.call('talk.send',{id,version:s.version,consultants});await d.wait(id);return s=d.call('talk.get',{id});
 }};
}
test('brainstorm opt-in combines multiple vendors and siblings without leaking history, thread or raw errors',async t=>{
 let enabled=false;const calls=[];
 const {send,sent}=setup(t,{team:()=>({members,enabled}),ask:async(m,prompt,options)=>{
  calls.push({m,prompt});assert.equal(options.role,'planner');
  if(m.model==='beta')throw Error('private failure');
  return {...m,text:m.model+'的意见'};
 }});
 await send('前一轮');assert.equal(calls.length,0);
 enabled=true;const row=await send('新问题',members);
 assert.deepEqual(calls.map(c=>c.m.model),['alpha','beta','gamma']);
 for(const {prompt} of calls){assert.match(prompt,/新问题/);assert.doesNotMatch(prompt,/前一轮|thread1|综合建议/)}
 assert.equal(sent[1].thread,'thread1');assert.match(sent[1].text,/alpha的意见/);assert.match(sent[1].text,/gamma的意见/);
 assert.doesNotMatch(sent[1].text,/private failure/);
 assert.equal(row.messages.at(-2).text,'新问题');assert.match(row.messages.at(-1).text,/顾问1.*未返回/);
 enabled=false;await send('仅主模型');assert.equal(calls.length,3);assert.equal(sent[2].text,'仅主模型');
});
test('member dispatch enforces named read-only models and fresh sessions',async()=>{
 const {ask}=require('../delivery/studio/panel-agent.cjs');
 const options={role:'review',cwd:process.cwd(),signal:new AbortController().signal};
 for(const provider of ['codex','claude','agy-cli']){
  const reply=await ask({provider,model:'alpha'},'read',options,async(config,key,prompt,opts)=>{
    const spec=config.agents[key];assert.equal(spec.provider,provider);assert.equal(spec.readOnly,true);
    assert.equal(opts.mode,'fresh');assert.equal(opts.readOnly,true);assert.equal(opts.sessionId,undefined);
    assert.equal(spec.model||spec.args[1],'alpha');return {code:0,message:'ok',context:{model:'alpha'}};
  });
  assert.equal(reply.text,'ok');
 }
 for(const m of [{provider:'shell',model:'x'},{provider:'codex',model:'--help'}])await assert.rejects(ask(m,'p',options));
});
test('consultants use an empty disposable directory and tool restrictions, review can read scoped work',async()=>{
 const {ask}=require('../delivery/studio/panel-agent.cjs');
 const options={role:'planner',cwd:process.cwd(),signal:new AbortController().signal};
 for(const provider of ['codex','claude']){
  let scratch;
  await ask({provider,model:'x'},'topic',options,async(config,key,prompt,opts)=>{
    scratch=opts.cwd;assert.notEqual(scratch,process.cwd());assert.deepEqual(fs.readdirSync(scratch),[]);
    const flags=config.agents[key].args;
    if(provider==='codex'){assert.ok(flags.includes('--ignore-user-config'));assert.ok(opts.packetOnly)}
    else{assert.ok(flags.includes('--strict-mcp-config'));assert.equal(flags[flags.indexOf('--tools')+1],'')}
    return {code:0,message:'ok'};
  });
  assert.equal(fs.existsSync(scratch),false);
 }
 await assert.rejects(ask({provider:'agy-cli',model:'x'},'topic',options));
 await ask({provider:'codex',model:'x'},'audit',{...options,role:'review',packetOnly:false,schema:'audit.json'},async(config,key,prompt,opts)=>{
   assert.equal(opts.cwd,process.cwd());assert.equal(opts.packetOnly,false);assert.equal(opts.schema,'audit.json');
   return {code:0,message:'ok'};
 });
});
test('a stale or absent recipient list cannot send new content to an unseen model',async t=>{
 let count=0;
 const {send,d,id}=setup(t,{team:()=>({members,enabled:true}),ask:async()=>{count++;return {text:'reply'}}});
 await send('无附加名单');assert.equal(count,0);
 await assert.rejects(send('成员有变',members.slice(1)),/成员已更改/);
 assert.equal(count,0);assert.equal(d.call('talk.get',{id}).draft,'成员有变');
});
