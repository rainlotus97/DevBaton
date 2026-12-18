const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {git}=require('../delivery/git.cjs');
const {settingsFor}=require('../delivery/plan.cjs');
const {localRepair}=require('../delivery/local-repair.cjs');
test('local repair pins the parent and scope, and requires enough attempts for all gates',async t=>{
  const repo=fs.mkdtempSync(path.join(os.tmpdir(),'local-repair-'));
  t.after(()=>fs.rmSync(repo,{force:true,recursive:true}));
  const g=(...args)=>git(repo,args);
  await g('init','-b','main');
  const config={project:'project',profile:'local',repo,agents:{}};
  await g('commit','--allow-empty','-m','base');
  const previous=await g('rev-parse','HEAD');
  fs.writeFileSync(path.join(repo,'file'),'ok');
  await g('add','file');await g('commit','-m','correction');
  const candidate=await g('rev-parse','HEAD');
  const run={id:'local',profile:'local',phase:'review',paused:true,jobs:{},candidateSha:previous,
    settings:settingsFor(config),hold:{stage:'review',result:{status:'FAIL'}},baseline:{tasks:[{paths:['file']}]},
    qualityChecks:['memory'],attempts:4,policy:{maxAttempts:7},planHash:'original',round:2};
  const validate=()=>localRepair(config,run,previous,candidate);
  const result=await validate();
  assert.deepEqual(result.files,['file']);
  assert.equal((await validate()).planHash,result.planHash);
  await assert.rejects(localRepair(config,run,previous,previous),/direct/);
  const qa={...run,phase:'test',hold:{code:'QA_DISAGREEMENT',stage:'test',result:{status:'FAIL'}},
    evidence:[{check:'functional',status:'PASS',candidateSha:previous},{check:'qa',status:'FAIL',candidateSha:previous}]};
  assert.deepEqual((await localRepair(config,qa,previous,candidate)).files,['file']);
  for(const patch of [{evidence:[]},{testOnly:true},{paused:false},{hold:{...qa.hold,code:'OTHER'}}])
    await assert.rejects(localRepair(config,{...qa,...patch},previous,candidate),/paused local/);
  const disputed={...run,hold:{stage:'review',result:{status:'REVIEW'}}};
  await assert.rejects(localRepair(config,disputed,previous,candidate),/paused local/);
  disputed.evidence=[{check:'review',status:'REVIEW',candidateSha:previous}];
  assert.deepEqual((await localRepair(config,disputed,previous,candidate)).files,['file']);
  const roles=require('../delivery/model-policy.cjs').defaultRoles();
  const offline={...qa,modelRoles:roles,hold:{stage:'test',code:'DESKTOP_OFFLINE',result:{status:'UNAVAILABLE'}},
    corrections:[{candidate:previous,previousRoles:{...roles,qa:{...roles.qa,binding:'cli'},review:{...roles.review,binding:'cli'}}}]};
  assert.deepEqual((await localRepair(config,{...qa,modelRoles:roles},previous,candidate)).modelRoles,roles);
  await assert.rejects(localRepair(config,offline,previous,candidate),/paused local/);
  await assert.rejects(localRepair(config,{...offline,corrections:[]},previous,candidate,true),/paused local/);
  const restored=await localRepair(config,offline,previous,candidate,true);
  assert.equal(restored.modelRoles.qa.binding,'cli');
  assert.equal(restored.modelRoles.review.binding,'cli');
  assert.equal(restored.modelRoles.developer.binding,undefined);
  assert.equal(offline.modelRoles.qa.binding,undefined);
  run.policy.maxAttempts=6;
  await assert.rejects(validate(),/budget/);
  run.policy.maxAttempts=7;run.baseline.tasks[0].paths=['other'];
  await assert.rejects(validate(),/scope/);
  run.profile='delivery';
  await assert.rejects(validate(),/paused local/);
});

test('local-only handoff verifies every commit including reverted edits and rejects publication',async t=>{
  const repo=fs.mkdtempSync(path.join(os.tmpdir(),'handoff-repair-'));
  t.after(()=>fs.rmSync(repo,{force:true,recursive:true}));
  const g=(...args)=>git(repo,args);
  await g('init','-b','main');
  await g('commit','--allow-empty','-m','base');
  const previous=await g('rev-parse','HEAD');
  const config={project:'project',profile:'delivery',repo,agents:{}};
  const run={id:'handoff',profile:'delivery',legacyLocalOnly:true,sessionMode:false,phase:'review',paused:true,
    jobs:{},candidateSha:previous,settings:settingsFor(config),hold:{stage:'review',result:{status:'FAIL'}},
    baseline:{tasks:[{paths:['file']}]},attempts:4,policy:{maxAttempts:7},planHash:'original',round:2};
  const commit=async(file,content)=>{
    fs.writeFileSync(path.join(repo,file),content);
    await g('add',file);
    await g('commit','-m','edit');
    return g('rev-parse','HEAD');
  };
  await commit('file','a');
  const fix=await commit('file','b');
  assert.deepEqual((await localRepair(config,run,previous,fix)).files,['file']);
  for (const extra of [{autoDraftPR:true},{prAuthorization:{}},{legacyLocalOnly:false},{sessionMode:true},{workflowSnapshot:{}}]) {
    await assert.rejects(localRepair(config,{...run,...extra},previous,fix),/paused local/);
  }
  await commit('outside','invalid');
  await g('rm','outside');await g('commit','-m','undo');
  await assert.rejects(localRepair(config,run,previous,await g('rev-parse','HEAD')),/scope/);
});
