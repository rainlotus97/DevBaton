'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {session}=require('../delivery/desktop.cjs');
const {invokeAgent}=require('../delivery/worker.cjs');
const {promptHistory,summarizeTokens}=require('../delivery/context.cjs');
const {ledger}=require('../delivery/project-usage.cjs');
const {desktopContext,codexDefault}=require('../delivery/usage.cjs');

test('desktop receipts are scoped to the single MCP reply or terminal task, never inherited by another chat',async()=>{
  const invoke=session({resolve:async id=>({id,info:{},call:async(_,args)=>args})});
  const usage={model:'actual',input:1000,output:250,cacheRead:700};
  const call=async(name,args,meta)=> {
    const res=await invoke({id:7,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:{projectId:'one',...args},_meta:{'devbaton/usage':meta}}});
    assert.ok(!res.result.isError,res.result.content[0].text);
    return res.result.structuredContent;
  };
  const task=status=>({action:'record_session_task',input:{runId:'r',taskId:'t',status}});
  const [plan,pass,start,missing]=await Promise.all([
    call('propose_plan',{briefId:'b',version:1,reply:{message:'ok'}},usage),
    call('workflow',task('PASS'),usage),call('workflow',task('RUNNING'),usage),call('workflow',task('FAIL'))]);
  assert.deepEqual(pass.usage,usage);
  assert.deepEqual(plan.usage,usage);
  assert.equal(start.usage,undefined);
  assert.equal(missing.usage,undefined);
  assert.throws(()=>desktopContext({input:12}),/桌面实报/);
  assert.throws(()=>desktopContext({...usage,cacheWrite:301}),/桌面实报/);
  assert.equal(desktopContext({model:'m'}).tokens,undefined);
});

test('desktop, QA, failure and review amounts reconcile by model and stage without counting offline jobs or evidence twice',()=>{
  const qa={check:'qa',agent:'qa-cli',context:{provider:'claude',model:'sonnet',tokens:{input:100,cacheRead:300,cacheWrite:20,output:80}}};
  const review={agent:'review-cli',context:{model:'audit',tokens:{input:200,output:50}}};
  const history=promptHistory({
    units:{A:{agent:'current-session',attempts:[{result:{status:'PASS'}}]},
      B:{attempts:[{result:{agent:'dev-cli',context:{model:'dev',tokens:{input:400,output:100}}}},
        {result:{agent:'dev-cli',code:'DESKTOP_OFFLINE'}}]}},
    stageAttempts:[
      {stage:'test',result:{checks:[{check:'functional',status:'PASS'}]}},
      {stage:'test',result:{status:'FAIL',checks:[qa]}},
      {stage:'test',result:{code:'DESKTOP_OFFLINE',checks:[qa]}},
      {stage:'review',result:{context:{role:'review'},check:review}}
    ],evidence:[qa,review]
  });
  const {total,byStage,byAgent,byModel}=summarizeTokens(history);
  assert.equal(total.total,1250);
  assert.equal(total.attempts,4);
  assert.equal(total.unknownAttempts,1);
  assert.equal(byStage.qa.total,500);
  assert.equal(byAgent['dev-cli'].total,500);
  assert.equal(byModel.desktop.hasUsage,false);
  const l=ledger();
  for(const h of history)l.add(h,'2026-02-01T12:00:00Z');
  const report=l.report();
  assert.equal(report.stages.qa.models['claude · sonnet'].total,500);
  assert.equal(report.stages.review.models['review-cli · audit'].total,250);
  assert.equal(report.total.total,total.total);
});

test('CLI keeps terminal model and counters for alternate formats and failed turns',async()=>{
  async function run(terminal){
    const args=['-e','console.log('+JSON.stringify(JSON.stringify(terminal))+')'];
    return invokeAgent({agents:{dev:{command:process.execPath,args}}},'dev','ok',{cwd:process.cwd()});
  }
  for(const terminal of [
    {type:'turn.failed',model:'routed',usage:{inputTokens:1000,outputTokens:250,cachedInputTokens:500}},
    {type:'result',modelUsage:{routed:{}},usage:{prompt_tokens:1000,completion_tokens:250,prompt_tokens_details:{cached_tokens:500}}},
    {type:'response.completed',response:{model:'routed',usage:{input_tokens:1000,output_tokens:250,input_tokens_details:{cached_tokens:500}}}}
  ]){
    const {context}=await run(terminal);
    assert.equal(context.model,'routed');
    assert.deepEqual(context.tokens,{input:1000,output:250,cacheRead:500});
  }
  assert.equal((await run({type:'partial',model:'wrong',usage:{input:1,output:1}})).context.tokens,undefined);
  assert.equal((await run({type:'result',usage:{input:1,output:2,cacheRead:3}})).context.tokens,undefined);
});

test('Codex defaults use only the model hint at dispatch, never a custom profile or authentication file',t=>{
  const catalog=require('../delivery/model-catalog.cjs');
  t.mock.method(catalog,'parseCodexConfig',(env,path,auth)=>{
    assert.deepEqual(env,{});
    assert.equal(auth,null);
    return {configuredModels:['from-config']};
  });
  assert.equal(codexDefault({provider:'codex'}),'from-config');
  assert.equal(codexDefault({provider:'codex',args:['--profile','other']}),undefined);
  assert.equal(codexDefault({provider:'codex',command:'custom'}),undefined);
});
