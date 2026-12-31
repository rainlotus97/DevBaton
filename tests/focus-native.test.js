'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {probeNative,runNative}=require('../delivery/studio/native.cjs');
const cwd=process.cwd();
function line(engine,id='S28',text='完成'){
  const result={
    codex:[{type:'thread.started',thread_id:id},{type:'item.started',item:{type:'command_execution',id:'exec',command:'hidden'}},
      {type:'item.completed',item:{type:'agent_message',text}},{type:'turn.completed'}],
    claude:[{type:'system',subtype:'init',session_id:id},{type:'result',subtype:'success',result:text,session_id:id}],
    agy:[{event:'result',result:{status:'SUCCESS',conversation_id:id,response:text}}]
  }[engine];
  return result.map(x=>JSON.stringify(x)).join('\n')+'\n';
}
const auth={codex:'Logged in using ChatGPT',claude:'{"loggedIn":true}',agy:'{"status":"SUCCESS","command":"usage","response":"ok"}'};
function fake(opts={}){
  const calls=[];
  async function execute(engine,args,{input,onStdout}){
    const answer=(stdout,code=0)=>({code,stdout,stderr:''});
    if(args[0]==='--version')return answer(engine+' 1.2.3');
    if(args.includes('--help'))return answer(opts.help??'resume --json --sandbox --image --conversation --input-format --output-format --permission-mode --mode --resume --tools --strict-mcp-config');
    if(['login','auth','usage'].includes(args[0]))return answer(opts.auth??auth[engine],opts.auth?1:0);
    calls.push({engine,args,input});
    let stdout=opts.data??line(engine);
    onStdout?.(stdout.slice(0,4));onStdout?.(stdout.slice(4));
    return answer(stdout);
  }
  return {calls,execute,cwd};
}
for(const engine of ['codex','agy','claude']){
  test('C18 '+engine+' 只传新一轮输入，执行器恢复原线程且只读',async()=>{
    const ctx=fake(),events=[];
    const probe=await probeNative(engine,ctx);
    assert.equal(probe.installed,true);
    assert.equal(probe.login,'connected');
    assert.equal(probe.resume,true);assert.equal(ctx.calls.length,0);
    const turn={engine,text:'继续',thread:'S28',history:Array(50).fill('不可重放'),files:[{path:'/demo/a.png',mime:'image/png'}]};
    const result=await runNative(turn,{...ctx,onEvent:event=>events.push(event)});
    assert.equal(result.thread,'S28');assert.equal(result.text,'完成');
    assert.equal(ctx.calls.length,1);
    const [{args,input}]=ctx.calls;
    assert.ok(args.includes('S28'));assert.ok(args.includes(engine==='codex'?'read-only':'plan'));
    assert.doesNotMatch(JSON.stringify(args),/继续|bypass|accept-edits/);
    assert.match(input,/继续/);assert.doesNotMatch(input,/不可重放|base64/);
    assert.match(input+JSON.stringify(args),/a\.png/);
    assert.ok(events.some(e=>e.type==='text'&&e.text==='完成'));
    assert.doesNotMatch(JSON.stringify(events),/hidden/);
  });
}
test('C19 未登录、无续接能力、非法执行器均不得执行',async()=>{
  const ctx=fake({auth:'Not logged in'});
  const turn={engine:'codex',text:'继续',thread:'S28'};
  assert.equal((await probeNative('codex',ctx)).login,'signed-out');
  await assert.rejects(runNative(turn,ctx),/未登录/);
  await assert.rejects(runNative(turn,fake({help:'--json --sandbox'})),/续接/);
  await assert.rejects(runNative({...turn,engine:'unknown'},ctx),/执行器/);
  await assert.rejects(runNative({...turn,role:'review'},ctx),/角色/);
  assert.equal(ctx.calls.length,0);
});
test('C20 续接失败、错线程、缺终态不能伪造成功，手动重试恢复原会话',async()=>{
  const turn={engine:'codex',text:'继续',thread:'S28'};
  const ctx=fake({data:line('codex','new-thread','敏感内容')});
  const events=[];
  await assert.rejects(runNative(turn,{...ctx,onEvent:e=>events.push(e)}),/线程/);
  assert.doesNotMatch(JSON.stringify(events),/敏感内容/);
  assert.equal(ctx.calls.length,1);
  await assert.rejects(runNative(turn,fake({data:'{"type":"thread.started","thread_id":"S28"}\n'})),/失败|完整/);
  const retry=await runNative(turn,fake());
  assert.equal(retry.thread,'S28');
});
test('取消和错误时不输出 CLI 私有数据',async()=>{
  const turn={engine:'claude',text:'继续'};
  await assert.rejects(runNative(turn,{...fake(),signal:AbortSignal.abort()}));
  const ctx=fake({data:line('claude','S28','api_key=sk-difficultToGuess1234567890')});
  const events=[];
  const res=await runNative(turn,{...ctx,onEvent:e=>events.push(e)});
  assert.doesNotMatch(JSON.stringify({events,res}),/sk-difficult/);
});

test('C20 错线程的工具进度不能进入当前会话，已核实的进度正常显示',async()=>{
  const turn={engine:'codex',thread:'S28',text:'继续'};
  const events=[];
  await assert.rejects(runNative(turn,{...fake({data:line('codex','other')}),onEvent:e=>events.push(e)}),/线程/);
  assert.equal(events.some(e=>e.type==='tool'),false);
  await runNative(turn,{...fake(),onEvent:e=>events.push(e)});
  assert.equal(events.some(e=>e.type==='tool'&&e.name==='command_execution'),true);
});

test('C20 终态后的额外回复不得伪装为正确的唯一消息',async()=>{
  const data=line('codex')+JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'终态后消息'}});
  const events=[];
  await assert.rejects(runNative({engine:'codex',thread:'S28',text:'继续'},{...fake({data}),onEvent:e=>events.push(e)}),/完整/);
  assert.equal(events.some(e=>e.type==='text'),false);
});
