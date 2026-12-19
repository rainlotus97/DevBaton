'use strict';
// Shared risk and case-reuse exercise for workbench and Desktop Host pilots.
module.exports=async function boardBrief(call,draftId){
    const initial=await call('get_draft',{draftId});
    const followUp=[
      {id:'invalid-mode',expected:'非法模式返回 INVALID_MODE，刷新后仍为关闭，不能改写版本',steps:[
        {action:'response',method:'PATCH',path:'/fixture/reset',body:{mode:'off',revision:1},status:200},
        {action:'reload'},{action:'value',testId:'mode',value:'off'},
        {action:'response',path:'/api/settings',status:200,field:'revision',value:1},
        {action:'response',method:'PATCH',path:'/api/settings',body:{mode:'unknown',revision:1},status:400,field:'code',value:'INVALID_MODE'},
        {action:'response',path:'/api/settings',status:200,field:'revision',value:1},
        {action:'reload'},{action:'text',testId:'current',value:'当前模式：关闭'},{action:'value',testId:'mode',value:'off'}]},
      {id:'retry-after-refresh',expected:'冲突后刷新，重新选择关闭并保存，重新进入仍为关闭',steps:[
        ...initial.draft.cases[1].steps,
        {action:'select',testId:'mode',value:'off'},{action:'click',testId:'save'},
        {action:'text',testId:'state',value:'已保存'},{action:'reload'},
        {action:'text',testId:'current',value:'当前模式：关闭'},{action:'value',testId:'mode',value:'off'}]}
    ];
    await call('test_assets',{action:'save',revision:0,suite:{version:'uiforge/page-cases/v1',cases:followUp}});
    const {briefId}=await call('create_brief',{input:{draftId,version:initial.draftVersion,
      note:'继续当前草案。核对冲突保护、持久化与错误恢复，保留全部原有任务、风险、接口与两条用例。只用 changes.attachCases 追加两项关联。为 save-mode 追加 invalid-mode，风险为 persistence 和 boundary；为 reject-stale-save 追加 retry-after-refresh，风险为 conflict 和 recovery。读取项目库核对步骤，每项仅传 behavior、projectCaseId、owner（settings）和 risks，禁止重写步骤。无需提问，说明验证要点。'}});
    return {initial,briefId};
};
