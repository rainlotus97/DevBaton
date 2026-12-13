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
