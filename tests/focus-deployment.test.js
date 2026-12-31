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
  return {run,state,verify:action=>verify(action||'deploy.verify',{runId:'r1',origin:'https://untrusted.invalid'}, {canRun:true})};
}
test('C47 squash mapping requires both build digest and observed health',async t=>{
  const {verify,run,state}=await env(t);
  const row=await verify();
  assert.equal(row.verified,true);assert.equal(row.commit,commit);assert.equal(row.build,'441');
  state.actual.digest='9'.repeat(64);assert.equal((await verify()).verified,false);
  delete run.mergeResult.sha;await assert.rejects(verify(),/合入/);
});
test('C48 drift and rollback fail closed, no client provided release address',async t=>{
  const {verify,state,run}=await env(t);
  state.actual.build='442';
  assert.equal((await verify()).status,'版本不符');
  state.actual.build='441';run.round++;
  assert.equal((await verify()).verified,false);
  assert.throws(()=>createDeployment({project:'demo',environment:{name:'production',origin:'https://example.org'}}));
});
test('C49 retries only the deployment with a stable idempotency key',async t=>{
  const {verify,state}=await env(t);
  state.fail=1;
  assert.equal((await verify('deploy.retry')).status,'部署失败');
  assert.equal((await verify('deploy.retry')).status,'已恢复');
  const requests=state.requests.filter(r=>r[0]==='POST');
  assert.deepEqual(requests.map(r=>r[1]),['/deploy','/deploy']);
  assert.ok(requests[0][2]);assert.equal(requests[0][2],requests[1][2]);
});
