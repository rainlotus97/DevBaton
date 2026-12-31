'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {discoverRunners,runnerEnvironment}=require('../delivery/studio/native.cjs');
const cwd=process.cwd();
function mock(available,auth='Logged in'){
  return async(engine,args,{input})=>{
    assert.equal(input,undefined);
    if(!available.includes(engine))throw Object.assign(Error('not installed'),{code:'ENOENT'});
    const key=args.join(' ');
    if(auth==='timeout'&&key==='login status')throw Error('Command timed out');
    const stdout={'--version':'1.0.0','login status':auth,'usage --json':'{"status":"SUCCESS","command":"usage","response":"ok"}',
      'exec --help':'--sandbox --json --model resume','--help':'--sandbox --mode --conversation --model --input-format --output-format'}[key];
    assert.ok(stdout,key);
    return {code:0,stdout};
  };
}
test('C05-1 无生成探测，按当前可用能力选主会话',async()=>{
  for(const [engines,expected] of [[[],null],[['agy'],'agy'],[['codex'],'codex'],[['agy','codex'],'codex']]){
    const result=await discoverRunners({cwd,execute:mock(engines)});
    assert.equal(result.defaultEngine,expected);
    assert.ok(result.runners.every(row=>!row.generated));
    if(expected==='agy')assert.match(result.runners[1].consultantReason,/隔离/);
  }
  const api=await discoverRunners({cwd,execute:mock([]),harness:{mode:'compatible',model:'a',url:'http://localhost:123'}});
  assert.equal(api.defaultEngine,'harness');
  assert.equal(api.runners.at(-1).generated,false);
});
test('C05-2/3 超时和过期登录不是未安装，下一项目重新核对，GUI 只扩展子进程路径',async()=>{
  for(const [auth,reason] of [['timeout',/超时/],['Not logged in',/未登录/],['offline',/核实/]]){
    const result=await discoverRunners({cwd,execute:mock(['codex'],auth)});
    assert.equal(result.defaultEngine,null);
    assert.equal(result.runners[0].installed,true);
    assert.match(result.runners[0].reason,reason);
  }
  assert.equal((await discoverRunners({cwd,execute:mock(['codex'])})).defaultEngine,'codex');
  const env={HOME:'/Users/demo',PATH:'/usr/bin'};
  assert.match(runnerEnvironment(env,'darwin').PATH,/demo\/.local\/bin/);
  assert.equal(env.PATH,'/usr/bin');
});
