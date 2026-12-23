'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {snapshot,createMeter}=require('../delivery/desktop/codex-meter.cjs');
const billing=require('../delivery/project-usage.cjs');
const {session}=require('../delivery/desktop.cjs');

function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'baton-meters-'));
  const dir=path.join(home,'sessions');
  fs.mkdirSync(dir);
  const db=new DatabaseSync(path.join(home,'state_5.sqlite'));
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,rollout_path TEXT,tokens_used INTEGER,model TEXT,archived INTEGER)');
  t.after(()=>{db.close();fs.rmSync(home,{force:true,recursive:true})});
  function update(id,input,output,cache=0,model='luna'){
    const file=path.join(dir,'rollout-'+id+'.jsonl');
    fs.appendFileSync(file,JSON.stringify({type:'event_msg',payload:{type:'token_count',info:{
      total_token_usage:{input_tokens:input,output_tokens:output,cached_input_tokens:cache,total_tokens:input+output}}}})+'\n');
    db.prepare('INSERT OR REPLACE INTO threads VALUES(?,?,?,?,?,0)').run(id,home,file,input+output,model);
  }
  const registry={bindings:{match:()=>({projectId:'app',identity:'v1'})}};
  const read=id=>snapshot(id,registry.bindings,home);
  return {home,dir,db,registry,read,update};
}
function task(threadId,status,taskId='t',usage){
  return {id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'workflow',_meta:{threadId},
    arguments:{projectId:'app',action:'record_session_task',input:{runId:'r',taskId,status,...(usage&&{usage})}}}};
}
const ok=async p=>({result:{structuredContent:p.params.arguments.input}});
test('Codex two simultaneous HTTP sessions share a folder, never a meter or chat history',async t=>{
  const {home,registry,update,dir}=fixture(t);
  const old=process.env.CODEX_HOME;
  process.env.CODEX_HOME=home;
  t.after(()=>{if(old)process.env.CODEX_HOME=old;else delete process.env.CODEX_HOME});
  registry.resolve=async id=>({id,info:{},call:async(_,input)=>input});
  const a=randomUUID(),b=randomUUID();
  const h=session(registry),h2=session(registry);
  update(a,999999,700,500);update(b,32,10);
  await Promise.all([h(task(a,'RUNNING')),h(task(b,'RUNNING'))]);
  update(a,1000009,702,505);
  await h2(task(a,'RUNNING'));
  update(a,1000999,950,1300);update(b,122,20);
  fs.appendFileSync(path.join(dir,'rollout-'+a+'.jsonl'),JSON.stringify({type:'response_item',text:'private'.repeat(16000)})+'\n');
  const [one,two]=await Promise.all([h2(task(a,'PASS')),h(task(b,'FAIL'))]);
  assert.deepEqual(one.result.structuredContent.usage,{host:'codex',model:'luna',input:1000,output:250,cacheRead:800});
  assert.deepEqual(two.result.structuredContent.usage,{host:'codex',model:'luna',input:90,output:10,cacheRead:0});
  assert.doesNotMatch(JSON.stringify(one),/private|rollout|threadId/);
  assert.equal((await h(task(a,'PASS'))).result.structuredContent.usage,undefined);
});

test('Codex stale, expired, overlapping or explicitly billed scopes fail closed; failed writes can retry',async t=>{
  const {read,registry,update,db}=fixture(t);
  let now=1;
  const id=randomUUID(),other=randomUUID(),meter=createMeter(registry,read,()=>now);
  const close=async(taskId,usage)=>(await meter(task(id,'PASS',taskId,usage),ok)).result.structuredContent.usage;
  const start=async taskId=>meter(task(id,'RUNNING',taskId),ok);
  update(id,300,10);
  await start();update(id,10,2);assert.equal(await close(),undefined);
  await start();update(id,20,5);registry.bindings.match=()=>({identity:'v2',projectId:'app'});
  assert.equal(await close(),undefined);
  await start();update(id,30,6);now+=9*3600000;assert.equal(await close(),undefined);
  await start();update(id,50,8);
  assert.equal((await meter(task(other,'PASS'),ok)).result.structuredContent.usage,undefined);
  const explicit={input:3,output:4};
  assert.deepEqual(await close('t',explicit),explicit);
  await start('A');update(id,60,9);await start('B');update(id,70,10);
  assert.equal(await close('A'),undefined);
  await meter(task(id,'PASS','B'),async()=>({result:{isError:true}}));
  assert.equal((await close('B')).input,10);
  await start();db.exec('UPDATE threads SET archived=1');
  assert.equal(await close(),undefined);
});

test('DSH settles only instrumented turns and deduplicates reconnects per event and project',async t=>{
  const {nativeMeter}=await import('../extensions/dsh/meter.js');
  const cfg={project:'demo',repo:'/same',platform:'web'};
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  billing.init(db,cfg);
  let finish;
  const track=nativeMeter({on:(key,fn)=>{finish=fn}},{recordUsage:async(id,cwd,projectId,row)=>{
    if(projectId!=='demo')return;
    billing.desktopReceipt(db,cfg,row);
  }});
  const make=(id,model)=>{
    const usage={inputTokens:40,cacheReadTokens:30,cacheWriteTokens:20,outputTokens:10};
    const events=[['turn/start',{turn:1}],['request/context',{model}],
      ['assistant/message',{usage,stream:[{type:'usage',usage}]}],
      ['request/context',{model:'next'}],['assistant/attempt',{stream:[{type:'usage',usage}]}]];
    return {header:{id,cwd:'/same'},seq:3,eventAt:seq=>({seq,type:events[seq][0],data:events[seq][1]})};
  };
  const a=make('one','A'),b=make('two','B');
  const end={seq:5,type:'turn/end',data:{turn:1}};
  track(a,'demo');track(a,'demo');track(b,'demo');
  await Promise.all([finish(b,end),finish(a,end)]);
  track(a,'demo');await finish(a,end);
  const c=make('three','C');track(c,'demo');track(c,'rebound');await finish(c,end);
  await finish(make('four','untracked'),end);
  const rows=db.prepare('SELECT model,sum(input+output) total FROM assistant_usage GROUP BY model').all();
  assert.deepEqual(Object.fromEntries(rows.map(r=>[r.model,r.total])),{A:100,B:100,next:200});
});

test('panel and MCP share Codex planning boundaries without accepting a mismatched project or duplicate receipt',async t=>{
  const {registry,read,update}=fixture(t);
  const id=randomUUID(),meter=createMeter(registry,read);
  const call=(name,args,result)=>meter({method:'tools/call',params:{_meta:{threadId:id},name,arguments:args}},
    async p=>({result:{structuredContent:result||p.params.arguments}})).then(r=>r.result.structuredContent);
  const close=(projectId='app')=>call('propose_plan',{briefId:'b',projectId});
  update(id,100,50);
  await call('panel_discuss',{directory:'/work'},{briefId:'b',projectId:'other'});
  update(id,110,55);
  assert.equal((await close()).usage,undefined);
  await call('panel_discuss',{directory:'/work'},{briefId:'b',projectId:'app'});
  update(id,200,80);
  assert.equal((await close('other')).usage,undefined);
  await call('compose_brief',{projectId:'app'},{projectId:'app',briefId:'b'});
  update(id,230,90);
  const {usage}=await close();
  const ledger=billing.ledger();
  ledger.add({...require('../delivery/usage.cjs').desktopContext(usage),role:'planner'},new Date());
  assert.equal(ledger.report().stages.planner.models['codex-desktop · luna'].total,40);
  assert.equal((await close()).usage,undefined);
});

test('standalone task completion records once, even when done follows verify',async t=>{
  const {registry,read,update}=fixture(t);
  const id=randomUUID(),meter=createMeter(registry,read);
  const stored=[];
  registry.resolve=async()=>({call:async(tool,args)=>stored.push([tool,args])});
  const mark=status=>meter({method:'tools/call',params:{_meta:{threadId:id},name:'task',arguments:{
    action:'update',projectId:'app',taskId:'ticket',status}}},async p=>({result:{structuredContent:p.params.arguments}}));
  update(id,1,1);await mark('doing');
  update(id,4,3);await mark('verify');
  update(id,7,6);await mark('done');
  assert.equal(stored.length,1);
  assert.equal(stored[0][0],'desktop_receipt');
  assert.equal(stored[0][1].usage.input,3);
  assert.doesNotMatch(JSON.stringify(stored),new RegExp(id));
});
