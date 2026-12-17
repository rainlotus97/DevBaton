import {bi} from './i18n';
import type {CaseStep,DraftCase} from '../types';

const terms: Record<string,string> = {
  architecture:'架构', modules:'模块', name:'名称', files:'文件', paths:'路径', changes:'变更',
  frontend:'前端', backend:'后端', responsibility:'职责', responsibilities:'职责', interfaces:'接口',
  states:'状态', actions:'操作', data:'数据', risks:'风险', steps:'步骤', failure:'失败', recovery:'恢复',
  at:'时间', bounds:'位置', unique:'唯一匹配', visible:'可见', text:'文字', value:'值', checked:'勾选',
  enabled:'可用', selected:'选中', role:'角色', testId:'控件', before:'原值', after:'新值', path:'位置',
  workflow:'工作流', review:'评审', testing:'测试', visual:'视觉检查', functional:'功能测试', usage:'用量',
  design:'设计', repair:'修复', preset:'预设', version:'版本', release:'交付', concurrency:'并发数'
};

// Preserve keys and false/zero values without exposing a serialized object.
export function describe(value:unknown, depth=0):string {
  if(value==null)return '—';
  if(typeof value==='boolean')return value?bi('是','Yes'):bi('否','No');
  if(typeof value!=='object')return String(value);
  if(depth>12)return '…';
  const parts=Array.isArray(value)?value.map(x=>describe(x,depth+1)):
    Object.entries(value).filter(([,v])=>v!==undefined).map(([k,v])=>
      bi(Object.hasOwn(terms,k)?terms[k]:k,k)+' · '+describe(v,depth+1));
  return parts.join(depth===0?'\n':'  /  ') || '—';
}

const actions:Record<string,string> = {
  go:'打开页面',open:'打开',click:'点击',scroll:'滚动',fill:'输入',select:'选择',back:'返回',
  reload:'刷新',relaunch:'重启应用',visible:'确认可见',text:'核对文字',value:'核对输入值',
  checked:'核对勾选状态',selected:'核对选择状态',enabled:'核对可用状态',response:'核对响应'
};
export function stepName(action:string) {
  const key=action.replace(/^assert([A-Z])/,(_,letter)=>letter.toLowerCase());
  return bi(Object.hasOwn(actions,key)?actions[key]:action,action);
}
const stateCheck=(s:CaseStep)=>/^(?:text|checked|selected|enabled|value|assert(?:Text|Checked|Selected|Enabled|Value))$/.test(s.action);
function clients(steps:CaseStep[]) {
  const groups=new Map<string,CaseStep[]>();
  for(const step of steps){
    const client=step.client||'main';
    if(!groups.has(client))groups.set(client,[]);
    groups.get(client)!.push(step);
  }
  return [...groups.values()];
}
export function checkDepth(steps:CaseStep[]) {
  return steps.length>0 && clients(steps).every(group=>{
    const lastAction=group.findLastIndex(s=>['click','open','go','fill','scroll','select','reload','relaunch','back'].includes(s.action));
    return group.slice(lastAction+1).some(stateCheck);
  });
}

// Describe the script, independent of whether its latest run passed.
export function coverage(c:DraftCase) {
  const steps=c.steps||[];
  const counts=[
    [bi('操作','Actions'),steps.filter(s=>['click','go','open','fill','select','scroll','back','reload','relaunch'].includes(s.action)).length],
    [bi('可见性','Visibility'),steps.filter(s=>['visible','assertVisible'].includes(s.action)).length],
    [bi('状态断言','State checks'),steps.filter(stateCheck).length],
    [bi('接口断言','Response checks'),steps.filter(s=>s.action==='response').length]
  ] as const;
  const parts=counts.filter(([,n])=>n).map(([label,n])=>label+' '+n);
  if(clients(steps).some(group=>{
    const reset=group.findLastIndex(s=>s.action==='reload'||s.action==='relaunch');
    return reset>0 && group.slice(0,reset).some(s=>['fill','select','click'].includes(s.action))
      && group.slice(reset+1).some(stateCheck);
  }))parts.push(bi('重新进入后核对状态','State after reopening'));
  if(c.category==='boundary_error')parts.push(bi('边界异常场景','Boundary case'));
  return parts.join(' · ');
}
