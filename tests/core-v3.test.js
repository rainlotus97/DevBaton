'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const config=require('../delivery/workflow-config.cjs');
const {settingsFor}=require('../delivery/plan.cjs');
const {evidence,verifyGate,artifacts}=require('../delivery/protocol.cjs');
const {blockCase}=require('../delivery/verify/steps.cjs');
const gates=require('../delivery/gates.cjs');
const {mergePullRequest,mergeGitHub}=require('../delivery/publish.cjs');
const {promptHistory,summarizeTokens,runBrief}=require('../delivery/context.cjs');
const {aggregateTokenSummary,buildRunDigest}=require('../delivery/runners/digest.cjs');
const {estimateTokenCost}=require('../delivery/runners/cost.cjs');
const {routeFailures}=require('../delivery/repair-policy.cjs');

function dir(t){
  const repo=fs.mkdtempSync(path.join(os.tmpdir(),'baton-v3-'));
  t.after(()=>fs.rmSync(repo,{recursive:true,force:true}));
  return repo;
}

test('presets, safe overlays, revision conflicts and frozen workflow settings',t=>{
  const repo=dir(t);
  const source={repo,project:'demo',platform:'web',profile:'local',reviewAgent:'reader',
    requiredChecks:['build','visual','functional','qa','review'],
    checks:{visual:{mode:'visual'},functional:{mode:'web'},build:{command:['npm','test']}}};
  assert.equal(config.load(source),source);
  const initial=config.manage(source);
  assert.equal(initial.effective.preset,'standard');
  const first=config.manage(source,{yaml:'# keep\nversion: 3\npreset: device\n',
    patch:{testing:{functional:{enabled:false}}},rules:'Use enums.',revision:initial.revision,apply:true});
  assert.match(first.yaml,/# keep/);
  const cfg=config.load(source);
  assert.equal(cfg.projectRules,'Use enums.');
  assert.equal(cfg.concurrency,1);
  assert.deepEqual(cfg.requiredChecks,['build','visual','review']);
  const pinned=settingsFor(cfg);
  assert.throws(()=>config.manage(cfg,{apply:true,revision:initial.revision}),/刷新/);
  const current=config.manage(source);
  config.manage(source,{apply:true,revision:current.revision,yaml:'version: 3\npreset: light\nreview: {enabled: false}\n'});
  assert.equal(settingsFor(cfg),pinned);
  const next=config.load(source);
  assert.notEqual(settingsFor(next),pinned);
  assert.deepEqual(next.requiredChecks,['build','functional','qa']);
  assert.equal(config.resolve({preset:'fidelity'}).testing.visual.criticalDiffPercent,0.5);
  for(const bad of [{preset:'oops'},{version:2},{workflow:{concurrency:-1}},{review:{projectRules:'../bad.md'}},
    {testing:{block:{allowAutoMerge:true}}},{testing:{functional:{requireRealAssertions:false}}},
    {release:{token:'secret'}},{testing:{visual:{engine:'ghost'}}}]){
    assert.throws(()=>config.resolve(bad));
  }
  assert.throws(()=>config.apply({...source,profile:'delivery'},next.v3),/审核/);
});

test('environment BLOCK is tied to the original case, SHA, reason and readable proof',async t=>{
  const root=dir(t), store=artifacts(root);
  const req={revision:'b'.repeat(64),candidateSha:'a'.repeat(40),platform:'arkui'};
  const row=blockCase(store,req.candidateSha,'TC-1','SCREENSHOT_UNAVAILABLE','screenCap permission denied');
  const check=evidence(req,'visual','BLOCK',{cases:[row]});
  assert.deepEqual(verifyGate(req,[check],['visual']),[]);
  assert.equal(gates.verifiedBlock(row,req.candidateSha,store),true);
  for(const c of [{...row,id:'TC-2'},{...row,summary:'changed'},{...row,category:'SCRIPT'},
    {...row,blockProof:null},...['FAIL','NOT_RUN','INVALID','REVIEW'].map(status=>({...row,status}))]){
    assert.deepEqual(verifyGate(req,[{...check,cases:[c]}],['visual']),['visual']);
  }
  assert.deepEqual(verifyGate(req,[{...check,status:'PASS'}],['visual']),['visual']);
  const run={evidence:[check],decision:{waiveBlocks:true}};
  assert.equal(gates.mergeAllowed(run),false);
  for(const merge of [mergePullRequest,mergeGitHub])await assert.rejects(merge({},run,{}),/补测/);
  assert.equal(gates.mergeAllowed({evidence:[{status:'PASS'}]}),true);
  assert.equal(gates.verifiedBlock(row,'c'.repeat(40),store),false);
  fs.unlinkSync(path.join(root,row.blockProof.sha256));
  assert.equal(gates.verifiedBlock(row,req.candidateSha,store),false);
});
test('1,250 reported tokens agree across run, unit, agent, archive, digest and estimated cost',()=>{
  const context={role:'developer',provider:'codex',model:'gpt-5',agent:'coder',tokens:{input:1000,output:250,cacheRead:300}};
  const run={id:'run',phase:'test',units:{one:{attempts:[{result:{context}},{result:{status:'FAIL'}}]}},evidence:[]};
  const summary=summarizeTokens(promptHistory(run));
  for(const row of [summary.total,summary.byAgent.coder,summary.byUnit.one,summary.byModel['gpt-5'],summary.byStage.developer,
    runBrief(run).tokenSummary.total,estimateTokenCost(summary),aggregateTokenSummary(run),aggregateTokenSummary({tokenSummary:summary}),
    buildRunDigest(run).costSummary,buildRunDigest({...run,tokenSummary:summary}).costSummary])assert.equal(row.total,1250);
  assert.equal(estimateTokenCost(summary).cached,300);
  assert.equal(summary.total.unknownAttempts,1);
  assert.equal(estimateTokenCost(summary).source,'partial');
  assert.equal(summarizeTokens([{...context,provider:'claude'}]).total.total,1550);
});
test('v3 diagnosis keeps unconfirmed and baseline failures away from application repairs',()=>{
  const run={workflowSnapshot:config.resolve(),order:['T'],requiredChecks:['visual'],
    attempts:0,deadline:Date.now()+100000,policy:{maxRepairs:2,maxAttempts:20},
    units:{T:{state:'PASS',repairs:0}},baseline:{tasks:[{id:'T'}],cases:[{id:'C',owner:'T',check:'visual'}]}};
  const dispatch=summary=>routeFailures(run,'test',{status:'FAIL',checks:[{check:'visual',status:'FAIL',cases:[{id:'C',status:'FAIL',summary}]}]});
  assert.equal(dispatch('基准异常').code,'DIAGNOSE_BASELINE');
  assert.equal(dispatch('unconfirmed').code,'DIAGNOSE_UNKNOWN');
  assert.equal(dispatch('SyntaxError: invalid selector').groups.get('T').cases[0].ownerRole,'test-dev');
  const first=dispatch('Expected A, got B');
  assert.ok(first.groups.has('T'));
  run.repairBatches=[{signatures:first.signatures}];
  assert.equal(dispatch('Expected A, got B').code,'REPEATED_DEFECT');
});

test('local GitHub consent respects polling, checks repository access and never returns bearer credentials',async()=>{
  const {deviceFlow,credential,prepareLocal,signingKey}=require('../delivery/github-auth.cjs');
  const cfg={github:{repository:'team/app'},githubDeviceClientId:'test',stages:{publish:'local:publish'}};
  prepareLocal(cfg);
  assert.equal(signingKey(cfg,'workflow'),signingKey(cfg,'publish'));
  const responses=[{device_code:'secret',user_code:'DEMO',interval:5,expires_in:900},{error:'slow_down'},
    {access_token:'private'},{login:'tester'},{full_name:'team/app',permissions:{push:true}}];
  const send=async(url,args)=>{
    assert.equal(args.redirect,'error');
    const next=responses.shift();
    return {ok:true,json:async()=>next};
  };
  const startTime=Date.now();const call=(action,t)=>deviceFlow(cfg,action,send,startTime+(t||0));
  const start=await call('begin',1);
  assert.equal(start.userCode,'DEMO');
  assert.equal(JSON.stringify(start).includes('secret'),false);
  assert.equal((await call('poll',3000)).status,'pending');
  assert.equal((await call('poll',6000)).delay,10);
  assert.deepEqual(await call('poll',16100),{status:'connected',login:'tester'});
  assert.equal(credential(cfg,{...cfg.github,api:'https://enterprise.invalid'}),'');
  assert.equal(credential(cfg,cfg.github),'private');
  await call('forget');
  assert.equal(credential(cfg,cfg.github),'');
});

test('installer refreshes its own skills and preserves edited copies',t=>{
  const root=dir(t);
  const {installSkills}=require('../delivery/desktop/install-skills.cjs');
  const {installed}=installSkills(root);
  assert.ok(installed.includes('devbaton-design'));
  const file=path.join(root,'devbaton-design','SKILL.md');
  fs.writeFileSync(file,'custom');
  const next=installSkills(root);
  assert.deepEqual(next.preserved,['devbaton-design']);
  assert.equal(next.installed.length,installed.length-1);
  assert.equal(fs.readFileSync(file,'utf8'),'custom');
});

test('project visual settings tune approved checks without replacing their evidence sources',()=>{
  const base={checks:{alarm:{mode:'visual',truth:'base.png'}}};
  const tune=overrides=>config.apply(base,config.resolve({testing:{visual:{overrides}}}));
  const alarm={layout:{mode:'proportional',designSize:[820,320],viewport:[410,160]},
    regions:[{id:'title',x:10,y:20,width:50,height:18}],maxDiffPercent:2};
  assert.deepEqual(tune({alarm}).checks.alarm.layout,alarm.layout);
  assert.equal(base.checks.alarm.layout,undefined);
  assert.throws(()=>tune({alarm:{truth:'bogus'}}));
  assert.throws(()=>tune({other:alarm}));
  assert.throws(()=>tune({alarm:{...alarm,maxDiffPercent:101}}));
  assert.throws(()=>tune({alarm:{layout:{mode:'proportional'}}}));
});

test('usage warning follows the frozen budget and ignores unknown attempts',()=>{
  const {usage}=config.resolve({usage:{runTokens:1500,warnAtPercent:80}});
  const call={tokens:{input:1000,output:250}};
  assert.equal(summarizeTokens([call],usage).hotspots[0].kind,'BUDGET');
  assert.equal(summarizeTokens([{}],usage).hotspots.length,0);
  assert.equal(summarizeTokens([call],{...usage,enabled:false}).hotspots.length,0);
});

test('standalone skill ships references and preserves edited offline scripts',t=>{
  const root=dir(t);
  const {installSkills}=require('../delivery/desktop/install-skills.cjs');
  installSkills(root);
  const target=path.join(root,'devbaton-rules');
  assert.ok(fs.existsSync(path.join(target,'references','verification.md')));
  const script=path.join(target,'scripts','prepare.py');
  assert.match(fs.readFileSync(script,'utf8'),/def prepare/);
  fs.writeFileSync(script,'edited');
  assert.ok(installSkills(root).preserved.includes('devbaton-rules'));
  assert.equal(fs.readFileSync(script,'utf8'),'edited');
});
