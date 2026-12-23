const test=require('node:test'),assert=require('node:assert/strict');
const {boardRequest,actions}=require('../delivery/core/contract.cjs');
test('shared board requires the exact task version and strict operation intent',()=>{
  assert.equal(new Set(actions).size,actions.length);
  const start={action:'start',runId:'run',unitId:'settings',revision:'approved'};
  for(const bad of [{...start,revision:''},{...start,action:'confirm'},{...start,accept:true},{action:'list',permission:'x'}])assert.throws(()=>boardRequest(bad));
  assert.deepEqual(boardRequest(start),start);
});
test('distributed rules match the planning and verification registry',()=>{
  require('node:child_process').execFileSync(process.execPath,[require.resolve('../scripts/sync-rules.cjs'),'--check']);
});
