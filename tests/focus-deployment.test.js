'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createDeployment}=require('../delivery/studio/deployment.cjs');
const {createHash}=require('node:crypto');
const {once}=require('node:events');
const sha='a'.repeat(40),commit='b'.repeat(40);
async function env(t){
  const run={id:'r1',round:1,project:'demo',candidateSha:sha,mergeResult:{status:'merged',sha:commit},pr:{number:86,candidateSha:sha}};
  const manifest={project:'demo',runId:'r1',round:1,build:'441',environment:'test',sourceSha:sha,commit,pr:86,
    digest:createHash('sha256').update('binary').digest('hex')};
  const state={actual:{...manifest},fail:0,requests:[]};
  const server=require('node:http').createServer((req,res)=>{
    state.requests.push([req.method,req.url,req.headers['idempotency-key']]);
    if(req.url==='/deploy'&&state.fail-->0){res.writeHead(503);return res.end()}
    if(req.url==='/artifact')return res.end('binary');
    res.end(JSON.stringify(req.url==='/health'?{...state.actual,healthy:true}:manifest));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const verify=createDeployment({project:'demo',getRun:async()=>run,environment:{name:'test',origin}});
  const fs=require('node:fs');
  const folder=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'deploy-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const service=require('../delivery/studio/service.cjs').createService({project:'demo',repo:folder,state:folder,
    config:{acceptanceEnvironment:{name:'test',origin}},getRun:async()=>run,access:{canRun:true}});
  const inspect=(action='verify')=>service('pipeline.deploy.'+action,{runId:'r1'});
  return {run,state,inspect,verify:action=>verify(action||'deploy.verify',{runId:'r1',origin:'https://untrusted.invalid'}, {canRun:true})};
}
test('C47 squash mapping requires both build digest and observed health',async t=>{
  const {verify,run,state,inspect}=await env(t);
  const row=await verify();
  const {deploy}=await inspect();
  assert.equal(deploy.sourceSha,sha);assert.equal(deploy.sha,commit);
  assert.equal(deploy.build,'441');assert.equal(deploy.smoke,'通过');assert.equal(deploy.canAccept,true);
  assert.equal(row.verified,true);assert.equal(row.commit,commit);assert.equal(row.build,'441');
  state.actual.digest='9'.repeat(64);assert.equal((await verify()).verified,false);
  delete run.mergeResult.sha;await assert.rejects(verify(),/合入/);
});
test('C48 drift and rollback fail closed, no client provided release address',async t=>{
  const {verify,state,run,inspect}=await env(t);
  state.actual.build='442';
  assert.equal((await verify()).status,'版本不符');
  const reading=await inspect();
  assert.equal(reading.deploy.state,'版本不符');assert.equal(reading.deploy.canAccept,false);
  assert.equal(reading.mergeCount,1);assert.equal(state.requests.some(r=>r[0]!=='GET'),false);
  state.actual.build='441';run.round++;
  assert.equal((await verify()).verified,false);
  assert.throws(()=>createDeployment({project:'demo',environment:{name:'production',origin:'https://example.org'}}));
});
test('C49 retries only the deployment with a stable idempotency key',async t=>{
  const {inspect,state,run}=await env(t);
  const original=structuredClone(run);
  state.fail=1;
  const failure=await inspect('retry'),recovery=await inspect('retry');
  assert.equal(failure.deploy.status,'部署失败');
  assert.equal(recovery.deploy.status,'已恢复');
  assert.equal(recovery.deploy.canAccept,true);
  assert.equal(failure.mergeCount,1);assert.equal(recovery.mergeCount,1);
  assert.deepEqual(run,original);
  const requests=state.requests.filter(r=>r[0]==='POST');
  assert.deepEqual(requests.map(r=>r[1]),['/deploy','/deploy']);
  assert.ok(requests[0][2]);assert.equal(requests[0][2],requests[1][2]);
});
