'use strict';
const rules={
  persistence:['持久化',/持久化|重启后|重新进入|刷新后|保存后重进|persist/i,'同一客户端写入后重进，核对原控件的值变化或回读输入值'],
  conflict:['并发冲突',/并发|两个客户端|版本冲突|旧版本|stale write/i,'验证旧写入被拒绝及冲突后的页面状态'],
  permission:['权限',/越权|无权限|拒绝访问|未授权|forbidden/i,'验证拒绝访问及操作受限的结果'],
  boundary:['输入边界',/上下限|最大长度|非法输入|最小值|最大值/,'分别验证有效值和边界外输入'],
  recovery:['失败恢复',/失败后重试|断线重连|网络恢复/,'同一客户端先断言失败提示，重试相同操作，再断言同一控件的成功提示']
};

const version='risk-v1';
function guidance(){
  return '用 behavior.risks 数组声明适用项 '+Object.keys(rules).join('/')+'，并关联可执行用例。'+
    Object.entries(rules).map(([id,[label,,hint]])=>id+' '+label+'需'+hint+'。').join('')+
    '枚举要读原控件 value，开关核对 checked 前后变化。风险按单条行为与其关联用例核对，不跨行为借证。非法输入被拒绝且原值不变是边界保护。仅刷新或还原原值不算重试。缺口先列入待确认问题。';
}
module.exports={rules,version,guidance};
