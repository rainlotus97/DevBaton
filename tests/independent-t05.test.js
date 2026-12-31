const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { git } = require('../delivery/git.cjs');
const { policyFor, validSubject, previewRelease, inspectRelease, mergeDecision } = require('../delivery/release-policy.cjs');

test('E01 commit template is enforced without invoking git or accepting invalid platform fallback', () => {
  const commit = {types:['fix','feat']};
  assert.equal(validSubject('fix(panel): restore preview',commit),true);
  assert.equal(validSubject('style(panel): tune spacing',commit),false);
  assert.equal(validSubject('fix: update',commit),false);
  assert.equal(validSubject('fix: update',{...commit,template:'{type}: {description}'}),true);
  assert.equal(validSubject('fix(ui):  ',commit),false);
  assert.throws(()=> policyFor({release:{provider:'unknown-forge'}}),/不支持的代码托管平台/);
  assert.ok(previewRelease({github:{cherryPick:{targets:['main','main']}}},{}).error);
});

test('E02/E04 branch inspection reports conflicts and duplicates without changing refs, index or checkout',async t=>{
  const repo = fs.mkdtempSync(path.join(os.tmpdir(),'release-policy-'));
  t.after(()=>fs.rmSync(repo,{force:true,recursive:true}));
  const g = (...args)=>git(repo,args);
  await g('init','-b','main');
  const commit = async (text,subject) => {
    fs.writeFileSync(path.join(repo,'data'),text+'\n');
    await g('add','data'); await g('commit','-m',subject);
    return g('rev-parse','HEAD');
  };
  const baseSha = await commit('initial','initial');
  const candidateSha = await commit('changed','fix(ui): restore preview');
  await g('checkout','-b','release',baseSha);
  const conflict = await commit('conflict','another change');
  for(const [name,id] of Object.entries({ main:baseSha, release:conflict, next:baseSha, old:candidateSha }))
    await g('update-ref','refs/remotes/origin/'+name,id);
  const run={ id:'run-test', repository:'demo/test', target:'main', candidateSha, baseline:{baseSha}};
  const github={repository:run.repository,target:'main',commit:{types:['fix']},cherryPick:{targets:['next','release','old','missing']}};
  const config={repo,github};
  const before=await g('show-ref');
  const receipt=await inspectRelease(config,run);
  assert.deepEqual(receipt.files,['data']);
  assert.equal(receipt.blocked,false);
  const {pickGate}=require('../delivery/release-policy.cjs');
  const state={baseline:{tasks:[{id:'dev',paths:['data']}]},order:['dev'],attempts:1,
    policy:{maxAttempts:8,maxRepairs:1},units:{dev:{state:'PASS',previous:{agent:'original'},repairs:0}}};
  const known={...receipt,picks:receipt.picks.slice(0,3)};
  assert.equal(pickGate(state,receipt,'original').code,'PICK_TAKEOVER');
  const action=pickGate(state,known,'original');
  assert.equal(action.owner,'dev');
  assert.deepEqual(action.targets[0].paths,['data']);
  assert.equal(pickGate({...state,pickRepairs:[action]},known,'original').code,'PICK_TAKEOVER');
  assert.equal(pickGate(state,known,'replacement').code,'PICK_TAKEOVER');
  assert.deepEqual(receipt.picks.map(row=>row.status),['clean','conflict','unchanged','unknown']);
  assert.equal(await g('show-ref'),before);
  assert.equal(await g('status','--porcelain'),'');
  await g('update-ref','-d','refs/remotes/origin/main');
  const missing=await inspectRelease(config,run);
  assert.equal(missing.head,null);
  assert.equal(missing.blocked,true);
  await g('update-ref','refs/remotes/origin/main',conflict);
  github.commit.types=['feat'];
  const stale=await inspectRelease(config,run);
  assert.equal(stale.blocked,true);
  assert.deepEqual(stale.invalid,[candidateSha.slice(0,12)]);
});

test('E05 merging needs an exact authorization, approval and checks, conflicts go back to development',()=>{
  const consent={target:'main',repository:'demo/test',number:44,sha:'a'.repeat(40)};
  const pr={...consent,draft:false,open:true,approved:true,checks:'PASS',mergeable:true};
  const policy={autoMerge:true};
  assert.equal(mergeDecision({},pr,consent),'manual');
  assert.equal(mergeDecision(policy,pr,undefined),'manual');
  assert.equal(mergeDecision(policy,pr,{...consent,sha:'b'.repeat(40)}),'manual');
  for (const status of [{approved:false},{draft:true},{checks:'FAIL'},{mergeable:false}])
    assert.equal(mergeDecision(policy,{...pr,...status},consent),'waiting');
  assert.equal(mergeDecision(policy,{...pr,conflict:true},consent),'return-to-developer');
  assert.equal(mergeDecision(policy,pr,consent),'ready');
  assert.equal(mergeDecision(policy,{...pr,merged:true},consent),'already-merged');
});

test('explicit approval checks remote SHA, reviews and CI, reconciles a lost merge response, and never merges twice',async t=>{
  const http = require('node:http');
  const { once } = require('node:events');
  const { acceptanceKey } = require('../delivery/protocol.cjs');
  const { mergeGitHub } = require('../delivery/publish.cjs');
  const sha='a'.repeat(40), baseSha='b'.repeat(40), repository='demo/fixture', target='dev';
  const run={id:'run-merge',profile:'delivery',phase:'complete',candidateSha:sha,baseline:{baseSha},
    target,repository,planHash:'c'.repeat(64),evidence:[],round:1,
    pr:{status:'PASS',candidateSha:sha,branch:'codex/run-merge',number:8}};
  const {store,checks}=require('./merge-evidence-fixture.cjs').installEvidence(t,run);
  const key=acceptanceKey(run);
  run.decision={action:'draft_pr',acceptanceKey:key,candidateSha:sha,target,repository};
  const approval={confirm:true,runId:run.id,sha,baseSha,number:8,target,repository,acceptanceKey:key};
  const pr={state:'open',draft:true,merged:false,mergeable:true,mergeable_state:'clean',number:8,user:{id:1},
    head:{sha,ref:run.pr.branch,repo:{full_name:repository}},base:{sha:baseSha,ref:target,repo:{full_name:repository}}};
  let writes=0, reads=0, reviewed=false, success=false;
  const server=http.createServer(async (req,res)=>{
    if (req.method==='PUT') {
      assert.equal(req.url,'/repos/demo/fixture/pulls/8/merge');
      let text='';for await (const part of req) text+=part;
      assert.deepEqual(JSON.parse(text),{sha,merge_method:'merge'});
      writes++;pr.merged=true;res.destroy();return;
    }
    reads++;
    const uri=req.url.split('?')[0];
    const receipt=uri.endsWith('/reviews') ? (reviewed ? [{user:{id:2},state:'APPROVED',commit_id:sha}]:[]) :
      uri.endsWith('/status') ? {sha,total_count:0} : uri.endsWith('/check-runs') ?
        {total_count:1,check_runs:[{head_sha:sha,status:'completed',conclusion:success?'success':'failure'}]} : pr;
    res.end(JSON.stringify(receipt));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  process.env.DBT_FIXTURE_TOKEN='fixture';
  t.after(()=>{server.close();server.closeAllConnections();delete process.env.DBT_FIXTURE_TOKEN});
  const config={profile:'delivery',checks,github:{api:'http://127.0.0.1:'+server.address().port,repository,target,
    testRemote:os.tmpdir(),tokenEnv:'DBT_FIXTURE_TOKEN',autoMerge:true}};
  const runOnce=async()=> (await mergeGitHub(config,run,approval,undefined,store)).status;
  for(const changed of [{confirm:false},{number:7},{sha:baseSha},{baseSha:sha},{target:'old'},{acceptanceKey:'stale'}])
    await assert.rejects(mergeGitHub(config,run,{...approval,...changed}),/单独确认/);
  await assert.rejects(mergeGitHub(config,run,approval), /视觉差异与 TDD/);
  assert.equal(reads,0);
  assert.equal(await runOnce(),'waiting');
  pr.draft=false;pr.mergeable=false;assert.equal(await runOnce(),'return-to-developer');
  pr.mergeable=true;pr.base.sha='e'.repeat(40);assert.equal(await runOnce(),'base-changed');
  pr.base.sha=baseSha;pr.head.sha=baseSha;await assert.rejects(runOnce(),/已变化/);
  pr.head.sha=sha;assert.equal(await runOnce(),'waiting');
  reviewed=true;assert.equal(await runOnce(),'waiting');
  assert.equal(writes,0);
  success=true;assert.equal(await runOnce(),'already-merged');
  assert.equal(await runOnce(),'already-merged');
  assert.equal(writes,1);
});

test('repaired releases get a fresh deterministic branch after renewed approval',()=>{
  const {publicationBranch}=require('../delivery/publish.cjs');
  assert.equal(publicationBranch('run-x',{round:2}),'codex/run-x');
  assert.equal(publicationBranch('run-x',{round:3,repairRound:3}),'codex/run-x-repair-3');
  assert.throws(()=>publicationBranch('run-x',{round:4,repairRound:3}));
});
