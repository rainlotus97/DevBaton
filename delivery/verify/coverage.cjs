'use strict';
const {normalized,controls}=require('../blackbox.cjs');
const {revisionFor,requireThat}=require('../protocol.cjs');

// These checks describe the plan, never a verdict on the running application.
const rules={
  persistence:['持久化',/持久化|重启后|重新进入|刷新后|保存后重进|persist/i,'写入后在同一客户端重进并核对保存值'],
  conflict:['并发冲突',/并发|两个客户端|版本冲突|旧版本|stale write/i,'验证旧写入被拒绝及冲突后的页面状态'],
  permission:['权限',/越权|无权限|拒绝访问|未授权|forbidden/i,'验证拒绝访问及操作受限的结果'],
  boundary:['输入边界',/上下限|最大长度|非法输入|最小值|最大值/,'分别验证有效值和边界外输入'],
  recovery:['失败恢复',/失败后重试|断线重连|网络恢复/,'验证失败状态和恢复后的业务结果']
};
const mutation=s=>['click','fill','select'].includes(s.action)||s.action==='response'&&s.method==='PATCH';
const state=s=>controls.includes(s.action)&&s.action!=='visible';
const client=s=>s.client||'main';
function analyze(test) {
  const steps=normalized(test).steps.map(s=>({...s,client:client(s)}));
  const assertions=steps.filter(state);
  const after=(start,predicate)=>steps.slice(start+1).some((s,j)=>client(s)===client(steps[start])&&predicate(s,start+1+j));
  const last=new Map();
  for(const step of steps){
    if(step.action!=='response'&&step.action!=='visible'||mutation(step))last.set(client(step),step);
  }
  const result=last.size>0&&[...last.values()].every(state);
  const writes=(s)=>mutation(s)&&!(s.action==='response'&&(s.status>=400||s.path?.startsWith('/fixture/')));
  const persisted=result&&steps.some((s,i)=>['reload','relaunch','go'].includes(s.action)&&
    steps.slice(0,i).some(a=>client(a)===client(s)&&writes(a))&&after(i,state));
  const http=status=>steps.some((s,i)=>s.action==='response'&&status.includes(s.status)&&after(i,state));
  const negative=test.type==='异常'||test.category==='boundary_error'||steps.some(s=>s.action==='response'&&s.status>=400);
  const clients=new Set(steps.filter(writes).map(client));
  // A retry must follow a failed observation on this client. A refresh
  // and a repeated check of the original error are not evidence of recovery.
  const clicks=new Map(),seenStates=new Map();
  const recovery=negative&&result&&steps.some((s,index)=>{
    if(s.action==='click'){
      clicks.set(client(s),{index,id:s.testId});
    }else if(state(s)&&clicks.has(client(s))){
      const key=JSON.stringify([client(s),clicks.get(client(s)).id,s.action,s.testId]);
      const previous=seenStates.get(key);
      if(previous && previous.click!==clicks.get(client(s)).index && previous.value!==s.value)return true;
      seenStates.set(key,{value:s.value,click:clicks.get(client(s)).index});
    }
    return false;
  });
  const shape=revisionFor(steps);
  return {id:test.id,shape,negative,result,persisted,recovery,mutated:steps.some(writes),assertions:assertions.length,
    conflict:result&&(http([409,412]) || negative&&clients.size>1&&steps.some(s=>s.action==='text')),
    permission:result&&(http([401,403])||negative&&steps.some(s=>s.action==='enabled'&&s.value==='false'))};
}

function coverage(cases,behaviors=[]) {
  const rows=cases.filter(c=>!c.check||c.check==='functional').filter(c=>c.verifyMode!=='manual'&&c.steps?.length).map(analyze);
  const seen=new Map(),duplicates=[];
  for(const row of rows){
    if(seen.has(row.shape))duplicates.push({id:row.id,original:seen.get(row.shape)});
    else seen.set(row.shape,row.id);
  }
  const groups=behaviors.map(b=>{
    const linked=rows.filter(r=>b.cases?.includes(r.id));
    const distinct=[...new Map(linked.map(r=>[r.shape,r])).values()];
    const declared=b.risks??[];
    requireThat(Array.isArray(declared)&&declared.every(k=>typeof k==='string'&&Object.hasOwn(rules,k)),b.id+' 的风险类型无效');
    const text=[b.requirement,b.flow,b.edgeCases].join(' ');
    const gaps=[],required=[];
    for(const [key,[label,re,hint]] of Object.entries(rules)){
      if(!declared.includes(key)&&!re.test(text))continue;
      const positive=distinct.some(r=>!r.negative&&r.mutated&&r.result);
      const negative=distinct.some(r=>r.negative&&r.result);
      const found=key==='persistence'?distinct.some(r=>r.persisted):
        key==='boundary'?positive&&negative:distinct.some(r=>r[key]);
      if(!found){
        gaps.push(label+' · '+hint);
        if(declared.includes(key))required.push(label+' · '+hint);
      }
    }
    if(!linked.length&&b.ui?.kind!=='none')gaps.push('缺少可执行的页面用例');
    else if(linked.length&&!distinct.some(r=>r.result))gaps.push('未检查最终业务值');
    return {id:b.id,title:b.requirement,count:distinct.length,gaps,required};
  });
  return {cases:rows.length,unique:seen.size,duplicates,groups,
    assertions:rows.reduce((n,r)=>n+r.assertions,0),negative:rows.filter(r=>r.negative).length,
    weak:rows.filter(r=>!r.result).map(r=>r.id)};
}
function enforce(report){
  const gaps=report.groups.flatMap(g=>g.required.map(x=>g.id+' · '+x));
  requireThat(!gaps.length,'已声明的风险缺少可执行验证：'+gaps.join('；'));
}
module.exports={coverage,enforce};
