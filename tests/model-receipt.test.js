'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {runNative}=require('../delivery/studio/native.cjs');
const {openHarness}=require('../delivery/studio/harness.cjs');
const {openSessions}=require('../delivery/studio/sessions.cjs');
const {listModels}=require('../delivery/studio/invocation.cjs');
const {invokeAgent}=require('../delivery/worker.cjs');
const cwd=process.cwd();
function fixture(t){
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-receipt-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  return {project:'demo',repo:cwd,state};
}
function client(reported,supports=true){
  const calls=[];
  async function execute(engine,args){
    const ok=stdout=>({code:0,stdout,stderr:''});
    if(args[0]==='--version')return ok('1.2.3');
    if(args[0]==='login')return ok('Logged in');
    if(args[0]==='usage')return ok('{"command":"usage","status":"SUCCESS","response":"ok"}');
    if(args.includes('--help'))return ok('resume --sandbox --json --mode --conversation --input-format --output-format '+(supports?'--model':''));
    calls.push(args);
    const usage={input:8,output:5};
    return ok((engine==='codex'?[{type:'thread.started',thread_id:'s'},{type:'item.completed',item:{type:'agent_message',text:'ok'}},
      {type:'turn.completed',usage,model:reported}]:[{event:'result',result:{status:'SUCCESS',conversation_id:'s',response:'ok',usage,model:reported}}])
      .map(e=>JSON.stringify(e)).join('\n'));
  }
  return {calls,cwd,execute};
}
test('C06-1 本轮覆盖会话和角色且成功后锁定，历史回执逐轮独立',async t=>{
  const sessions=openSessions(fixture(t));
  t.after(()=>sessions.close());
  let s=sessions.create({engine:'codex',model:'old'});
  for(const model of ['A','B',undefined]){
    s=sessions.save(s.id,{version:s.version,draft:'sensitive content'});
    const turn=sessions.begin(s.id,{version:s.version,model,roleModel:'C'});
    const ctx=client(model||'B');
    const res=await runNative(turn,ctx);
    assert.equal(ctx.calls[0][ctx.calls[0].indexOf('--model')+1],model||'B');
    s=sessions.finish(s.id,{turnId:turn.turnId,...res});
    const r=s.messages.at(-1).invocation;
    assert.equal(r.project,'demo');assert.equal(r.thread,'s');assert.equal(r.modelSource,'reported');
    assert.equal(r.usageSource,'reported');assert.equal(r.role,'planner');
    assert.equal(r.sentModel,r.reportedModel);
    assert.doesNotMatch(JSON.stringify(r),/sensitive/);
  }
  assert.deepEqual(s.messages.filter(m=>m.invocation).map(m=>[m.invocation.round,m.invocation.requestedModel]),[[1,'A'],[2,'B'],[3,'B']]);
  const out=await runNative({engine:'agy',model:'gemini',text:'ok'},client('gemini'));
  assert.equal(out.sentModel,'gemini');
});
test('C06-2 明确型号不支持时不开工，错型号不展示答案，目录无生成请求',async()=>{
  const turn={engine:'codex',model:'A',text:'hello'};
  const missing=client('A',false);
  await assert.rejects(runNative(turn,missing),/不支持指定/);
  assert.equal(missing.calls.length,0);
  await assert.rejects(runNative(turn,client('B')),{code:'MODEL_MISMATCH'});
  const models=await listModels('agy',{cwd,execute:async(_,args)=>{
    assert.deepEqual(args,['models']);
    return {code:0,stdout:'m-a\tModel A\ninvalid text\nm-b\tModel B\n'};
  }});
  assert.deepEqual(models,['m-a','m-b']);
});
test('C06-3 未回报型号不能计作实报，列表可用不代表生成可用，API 禁止工具职责和暗换型号',async t=>{
  const res=await runNative({engine:'codex',model:'A',text:'hi'},client());
  assert.equal(res.reportedModel,'');assert.equal(res.modelSource,'configured');
  let count=0;
  const h=openHarness({...fixture(t),fetch:async(url,opts)=>{
    if(opts.method==='GET')return Response.json({data:[{id:'A'}]});
    assert.equal(JSON.parse(opts.body).model,'A');
    if(!count++)return new Response('',{status:503});
    return Response.json({model:count===2?'B':'A',choices:[{message:{content:'ok'}}]});
  }});
  const cfg=h.save({model:'A',url:'http://localhost/v1'});
  assert.equal((await h.test(cfg)).generated,false);
  const turn={id:'s',text:'hi',model:'A'};
  await assert.rejects(h.run({...turn,role:'developer'}),/职责/);
  await assert.rejects(h.run(turn),/连接失败/);
  await assert.rejects(h.run(turn),{code:'MODEL_MISMATCH'});
  assert.equal((await h.run(turn)).reportedModel,'A');
});
test('C06-2 工作执行器实际传参且阻止模型不一致',{skip:process.platform==='win32'},async t=>{
  const {state}=fixture(t);
  const command=path.join(state,'sample');
  fs.writeFileSync(command,'#!/usr/bin/env node\nconsole.log(JSON.stringify({type:"turn.completed",model:"wrong",usage:{input:2,output:1}}));',{mode:0o700});
  const result=await invokeAgent({project:'p',agents:{dev:{provider:'codex',model:'A',command}}},'dev','private',{cwd});
  assert.equal(result.failure.code,'MODEL_MISMATCH');
  assert.equal(result.context.sentModel,'A');
  assert.equal(result.context.reportedModel,'wrong');
  assert.equal(result.message,'');
});

const {readTurnUsage}=require('../delivery/studio/invocation.cjs');
const stream=events=>events.map(e=>JSON.stringify(e)).join('\n');
test('P17 Codex 以本轮计费回执核对实报，不以累计值、历史轮、提示文本或 turn_context 为证',async t=>{
  const {state}=fixture(t),started=Date.now()-1000;
  const prefix=new Date(2026,11,31,12).getTime().toString(16).padStart(12,'0');
  const thread=prefix.slice(0,8)+'-'+prefix.slice(8)+'-7000-8000-000000000000';
  const dir=path.join(state,'sessions','2026','12','31');
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'rollout-2026-12-31T23-49-04-'+thread+'.jsonl');
  const tokens={input:240,output:20,cacheRead:8};
  const stdout=stream([{type:'thread.started',thread_id:thread},{type:'turn.started'},
    {type:'item.completed',item:{type:'agent_message',text:'ok'}},{type:'turn.completed',usage:tokens}]);
  const opts={home:state,engine:'codex',started,thread,stdout};
  const row=(type,payload)=>({type,payload,timestamp:new Date().toISOString()});
  const event=type=>row('event_msg',{turn_id:'turn',type});
  const data={turn_id:'turn',session_id:thread,thread_id:thread,response_id:'resp_turn',model:'B',
    turn_token_usage:{input_tokens:12,output_tokens:6,cached_input_tokens:4},thread_token_usage:tokens};
  const write=(info,second)=>fs.writeFileSync(file,stream([event('task_started'),row('turn_context',{model:'A'}),
    row('response_item',{text:'{"model":"A"}'}),row('token_usage_record',info),
    ...(second?[row('token_usage_record',second)]:[]),event('task_complete')]));
  write(data);
  assert.deepEqual(await readTurnUsage(opts),{model:'B',tokens:{input:12,output:6,cacheRead:4}});
  assert.equal(await readTurnUsage({...opts,started:Date.now()+10000}),undefined);
  assert.equal(await readTurnUsage({...opts,stdout:stdout+stdout}),undefined);
  const old=process.env.CODEX_HOME;
  process.env.CODEX_HOME=state;
  t.after(()=>{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old});
  const mock=client(),ctx={cwd,execute:async(engine,args)=>{
    if(!args.includes('--json'))return mock.execute(engine,args);
    write(data);
    return {code:0,stdout};
  }};
  await assert.rejects(runNative({engine:'codex',model:'A',text:'hi'},ctx),{code:'MODEL_MISMATCH'});
  assert.equal((await runNative({engine:'codex',model:'B',text:'hi'},ctx)).reportedModel,'B');
  for(const patch of [{turn_id:'old'},{thread_id:'other'},{response_id:''},{thread_token_usage:{input:12,output:6}}]){
    write({...data,...patch});
    assert.equal(await readTurnUsage(opts),undefined);
  }
  write(data,{...data,model:'A'});
  assert.equal(await readTurnUsage(opts),undefined);
});

test('P17 AGY 逐步匹配会话、响应、用量和模型枚举，拒绝 init 型号与错配元数据',async t=>{
  const {state}=fixture(t),started=Date.now()-1000,thread='00000000-0000-4000-8000-000000000000';
  const dir=path.join(state,'conversations');
  fs.mkdirSync(dir);
  const file=path.join(dir,thread+'.db');
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(file);
  t.after(()=>db.close());
  db.exec('PRAGMA user_version=1;CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB); CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB);');
  function v(n){return n<128?[n]:[(n%128)|128,...v(Math.floor(n/128))]}
  function packet(...fields){return Buffer.from(fields.flatMap(([id,x])=>typeof x==='number'?[...v(id*8),...v(x)]:
    [...v(id*8+2),...v(x.length),...Buffer.from(x)]))}
  const step=packet([1,packet([1,Math.floor(Date.now()/1000)])],[9,packet([1,1534],[2,12],[3,6],[7,'response'])],
    [11,1534],[12,'run'],[20,packet([2,4],[3,1],[4,thread])],[35,'response']);
  db.prepare('INSERT INTO steps VALUES(4,15,3,?)').run(step);
  const write=(model,run='run')=>db.prepare('INSERT OR REPLACE INTO gen_metadata VALUES(1,?)')
    .run(packet([2,Buffer.from([4])],[3,packet([1,model],[28,'B'])],[4,run]));
  const update={conversation_id:thread,state:'DONE',step_type:'agent_response',step_index:4,usage:{input_tokens:12,output_tokens:6}};
  const make=step=>stream([{event:'init',conversation_id:thread,init:{model:'A'}},{event:'step_update',step_update:step},
    {event:'result',result:{status:'SUCCESS',conversation_id:thread,response:'model A',usage:{input:240,output:20}}}]);
  const opts={home:state,engine:'agy',started,thread,stdout:make(update)};
  write(1534);
  assert.deepEqual(await readTurnUsage(opts),{model:'B',tokens:{input:12,output:6}});
  assert.equal(await readTurnUsage({...opts,started:Date.now()+10000}),undefined);
  for(const patch of [{step_index:5},{conversation_id:'other'},{usage:{input:12,output:7}}])
    assert.equal(await readTurnUsage({...opts,stdout:make({...update,...patch})}),undefined);
  write(1533);
  assert.equal(await readTurnUsage(opts),undefined);
  write(1534,'other');
  assert.equal(await readTurnUsage(opts),undefined);
  write(1534);
  // AGY compacts prior generations on a tool call. Their billed model
  // number survives even when the textual name remains on the last step only.
  const first=enumId=>db.prepare('INSERT OR REPLACE INTO steps VALUES(1,15,3,?)').run(packet(
    [1,packet([1,Math.floor(Date.now()/1000)])],[9,packet([1,enumId],[2,5],[3,2],[7,'one'])],
    [11,enumId],[12,'run'],[20,packet([2,1],[4,thread])],[35,'one']));
  db.prepare('INSERT INTO gen_metadata VALUES(0,?)').run(packet([2,Buffer.from([1,2])],[4,'run']));
  const events=make(update).split('\n');
  events.splice(1,0,JSON.stringify({event:'step_update',step_update:{...update,step_index:1,
    usage:{input_tokens:5,output_tokens:2,cache_read_tokens:22}}}));
  const multi={...opts,stdout:events.join('\n')};
  first(1534);
  assert.deepEqual(await readTurnUsage(multi),{model:'B',tokens:{input:39,output:8,cacheRead:22}});
  first(1533);
  assert.equal(await readTurnUsage(multi),undefined);
  db.prepare('UPDATE gen_metadata SET data=?').run(Buffer.from([0xff]));
  assert.equal(await readTurnUsage(opts),undefined);
});

test('P17 Codex ignores untyped model hints and rejects conflicting response and turn models',{skip:process.platform==='win32'},async t=>{
  const {state}=fixture(t),command=path.join(state,'client');
  async function replay(events) {
    fs.writeFileSync(command,'#!/usr/bin/env node\nconsole.log('+JSON.stringify(stream(events))+');',{mode:0o700});
    return invokeAgent({project:'p',agents:{dev:{provider:'codex',model:'A',command}}},'dev','audit',{cwd:state});
  }
  const response={type:'response.completed',response:{model:'B'}};
  const terminal={type:'turn.completed',model:'A',usage:{input:2,output:1}};
  const hint=await replay([{model:'A'},{type:'turn.completed'}]);
  assert.equal(hint.context.reportedModel,'');
  assert.equal(hint.context.modelSource,'configured');
  const conflict=await replay([response,terminal]);
  assert.equal(conflict.failure.code,'MODEL_MISMATCH');
  assert.equal(conflict.context.reportedModel,'');
  assert.equal(conflict.message,'');
});

test('P17 discussion sends the selected standalone API model and records its answer',async t=>{
  const chat=require('../delivery/studio/conversation.cjs').discussion(fixture(t));
  const http=require('node:http');
  let sent;
  const host=http.createServer(async(req,res)=>{
    let data='';for await(const chunk of req)data+=chunk;
    sent=JSON.parse(data).model;
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({model:'A',choices:[{message:{content:'ok'}}]}));
  });
  t.after(()=>{chat.close();host.close();host.closeAllConnections()});
  await new Promise(resolve=>host.listen(0,'127.0.0.1',resolve));
  chat.call('provider.save',{model:'A',url:'http://127.0.0.1:'+host.address().port+'/v1'});
  const s=chat.call('talk.create',{engine:'harness'});
  const row=chat.call('talk.save',{id:s.id,version:s.version,draft:'hello'});
  chat.call('talk.send',{id:s.id,version:row.version});
  await chat.wait(s.id);
  const done=chat.call('talk.get',{id:s.id});
  assert.equal(sent,'A',done.error);
  assert.equal(done.messages.at(-1).text,'ok');
  assert.equal(done.messages.at(-1).invocation.reportedModel,'A');
});

test('P17 only an opted-in read-only Codex review can retain a packet ledger',async t=>{
  const {state}=fixture(t);
  const {ask,reviewCandidate}=require('../delivery/studio/panel-agent.cjs');
  const primary={provider:'codex',model:'A',name:'Auditor'};
  const code='module.exports=1';
  const candidateSha=require('node:crypto').createHash('sha256').update(code).digest('hex');
  const flags=[];
  const query=(member,prompt,opts)=>ask(member,prompt,opts,async(config,key,text,ctx)=>{
    assert.equal(ctx.readOnly,true);
    assert.equal(ctx.packetOnly,true);
    assert.equal(ctx.mode,'fresh');
    flags.push(ctx.retainReview===true);
    return {code:0,message:JSON.stringify({status:'PASS',findings:[{severity:'note',summary:'constant'}]})};
  });
  for(const retainReview of [undefined,true]){
    const result=await reviewCandidate({project:'test',round:1,primary,code,candidateSha,retainReview},{cwd:state,state},query);
    assert.equal(result.cached,undefined);
    assert.equal(result.votes[0].modelSource,'configured');
  }
  await query(primary,'question',{role:'planner',cwd:state,retainReview:true});
  assert.deepEqual(flags,[false,true,false]);
  if(process.platform==='win32')return;
  const command=path.join(state,'codex-test');
  fs.writeFileSync(command,'#!/usr/bin/env node\nconsole.log(JSON.stringify({result:JSON.stringify(process.argv.slice(2))}));',{mode:0o700});
  for(const retainReview of [false,true]){
    const output=await invokeAgent({agents:{r:{provider:'codex',role:'review',command,readOnly:true}}},'r','review',
      {cwd:state,readOnly:true,role:'review',packetOnly:true,retainReview});
    const args=JSON.parse(output.message);
    assert.equal(args.includes('--ephemeral'),!retainReview);
    assert.ok(args.includes('read-only')&&args.includes('features.shell_tool=false')&&!args.includes('resume'));
  }
});

test('clearing an active role model restores the CLI default without changing named fallback profiles',()=>{
  const {defaultRoles,resolveAgent}=require('../delivery/model-policy.cjs');
  for(const provider of ['codex','claude']){
    const roles=defaultRoles(),spec={role:'developer',provider,model:'previous'};
    Object.assign(roles.developer,{provider,effort:'medium',model:''});
    const cleared=resolveAgent(spec,'developer',roles);
    assert.equal(cleared.model,undefined);
    assert.equal(cleared.args.includes('--model'),false);
    roles.developer.model='next';
    const active=resolveAgent(spec,'developer',roles);
    assert.equal(active.args[active.args.indexOf('--model')+1],'next');
    assert.equal(resolveAgent(spec,'developer',undefined).model,'previous');
  }
});
