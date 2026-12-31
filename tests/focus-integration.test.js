'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {projectService}=require('../delivery/desktop/http.cjs');
const {createService}=require('../delivery/studio/service.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'db-workspace-'));
 const current={id:'r2',project:'app',round:2,units:{T02:{}},draftId:'d',tasks:[{id:'T02'}],
  mergeChecks:{eligible:false},candidateSha:'b'.repeat(40),evidence:[]};
 const old={...current,round:1,id:'r1',deployment:{build:'441',sourceSha:current.candidateSha,commit:'c'.repeat(40)}};
 const calls=[];
 const client={info:{},call:async(name,args)=>{
  calls.push(name);
  if(name==='list_runs')return {runs:[old,current]};
  if(name==='run_status')return args.runId==='r1'?old:current;
  if(name==='get_draft')return {draft:{origin:{briefId:'R28'}}};
  if(name==='get_brief')return {original:{discussion:{id:'S28'}}};
  throw Error(name);
 }};
 const svc=projectService({repo:dir,state:dir,project:'app',preview:false,config:{platform:'web'},client},createService);
 t.after(()=>{svc.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {svc,current,calls};
}
test('C62 load only the project run, original discussion and build chain through the desktop bridge',async t=>{
 const {svc,current}=fixture(t);
 const history=await svc.call('task.history',{runId:'r2',taskId:'T02'});
 assert.equal(history.current,2);assert.equal(history.rounds[0].build,'441');
 assert.equal(history.sessionId,'S28');assert.equal(history.briefId,'R28');
 current.project='other';
 await assert.rejects(svc.call('task.history',{runId:'r2',taskId:'T02'}),/项目/);
});
test('C63 stage, decision and repository writes are unavailable through readback',async t=>{
 const {svc,calls}=fixture(t);
 const state=await svc.call('pipeline.sync',{runId:'r2',merged:true,eligible:true});
 assert.equal(state.mergeCount,0);assert.equal(state.canMerge,false);
 assert.equal((await svc.call('deploy.verify',{runId:'r2'})).verified,false);
 for(const op of ['merge_pr','pipeline.submit','baseline.stage','repair.return'])await assert.rejects(svc.call(op,{}));
 assert.ok(calls.every(k=>['list_runs','run_status','get_draft'].includes(k)));
});
test('C67 actual isolated API writes are project-scoped and retry persists exactly one result',async t=>{
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'scope-api-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const build=(project,preview)=>createService({repo:state,state,project,preview,access:{},client:{}});
 const call=build('alpha',true),other=build('beta',true);
 const {key}=await call('trial.api',{});
 await assert.rejects(other('api.send',{key}));
 await assert.rejects(build('alpha',false)('api.send',{key}));
 const a=await call('api.send',{key}),b=await build('alpha',true)('api.retry',{key});
 assert.equal(b.id,a.id);assert.equal(b.requests,2);assert.equal(b.persisted,1);assert.equal(b.sameId,true);
});
test('C68 no browser parameter can replace a missing operating system receipt',async t=>{
 const {svc}=fixture(t);
 const report=await svc.call('coverage.audit',{mac:true,windows:true,complete:true});
 assert.equal(report.windows,false);assert.equal(report.complete,false);
});
