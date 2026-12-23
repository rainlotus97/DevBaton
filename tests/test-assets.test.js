const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { compile, manage, audit } = require('../delivery/verify/assets.cjs');
const { classifyTestFailure } = require('../delivery/verify/test-dev.cjs');
const { routeFailures } = require('../delivery/repair-policy.cjs');

const suite = {
  version:'uiforge/page-cases/v1', platform:'web',
  flows:{save:[{action:'click',target:'$button'},{action:'assertVisible',target:'hint'}]},
  cases:[{id:'alarm',sr:'SR-1',expected:'刷新后仍保持开启',use:'save',args:{button:'save'}}]
};
const config = {project:'p',platform:'web',repo:'repo',checks:{functional:{mode:'web'}}};

test('shared steps are bounded, declarative and audited against the selected platform',()=>{
  const [row] = compile(suite,'web');
  assert.equal(row.sr,'SR-1');
  assert.equal(row.steps[0].target,'save');
  assert.deepEqual(audit(row).warnings.map(w=>w.code),['VISIBILITY_ONLY','PERSISTENCE']);
  const steps = [{action:'reload'},{action:'assertChecked',target:'enabled',expected:true}];
  assert.deepEqual(audit({...row,steps:[...row.steps,...steps]}).warnings,[]);
  assert.throws(()=>compile({...suite,platform:'arkui',cases:[{...row,steps}]},'arkui'),/未支持/);
  const native = compile({...suite,platform:'arkui',cases:[{...row,steps:[...row.steps,{action:'relaunch'},steps[1]]}]},'arkui');
  assert.deepEqual(audit(native[0]).warnings,[]);
  assert.throws(()=>compile({...suite,cases:[{...suite.cases[0],args:{}}]},'web'),/参数/);
  assert.throws(()=>compile({...suite,cases:[row,row]},'web'),/重复/);
  assert.throws(()=>compile({...suite,cases:[{...row,steps:[{action:'exec'}]}]},'web'),/未支持/);
  assert.throws(()=>compile({...suite,cases:[{...row,steps:[{action:'click',target:'save'}]}]},'web'),/真实页面断言/);
  assert.throws(()=>compile({...suite,flows:{save:Array(151).fill({})}},'web'),/步数/);
  assert.throws(()=>compile({...suite,flows:{save:Array(80).fill({action:'text',testId:'a',value:'$button'})},
    cases:[{...suite.cases[0],args:{button:'x'.repeat(8000)}}]},'web'),/展开/);
  assert.equal(audit({...row,expected:'提示 SAVE_FAILED'}).warnings.at(-1).code,'ERROR_CODE');
});

test('project library isolates projects, refuses stale writes and pins selection during asynchronous preflight',async t=>{
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const call = (action,args={},run) => manage(db,config,{action,...args},run);
  assert.equal(call('inspect',{suite}).audit[0].warnings.length,2);
  assert.equal(call('list').revision,0);
  const saved = call('save',{revision:0,suite});
  assert.equal(saved.revision,1);
  const summary = manage(db,config,{});
  assert.equal(summary.items[0].steps,2);
  assert.ok(!JSON.stringify(summary).includes('刷新后'));
  assert.equal(call('read',{revision:1,ids:['alarm']}).suite.cases[0].sr,'SR-1');
  assert.equal(manage(db,{...config,project:'q'},{action:'list'}).suite.cases.length,0);
  assert.equal(manage(db,{...config,platform:'arkui'},{action:'list'}).suite.cases.length,0);
  assert.throws(()=>call('save',{revision:0,suite}),/已变化/);
  assert.throws(()=>call('save',{revision:1,suite}),/同名/);
  const args = {revision:1,ids:['alarm'],baseSha:'a'.repeat(40)};
  assert.throws(()=>call('run',{...args,ids:[]}),/请选择/);
  assert.throws(()=>call('run',{...args,ids:['other']}),/找不到/);
  const run = call('run',args,async (rows,sha,revision,guard)=>{
    assert.equal(rows[0].steps[0].target,'save');
    await Promise.resolve();
    guard();
  });
  assert.equal(call('remove',args).suite.cases.length,0);
  await assert.rejects(run,/已变化/);
  assert.throws(()=>call('remove',args),/已变化/);
});

test('an ambiguous UI disagreement or persistent screen obstruction cannot trigger a code repair',()=>{
  const run={profile:'delivery',baseline:{tasks:[{id:'task'}],cases:[{id:'alarm',owner:'task',check:'functional'}]}};
  for(const [kind,detail] of [
    ['screen',{category:'HEALTH_SCREEN'}],
    ['assertion_dispute',{control:{unique:true},action:'checked',expected:'true',observed:'false',timeout:true}]
  ]){
    const row = {id:'alarm',status:'FAIL',...detail};
    assert.equal(classifyTestFailure(row).kind,kind);
    const result=routeFailures(run,'test',{status:'FAIL',checks:[{check:'functional',status:'FAIL',cases:[row]}]});
    assert.equal(result.ownerRole,'diagnose');
  }
});

test('an independent regression is never labelled delivered',async t=>{
  const {runDisplayStatus} = await import('../delivery/desktop/ui/i18n.js');
  const previous = globalThis.document;
  globalThis.document = {documentElement:{lang:'zh-CN'}};
  t.after(()=>{if(previous)globalThis.document=previous;else delete globalThis.document;});
  assert.equal(runDisplayStatus({testOnly:true,phase:'complete'}),'检查已完成');
  assert.equal(runDisplayStatus({profile:'candidate',phase:'complete'}),'检查已完成');
  assert.equal(runDisplayStatus({profile:'delivery',phase:'complete'}),'已交付');
  assert.equal(runDisplayStatus({testOnly:true,phase:'complete',closed:true}),'已终止归档');
});

test('script audit notices a visible-only navigation and missing HTTP result even without a click',()=>{
  const steps=[{action:'go',path:'/account'},{action:'assertVisible',target:'form'}];
  const row={id:'conflict',expected:'提交冲突返回 HTTP 409 和 STALE_VALUE',steps};
  assert.deepEqual(audit(row).warnings.map(w=>w.code),['VISIBILITY_ONLY','HTTP_STATUS','ERROR_CODE']);
  steps.push({action:'response',status:409,field:'code',value:'STALE_VALUE_OTHER'},
    {action:'assertText',target:'status',expected:'未保存'});
  assert.deepEqual(audit(row).warnings.map(w=>w.code),['ERROR_CODE']);
  steps[2].value='STALE_VALUE';
  assert.deepEqual(audit(row).warnings,[]);
});
