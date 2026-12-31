const test = require('node:test');
const assert = require('node:assert/strict');
const {repairGroups} = require('../delivery/review-repairs.cjs');
test('local review repair routes each blocker once and reserves the downstream and verification budget',()=>{
  const tasks=['a','b','join'].map((id,i)=>({id,paths:[id+'.js'],behaviors:[id],dependsOn:i===2?['a','b']:[]}));
  const findings=[{severity:'blocking',path:'a.js'},{severity:'blocking',behavior:'b'}, {severity:'note',path:'join.js'}];
  const run={phase:'review',profile:'local',paused:true,candidateSha:'candidate',jobs:{},attempts:5,
    baseline:{tasks},order:tasks.map(t=>t.id),policy:{maxRepairs:2,maxAttempts:11},units:{a:{repairs:0},b:{repairs:1}},
    hold:{stage:'review',result:{status:'FAIL',findings}}};
  const route=()=>repairGroups(run,'candidate');
  assert.deepEqual([...route().keys()],['a','b']);
  assert.throws(()=>repairGroups(run,'stale'),/matching/);
  run.attempts++;assert.throws(route,/Insufficient/);run.attempts--;
  run.units.b.repairs++;assert.throws(route,/Repair limit/);run.units.b.repairs--;
  findings.push({severity:'blocking',path:'unknown'});assert.throws(route,/ownership/);
});

test('automatic publication is bound to an explicit start for this plan, base and protected target',()=>{
  const {mergeConsent}=require('../delivery/runner.cjs');
  const config={profile:'delivery',github:{repository:'sandbox/demo',autoMerge:true,prMode:'ready_pr',target:'dev'}};
  const plan={profile:'delivery',planHash:'1'.repeat(64),mergeVerification:true,repository:'sandbox/demo',target:'dev'};
  const base='a'.repeat(40);
  assert.equal(mergeConsent(config,plan,base),undefined);
  const valid=mergeConsent(config,plan,base,plan.planHash);
  assert.equal(valid.baseSha,base);
  assert.equal(valid.target,'dev');
  assert.throws(()=>mergeConsent(config,plan,base,'stale'));
  for(const change of [{target:'main'},{repository:'other/demo'},{prMode:'draft_pr'},{autoMerge:false}]){
    assert.throws(()=>mergeConsent({...config,github:{...config.github,...change}},plan,base,plan.planHash));
  }
});
test('withdrawal during remote checks suppresses merge and stale local receipt writes',async()=>{
  const {advancePublished}=require('../delivery/runner.cjs');
  const run={id:'x',phase:'complete',settings:'a',decision:{policyMerge:true},mergeAuthorization:{planHash:'h'},pr:{number:1}};
  let saves=0,writes=0;
  const host={load:()=>structuredClone(run),save:()=>saves++,matches:r=>r.settings==='a',merge:async(r,current)=>{
    delete run.mergeAuthorization;
    if(current())writes++;
    return {status:'waiting'};
  }};
  await advancePublished('x',host);
  assert.equal(saves,0);assert.equal(writes,0);
  run.mergeAuthorization={planHash:'h'};
  host.merge=async(r,current)=>{if(current())writes++;return {status:'merged',sha:'a'.repeat(40)}};
  host.save=next=>{saves++;Object.assign(run,next)};
  await advancePublished('x',host);
  await advancePublished('x',host);
  assert.equal(writes,1);assert.equal(saves,1);
});
