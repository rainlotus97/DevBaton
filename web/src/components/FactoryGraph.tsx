import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {bi} from '../lib/i18n';
import type {DraftTask,RunDetail} from '../types';
import {FactoryPanel,type PanelProps,type Source} from './FactoryPanel';
import {StudioTask} from './StudioTask';
import {studioCall} from './QuickDiscussion';
import {factoryItems,factoryPreferences,identityOf,laneWindow,unitCards,type FactoryItem,type UnitCard} from '../lib/factory';
import {StudioSelect} from './StudioControls';
import {useFactoryMotion} from './useFactoryMotion';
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
const laneOrder=['plan','build','verify','attention'] as const;
const symbols:Record<FactoryItem['lane'],Glyph>={plan:'wait',build:'code',verify:'test',attention:'warn',end:'done'};
const labelOf=(item:UnitCard)=>item.unitId||item.id;
const show=(key:string,detail:object)=>window.dispatchEvent(new CustomEvent('devbaton:'+key,{detail}));
const lanes=()=>[bi('待开始','Planned'),bi('开发中','Building'),bi('验证中','Verifying'),bi('异常与返修','Attention'),bi('已完成','Finished')];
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

function PhaseStrip({parent}:{parent:FactoryItem}){
  const items=[bi('需求确认','Requirements'),bi('开发实现','Development'),bi('独立验证','Verification'),bi('合入与部署','Delivery'),bi('最终验收','Acceptance')];
  const selected=parent.kind==='brief'||parent.kind==='draft'?0:
    parent.run?.phase==='integrate'||parent.run?.phase==='test'||parent.run?.phase==='review'?2:parent.run?.phase==='publish'?3:parent.run?.mergeResult?.status==='merged'?4:
    parent.lane==='build'?1:parent.lane==='verify'?2:-1;
  return <div className="fb-net fb-phases">{items.map((s,i)=><React.Fragment key={s}>
    {i>0&&<span className="fb-connector"/>}<div className="fb-phase" aria-current={selected===i?'step':undefined}>
      <small>0{i+1}</small><strong>{s}</strong></div></React.Fragment>)}</div>;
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
  const [demo,preview]=useState(false);
  const [snapshot,setSnapshot]=useState(source.initial);
  const [refresh,bump]=useState(0), [offline,setOffline]=useState(false);
  const [details,showDetails]=useState(false),[archive,showArchive]=useState(false);
  const [query,search]=useState(''),[discussion,compose]=useState('');
  const [capacity,resize]=useState(3);

  const shell=useRef<HTMLDivElement>(null);
  const parents=useMemo(()=>factoryItems(snapshot).map(c=>({...c,title:workTitle(c.title)})),[snapshot]);
  const flows=useMemo(()=>parents.filter(c=>c.kind==='draft'||c.kind==='run'),[parents]);
  const parent=flows.find(c=>c.key===prefs.flow||c.follows?.includes(prefs.flow))||
    flows.find(c=>c.lane==='build')||flows.find(c=>c.lane==='verify')||flows.find(c=>c.lane==='attention')||
    flows.find(c=>c.lane!=='end')||flows[0];
  const key=JSON.stringify([projectId,parent?.key,parent?.version,parent?.run?.round]);
  const data=useFlow(source,parent,key);
  const graph=useMemo(()=>parent&&data?unitCards(parent,data.tasks,data.units):[],[parent,data]);
  // Replace a running job with its individual units. Keep the run itself while
  // integration or QA is active, so active work never vanishes after the last unit.
  const cards=useMemo(()=>{
    const expands=graph.some(c=>c.lane!=='end')&&(!parent?.run||parent.run.phase==='develop');
    const rest=parents.filter(c=>c!==parent||!expands).map(asCard);
    return [...graph,...rest];
  },[parents,parent,graph]);
  const selected=cards.find(c=>c.key===prefs.focus||c.follows?.includes(prefs.focus));
  const chain=useReceipts(projectId,selected,refresh);
  const latest=chain?.data?.rounds.findLast(r=>r.runId===selected?.run?.id);
  const active=graph.find(c=>c.key===selected?.key)||graph.find(c=>c.lane==='attention')||
    graph.find(c=>c.lane==='build')||graph.find(c=>c.lane!=='end')||graph.at(-1);
  const running=cards.filter(c=>c.lane==='build');
  const completed=cards.filter(c=>c.lane==='end');
  const shown=useMemo(()=>cards.filter(c=>(prefs.lanes||c.lane!=='end')&&(!prefs.running||c.lane==='build')&&
    (!query||(identityOf(c)+' '+c.title+' '+c.label).toLowerCase().includes(query.toLowerCase().trim()))),[cards,prefs.lanes,prefs.running,query]);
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
    const idx=shown.filter(item=>item.lane===c.lane).findIndex(item=>item.key===c.key);
    save(p=>({...p,focus:c.key,flow:!c.unitId&&(c.kind==='run'||c.kind==='draft')?c.key:p.flow,pages:idx<0?p.pages:{...p.pages,[c.lane]:Math.floor(idx/capacity)}}));
  }
  useEffect(()=>{
    if(sessionStorage.getItem('db.newTask')===projectId){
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
  const captions=lanes();
  const flowOptions=flows.map(c=>({label:c.title,value:c.key}));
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
  const issuesOnly=!prefs.lanes&&shown.length>0&&shown.every(c=>c.lane==='attention'&&c.run&&!c.unitId)&&!query&&!prefs.running;
  const completedUnits=graph.filter(c=>c.lane==='end').length;
  const blocked=parent?.lane==='attention'&&parent?.run?.paused;
  const canPrepare=active&&!data?.error&&!offline&&!active.unmet.length&&!active.invalid&&active.lane==='plan';
  return createPortal(<div className="ff-shell fb-root" ref={shell}
      data-testid="factory.panel" data-layout={prefs.lanes?"lanes":"overview"} data-appearance={theme} data-project={projectId} data-protected={!!(details||archive||discussion||query||newTask)}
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
          aria-pressed={prefs.lanes===lanes} onClick={()=>save(p=>p.lanes===lanes?p:{...p,lanes,pages:{}})}>
          <Mark k={lanes?'columns':'overview'}/>{lanes?bi('流转看板','Board'):bi('概览','Overview')}
        </button>)}
      </div>
      <span className="fb-spacer"/>
      <button type="button" data-testid="demo.play" title={bi('用模拟数据体验任务流转','Watch the simulated workflow')} onClick={()=>preview(true)}><Mark k="play"/>{bi('动效演示','Demo')}</button>
      <button type="button" data-testid="factory.present" className="fb-line"><Mark k="screen"/>{bi('展示','Present')} <kbd>F</kbd></button>
      <button type="button" data-testid="accept.open" onClick={()=>show('acceptance',{projectId,runId:selected?.run?.id||parent?.run?.id,taskId:selected?.run?selected.unitId:undefined})}>
        <Mark k="done"/>{bi('最终验收','Acceptance')}</button>
      <SettingsMenu projectId={projectId} theme={theme} runId={selected?.run?.id||parent?.run?.id}/>
      {source.newTask&&<button type="button" data-testid="factory.task" className="fb-create" onClick={()=>creating(true)}><Mark k="plus"/>{bi('新建任务','New task')}</button>}
      {close&&<button type="button" aria-label={bi('返回工作台','Back to workspace')} data-testid="factory.close" onClick={close}><Mark k="close"/></button>}
    </header>
    {demo&&<FactoryPanel previewOnly startOnBoard close={()=>preview(false)}/>}
    <div className="fb-work ff-zoom">
      <div className="fb-flow">
        <div className="fb-flowtop">
          <Mark k="branch"/>
          {flowOptions.length>1?<StudioSelect testId="flow.select" label={bi('选择流程','Choose flow')} value={parent!.key} items={flowOptions}
            onChange={flow=>save(p=>({...p,flow,focus:'',pages:{}}))}/>:<strong>{parent?.title||selected?.title||source.project.label}</strong>}
          {graph.length>0&&<small className="fb-tag">{completedUnits} / {graph.length} {bi('已实现','implemented')}</small>}
          {blocked&&<button className="fb-blocked" onClick={()=>{if(parent){select(asCard(parent));showDetails(true)}}}><Mark k="warn"/>{bi('交付已暂停','Paused')}</button>}
          <span className="fb-spacer"/>
          <small data-testid="factory.source">{offline?bi('离线快照','Offline snapshot'):bi('真实项目','Live project')}</small>
          <small data-testid="project.current">{projectId}</small>
          <button type="button" data-testid="events.sync" aria-label={bi('刷新看板','Refresh board')} onClick={()=>bump(i=>i+1)}><Mark k="refresh"/></button>
        </div>
        {!prefs.lanes&&(active&&!isSingle?<Neighbourhood cards={graph} active={active} pick={select}/>:parents.length?<PhaseStrip parent={parent||parents[0]}/>:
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
        <label className="fb-find"><Mark k="search"/><input value={query} onChange={e=>search(e.target.value)} placeholder={bi('搜索任务或编号','Search tasks')} aria-label={bi('搜索任务或编号','Search tasks')}/></label>
        <span className="fb-spacer"/>
        <div className="fb-tabs">
          <button type="button" data-testid="factory.all" aria-selected={!prefs.running} onClick={()=>save(p=>({...p,running:false,pages:{}}))}>{bi('全部任务','All')}</button>
          <button type="button" data-testid="filter.running" aria-selected={prefs.running} onClick={()=>save(p=>({...p,running:true,pages:{}}))}>
            {bi('运行中','Running')} <span data-testid="factory.running">{running.length}</span></button>
        </div>
        <button type="button" data-testid="archive.open" className="fb-line" onClick={()=>showArchive(true)}><Mark k="box"/>{bi('已完成','Finished')} {completed.length}</button>
      </div>
      <div className="fb-columns" data-issues={issuesOnly} ref={board}>{(prefs.lanes?[...laneOrder,'end' as const]:laneOrder).map((lane,i)=>{
        const subset=shown.filter(c=>c.lane===lane);
        const limit=issuesOnly?Math.min(3,Math.max(1,Math.floor(((board.current?.clientHeight||352)-62)/74))):capacity;
        const {rows,current,pages}=laneWindow(subset,prefs.pages[lane]||0,limit);
        const move=(page:number)=>save(p=>({...p,pages:{...p.pages,[lane]:page}}));
        const suffix=i===0?'':'.'+lane;
        return <div key={lane} data-lane={lane} className="fb-column" data-empty={!subset.length} data-single-page={pages===1}>
          <div className="fb-colhead"><Mark k={symbols[lane]}/><strong>{captions[i]}</strong><small>{subset.length}</small></div>
          <div className="fb-stack" style={{gridTemplateRows:'repeat('+(issuesOnly?Math.max(1,rows.length):capacity)+',minmax(0,1fr))'}}>
            {rows.map((c,j)=>{
              const id=identityOf(c);
              if(issuesOnly&&c.run){
                const run=c.run,reason=run.hold?.message||run.message||run.digest?.blockers?.[0]||run.reason;
                const detail=reason==='REVIEW'?bi('等待评审，查看检查记录','Awaiting review · View checks'):reason;
                return <button type="button" key={c.key} data-card={c.key} data-testid={'task.'+id} className="ff-card fb-issue-row"
                  aria-pressed={selected?.key===c.key} aria-selected={selected?.key===c.key} onClick={()=>{select(c);showDetails(true)}}>
                  <span className="fb-issue-state"><i/>{c.label}</span>
                  <div className="fb-issue-copy"><strong>{c.title}</strong>
                    <small title={detail}>{detail||bi('查看轨迹与检查记录','View activity and checks')}</small></div>
                  <small title={id}>{run.draftVersion?'v'+run.draftVersion+' · ':''}{run.round?bi('第 ','Round ')+run.round+bi(' 轮',''):compactId(id)}</small>
                  <span className="fb-issue-link">{bi('查看轨迹','Activity')}<Mark k="next"/></span>
                </button>;
              }
              return <button type="button" className="ff-card" key={c.key} title={c.title} aria-selected={selected?.key===c.key}
                aria-pressed={selected?.key===c.key} data-testid={'task.'+id} data-card={c.key}
                onClick={()=>{if(selected?.key===c.key)showDetails(true);else select(c)}}>
                <small><span data-testid={j?undefined:'lane.first'+suffix} title={id}>{compactId(id)}</span>{c.unitId&&<span>{parent?.title}</span>}</small>
                <strong>{c.title}</strong>
                <span><i/>{c.unitId&&c.lane==='build'&&c.run?.phase==='develop'?bi('开发中','In development'):c.label}<span className="fb-spacer"/><small title={c.worker}>{c.worker==='current-session'?bi('当前会话','Current session'):c.worker}</small></span>
              </button>;
            })}
            {!rows.length&&<div className="fb-empty">{prefs.lanes&&!prefs.running&&!query?<><Mark k={symbols[lane]}/>{[
              bi('暂无待开始的任务','No planned tasks'),bi('没有正在开发的任务','No tasks in development'),
              bi('暂无待验证的变更','No changes to verify'),bi('暂无异常或返修','No blockers'),bi('完成的任务在这里归档','Completed work appears here')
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
      <button type="button" className="dock-key" onClick={()=>discussionEvent()} aria-label={bi('快速讨论','Quick discussion')}><kbd>/</kbd></button>
      <button type="button" className="dock-history" data-testid="talk.current" aria-label={bi('项目会话','Project chats')} title={bi('项目会话','Project chats')} onClick={()=>discussionEvent(undefined,true)}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8"><path d="M3 4v6h6M3 10a9 9 0 1 1 2.6 8.4M12 7v5l3.5 2"/></svg>
      </button>
    </div>
    {newTask&&<StudioTask projectId={projectId} close={()=>creating(false)}
      created={id=>{creating(false);search('');save(p=>({...p,running:false,pages:{}}));locate(id);bump(n=>n+1)}}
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
      <div className="fb-drawer" role="dialog" aria-modal="true" aria-label={archive?bi('已完成','Finished'):selected?.title}>
        <div className="fb-flowtop"><strong>{archive?bi('已完成','Finished'):selected?.title}</strong><span className="fb-spacer"/>
          <button type="button" autoFocus onClick={()=>{showArchive(false);showDetails(false)}} aria-label={bi('关闭','Close')}><Mark k="close"/></button></div>
        {archive?<div className="fb-list">{completed.map(c=><button type="button" key={c.key} onClick={()=>{select(c);showArchive(false);showDetails(true)}}>{c.title}<small>{labelOf(c)}</small></button>)}
          {!completed.length&&<p>{bi('暂无已完成任务','No completed tasks')}</p>}</div>:selected&&<>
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
