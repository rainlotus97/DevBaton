import React,{useEffect,useRef,useState} from 'react';
import {StudioSelect,StudioSwitch} from './StudioControls';
import {studioCall,ModelMenu} from './QuickDiscussion';
import {defaultStudioRoles,preferredEngine,type RoleMember,type RoleKey,type RoleSettings,type StudioRole,type StudioRoles} from '../lib/studioRoles';
import executors from '../../../delivery/core/executors.json';

const keys=Object.keys(defaultStudioRoles) as RoleKey[];
const options=Object.entries(executors.cli).map(([value,p])=>({value,label:p.name}));
const levels:Record<string,string>={off:'固定',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高',ultra:'极高'};
const title=(id:string)=>options.find(p=>p.value===id)?.label||id;
const choose=(provider:string)=>({provider,model:provider==='dsh'?'deepseek-flash':'',effort:provider==='dsh'?'off':'medium'});
const explain=(e:unknown)=>e instanceof Error?e.message:'无法读取角色设置';
function changes(before:StudioRoles,after:StudioRoles){
  const result:Partial<Record<RoleKey,object>>={};
  for(const key of keys){
    const row=after[key];
    const fields=['name','description','model','provider','effort','enabled','members','budget'] as const;
    const changed=fields.filter(k=>JSON.stringify(row[k])!==JSON.stringify(before[key][k]));
    if(changed.length)result[key]=Object.fromEntries(changed.map(k=>[k,row[k]]));
  }
  return result;
}

export function StudioRolesEditor({projectId}:{projectId:string}){
  const [data,set]=useState<RoleSettings>();
  const [roles,update]=useState<StudioRoles>();
  const [selected,select]=useState<RoleKey>('planner');
  const [expanded,expand]=useState(-1);
  const [busy,lock]=useState(false),[error,fail]=useState(''),[notice,show]=useState('');
  const [reload,refresh]=useState(0);
  const details=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    let live=true;
    fail('');show('');set(undefined);update(undefined);
    studioCall<RoleSettings>(projectId,'roles.get').then(value=>{
      if(live){set(value);update(value.roles)}
    }).catch(e=>{if(live)fail(explain(e))});
    return ()=>{live=false};
  },[projectId,reload]);
  useEffect(()=>{
    if(expanded>=0)details.current?.querySelector<HTMLElement>('[data-member-open=true]')?.scrollIntoView({block:'nearest'});
    else if(details.current)details.current.scrollTop=0;
  },[expanded,selected]);

  if(!data||!roles)return <div className="ss-content">{error?<div className="ss-line"><p role="alert">{error}</p>
    <button onClick={()=>refresh(n=>n+1)}>重新加载</button></div>:<p>正在读取项目角色…</p>}</div>;
  const row=roles[selected],members=row.members||[];
  const disabled=busy||!data.writable,editable=row.editable&&!disabled;
  const patch=changes(data.roles,roles);
  const heading=selected==='planner'?'头脑风暴':selected==='review'?'交叉评审':'备选成员';
  const collaboration=selected==='review'||selected==='planner';
  const unavailable=members.some(m=>m.provider==='dsh'||selected==='planner'&&m.provider==='agy-cli'||!m.model.trim());
  const efforts=executors.cli[row.provider as keyof typeof executors.cli]?.efforts||[];
  function edit(value:Partial<StudioRole>){
    update(previous=>previous&&({...previous,[selected]:{...previous[selected],...value}}));show('');fail('');
  }
  function member(index:number,value:Partial<RoleMember>){
    edit({members:members.map((m,i)=>i===index?{...m,...value}:m)});
  }
  function add(){
    let n=members.length+1;
    while(members.some(m=>m.name==='成员 '+n))n++;
    const preferred=preferredEngine(row.provider);
    const provider=preferred==='agy'?'agy-cli':preferred==='harness'?'codex':preferred;
    edit({members:[...members,{name:'成员 '+n,description:'',provider,model:''}]});
    expand(members.length);
  }
  function remove(i:number){
    edit({members:members.filter((_,index)=>i!==index),...(members.length===1&&{enabled:false})});
    expand(-1);
  }
  async function save(){
    if(!data||disabled)return;
    lock(true);fail('');show('');
    try{
      const response=await studioCall<RoleSettings>(projectId,'roles.save',{version:data.version,roles:patch});
      set(response);update(response.roles);show('已保存 · 从下次规划或新任务生效');
      const detail={projectId,roles:response.roles};
      window.dispatchEvent(new CustomEvent('devbaton:roles',{detail}));
      window.dispatchEvent(new CustomEvent('devbaton-models-saved',{detail}));
    }catch(e){fail(explain(e))}
    finally{lock(false)}
  }

  return <>
    <div className="sr-tabs" role="group" aria-label="项目角色">
      {keys.map(key=><button key={key} type="button" aria-pressed={selected===key} data-testid={'roles.'+key}
        onClick={()=>{expand(-1);select(key)}}>
        {defaultStudioRoles[key].name}{patch[key]&&<i aria-label="有未保存修改"/>}
      </button>)}
    </div>
    <div ref={details} className="ss-content sr-content">
      <section>
        <div className="sr-purpose"><strong>{selected==='planner'?'主会话':selected==='review'?'独立代码评审':row.name}</strong>
          <span>{selected==='planner'?'负责澄清需求、整理分歧，确认后才拆分任务。':selected==='review'?'读取代码与测试证据。统计复核单独设置，不能代替代码审查。':row.description}</span></div>
        <div className="sr-grid">
          <label>显示名称<input data-testid="roles.name" value={row.name} maxLength={20} disabled={disabled}
            onChange={e=>edit({name:e.target.value})}/></label>
          <label>职责说明<input data-testid="roles.description" value={row.description} maxLength={120} disabled={disabled}
            onChange={e=>edit({description:e.target.value})}/></label>
        </div>
        {row.editable?<div className="sr-grid sr-model">
          <div>执行器<StudioSelect label="选择主执行器" testId="roles.provider" items={options} value={row.provider}
            disabled={disabled} onChange={provider=>edit(choose(provider))}/></div>
          <label>主模型<input data-testid="roles.model" value={row.model} maxLength={128} disabled={disabled||row.provider==='dsh'}
            placeholder="沿用 CLI 默认模型" autoComplete="off" spellCheck={false} onChange={e=>edit({model:e.target.value})}/></label>
          <div>推理强度<StudioSelect label="推理强度" testId="roles.effort" value={row.effort}
            items={efforts.map(value=>({value,label:levels[value]||value}))} disabled={disabled||efforts.length<2}
            onChange={effort=>edit({effort})}/></div>
        </div>:<div className="sr-fixed">
          <strong>{row.provider==='rule'?'规则执行':[title(row.provider),row.model].filter(Boolean).join(' · ')||'未配置模型'}</strong>
          <p>{row.reason}</p>
        </div>}
        {row.editable&&<ModelMenu key={selected+row.provider} projectId={projectId} engine={row.provider} model={row.model}
          disabled={disabled} select={model=>edit({model})}/>}
      </section>
      {row.editable&&<section className="ss-divider">
        <div className="ss-line">
          <div><strong>{heading}</strong> <small>{members.length?members.length+' 人':''}</small>
            <p>{!collaboration?'备选成员不自动运行，使用时请切换为主模型。':selected==='planner'?
              '每位成员只收到本轮文字的前 6000 字，不发送附件或历史消息。':
              '每位成员只读核对需求、改动、项目规则、测试证据和争议，须全部通过。'}</p>
            {collaboration&&<p>{unavailable?(selected==='planner'?'顾问需明确的 Codex 或 Claude 型号。AGY 无法限制读取文件，可作主会话。':'请指定模型，DSH 仅可备选。'):
              !members.length?'添加成员后可开启，默认关闭。':'开启后将额外调用所选模型，可能产生费用。'}</p>}
          </div>
          {collaboration&&<StudioSwitch label={heading} testId="roles.enabled" checked={!!row.enabled}
            disabled={!editable||(!row.enabled&&(unavailable||!members.length))} onChange={enabled=>edit({enabled})}/>}
          <button type="button" className="sr-add" data-testid="roles.add" disabled={!editable||members.length>=6} onClick={add}>＋ 成员</button>
        </div>
        {collaboration&&row.enabled&&<div className="ss-line sr-budget">
          <small>{selected==='review'?'全部成员须通过，预算需覆盖名单。':'每轮按成员顺序调用，达到上限即停止。'}</small>
          <StudioSelect label="每轮附加调用上限" value={String(row.budget??6)}
            items={Array.from({length:6},(_,i)=>({value:String(i+1),label:'最多 '+(i+1)+' 次',disabled:selected==='review'&&i+1<members.length}))}
            disabled={disabled} onChange={value=>edit({budget:Number(value)})}/>
        </div>}
        {members.map((m,i)=><div className="sr-member" key={i} data-member-open={expanded===i}>
          <button type="button" className="sr-summary" aria-expanded={expanded===i} onClick={()=>expand(expanded===i?-1:i)}>
            <strong>{m.name||'未命名'}</strong><span>{title(m.provider)} · {m.model||'待填写模型'}</span>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5"/></svg>
          </button>
          {expanded===i&&<div className="sr-detail">
            <div className="sr-grid">
              <label>成员名称<input value={m.name} maxLength={20} disabled={!editable} onChange={e=>member(i,{name:e.target.value})}/></label>
              <label>职责说明<input value={m.description} maxLength={120} disabled={!editable} onChange={e=>member(i,{description:e.target.value})}/></label>
            </div>
            <div className="sr-grid">
              <div>执行器<StudioSelect label="成员执行器" value={m.provider} items={options} disabled={!editable}
                onChange={provider=>member(i,{provider,model:choose(provider).model})}/></div>
              <label>模型标识<input data-testid={'roles.member.model.'+i} value={m.model} placeholder="填写具体模型" spellCheck={false}
                maxLength={128} disabled={!editable||m.provider==='dsh'} onChange={e=>member(i,{model:e.target.value})}/></label>
            </div>
            <div className="ss-line">
              <ModelMenu key={m.provider} projectId={projectId} engine={m.provider} model={m.model}
                disabled={!editable} select={model=>member(i,{model})}/>
              <button type="button" data-testid={'roles.remove.'+i} disabled={!editable} onClick={()=>remove(i)}>移除成员</button>
              <button type="button" disabled={!editable||!m.model.trim()} onClick={()=>{
                const next=members.filter((_,index)=>i!==index);
                edit({...choose(m.provider),model:m.model,members:next,...(!next.length&&{enabled:false})});
                expand(-1);
              }}>设为主模型</button>
            </div>
          </div>}
        </div>)}
      </section>}
      <p className="sr-note">主角色名称与职责用于展示。运行中的任务沿用开工时的模型设置。</p>
    </div>
    <footer className="sr-footer">
      <span role={error?'alert':'status'}>{error||notice}</span>
      {error&&<button type="button" disabled={busy} onClick={()=>refresh(n=>n+1)}>重新加载</button>}
      <button type="button" data-testid="roles.reset" disabled={disabled} onClick={()=>{
        update(data.defaults);expand(-1);fail('');show('全部角色已恢复默认，保存后生效');
      }}>恢复默认</button>
      <button type="button" className="ss-primary" data-testid="roles.save" disabled={disabled||!Object.keys(patch).length}
        onClick={save}>{busy?'保存中…':'保存角色'}</button>
    </footer>
  </>;
}
