const test = require('node:test');
const assert = require('node:assert/strict');
const {desktopStatus,dispatchInfo} = require('../delivery/dispatch-info.cjs');
const relay = {args:[require('node:path').resolve(__dirname,'../.delivery-state/self/relay.cjs')]};
test('desktop lease is local to pilot handoff and expires before dispatch',()=>{
  for (const age of [-1,0,59999,60000])
    assert.equal(desktopStatus(relay,100000,()=>({mtimeMs:100000-age})),age>=0 && age<60000);
  assert.equal(desktopStatus(relay,0,()=>{throw Error()}),false);
  assert.equal(desktopStatus({args:['custom']}),null);
});
test('preview shows actual CLI override, and skips unused roles',()=>{
  const modelRoles=require('../delivery/model-policy.cjs').defaultRoles();
  Object.assign(modelRoles.developer,{binding:'cli',model:'terra'});
  const config={agents:{dev:{...relay,role:'developer',command:'node'}},defaultAgent:'dev',modelRoles};
  assert.deepEqual(dispatchInfo(config,[{},{}],[]),[{name:'dev',role:'developer',type:'cli',provider:'codex',model:'terra'}]);
  assert.deepEqual(dispatchInfo(config,[],[]),[]);
});
