'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { evidence } = require('../delivery/protocol.cjs');
const { proof, evaluate } = require('../delivery/merge-checks.cjs');
const { automaticDecision, autoMergeAfterPublish } = require('../delivery/publish.cjs');
const { installEvidence } = require('./merge-evidence-fixture.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');

async function fixture(t, service = false) {
  const repository = 'isolated/fixture', target = 'dev', candidateSha = 'b'.repeat(40), baseSha = 'a'.repeat(40);
  const run = { id: 'pipeline', project: 'test', profile:'delivery', phase:'review', baseline: {baseSha},
    repository, target, candidateSha };
  const { checks, store, requests } = installEvidence(t, run, { service });
  for (const role of ['qa','review']) {
    const row = evidence(requests[1], role, 'PASS', receipt(role, role));
    row.log = store.put(row.log.type, Buffer.from('isolated ' + role));
    run.evidence.push(row);
    run.requiredChecks.push(role);
  }
  run.mergeAuthorization = { planHash:run.planHash, repository, target, baseSha, autoMerge:true, at:new Date().toISOString() };
  const pr = { number:13, user:{id:1}, state:'open', draft:false, merged:false, mergeable:true, mergeable_state:'clean',
    head:{sha:candidateSha,ref:'codex/pipeline',repo:{full_name:repository}}, base:{sha:baseSha,ref:target,repo:{full_name:repository}} };
  const hub = { writes:[], approved:true, ci:candidateSha, pr };
  const server = http.createServer(async (req,res)=>{
    let bytes='';
    for await(const part of req) bytes+=part;
    const route=req.url.split('?')[0];
    if (req.method==='PUT' && route==='/repos/isolated/fixture/pulls/13/merge') {
      hub.writes.push(JSON.parse(bytes));
      pr.merged=true;
      res.end(JSON.stringify({merged:true,sha:candidateSha}));
    } else if(route.endsWith('/reviews')) {
      hub.onReview?.();
      res.end(JSON.stringify(hub.approved ? [{user:{id:2},state:'APPROVED',commit_id:candidateSha}] : []));
    } else if(route.endsWith('/status')) res.end(JSON.stringify({sha:candidateSha,total_count:0}));
    else if(route.endsWith('/check-runs')) res.end(JSON.stringify({total_count:1,
      check_runs:[{head_sha:hub.ci,status:'completed',conclusion:hub.conclusion||'success'}]}));
    else res.end(JSON.stringify(pr));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  process.env.DEVBATON_POLICY_FIXTURE_TOKEN='isolated';
  t.after(()=>{server.closeAllConnections();server.close();delete process.env.DEVBATON_POLICY_FIXTURE_TOKEN;});
  const config = {project:run.project,profile:'delivery',platform:'web',target, checks, requiredChecks:[...Object.keys(checks),'qa','review'],
    qaAgent:'qa',reviewAgent:'review',agents:{qa:{provider:'codex'},review:{provider:'codex'}},
    release:{repository,target,api:'http://127.0.0.1:'+server.address().port,testRemote:require('node:os').tmpdir(),
      prMode:'ready_pr',autoMerge:true,tokenEnv:'DEVBATON_POLICY_FIXTURE_TOKEN'} };
  const decide=()=>automaticDecision(config,run,store);
  const merge=()=>autoMergeAfterPublish(config,run,store);
  function publish() {
    run.decision=decide();
    assert.equal(run.decision.policyMerge,true);
    run.phase='complete';
    run.pr={status:'PASS',number:pr.number,candidateSha,branch:pr.head.ref};
  }
  function resign() {
    const result=run.stageAttempts[1].result;
    result.mergeProof=proof(requests[1],result.checks);
    run.evidence.splice(0,result.checks.length,...structuredClone(result.checks));
  }
  return {hub,config,run,decide,publish,merge,resign,read:()=>evaluate(config,run,store)};
}

for(const service of [false,true]) test(service?'C46 scoped service has contract proof and no visual claim':'C41 scoped ready PR merges once without product acceptance',async t=>{
  const {hub,run,publish,merge,read}=await fixture(t,service);
  const checks=read();
  assert.equal(checks.eligible,true,JSON.stringify(checks));
  assert.equal(checks.visual.status,service?'NOT_APPLICABLE':'PASS');
  if(service)assert.equal(checks.contract.status,'PASS');
  else assert.deepEqual(checks.visual.comparisons.map(c=>c.theme),['light','dark']);
  publish();
  assert.equal(run.decision.automatic,true);
  assert.equal((await merge()).status,'merged');
  assert.equal((await merge()).status,'already-merged');
  assert.deepEqual(hub.writes,[{sha:run.candidateSha,merge_method:'merge'}]);
});

test('C42 light diff blocks automatic release and identifies the responsible task',async t=>{
  const {run,read,decide,hub,resign}=await fixture(t);
  const [,light,dark]=run.stageAttempts[1].result.checks;
  light.images.actual=dark.images.actual;
  resign();
  const result=read();
  assert.equal(result.tdd.status,'PASS');
  assert.equal(result.visual.status,'FAIL');
  assert.match(result.visual.reason,/浅色差异超限/);
  assert.equal(result.visual.owner,'T01');
  assert.throws(decide,/浅色差异超限/);
  // Neither a forged pass nor a failing summary with unchanged pixels
  // can prove that an approved baseline has a real developer regression.
  assert.notEqual(result.visual.reproduced,true);
  light.images.actual=light.images.truth;
  light.status=light.cases[0].status='FAIL';
  light.metrics.diffPercent=99;
  resign();
  assert.notEqual(read().visual.reproduced,true);
  assert.equal(read().eligible,false);
  assert.equal(hub.writes.length,0);
});

test('C43 revoked at any point before PUT and stale plan cannot authorize writes',async t=>{
  const {hub,config,run,publish,merge,decide}=await fixture(t);
  const grant=run.mergeAuthorization;
  for(const field of ['repository','target','baseSha','planHash','autoMerge','at']){
    run.mergeAuthorization={...grant,[field]:undefined};
    assert.equal(decide(),null);
  }
  run.mergeAuthorization=grant;
  publish();
  config.release.autoMerge=false;
  assert.equal((await merge()).status,'authorization-required');
  config.release.autoMerge=true;
  hub.onReview=()=>{delete run.mergeAuthorization;};
  assert.equal((await merge()).status,'authorization-required');
  assert.equal(hub.writes.length,0);
});

test('C44 stale CI or stale PR head cannot release the previous candidate',async t=>{
  const {hub,publish,merge,run}=await fixture(t);
  publish();
  hub.ci='c'.repeat(40);
  assert.equal((await merge()).status,'waiting');
  hub.ci=run.candidateSha;
  hub.pr.head.sha='d'.repeat(40);
  const result=await merge();
  assert.equal(result.status,'waiting');
  assert.equal(result.code,'PR_CHANGED');
  assert.equal(hub.writes.length,0);
});

test('C45 repository and independent review rules cannot be bypassed',async t=>{
  const {hub,config,run,decide,publish,merge}=await fixture(t);
  config.release.protectedBranches=['dev'];
  assert.equal(decide(),null);
  delete config.release.protectedBranches;
  const review=run.evidence.at(-1);
  review.context.resumed=true;
  assert.throws(decide,/独立/);
  review.context.resumed=false;
  publish();
  hub.approved=false;
  assert.equal((await merge()).status,'waiting');
  assert.equal(hub.writes.length,0);
});

test('C46 unknown, missing and mixed diffs cannot borrow a service exemption',async t=>{
  const {run,read,resign}=await fixture(t,true);
  for(const paths of [[],undefined,['shared/tool.js'],['api/tasks.js','src/main.css']]){
    run.stageAttempts[1].result.checks[0].changedPaths=paths;
    resign();
    assert.equal(read().eligible,false);
  }
});

test('reconcile the deployment SHA only from a verified merged GitHub PR',async t=>{
  const {hub,publish,merge}=await fixture(t);
  publish();
  hub.pr.merged=true;
  for(const sha of [undefined,'not-a-commit','f'.repeat(40)]) {
    hub.pr.merge_commit_sha=sha;
    const state=await merge();
    assert.equal(state.status,'already-merged');
    assert.equal(state.sha,sha?.length===40?sha:undefined);
  }
  hub.pr.head.sha='e'.repeat(40);
  const state=await merge();
  assert.equal(state.code,'PR_CHANGED');
  assert.equal(state.sha,undefined);
  assert.equal(hub.writes.length,0);
});

test('automatic merge reports verified head drift, missing reviews, failing CI and revoked policy separately',async t=>{
  const {publish,merge,hub,config,run}=await fixture(t);
  publish();
  hub.pr.mergeable_state='blocked';
  hub.approved=false;
  assert.deepEqual(await merge(),{status:'waiting',code:'REVIEW_REQUIRED'});
  hub.approved=true;
  hub.conclusion='failure';
  assert.deepEqual(await merge(),{status:'waiting',code:'CI_FAILED'});
  hub.ci='f'.repeat(40);
  assert.deepEqual(await merge(),{status:'waiting',code:'CI_PENDING'});
  hub.ci=run.candidateSha;
  hub.conclusion='success';
  assert.equal((await merge()).status,'waiting');
  hub.pr.head.sha='d'.repeat(40);
  assert.deepEqual(await merge(),{status:'waiting',code:'PR_CHANGED',observedHead:hub.pr.head.sha});
  hub.pr.head.repo.full_name='other/project';
  assert.equal((await merge()).observedHead,undefined);
  config.release.autoMerge=false;
  assert.deepEqual(await merge(),{status:'authorization-required',code:'MERGE_AUTHORIZATION_REQUIRED'});
  assert.equal(hub.writes.length,0);
});
