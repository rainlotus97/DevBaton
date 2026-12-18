const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {main}=require('../scripts/local.cjs');
const {manage}=require('../delivery/verify/assets.cjs');
const {DatabaseSync}=require('node:sqlite');
function alarm(){
  const suite=require('../delivery/examples/demo/page-cases.json');
  const cases=structuredClone(suite.cases);
  cases[0].steps.push({action:'value',testId:'mode',value:'all'});
  cases[1].expected+=' 核对错误码 SETTINGS_CHANGED。';
  return {version:1,title:'告警设置',platform:'web',tasks:[{id:'settings',title:'保存设置',behaviors:['alarm'],paths:['host.cjs']}],
    behaviors:[{id:'alarm',sr:'alarm.1',irName:'告警',requirement:'保存告警设置且拒绝旧版本覆盖',flow:'切换模式后保存',edgeCases:'并发冲突时保留最后有效值',
      sources:['brief'],architecture:'服务按版本校验写入',flows:'保存后重新读取，冲突时提示刷新',codeDesign:'host.cjs 校验 revision',
      cases:cases.map(c=>c.id),risks:['persistence','conflict']}],
    cases:cases.map((c,i)=>({...c,owner:'settings',check:'functional',sr:'alarm.1',title:i?'过期写入':'重开设置',
      type:i?'异常':'功能',priority:'P0',precondition:'当前为关闭',stepsText:i?'两人先后写入，旧页面再保存':'选择所有告警保存后重新进入'}))};
}
test('alarm plan → offline Story, IR/SR, replayable suite → preview, idempotent replace and single revision-bound undo',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'local-core-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'plan.json'),out=path.join(dir,'export'),manifest=path.join(out,'manifest.json');
  const draft=alarm();
  fs.writeFileSync(file,JSON.stringify(draft));
  const result=await main(['plan',file,out]);
  assert.equal(result.coverage.groups[0].required.length,0);
  assert.match(fs.readFileSync(path.join(out,'Story.md'),'utf8'),/架构设计/);
  assert.equal(fs.readFileSync(path.join(out,'cases.xlsx')).toString('ascii',0,2),'PK');
  assert.ok((await main(['verify',manifest])).verified);
  const suite=require(path.join(out,'page-cases.json'));
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const call=(action,revision)=>manage(db,{project:'offline',platform:'web'},{action,suite,revision,replace:true});
  assert.deepEqual((await main(['inspect',path.join(out,'page-cases.json')])).coverage,call('inspect').coverage);
  assert.equal(call('save',0).revision,1);
  assert.equal(call('save',1).revision,1);
  suite.cases[0].expected+='额外说明';
  assert.equal(call('save',1).revision,2);
  assert.throws(()=>call('undo_import',1));
  assert.equal(call('undo_import',2).suite.cases[0].expected,draft.cases[0].expected);
  assert.throws(()=>call('undo_import',3));
  fs.appendFileSync(path.join(out,'Story.md'),'edited');
  await assert.rejects(main(['verify',manifest]),/已变化/);
  draft.cases[0].steps.splice(4);
  fs.writeFileSync(file,JSON.stringify(draft));
  await assert.rejects(main(['plan',file,path.join(dir,'invalid')]),/持久化/);
});
