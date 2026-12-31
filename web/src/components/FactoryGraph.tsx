import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {bi} from '../lib/i18n';
import type {DraftTask,RunDetail} from '../types';
import {FactoryPanel,type PanelProps,type Source} from './FactoryPanel';
import {StudioTask} from './StudioTask';
import {studioCall,ModelMenu} from './QuickDiscussion';
import {stages,shelved as idlePlanChange,waitingForMerge,buildLabel,stageOf,activeWork,holdText,factoryItems,factoryPreferences,identityOf,laneWindow,unitCards,type FactoryItem,type UnitCard} from '../lib/factory';
import {StudioSelect} from './StudioControls';
import '../styles/flow-picker.css';
import '../styles/acceptance.css';
import {useFactoryMotion} from './useFactoryMotion';
import {useStudioRoles,modelSummary,type Invocation} from '../lib/studioRoles';
import {DeliveryResume} from './DeliveryResume';
import {FactoryMonitors} from './FactoryMonitors';

const icons={
  down:'m6 9 6 6 6-6',talk:'M4 4h16v12H9l-5 4V4zm4 5h8m-8 3h5',
  gear:'M10 2h4l.5 2.3 2.1 1.2 2.2-.7 2 3.4-1.7 1.7v4.2l1.7 1.7-2 3.4-2.2-.7-2.1 1.2L14 22h-4l-.5-2.3-2.1-1.2-2.2.7-2-3.4 1.7-1.7V9.9L3.2 8.2l2-3.4 2.2.7 2.1-1.2ZM15.5 12a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0',
  columns:'M3 4h18v16H3ZM9 4v16m6-16v16M5 7h2m4 0h2m4 0h2',
  overview:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  play:'M6 4v16l13-8Z',
  refresh:'M20 10a8 8 0 1 0-1 7M20 4v6h-6',arrow:'M5 12h14m-6-6 6 6-6 6',
  plus:'M4 12h16M12 4v16',close:'M6 6l12 12M6 18 18 6',back:'m15 6-6 6 6 6',next:'m9 6 6 6-6 6',
  wait:'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0m8-4v4l3 2',code:'m7 7-5 5 5 5M17 7l5 5-5 5m-4-13-2 16',
  test:'M9 3h6M10 3v7l-6 10h16l-6-10V3M8 15h8',warn:'M5 5a10 10 0 1 1-.1.1M12 7v6m0 3v.25',
  done:'m5 12 4 4L19 6',screen:'M3 4h18v13H3z M12 17v3m-4 0h8',expand:'M3 9V3h6M15 3h6v6M3 15v6h6M15 21h6v-6',
  box:'M3 4h18v4H3zm2 4v12h14V8m-9 4h4',paper:'M13 7l-6 6a3 3 0 1 0 4 4l8-8a5 5 0 0 0-7-7l-9 9a7 7 0 0 0 10 10l7-7',
  branch:'M5 4v16m0-8q0-4 5-4h8m-3-3 3 3-3 3M5 12q0 5 5 5h8m-3-3 3 3-3 3',
  folder:'M3 6h6l3 3h9v11H3z',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6'
};
type Glyph=keyof typeof icons;
function Mark({k}:{k:Glyph}){return <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden="true"><path d={icons[k]}/></svg>}
const workTitle=(s:string)=>s.replace(/^DevBaton 桌面软件工厂 · /,'');
const compactId=(id:string)=>/^run-[a-f0-9]{16,}$/i.test(id)?'#'+id.slice(4,10):/^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(id)?id.slice(0,8):id;
const symbols:Record<typeof stages[number]|FactoryItem['lane'],Glyph>={attention:'warn',verify:'test',end:'done',plan:'wait',build:'code',test:'test',review:'search',delivery:'box'};
const labelOf=(item:UnitCard)=>item.unitId||item.id;
const show=(key:string,detail:object)=>window.dispatchEvent(new CustomEvent('devbaton:'+key,{detail}));
const lanes=()=>[bi('待开始','Planned'),bi('开发中','Building'),bi('测试中','Testing'),bi('评审中','Review'),bi('交付','Delivery')];
const asCard=(parent:FactoryItem):UnitCard=>({...parent,before:[],after:[],unmet:[]});
interface Depth {id:string;column:number}
function levels(cards:UnitCard[]){
  const positions=new Map<string,number>();
  const queue:Depth[]=cards.filter(c=>!c.before.length).map(c=>({id:identityOf(c),column:0}));
  const byId=new Map(cards.map(c=>[identityOf(c),c]));
  const deps=new Map(cards.map(c=>[identityOf(c),c.before.length]));
  for(const {id,column} of queue){
    positions.set(id,column);
    for(const next of byId.get(id)?.after||[]){
      deps.set(next,deps.get(next)!-1);
      if(!deps.get(next))queue.push({id:next,column:column+1});
    }
  }
  const tail=queue.reduce((m,p)=>Math.max(m,p.column),0);
  return cards.map(c=>({c,column:!c.before.length&&!c.after.length?tail:positions.get(identityOf(c))||0}));
}

// Only draw a bounded dependency neighbourhood. All hidden siblings remain selectable
// through the lane pages and the searchable task list.
function Neighbourhood({cards,active,pick}:{cards:UnitCard[];active:UnitCard;pick:(c:UnitCard)=>void}){
  const points=levels(cards);
  const center=points.find(p=>p.c.key===active.key)||points[0];
  if(!center)return null;
  const span=Math.min(4,1+points.reduce((m,t)=>Math.max(m,t.column),0));
  const max=points.reduce((m,t)=>Math.max(m,t.column),0);
  const from=Math.max(0,Math.min(center.column-1,max+1-span));
  const close=new Set([...active.before,...active.after]);
  const list=Array.from({length:span},(_,i)=>{
    const group=points.filter(p=>p.column===i+from).map(p=>p.c);
    const priority=(c:UnitCard)=>c.key===active.key?0:close.has(identityOf(c))?1:c.lane==='attention'?2:c.lane==='build'?3:4;
    const limit=span===1?4:2;
    const picked=[...group].sort((a,b)=>priority(a)-priority(b)).slice(0,limit);
    return group.filter(n=>picked.includes(n));
  });
  const drawn=list.flatMap((group,i)=>group.map((item,j)=>({item,
    x:span===1?(j+.5)*100/group.length:(i+.5)*100/span,y:group.length===1||span===1?50:26+48*j})));
  const byId=new Map(drawn.map(p=>[identityOf(p.item),p]));
  const width=span===1?Math.min(31,82/drawn.length):Math.min(26,76/span);
  return <div className="fb-net">
    <svg className="fb-edges" viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
      {drawn.flatMap(to=>to.item.before.map(k=>{
        const a=byId.get(k);
        if(!a||a.x>=to.x)return null;
        const x=10*a.x+width*5,y=2*a.y,u=10*to.x-width*5-5,v=2*to.y,mid=(x+u)/2;
        const d=`M${x} ${y} C${mid} ${y} ${mid} ${v} ${u} ${v}`;
        const moving=a.item.lane==='end'&&to.item.lane==='build';
        return <g key={to.item.key+k} fill="none" stroke={moving?'var(--accent)':a.item.lane==='end'?'var(--good)':'var(--edge)'}>
          <path d={d} strokeDasharray={a.item.lane==='end'?undefined:'4 4'} vectorEffect="non-scaling-stroke"/>
          {moving&&<path className="fb-travel" d={d} strokeWidth="3" strokeDasharray="3 160" vectorEffect="non-scaling-stroke"/>}
          <path d={`M${u-4} ${v-4}l4 4-4 4`} vectorEffect="non-scaling-stroke"/>
        </g>;
      }))}
    </svg>
    {drawn.map(({item,x,y})=><button key={item.key} type="button" className="fb-node" data-state={item.lane}
      data-testid={'node.'+identityOf(item)} aria-pressed={item.key===active.key}
      style={{top:y+'%',left:x+'%',width:width+'%'}} onClick={()=>pick(item)}>
      <i><Mark k={symbols[item.lane]}/></i>
      <span data-testid={item.lane==='end'?'task.'+identityOf(item):undefined}><strong>{item.title}</strong><small title={identityOf(item)}>{compactId(identityOf(item))} · <span data-testid={'node.'+identityOf(item)+'.state'}>{item.label}</span></small></span>
    </button>)}
  </div>;
}

const teamKeys=['planner','developer','qa','review','delivery'] as const;
const teamIcons:Glyph[]=['branch','code','test','search','box'];
const ownerOf=(card:UnitCard)=>card.unitId?(card.kind==='draft'?0:1):stageOf(card)==='delivery'?4:card.role;
function Team({projectId,cards,open,configure}:{projectId:string;cards:UnitCard[];open:(i:number)=>void;configure:()=>void}){
  const roles=useStudioRoles(projectId);
  const titles=[bi('规划','Planning'),bi('开发','Development'),bi('测试','Testing'),bi('评审','Review'),bi('交付','Delivery')];
  const busy=activeWork;
  return <div className="fb-team" data-testid="roles.overview">
    <div className="fb-team-totals">
      <span><b>{cards.filter(busy).length}</b> {bi('执行中','Active')}</span>
      <span><b>{cards.filter(c=>c.lane==='attention'&&!waitingForMerge(c.run)).length}</b> {bi('待处理','Attention')}</span>
      <span><b>{cards.filter(c=>stageOf(c)==='history').length}</b> {bi('已完成','Finished')}</span>
      <button type="button" data-testid="roles.configure" onClick={configure}><Mark k="gear"/>{bi('配置成员','Team settings')}</button>
    </div>
    {teamKeys.map((key,i)=>{
      const role=roles[key],pool=cards.filter(c=>stageOf(c)!=='history'&&ownerOf(c)===i);
      const live=pool.filter(busy),first=live[0]||pool[0];
      const members=role.enabled?role.members?.length:0;
      return <button type="button" data-testid={'role.'+key} key={key} data-live={!!live.length}
        onClick={()=>first?open(i):configure()} title={[role.description,role.model||role.provider,...live.map(c=>c.title)].filter(Boolean).join('\n')}>
        <span className="fb-member"><Mark k={teamIcons[i]}/><strong>{role.name}</strong>{!!members&&<small>+{members}</small>}
          {role.name!==titles[i]&&<small>{titles[i]}</small>}<b>{live.length?bi('执行 ','Active ')+live.length:pool.length?bi('待办 ','Open ')+pool.length:'–'}</b></span>
        <small className="fb-job">{role.description}</small>
        <small className="fb-ticker" key={first?.key}><i/><span>{first?first.title:bi('空闲','Idle')}</span></small>
      </button>
    })}
  </div>;
}
type Theme='auto'|'light'|'dark';
type FlowData={key:string;tasks:DraftTask[];units?:RunDetail['units'];loading?:boolean;error?:boolean};
function useFlow(source:Source,flow:FactoryItem|undefined,key:string){
  const [data,setData]=useState<FlowData>();
  useEffect(()=>{
    if(!flow)return;
    let cancelled=false;
    const run=flow.kind==='run',project=source.project.id;
    const read=async()=>{
      try{
        const result=await source.wf.invoke(project,run?'run_status':'get_draft',run?{runId:flow.id}:{draftId:flow.id});
        if(cancelled)return;
        if(run?result?.id!==flow.id:result?.draftId!==flow.id||result?.draftVersion!==flow.version)throw Error('stale');
        const tasks=(run?result.tasks:result.draft?.tasks)??[];
        if(!Array.isArray(tasks))throw Error('tasks');
        setData({key,tasks,units:run?result.units:undefined});
      }catch{if(!cancelled)setData(prev=>({key,tasks:prev?.key===key?prev.tasks:[],units:prev?.key===key?prev.units:undefined,error:true}))}
    };
    void read();
    return ()=>{cancelled=true};
  },[key,flow]);
  return data?.key===key?data:undefined;
}


type Receipt={runId:string;round:number;build?:string;verifiedSource:boolean;draftVersion?:number;
  commit?:string;candidate?:string;pr?:number;checks?:{check:string;status:string}[]};
type Chain={project:string;taskId:string;draftId:string;briefId?:string;sessionId?:string;current:number|null;rounds:Receipt[]};
function useReceipts(projectId:string,card:UnitCard|undefined,refresh:number){
  const [record,set]=useState<{key:string;data?:Chain}>();
  const taskId=card?.unitId,runId=card?.run?.id,draftId=card?.run?.draftId;
  const key=JSON.stringify([projectId,draftId,runId,taskId,card?.run?.round,card?.run?.phase,refresh]);
  useEffect(()=>{
    if(!taskId||!runId)return;
    let valid=true;
    studioCall<Chain>(projectId,'task.history',{runId,taskId}).then(data=>{
      if(!valid)return;
      if(data.project!==projectId||data.taskId!==taskId||(draftId&&draftId!==data.draftId)||
        !Array.isArray(data.rounds)||!data.rounds.some(r=>r.runId===runId))throw Error('Unrelated task');
      set({key,data});
    }).catch(()=>{if(valid)set({key})});
    return ()=>{valid=false};
  },[key]);
  return record?.key===key?record:undefined;
}
function Receipts({data,open}:{data:Chain;open:(id:string)=>void}){
  const [selection,select]=useState<Receipt>();
  const current=data.rounds.findLast(r=>r.round===data.current);
  const round=data.rounds.find(r=>selection&&r.runId===selection.runId&&r.round===selection.round)||current;
  const source=round?.verifiedSource&&round.build;
  return <section className="fb-history" aria-label={bi('交付轨迹','Delivery history')}>
    <div>
      <strong>{bi('交付轨迹','Delivery history')} · {data.taskId}</strong>
      {data.briefId&&<span>{bi('需求','Brief')} <b data-testid="task.brief">{data.briefId}</b></span>}
      <span>{bi('当前轮次','Current round')} <b data-testid="round.current">{data.current??'—'}</b></span>
      <span>{bi('累计记录','Records')} <b data-testid="task.rounds">{data.rounds.length}</b></span>
      {data.sessionId&&<button className="fb-line" type="button" data-testid="task.origin" onClick={()=>open(data.sessionId!)}>
        {bi('回到原讨论','Resume discussion')}<Mark k="arrow"/></button>}
    </div>
    <div className="fb-rounds">{data.rounds.map(item=>
      <button type="button" key={item.runId+':'+item.round} data-testid={'round.'+item.round}
        aria-pressed={item===round} onClick={()=>select(item)}>
        {bi('第 ','Round ')}{item.round}{bi(' 轮','')} · {compactId(item.runId)}
      </button>)}</div>
    {round&&<div aria-live="polite">
      <strong>{bi('构建','Build')} <span data-testid="task.build"><b data-testid="build.id">{round.build||'—'}</b></span></strong>
      <span>{source?bi('来源已验证','Source verified'):bi('来源未验证','Source not verified')}</span>
      {round.draftVersion&&<span>{bi('方案','Draft')} v{round.draftVersion}</span>}
      {round.pr&&<span>PR #{round.pr}</span>}
      {round.commit&&<code title={round.commit}>{round.commit.slice(0,8)}</code>}
      {round.checks?.map((c,i)=><small key={i}>{c.check} · {c.status}</small>)}
    </div>}
  </section>;
}

type Assignment={engine:string;resolved:string;model:string;revision:string;state:string;round:number;
  folder?:string;paths:string[];reason?:string;receipt?:Invocation;message?:string};
const methods=[{label:'跟随项目',value:'project'},{label:'当前会话',value:'session'},
  {label:'Codex',value:'codex'},{label:'AGY',value:'agy'}];
function TaskAssignment({projectId,card}:{projectId:string;card:UnitCard}){
  const [record,set]=useState<Assignment>(),[engine,pick]=useState('project'),[model,select]=useState('');
  const [busy,lock]=useState(false),[issue,fail]=useState('');
  const mounted=useRef(false);
  async function request(action:string){
    if(busy)return;
    lock(true);fail('');
    try{
      const next=await studioCall<Assignment>(projectId,'assignment.'+action,{draftId:card.id,
        version:card.version,taskId:card.unitId,revision:record?.revision,
        ...(action==='save'&&{engine,model}),...(action==='start'&&{confirmed:true})});
      if(!mounted.current)return;
      set(next);pick(next.engine);select(next.model);
    }catch(e){if(mounted.current)fail(e instanceof Error?e.message:'无法读取分工')}
    finally{if(mounted.current)lock(false)}
  }
  useEffect(()=>{mounted.current=true;void request('get');return ()=>{mounted.current=false}},[]);
  useEffect(()=>{
    if(!busy&&record?.state==='running'&&record.resolved!=='session'&&!issue){
      const id=setTimeout(()=>void request('get'),1800);return ()=>clearTimeout(id);
    }
  },[record,busy,issue]);
  if(!record)return <p role="status">{issue||'正在读取任务分工…'}</p>;
  const editable=['draft','queued'].includes(record.state);
  const modified=record.state==='draft'||engine!==record.engine||model!==record.model;
  const display=methods.find(m=>m.value===record.resolved)?.label;
  return <section className="fb-assignment" data-testid="task.assignment">
    <strong>副本分工 · {card.unitId}</strong>
    <small>只在本地副本运行。正式计划、项目文件和发布权限保持不变。</small>
    {editable?<div className="fb-routing">
      <StudioSelect testId="assignment.engine" label="此任务的执行方式" value={engine} items={methods}
        disabled={busy} onChange={e=>{pick(e);select('')}}/>
      {['agy','codex'].includes(engine)&&<ModelMenu key={engine} projectId={projectId} engine={engine} model={model}
        select={select} disabled={busy} compact/>}
      {!modified&&<small>{display} · {record.model||'沿用默认'}</small>}
      {(modified||!card.unmet.length)&&<button type="button" disabled={busy} data-testid="assignment.confirm"
        onClick={()=>void request(modified?'save':'start')}>{modified?'保存分工':record.resolved==='session'?'领取副本':'确认调用模型'}</button>}
    </div>:<div className="fb-routing">
      <span>{display} · 第 {record.round} 轮 · {record.state==='running'?'进行中':record.state==='returned'?'已交回':record.state==='done'?'已收起':'已暂停'}</span>
      {record.state==='running'&&<button disabled={busy} onClick={()=>void request('stop')}>停止</button>}
      {(record.state==='returned'||record.state==='running'&&record.resolved==='session')&&
        <button disabled={busy} onClick={()=>void request('collect')}>收回副本</button>}
    </div>}
    {editable&&<small>{card.unmet.length?'存在前序依赖，请按正式计划运行。':'范围 · '+(record.paths?.join('、')||'仅分析')}</small>}
    {record.folder&&<code>{record.folder}</code>}
    {record.receipt&&<small>{modelSummary(record.receipt)}</small>}
    {record.message&&<p>{record.message}</p>}
    {(issue||record.reason)&&<small role="alert">{issue||record.reason}</small>}
  </section>;
}

function flowVersion(flow:FactoryItem){
  const version=flow.run?.draftVersion??flow.version,round=flow.run?.round;
  return [version!=null&&'v'+version,round!=null&&bi('第 '+round+' 轮','Round '+round),compactId(flow.id)].filter(Boolean).join(' · ');
}

// A PR and its checks stay visible, even if there are no active worker jobs.
function shelved(c:FactoryItem){
  const r=c.run;
  return !!r&&idlePlanChange(c)&&!r.pr&&!r.mergePending&&!r.mergeResult&&
    !r.testingBase&&!['complete','manual','awaiting_acceptance'].includes(r.phase);
}
function pauseKey(c:FactoryItem){
  const r=c.run!;
  return JSON.stringify([r.id,r.draftVersion,r.round,r.phase,r.updatedAt]);
}
function pauseHelp(c:FactoryItem){
  const r=c.run!;
  const reason=r.hold?.code||r.reason;
  if(r.active?.length)return bi('仍有任务在执行。先查看轨迹，等待执行结束后再处理，避免重复开工。','Work is still running. Check the trace and wait before restarting.');
  if(reason==='PLAN_CHANGED')return bi('项目配置或审批已变化。若要继续本轮，先恢复原配置并核对审批。若要按新计划开工，先重新校验计划。','Project settings or approvals changed. Restore the original settings and verify approvals to resume, or revalidate the new plan before starting.');
  if(reason==='QUOTA'||reason==='UNAVAILABLE')return bi('在设置中检查执行器的连接和额度，恢复可用后再继续本轮。','Check the agent connection and quota in Settings before resuming.');
  if(reason==='BUDGET'||reason==='REPAIR_BUDGET')return bi('预算已用完。先核对消耗并补充预算，再继续本轮。','Review usage and add budget before resuming.');
  if(reason==='REVIEW')return bi('查看评审意见，修复后提交新候选并重新验证。','Check the review feedback, fix issues and verify the new candidate.');
  return bi('先在轨迹中核对最后一步，解除阻塞后再继续本轮。','Check the last step in the trace and resolve the blocker before resuming.');
}

function FlowPicker({flows,current,choose}:{flows:FactoryItem[];current:FactoryItem;choose:(key:string)=>void}){
  const [history,setHistory]=useState<boolean|null>(null);
  const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const list=useRef<HTMLDivElement>(null),id=React.useId();
  const changed=(f:FactoryItem)=>(f.run?.hold?.code||f.run?.reason)==='PLAN_CHANGED';
  const past=(f:FactoryItem)=>shelved(f)||stageOf(asCard(f))==='history';
  const open=history!==null;
  const rows=open?flows.filter(f=>past(f)===history):[];
  const tabStop=rows.find(f=>f.key===current.key)||rows[0];
  const name=bi('查看流程','View workflow');
  const hint=bi('仅查看该流程的进度和依赖，项目保持不变','View progress and dependencies within this project');
  const close=()=>{setHistory(null);trigger.current?.focus({preventScroll:true})};
  useEffect(()=>{
    if(!open)return;
    const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setHistory(null)};
    document.addEventListener('pointerdown',outside,true);
    return ()=>document.removeEventListener('pointerdown',outside,true);
  },[open]);
  useLayoutEffect(()=>{
    if(!list.current)return;
    const chosen=list.current.querySelector<HTMLElement>('[aria-selected=true]');
    list.current.scrollTop=chosen?chosen.offsetTop:0;
  },[history]);
  function navigate(e:React.KeyboardEvent){
    if(e.nativeEvent.isComposing)return;
    if(open&&e.key==='Escape'){e.preventDefault();e.stopPropagation();close();return}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    if(!open)setHistory(past(current));
    const target=e.target;
    const focusRow=()=>{
      const items=Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role=option]')||[]);
      const index=items.indexOf(target as HTMLButtonElement);
      const next=e.key==='End'?items.at(-1):e.key==='Home'?items[0]:index<0?
        items.find(row=>row.ariaSelected==='true')||items[0]:
        items[(index+(e.key==='ArrowUp'?-1:1)+items.length)%items.length];
      next?.focus({preventScroll:true});
      next?.scrollIntoView({block:'nearest'});
    };
    if(open)focusRow();else requestAnimationFrame(focusRow);
  }
  return <div ref={root} className="fb-pick" onKeyDown={navigate}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setHistory(null)}}>
    <button type="button" ref={trigger} className="fb-pick-trigger" data-testid="flow.select"
      aria-expanded={open} aria-controls={open?id:undefined} title={hint+' · '+current.title+' · '+flowVersion(current)}
      onClick={()=>setHistory(open?null:past(current))}>
      <span>{name}</span><strong>{current.title}</strong><small>{flowVersion(current)}</small><Mark k="down"/>
    </button>
    {open&&<div id={id} data-testid="flow.menu" className="fb-pick-menu">
      <div className="fb-pick-groups">{[false,true].map(group=>
        <button type="button" key={String(group)} aria-pressed={group===history}
          onClick={()=>setHistory(group)}>{group?bi('历史','History'):bi('在办','Current')} {flows.filter(f=>past(f)===group).length}</button>
      )}</div>
      <small>{hint}</small>
      <div role="listbox" aria-label={name} ref={list}>
        {rows.map(f=><button type="button" key={f.key} role="option" aria-selected={current.key===f.key}
          tabIndex={f.key===tabStop.key?0:-1}
          data-value={f.key} title={f.title+' · '+f.id} onClick={()=>{close();if(current.key!==f.key)choose(f.key)}}>
          <strong>{f.title}</strong><small>{flowVersion(f)}</small>
          <span>{changed(f)?bi('计划已更新','Plan changed'):f.label}</span>
          {f.key===current.key&&<Mark k="done"/>}
        </button>)}
      </div>
      {!rows.length&&<small>{history?bi('暂无历史流程','No past workflows'):bi('暂无在办流程','No current workflows')}</small>}
    </div>}
  </div>;
}

function SettingsMenu({projectId,theme,runId}:{projectId:string;theme:Theme;runId?:string}){
  const [open,expand]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!open)return;
    const close=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))expand(false)};
    document.addEventListener('pointerdown',close,true);
    return ()=>document.removeEventListener('pointerdown',close,true);
  },[open]);
  const launch=(tab?:string)=>{expand(false);show('settings',{projectId,theme,runId,tab})};
  const links=[
    {label:bi('模型与执行器','Models and agents'),icon:'code',tab:'models',id:document.getElementById('modelsOpen')?'factory.models.open':'models.open'},
    {label:bi('交叉评审','Cross review'),icon:'test',tab:'review',id:'settings.review'},
    {label:bi('MCP 工具','MCP tools'),icon:'branch',tab:'mcp',id:'settings.mcp'}
  ] as const;
  return <div className="fb-settings" ref={root}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))expand(false)}}
    onKeyDown={e=>{
      if(e.key==='Escape'&&open){expand(false);trigger.current?.focus();e.preventDefault();e.stopPropagation()}
      if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return;
      e.preventDefault();
      expand(true);
      const active=document.activeElement;
      requestAnimationFrame(()=>{
        const items=Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]')||[]);
        const next=active===trigger.current?(e.key==='ArrowUp'?items.length-1:0):
          (items.indexOf(active as HTMLButtonElement)+(e.key==='ArrowUp'?-1:1)+items.length)%items.length;
        items[next]?.focus();
      });
    }}>
    <button type="button" data-testid="settings.open" aria-label={bi('设置','Settings')} title={bi('打开设置 · ⌘ / Ctrl + ,','Settings · ⌘ / Ctrl + ,')} onClick={()=>launch()}><Mark k="gear"/>{bi('设置','Settings')}</button>
    <button type="button" ref={trigger} data-testid="settings.shortcuts" aria-label={bi('快捷设置','Quick settings')}
      aria-expanded={open} aria-haspopup="menu" onClick={()=>expand(!open)}><Mark k="down"/></button>
    {open&&<div role="menu" aria-label={bi('快捷设置','Quick settings')}>{links.map(({label,icon,id,tab})=>
      <button type="button" role="menuitem" key={tab} data-testid={id} onClick={()=>launch(tab)}><Mark k={icon}/>{label}</button>
    )}</div>}
  </div>;
}

export function FactoryStudio({source,projects,choose,close,startRunId}:PanelProps&{source:Source}){
  const projectId=source.project.id;
  const prefKey='devbaton.factory.v2.'+encodeURIComponent(projectId);
  const [prefs,save]=useState(()=>{
    const initial=factoryPreferences(prefKey);
    if(startRunId){initial.flow='run-'+startRunId;initial.focus=initial.flow;initial.running=false}
    return initial;
  });
  const [theme,setTheme]=useState<Theme>(()=>{
    try{const val=localStorage.getItem('devbaton.factory.theme')||localStorage.getItem('devbaton.theme');
      if(val==='light'||val==='dark'||val==='auto')return val;}catch{}
    return 'dark';
  });
  const [newTask,creating]=useState(false);
  const [createdId,locate]=useState('');
  const [roleFilter,filterRole]=useState<number>();
  const [demo,preview]=useState(false);
  const [snapshot,setSnapshot]=useState(source.initial);
  const [refresh,bump]=useState(0), [offline,setOffline]=useState(false);
  const [details,showDetails]=useState(false),[archive,setArchive]=useState<boolean|'paused'>(()=>{
    const q=new URLSearchParams(location.search);
    return q.get('projectId')===projectId&&q.get('history')==='1'&&!q.has('accept');
  });
  function showArchive(value:boolean|'paused'){
    setArchive(value);
    const url=new URL(location.href);
    if(!value&&url.searchParams.has('history')){
      url.searchParams.delete('history');
      history.replaceState(history.state,'',url);
    }
  }
  const [query,search]=useState(''),[discussion,compose]=useState('');
  const [capacity,resize]=useState(3);

  const shell=useRef<HTMLDivElement>(null);
  const parents=useMemo(()=>factoryItems(snapshot).map(c=>({...c,title:workTitle(c.title)})),[snapshot]);
  const flows=useMemo(()=>parents.filter(c=>c.kind==='draft'||c.kind==='run'),[parents]);
  const currentFlows=flows.filter(c=>!shelved(c)&&stageOf(asCard(c))!=='history');
  const parent=flows.find(c=>c.key===prefs.flow||c.follows?.includes(prefs.flow))||
    currentFlows.find(c=>c.lane==='build')||currentFlows.find(c=>c.lane==='verify')||
    currentFlows.find(c=>stageOf(asCard(c))==='delivery')||currentFlows[0]||flows.find(c=>!shelved(c))||flows[0];
  const key=JSON.stringify([projectId,parent?.key,parent?.version,parent?.run?.round]);
  const data=useFlow(source,parent,key);
  const graph=useMemo(()=>parent&&data?unitCards(parent,data.tasks,data.units):[],[parent,data]);
  // Replace a running job with its individual units. Keep the run itself while
  // integration or QA is active, so active work never vanishes after the last unit.
  const cards=useMemo(()=>{
    const expands=!!parent&&!parent.run?.paused&&graph.some(c=>c.lane!=='end')&&(!parent?.run||parent.run.phase==='develop');
    const rest:UnitCard[]=[];
    for(const flow of parents){
      if(flow===parent&&expands)continue;
      const d=flow.run?.buildDecisions;
      if(d?.returned.length){
        // Never move other tasks out of delivery because one task was sent back.
        for(const taskId of d.returned){
          if(flow===parent&&graph.some(c=>c.unitId===taskId))continue;
          rest.push({...asCard(flow),unitId:taskId,key:flow.key+'#'+encodeURIComponent(taskId),
            lane:'attention',label:bi('待返修 ','Rework ')+taskId});
        }
        if(d.archived+d.replaced+d.returned.length===d.total)continue;
      }
      rest.push(asCard(flow));
    }
    return parent&&shelved(parent)?rest:[...graph,...rest];
  },[parents,parent,graph]);
  const selected=cards.find(c=>c.key===prefs.focus||c.follows?.includes(prefs.focus))||graph.find(c=>c.key===prefs.focus);
  const deliveryRun=parent?.run||selected?.run;
  const chain=useReceipts(projectId,selected,refresh);
  const latest=chain?.data?.rounds.findLast(r=>r.runId===selected?.run?.id);
  const active=graph.find(c=>c.key===selected?.key)||graph.find(c=>c.lane==='attention')||
    graph.find(c=>c.lane==='build')||graph.find(c=>c.lane!=='end')||graph.at(-1);
  const running=cards.filter(activeWork);
  const hiddenKey=prefKey+'.hiddenPauses';
  const [hiddenPauses,setHidden]=useState<Set<string>>(()=>{
    try{
      const saved=JSON.parse(localStorage.getItem(hiddenKey)||'[]');
      return new Set(Array.isArray(saved)?saved.filter(x=>typeof x==='string'):[]);
    }catch{return new Set()}
  });
  const [storageError,reportError]=useState(false);
  const pauses=flows.filter(c=>c.run?.paused&&c.run.phase!=='complete'&&!c.run.mergePending);
  const tucked=pauses.filter(c=>shelved(c)&&hiddenPauses.has(pauseKey(c)));
  const pausedRuns=pauses.filter(c=>!tucked.includes(c));
  const actionable=pausedRuns.filter(c=>!shelved(c)&&!c.run?.active?.length);
  const pauseOrder=[...actionable,...pausedRuns.filter(c=>!actionable.includes(c))];
  function tuck(c:FactoryItem,hide:boolean){
    if(!shelved(c))return;
    const next=new Set(hiddenPauses);
    if(hide)next.add(pauseKey(c));else next.delete(pauseKey(c));
    try{
      localStorage.setItem(hiddenKey,JSON.stringify([...next]));
      setHidden(next);reportError(false);
    }catch{reportError(true)}
  }
  const archiveTitle=archive==='paused'?bi('已暂停','Paused'):tucked.length?bi('历史记录','History'):bi('已结束的记录','History');
  const completed=cards.filter(c=>stageOf(c)==='history');
  // Delivery also includes pending CI, manual checks and tickets. Only a merged
  // run can enter the build verifier. Never inherit a task from the graph here.
  const pendingBuilds=cards.filter(c=>c.run&&!c.unitId&&c.lane==='end'&&stageOf(c)==='delivery'&&
    !c.checkOnly&&!c.run.simulation&&!c.run.paused&&!c.run.hold&&!source.project.preview);
  // list_runs is newest first. Browsing an older graph must not redirect the
  // global action to an earlier build. Its own card remains accessible.
  const pending=pendingBuilds[0];
  const [buildMenu,menu]=useState(false);
  const buildList=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!buildMenu)return;
    const outside=(event:PointerEvent)=>{if(!buildList.current?.contains(event.target as Node))menu(false)};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();menu(false);buildList.current?.querySelector('button')?.focus()}};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)};
  },[buildMenu]);
  useEffect(()=>menu(false),[projectId,offline]);
  const openBuild=(card:UnitCard)=>{menu(false);show('acceptance',{projectId,runId:card.id})};
  const acceptHint=offline?bi('请先刷新看板，重新连接项目','Refresh the board to reconnect'):
    pending?bi('验收已合入的变更 · ','Try merged changes · ')+pending.title:
    bi('暂无待验收的交付，合入后可在这里体验','No deliveries to accept. Merged builds will appear here.');
  const shown=useMemo(()=>cards.filter(c=>!shelved(c)&&(roleFilter===undefined||ownerOf(c)===roleFilter)&&stageOf(c)!=='history'&&(!prefs.running||activeWork(c))&&
    (!query||(identityOf(c)+' '+c.title+' '+c.label).toLowerCase().includes(query.toLowerCase().trim()))),[cards,prefs.lanes,prefs.running,query,roleFilter]);
  const board=useFactoryMotion(cards,selected,false);
  useLayoutEffect(()=>{
    const host=shell.current!;
    const under=Array.from(document.body.children).filter((n):n is HTMLElement=>n instanceof HTMLElement&&n!==host&&n.contains(document.querySelector('#planPage')));
    const old=under.map(n=>n.inert);
    under.forEach(n=>n.inert=true);
    return ()=>under.forEach((n,i)=>n.inert=old[i]);
  },[]);
  useEffect(()=>{
    const event=(e:Event)=>{const tk=(e as CustomEvent).detail;
      if(['light','dark','auto'].includes(tk))setTheme(tk);};
    window.addEventListener('devbaton:theme',event);
    return ()=>window.removeEventListener('devbaton:theme',event);
  },[]);
  useEffect(()=>{
    let cancelled=false,timer=0;
    const poll=async()=>{
      if(!document.hidden)try{
        const next=await (source.refresh?.()||source.wf.snapshot(projectId));
        if(!cancelled){setSnapshot({...next});setOffline(false)}
      }catch{if(!cancelled)setOffline(true)}
      if(!cancelled)timer=window.setTimeout(poll,4000);
    };
    void poll();
    return ()=>{cancelled=true;clearTimeout(timer)};
  },[projectId,refresh]);
  useEffect(()=>{
    if(!prefs.focus||prefs.focus===selected?.key)return;
    if(!selected&&prefs.focus.includes('#')&&(!data||data.error))return;
    save(prev=>({...prev,focus:selected?.key||''}));
    if(!selected)showDetails(false);
  },[prefs.focus,selected,data]);
  useEffect(()=>{try{localStorage.setItem(prefKey,JSON.stringify(prefs))}catch{}},[prefKey,prefs]);
  useLayoutEffect(()=>{
    const el=board.current!;
    const measure=()=>{
      const height=el.clientHeight;
      const target=height<320?80:94;
      resize(Math.max(1,Math.min(8,Math.floor((height-66)/target))));
    };
    measure();
    const observer=new ResizeObserver(measure);observer.observe(el);return ()=>observer.disconnect();
  },[board]);
  useEffect(()=>{
    const keydown=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.isComposing||document.querySelector('dialog[open], [aria-modal="true"]:not(.fb-drawer)'))return;
      if((e.metaKey||e.ctrlKey)&&e.key===','&&!details&&!archive){
        e.preventDefault();shell.current?.querySelector<HTMLButtonElement>('[data-testid="settings.open"]')?.click();return;
      }
      if((details||archive)&&e.key==='Tab'){
        const focusable=shell.current!.querySelectorAll<HTMLElement>('.fb-drawer :is(button,input,a,[tabindex]):not([disabled],[tabindex="-1"])');
        const first=focusable[0],last=focusable[focusable.length-1];
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus()}
        if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}
        return;
      }
      if(e.key==='Escape'){
        if(details)showDetails(false);
        else if(archive)showArchive(false);
        else if(query)search('');
        else return;
        e.preventDefault();
      }
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault();shell.current?.querySelector<HTMLInputElement>('.fb-find input')?.focus();
      }
    };
    window.addEventListener('keydown',keydown);
    return ()=>window.removeEventListener('keydown',keydown);
  },[details,archive,query]);
  function select(c:UnitCard){
    const idx=shown.filter(item=>stageOf(item)===stageOf(c)).findIndex(item=>item.key===c.key);
    save(p=>({...p,focus:c.key,flow:c.unitId&&c.run?.buildDecisions?.returned.includes(c.unitId)?'run-'+c.run.id:!c.unitId&&(c.kind==='run'||c.kind==='draft')?c.key:p.flow,pages:idx<0?p.pages:{...p.pages,[stageOf(c)]:Math.floor(idx/capacity)}}));
  }
  useEffect(()=>{
    const url=new URL(location.href);
    const explicit=url.searchParams.get('projectId')===projectId&&url.searchParams.get('compose')==='task'&&!url.searchParams.has('accept');
    if(explicit){
      url.searchParams.delete('compose');
      history.replaceState(history.state,'',url);
    }
    if(explicit||(!url.searchParams.has('accept')&&sessionStorage.getItem('db.newTask')===projectId)){
      sessionStorage.removeItem('db.newTask');
      creating(true);
    }
  },[projectId]);
  useEffect(()=>{
    if(!createdId)return;
    const card=cards.find(c=>c.ticket?.taskId===createdId);
    if(!card)return;
    locate('');select(card);
  },[createdId,cards]);
  function discussionEvent(files?:File[],history=false){
    show('discuss',{projectId,projectLabel:source.project.label,text:discussion,files,history});
    compose('');
  }
  function pauseRow(c:FactoryItem,hidden:boolean){
    const draft=snapshot.drafts.find(d=>d.id===c.run?.draftId);
    const stage=stageOf(asCard(c));
    const label=lanes()[stages.indexOf(stage as typeof stages[number])]||bi('已暂停','Paused');
    return <div data-current={actionable.includes(c)} className="fb-pause-row" key={c.key}>
      <div><strong>{c.title}</strong><small>{label} · {flowVersion(c)}</small></div>
      <p><b>{holdText(c.run)||bi('已暂停','Paused')}</b> · {pauseHelp(c)}</p>
      <div>
        <button type="button" onClick={()=>{select(asCard(c));showArchive(false);showDetails(true)}}>{bi('查看轨迹','Trace')}</button>
        {draft&&<button type="button" disabled={offline} onClick={()=>{showArchive(false);source.open('draft',draft.id)}}>{bi('核对计划','Check plan')}</button>}
        {shelved(c)&&<button type="button" className="fb-line" disabled={offline}
          data-testid={(hidden?'pause.restore.':'pause.hide.')+c.id}
          onClick={()=>tuck(c,!hidden)}>{hidden?bi('移回暂停列表','Show in paused'):bi('收起','Tuck away')}</button>}
      </div>
    </div>;
  }
  const captions=lanes();
  const match=selected||active||(parents[0]?asCard(parents[0]):undefined);
  const ticket=match?.ticket;
  const [criteria,setCriteria]=useState<{id:string;value:string}>();
  useEffect(()=>{
    if(!ticket||!source.ticket)return;
    let cancelled=false;
    source.ticket(ticket.taskId).then(t=>{
      if(!cancelled&&t.taskId===ticket.taskId&&t.version===ticket.version)setCriteria({id:t.taskId,value:t.expected||''});
    }).catch(()=>{if(!cancelled)setCriteria(undefined)});
    return ()=>{cancelled=true};
  },[ticket?.taskId,ticket?.version,refresh]);
  const isSingle=graph.length===1;
  const traceTarget=match?.kind==='run'&&match.id===parent?.id&&isSingle?active:match;
  const projectOptions=(projects||[]).filter(p=>p.online).map(p=>({value:p.id,label:p.id===projectId&&p.label==='DevBaton'?bi('当前项目','Current project'):p.label}));
  const completedUnits=graph.filter(c=>c.lane==='end'||parent?.run?.buildDecisions?.returned.includes(c.unitId!)).length;
  const blocked=parent?.lane==='attention'&&parent?.run?.paused;
  const canPrepare=active&&!data?.error&&!offline&&!active.unmet.length&&!active.invalid&&active.lane==='plan';
  return createPortal(<div className="ff-shell fb-root" ref={shell}
      data-testid="factory.panel" data-layout={prefs.lanes?"lanes":"overview"} data-appearance={theme} data-project={projectId} data-protected={!!(details||archive||discussion||query||newTask||buildMenu)}
      onDragOver={e=>{if(!newTask&&e.dataTransfer.types.includes('Files'))e.preventDefault()}}
      onDrop={e=>{if(!newTask&&e.dataTransfer.files.length){e.preventDefault();discussionEvent(Array.from(e.dataTransfer.files))}}}
      aria-label="DevBaton">
    <header className="fb-head">
      <svg aria-label="DevBaton" width="32" height="32" viewBox="0 0 40 40"><rect width="40" height="40" rx="11" fill="#18213a"/>
        <g strokeLinecap="round" strokeWidth="6.2" fill="none"><path d="M8.5 21 16 28.5" stroke="#ffcb52"/><path d="M20 24.5 32 10.5" stroke="#fff"/><path d="M13 15 17.5 10" stroke="#ffcb52" strokeWidth="5"/></g></svg>
      <strong className="fb-brand" data-testid="workspace.view">DevBaton</strong><span className="fb-div"/>
      {choose&&<Mark k="folder"/>}
      {choose&&<StudioSelect label={bi('切换项目','Switch project')} testId="factory.projects.trigger" value={projectId}
        items={projectOptions} onChange={choose}/>}
      <div className="fb-tabs fb-view" role="group" aria-label={bi('看板布局','Layout')}>
        {([false,true] as const).map(lanes=><button type="button" key={String(lanes)} data-testid={lanes?'board.lanes':'board.overview'}
          aria-pressed={prefs.lanes===lanes} onClick={()=>{filterRole(undefined);save(p=>p.lanes===lanes?p:{...p,lanes,pages:{}})}}>
          <Mark k={lanes?'columns':'overview'}/>{lanes?bi('流转看板','Board'):bi('概览','Overview')}
        </button>)}
      </div>
      <span className="fb-spacer"/>
      <button type="button" data-testid="demo.play" title={bi('用模拟数据体验任务流转','Watch the simulated workflow')} onClick={()=>preview(true)}><Mark k="play"/>{bi('动效演示','Demo')}</button>
      <button type="button" data-testid="factory.present" className="fb-line"><Mark k="screen"/>{bi('展示','Present')} <kbd>F</kbd></button>
      <div className="fb-builds" ref={buildList}>
        <button type="button" data-testid="accept.open" title={acceptHint} disabled={offline||!pending}
          aria-expanded={pendingBuilds.length>1?buildMenu:undefined}
          onClick={()=>pendingBuilds.length>1?menu(!buildMenu):pending&&openBuild(pending)}>
          <Mark k="done"/>{bi('最终验收','Acceptance')}{pending&&<span className="fb-ready-count">{pendingBuilds.length}</span>}</button>
        {buildMenu&&pendingBuilds.length>1&&<div className="fb-pick-menu" role="group" aria-label={bi('选择构建','Choose build')}>
          <small>{bi('选择待验收的构建','Choose a build to try')}</small>
          {pendingBuilds.map((c,i)=><button type="button" key={c.id} disabled={offline} title={c.title}
            data-testid={i===0?'accept.buildCurrent':'accept.build.'+c.id} onClick={()=>openBuild(c)}>
            <strong>{c.title}</strong><small>{c.run?.pr?.number?'PR #'+c.run.pr.number:c.id.slice(-8)} · {buildLabel(c)}</small>
          </button>)}
        </div>}
      </div>
      <SettingsMenu projectId={projectId} theme={theme} runId={selected?.run?.id||parent?.run?.id}/>
      {source.newTask&&<button type="button" data-testid="factory.task" className="fb-create" onClick={()=>creating(true)}><Mark k="plus"/>{bi('新建任务','New task')}</button>}
      {close&&<button type="button" aria-label={bi('返回工作台','Back to workspace')} data-testid="factory.close" onClick={close}><Mark k="close"/></button>}
    </header>
    {demo&&<FactoryPanel previewOnly close={()=>preview(false)}/>}
    <div className="fb-work ff-zoom">
      <div className="fb-flow">
        <div className="fb-flowtop">
          <Mark k="branch"/>
          {parent&&flows.length>1?<FlowPicker flows={flows} current={parent}
            choose={flow=>save(p=>({...p,flow,focus:'',pages:{}}))}/>:<strong>{parent?.title||selected?.title||source.project.label}</strong>}
          {graph.length>0&&<small className="fb-tag">{completedUnits} / {graph.length} {bi('已实现','implemented')}</small>}
          {blocked&&<button className="fb-blocked" onClick={()=>{if(parent){select(asCard(parent));showDetails(true)}}}><Mark k="warn"/>{bi('交付已暂停','Paused')}</button>}
          <span className="fb-spacer"/>
          {deliveryRun&&(deliveryRun.candidateSha||deliveryRun.pr?.number||deliveryRun.phase==='complete')&&
            <DeliveryResume key={projectId+':'+deliveryRun.id} projectId={projectId} run={deliveryRun} offline={offline} refresh={()=>bump(i=>i+1)}/>}
          <small data-testid="factory.source">{offline?bi('离线快照','Offline snapshot'):bi('真实项目','Live project')}</small>
          <small data-testid="project.current">{projectId}</small>
          <button type="button" data-testid="events.sync" aria-label={bi('刷新看板','Refresh board')} onClick={()=>bump(i=>i+1)}><Mark k="refresh"/></button>
        </div>
        {!prefs.lanes&&parents.length>0&&<Team cards={cards.filter(c=>!shelved(c))} projectId={projectId}
          configure={()=>show('settings',{projectId,tab:'roles'})}
          open={i=>{filterRole(i);search('');save(p=>({...p,lanes:true,running:false,pages:{}}))}}/>}
        {!prefs.lanes&&(active&&!isSingle?<Neighbourhood cards={graph} active={active} pick={select}/>:parents.length?null:
          <div className="fb-welcome"><strong>{bi('从一条需求开始','Start with a requirement')}</strong>
            <button type="button" onClick={()=>discussionEvent()}><Mark k="plus"/>{bi('开始讨论','Start a discussion')}</button></div>)}
        <div className="fb-note" data-testid="factory.tracking" data-id={match?.id}>
          {offline||data?.error?<span className="fb-danger">{bi('同步失败，保留上次结果','Sync failed · showing previous data')}</span>:
          <><strong>{active&&(isSingle&&active.lane==='end'?
            <button type="button" data-testid={'task.'+active.unitId} onClick={()=>select(active)}>{active.unitId}</button>:<>{active.unitId} · </>)}<span data-testid="task.state">{active?.label||match?.label||bi('等待需求','Waiting')}</span></strong>
            {active&&!isSingle&&<><span className="fb-div"/><span>{bi('前置','Predecessors')} <b data-testid="deps.progress">{active.before.length-active.unmet.length}/{active.before.length}</b></span>
              {active.unmet.length>0&&<span>{bi('等待','Waiting for')} <b data-testid="task.blocker">{active.unmet.join(' · ')}</b></span>}</>}
            <small>{(ticket&&criteria?.id===ticket.taskId&&criteria.value)||active?.title||match?.title}</small></>}
          <span className="fb-spacer"/>
          {active?.unitId&&active.kind==='draft'&&!source.project.preview&&!snapshot.info?.readOnly&&
            <button type="button" disabled={offline} onClick={()=>{select(active);showDetails(true)}}>分工<Mark k="next"/></button>}
          {active&&!isSingle&&active.lane!=='end'&&<button type="button" data-testid="task.run" disabled={!canPrepare} onClick={()=>{if(active.kind==='draft')source.open('draft',active.id);else{select(active);showDetails(true)}}}>
            {bi('任务详情','Task details')}<Mark k="next"/></button>}
          {chain?.data&&latest&&<span data-testid="build.state">{latest.verifiedSource&&latest.build?bi('已验证','Verified'):bi('未验证','Unverified')}</span>}
          {latest&&(!latest.verifiedSource||!latest.build)&&<button type="button" data-testid="accept.confirm" disabled title={bi('缺少构建来源，不能确认归档','Build source missing')}>{bi('归档','Archive')}</button>}
          {selected&&['brief','draft'].includes(selected.kind)&&<button type="button" className="fb-line" onClick={()=>source.open(selected.kind,selected.id)}>
            {selected.kind==='brief'?bi('继续梳理','Continue'):bi('查看计划','View plan')}<Mark k="next"/></button>}
          {traceTarget&&<button type="button" onClick={()=>{select(traceTarget);showDetails(true)}} data-testid={traceTarget.unitId&&traceTarget.run?'task.history':'factory.detail'}>
            <span data-testid={traceTarget.unitId&&traceTarget.run?'task.receipts':undefined}>{bi('查看轨迹','Trace')}</span><Mark k="next"/></button>}
        </div>
      </div>
      <div className="fb-toolbar">
        <strong>{bi('任务看板','Work queue')}</strong><small>{shown.length!==cards.length&&shown.length+' / '}<span data-testid="factory.liveCount">{cards.length}</span></small>
        <>{roleFilter!==undefined&&<button type="button" className="fb-line" onClick={()=>filterRole(undefined)}>
          <Mark k={teamIcons[roleFilter]}/>{[bi('规划','Planning'),bi('开发','Development'),bi('测试','Testing'),bi('评审','Review'),bi('交付','Delivery')][roleFilter]}<Mark k="close"/></button>}</>
        <label className="fb-find"><Mark k="search"/><input value={query} onChange={e=>search(e.target.value)} placeholder={bi('搜索任务或编号','Search tasks')} aria-label={bi('搜索任务或编号','Search tasks')}/></label>
        <span className="fb-spacer"/>
        <div className="fb-tabs">
          <button type="button" data-testid="factory.all" aria-selected={!prefs.running&&roleFilter===undefined} onClick={()=>{filterRole(undefined);save(p=>({...p,running:false,pages:{}}))}}>{bi('全部任务','All')}</button>
          <button type="button" data-testid="filter.running" aria-selected={prefs.running} onClick={()=>save(p=>({...p,running:true,pages:{}}))}>
            {bi('运行中','Running')} <span data-testid="factory.running">{running.length}</span></button>
        </div>
        {!!pausedRuns.length&&<button type="button" data-testid="paused.open" data-current={actionable.length>0}
          title={actionable.length?actionable[0].title+' · '+pauseHelp(actionable[0]):undefined} className="fb-line" onClick={()=>showArchive('paused')}>
          {bi('已暂停','Paused')} {pausedRuns.length}</button>}
        <button type="button" data-testid="archive.open" className="fb-line" onClick={()=>showArchive(true)}><Mark k="box"/>{bi('归档','History')} {completed.length}</button>
      </div>
      <div className="fb-columns" ref={board}>{stages.map((lane,i)=>{
        const subset=shown.filter(c=>stageOf(c)===lane);
        const limit=capacity;
        const {rows,current,pages}=laneWindow(subset,prefs.pages[lane]||0,limit);
        const move=(page:number)=>save(p=>({...p,pages:{...p.pages,[lane]:page}}));
        const suffix=i===0?'':'.'+lane;
        return <div key={lane} data-lane={lane} className="fb-column" data-empty={!subset.length} data-single-page={pages===1}>
          <div className="fb-colhead"><Mark k={symbols[lane]}/><strong>{captions[i]}</strong><small>{subset.length}</small></div>
          <div className="fb-stack" style={{gridTemplateRows:'repeat('+capacity+',minmax(0,1fr))'}}>
            {rows.map((c,j)=>{
              const id=identityOf(c);
              const waiting=waitingForMerge(c.run);
              const issue=(!waiting&&c.lane==='attention'&&!c.ticket&&c.run?.phase!=='awaiting_acceptance')||c.run?.paused;
              const note=issue&&!c.unitId&&holdText(c.run);
              if(pendingBuilds.includes(c))return <div key={c.key} className="ff-card fb-handoff" role="group"
                data-testid={'task.'+id} data-card={c.key} data-selected={selected?.key===c.key} aria-label={c.title}>
                <small><span data-testid={j?undefined:'lane.first'+suffix} title={id}>{c.run?.pr?.number?'PR #'+c.run.pr.number:compactId(id)}</span>
                  <span title={buildLabel(c)}>{buildLabel(c)}</span></small>
                <strong title={c.title}>{c.title}</strong>
                <div>
                  <button type="button" onClick={()=>{select(c);showDetails(true)}}>{bi('查看轨迹','Trace')}</button>
                  <button type="button" className="fb-accept" disabled={offline} onClick={()=>openBuild(c)}>
                    {bi('去验收','Accept')}<Mark k="arrow"/></button>
                </div>
              </div>;
              return <button type="button" className="ff-card" key={c.key} data-hold={!!issue} title={note?c.title+' · '+note:c.title} aria-selected={selected?.key===c.key}
                aria-pressed={selected?.key===c.key} data-testid={'task.'+id} data-card={c.key}
                onClick={()=>{select(c);if(selected?.key===c.key||issue)showDetails(true)}}>
                <small><span data-testid={j?undefined:'lane.first'+suffix} title={id}>{compactId(id)}</span>{c.unitId&&<span>{parent?.title}</span>}</small>
                <strong>{c.title}</strong>
                <span><i/><span className="fb-card-state">{note||(c.unitId&&c.lane==='build'&&c.run?.phase==='develop'?bi('开发中','In development'):c.label)}</span><span className="fb-spacer"/><small title={c.worker}>{c.worker==='current-session'?bi('当前会话','Current session'):c.worker}</small></span>
              </button>;
            })}
            {!rows.length&&<div className="fb-empty">{prefs.lanes&&!prefs.running&&!query?<><Mark k={symbols[lane]}/>{[
              bi('暂无待开始的任务','No planned tasks'),bi('没有正在开发的任务','No tasks in development'),
              bi('暂无待测试的变更','No tests queued'),bi('暂无待评审的变更','No pending reviews'),bi('暂无待交付的变更','Nothing awaiting delivery')
            ][i]}</>:bi('暂无任务','No tasks')}</div>}
          </div>
          <div className="fb-pager">
            <button type="button" data-testid={'lane.prev'+suffix} aria-label={captions[i]+bi('上一页',' previous')} disabled={!current} onClick={()=>move(current-1)}><Mark k="back"/></button>
            <small data-testid={'lane.page'+suffix}>{current+1}/{pages}</small>
            <button type="button" data-testid={'lane.next'+suffix} aria-label={captions[i]+bi('下一页',' next')} disabled={current>=pages-1} onClick={()=>move(current+1)}><Mark k="next"/></button>
          </div>
        </div>;
      })}</div>
    </div>
    <div className="fb-input db-dock">
      <button type="button" className="dock-talk" data-testid="talk.open" aria-label={bi('发起讨论','Discuss')} onClick={()=>discussionEvent()}>
        <span data-testid="quick.talk"><Mark k="talk"/></span>
      </button>
      <input aria-label={bi('讨论需求','Discuss')} data-testid="quick.input" value={discussion} onClick={e=>{e.currentTarget.blur();discussionEvent()}}
        placeholder={bi('讨论需求','Discuss')} onChange={e=>compose(e.target.value)}
        onKeyDown={e=>{if(!e.nativeEvent.isComposing&&e.key==='Enter'){e.preventDefault();discussionEvent()}}}
        onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();discussionEvent(Array.from(e.clipboardData.files))}}}/>
      <button type="button" className="dock-key" onClick={()=>discussionEvent()} aria-label={bi('快速讨论','Quick discussion')}><kbd>{bi('空格','Space')}</kbd></button>
      <button type="button" className="dock-history" data-testid="talk.current" aria-label={bi('项目会话','Project chats')} title={bi('项目会话','Project chats')} onClick={()=>discussionEvent(undefined,true)}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8"><path d="M3 4v6h6M3 10a9 9 0 1 1 2.6 8.4M12 7v5l3.5 2"/></svg>
      </button>
    </div>
    {newTask&&<StudioTask projectId={projectId} close={()=>creating(false)}
      created={id=>{creating(false);search('');filterRole(undefined);save(p=>({...p,running:false,pages:{}}));locate(id);bump(n=>n+1)}}
      discuss={(text,files)=>{creating(false);show('discuss',{projectId,projectLabel:source.project.label,text,files})}}/>}
    <div className="fb-displaytools">
      <button type="button" data-testid="display.fullscreen" aria-label={bi('系统全屏','System fullscreen')}><Mark k="expand"/></button>
      <button type="button" data-testid="display.exit" aria-label={bi('退出展示','Exit presentation')}><Mark k="close"/></button>
    </div>
    <div className="fb-status" role="status">
      <span data-testid="display.mode">{bi('日常','Workspace')}</span>
      <span data-testid="layout.navigationHeight"/>
      <span data-testid="motion.active">0</span>
      <span data-testid="task.selected">{selected?labelOf(selected):bi('无','None')}</span>
      <span data-testid="task.detail">{selected?.title||bi('已清空','Cleared')}</span>
      <span data-testid="filter.active">{prefs.running?bi('运行中','Running'):bi('全部任务','All')}</span>
      <span data-testid="project.count">{projectOptions.length||1}</span>
    </div>

    {(details||archive)&&<div className="fb-shade" onClick={e=>{if(e.target===e.currentTarget){showArchive(false);showDetails(false)}}}>
      <div className="fb-drawer" role="dialog" aria-modal="true" aria-label={archive?archiveTitle:selected?.title}>
        <div className="fb-flowtop"><strong>{archive?archiveTitle:selected?.title}</strong><span className="fb-spacer"/>
          <button type="button" autoFocus onClick={()=>{showArchive(false);showDetails(false)}} aria-label={bi('关闭','Close')}><Mark k="close"/></button></div>
        {storageError&&archive&&<p role="alert">{bi('无法存储偏好，记录位置未变。','Could not save preference. Record unchanged.')}</p>}
        {archive==='paused'?<div className="fb-shelved">
          <p>{bi('仅可收起已停止执行的旧计划。收起后可在「归档」中找回，运行状态与证据保持不变。','Only idle outdated plans can be tucked away. Find them in History. Run status and evidence are preserved.')}</p>
          {!!actionable.length&&<strong data-testid="pause.current">{bi('当前阻塞','Needs attention')} {actionable.length}</strong>}
          {pauseOrder.map(c=>pauseRow(c,false))}
          {!pausedRuns.length&&<p>{bi('暂无待处理的暂停记录','No pauses to address')}</p>}
          {!!tucked.length&&<button type="button" onClick={()=>showArchive(true)}>{bi('查看已收起的记录','View tucked records')} · {tucked.length}<Mark k="next"/></button>}
        </div>:archive?<>{!!tucked.length&&<div className="fb-shelved">
          <p>{bi('已收起的暂停记录 · 移回列表只改变显示位置，任务仍保持暂停。','Tucked records · Restoring visibility leaves them paused.')}</p>
          {tucked.map(c=>pauseRow(c,true))}
        </div>}
        <div className="fb-list"><p>{bi('这里保留已结束的任务和运行。构建的体验与归档决定可在最终验收中查看。','Finished work. Build decisions are available in Acceptance.')}</p>{completed.map(c=><button type="button" key={c.key} onClick={()=>{select(c);showArchive(false);showDetails(true)}}>{c.title}<small>{labelOf(c)}</small></button>)}
          {!completed.length&&<p>{bi('暂无已完成任务','No completed tasks')}</p>}</div></>:selected&&<>
          {selected.kind==='draft'&&selected.unitId&&!offline&&!source.project.preview&&!snapshot.info?.readOnly&&
            <TaskAssignment key={projectId+':'+selected.key+':'+selected.version} projectId={projectId} card={selected}/>}
          <FactoryMonitors trace card={selected} labels={captions} color="var(--accent)" source={{projectId,wf:source.wf,info:snapshot.info,ticket:source.ticket,
            preview:offline||source.project.preview||source.project.profile!=='delivery'}}>
          {selected.unitId&&selected.run&&(!chain?<p role="status">{bi('正在读取构建…','Loading builds…')}</p>:
            chain.data?<Receipts data={chain.data} open={session=>{showDetails(false);show('discuss',{projectId,session})}}/>:
            <button type="button" className="fb-line" data-testid="history.retry" onClick={()=>bump(i=>i+1)}>
              {bi('构建记录暂不可用，重试','Build history unavailable · Retry')}</button>)}
          </FactoryMonitors>
        </>}
      </div>
    </div>}
  </div>,document.body);
}
