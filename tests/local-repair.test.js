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
  run.policy.maxAttempts=6;
  await assert.rejects(validate(),/budget/);
  run.policy.maxAttempts=7;run.baseline.tasks[0].paths=['other'];
  await assert.rejects(validate(),/scope/);
  run.profile='delivery';
  await assert.rejects(validate(),/paused local/);
});
