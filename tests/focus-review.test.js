'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const test=require('node:test'),assert=require('node:assert/strict');
const {receipt}=require('./delivery-agent-fixture.cjs');
const {evidence,revisionFor}=require('../delivery/protocol.cjs');
const {createReview}=require('../delivery/studio/independent-review.cjs');

function fixture(t) {
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'focus-qa-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const run={id:'R1',project:'A',platform:'web',round:1,revision:revisionFor('v1'),candidateSha:'a'.repeat(40),
    requiredChecks:['qa','review','functional'],agentRoles:{qa:'qa',review:'review',dev:'developer'},
    caseExpectations:[{id:'case-1',check:'functional',expected:'读取设计稿'}],mergeChecks:{eligible:true,candidateSha:'a'.repeat(40)},
    promptHistory:['private draft'],updatedAt:new Date().toISOString()};
  const qa=receipt('qa','qa'),main=receipt('review','review');
  qa.context.model='qa-model';main.context.model='main-model';main.context.modelSource='reported';
  run.evidence=[
    evidence(run,'qa','PASS',qa),evidence(run,'review','PASS',main),
    evidence(run,'functional','PASS',{cases:[{id:'case-1',status:'PASS',lastAssertion:{observed:'private result'},trace:{sha256:'e'.repeat(64)}}]})
  ];
  const packets=[];
  const config={mode:'compatible',url:'https://model.test/v1',keyEnv:'DEVBATON_MODEL_TEST',model:'extra-model'};
  const provider={get:()=>({...config}),run:async(turn,{history})=>{
    packets.push({turn,history});
    return {modelSource:'reported',reportedModel:config.model,text:JSON.stringify({status:'PASS',reason:'consistent'})};
  }};
  const open=(options={})=>createReview({project:'A',repo:state,state,getRun:async()=>structuredClone(run),provider,...options});
  const admin={canManage:true,canRun:true};
  const call=(action,args={},access=admin)=>open()('review.'+action,{runId:run.id,...args},access);
  return {call,open,run,provider,config,packets,admin,state};
}
test('C39 关闭时零出站，授权后跨实例持久化并对同一轮只投递一次',async t=>{
  const {call,packets,run}=fixture(t);
  const s=await call('settings');
  assert.equal(s.cross,false);assert.equal(s.extraCalls,0);
  assert.equal((await call('run')).extraCalls,0);
  assert.equal(packets.length,0);
  await call('save',{version:s.version,cross:true});
  assert.equal((await call('settings')).cross,true);
  const both=await Promise.all([call('run'),call('run')]);
  assert.equal(both.length,2);assert.equal(packets.length,1);
  assert.deepEqual(packets[0].history,[]);
  assert.doesNotMatch(JSON.stringify(packets),/private|设计稿|DEVBATON|candidateSha|model.test|main-model|case-1|session_id/);
  const audit=await call('audit');
  assert.equal(audit.independent,true);
  assert.equal(audit.extraCalls,1);assert.equal(audit.candidate,run.candidateSha);
  assert.equal(audit.status,'通过');assert.equal(audit.eligible,true);
  assert.equal(audit.extra.scope,'evidence-summary');
  assert.equal((await call('run')).extraCalls,1);
  await call('save',{cross:false,version:1});
  assert.equal((await call('settings')).cross,false);
  assert.equal(packets.length,1);
});
test('C40 拒绝旧候选回执和伪造的页面证据',async t=>{
  const {call,run,packets}=fixture(t);
  await call('save',{cross:true});
  const old=structuredClone(run);
  run.candidateSha='b'.repeat(40);
  const audit=await call('audit',{run:old,candidateSha:old.candidateSha,evidence:old.evidence});
  assert.equal(audit.status,'已过期');
  assert.equal(audit.candidate,run.candidateSha);
  assert.equal(audit.eligible,false);
  assert.equal((await call('run')).eligible,false);
  assert.equal(packets.length,0);
});
test('越权、不同项目、偏移的附加模型和同型号均禁止额外投递',async t=>{
  const {call,open,packets,config}=fixture(t);
  await assert.rejects(call('save',{cross:true},{}),/权限/);
  await call('save',{cross:true});
  await assert.rejects(call('save',{cross:false,version:0}),/冲突/);
  await assert.rejects(call('run',{},{}),/权限/);
  await assert.rejects(call('audit',{runId:'other'}),/记录/);
  await assert.rejects(open({project:'B'})('review.audit',{runId:'R1'}),/项目/);
  config.url='https://different.test/v1';
  assert.equal((await call('run')).eligible,false);
  config.model='main-model';await call('save',{cross:true});
  assert.equal((await call('run')).independent,false);
  assert.equal(packets.length,0);
});
test('附加结果无法替代主审、冲突、损坏、缺项和无来源的不适用',async t=>{
  const {call,run,packets}=fixture(t);
  await call('save',{cross:true});await call('run');
  const rows=structuredClone(run.evidence);
  for(const change of [
    r=>r.splice(1,1),r=>r[1].findings[0].severity='blocking',r=>r[1].context.sessionId='S28',
    r=>r[1].log.sha256='invalid',r=>r.push(r[1]),r=>r[2].cases[0].status='BLOCK',
    r=>r[0].status='NOT_APPLICABLE',r=>r[1].agent='qa'
  ]){
    run.evidence=structuredClone(rows);change(run.evidence);
    const res=await call('run');
    assert.equal(res.eligible,false);assert.notEqual(res.status,'通过');
  }
  assert.equal(packets.length,1);
});
test('复核中切换候选或撤回授权使结果无效，模型错误不可泄漏',async t=>{
  const {call,run,provider,packets}=fixture(t);
  await call('save',{cross:true});
  const original=provider.run;
  provider.run=async(...args)=>{run.candidateSha='b'.repeat(40);return original(...args);};
  const late=await call('run');
  assert.equal(late.status,'已过期');assert.equal(late.eligible,false);
  run.candidateSha='a'.repeat(40);
  run.round++;
  provider.run=async(...args)=>{await call('save',{cross:false});return original(...args);};
  assert.equal((await call('run')).eligible,false);assert.equal(packets.length,2);
  provider.run=async()=>{throw Error('Bearer example-secret');};
  await call('save',{cross:true});
  const failed=await call('run');assert.equal(failed.eligible,false);
  assert.doesNotMatch(JSON.stringify(failed),/example-secret/);
});
test('缺少主评审身份或声明外阻塞意见时不得附加复核，附加阻塞不得放行',async t=>{
  const {call,run,provider,packets}=fixture(t);
  await call('save',{cross:true});
  delete run.agentRoles.review;
  assert.equal((await call('run')).eligible,false);
  run.agentRoles.review='review';
  run.evidence.push({...run.evidence[1],check:'unplanned',status:'BLOCK'});
  assert.equal((await call('run')).eligible,false);
  assert.equal(packets.length,0);
  run.evidence.pop();
  provider.run=async()=>({text:'{"status":"BLOCK","reason":"conflict"}'});
  const result=await call('run');
  assert.equal(result.eligible,false);
  assert.equal(result.status,'阻塞');
  assert.equal((await call('audit')).eligible,false);
});

test('C70 verification crossing a candidate change reports conflict and reloads only the unverified new candidate',async t=>{
  const {run,state}=fixture(t);
  const {createService}=require('../delivery/studio/service.cjs');
  run.draftId='draft';
  run.planHash=revisionFor('plan');
  run.mergeBase='c'.repeat(40);
  const read=Promise.withResolvers(),release=Promise.withResolvers();
  const client={call:async name=>{
    assert.equal(name,'get_draft');
    read.resolve();
    await release.promise;
    return {draft:{tasks:[],cases:run.caseExpectations,behaviors:[]}};
  }};
  const inspect=createService({client,project:run.project,repo:state,state,access:{canRun:true},getRun:async()=>structuredClone(run)});
  const args={runId:run.id};
  const first=inspect('checks.verify',args);
  await read.promise;
  run.candidateSha='b'.repeat(40);
  run.round++;
  run.evidence=[];
  run.mergeChecks={candidateSha:run.candidateSha,eligible:false};
  const before=structuredClone(run);
  release.resolve();
  const rejected=await first;
  assert.match(rejected.message||'',/版本冲突/);
  assert.equal(rejected.candidateSha,run.candidateSha);
  assert.equal(rejected.checks.eligible,false);
  assert.equal(rejected.canMerge,false);
  assert.equal(rejected.canApprove,false);
  const next=await inspect('pipeline.sync',args);
  assert.equal(next.candidateSha,run.candidateSha);
  assert.equal(next.checks.state,'待重验');
  assert.equal(next.canMerge,false);
  assert.deepEqual(run,before);
});

test('C08 仅凭配置型号或统计结果无法证明另一模型完成审查',async t=>{
 const {call,run,provider}=fixture(t);
 await call('save',{cross:true});
 provider.run=async()=>({text:'{"status":"PASS","reason":"consistent"}',modelSource:'configured'});
 assert.equal((await call('run')).eligible,false);
 run.round++;
 run.evidence[1].context.modelSource='configured';
 assert.equal((await call('run')).eligible,false);
});
