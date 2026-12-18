'use strict';
function alarm(){
  const suite=require('./page-cases.json');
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
if(require.main===module)console.log(JSON.stringify(alarm(),null,2));
module.exports=alarm;
