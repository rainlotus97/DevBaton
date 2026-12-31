import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Project, ProjectInfo, TaskRecord, WorkflowClient, WorkflowSnapshot } from '../types';
import { bi, getLang, labelCheck } from '../lib/i18n';
import { factoryItems, inGroup, lanes, type FactoryItem, type Group } from '../lib/factory';
import { demoActors, demoInterval, demoItems } from '../lib/factoryDemo';
import { FactoryMonitors } from './FactoryMonitors';
import { useFactoryMotion } from './useFactoryMotion';
import '../styles/factory.css';
import '../styles/capture.css';
import {FactoryStudio} from './FactoryGraph';

type Snapshot = Pick<WorkflowSnapshot,'info'|'runs'|'briefs'|'drafts'> & {tickets?:TaskRecord[]};
export type Source = { project: Project; wf: WorkflowClient; initial: Snapshot; refresh?:()=>Promise<Snapshot>; ticket?:(id:string)=>Promise<TaskRecord>;
  newTask?:()=>void;
  open: (kind: FactoryItem['kind'],id: string, note?: string) => void };
export type PanelProps = { previewOnly?:boolean; source?: Source; close?: () => void; projects?:Project[];
  choose?:(id:string)=>void; startOnBoard?:boolean; startRunId?:string };
const colors = ['var(--planner)','var(--developer)','var(--tester)','var(--reviewer)','var(--release)'];
const demoSteps=()=>[bi('待开始','Planned'),bi('开发中','Building'),bi('测试中','Testing'),bi('评审中','Review'),bi('交付','Delivery')];
const demoStages=['plan','build','test','review','delivery'] as const;
const groups: Group[] = ['all','delivery','checks','attention'];
const words = () => ({
  roles: [bi('规划师','Planner'),bi('开发者','Developer'),bi('测试员','Tester'),bi('评审员','Reviewer'),bi('交付员','Release')],
  lanes: [bi('待执行','Planned'),bi('开发中','Building'),bi('验证与发布','Verifying'),bi('待我处理','Needs you'),bi('已结束','Finished')],
  groups: [bi('全部工作','All work'),bi('开发交付','Delivery'),bi('独立测试','Test runs'),bi('待我处理','Needs you')],
});
function RoleMark({n,small=false}:{n:number;small?:boolean}) {
  return <svg className={'ff-bot'+(small?' ff-tiny':'')} style={{color:colors[n]}} viewBox="0 0 32 32" aria-hidden="true">
    <rect x="1" y="1" width="30" height="30" rx="8" fill="currentColor" opacity=".12"/>
    <path d={['M10 8h12v16H10zM13 13h6m-6 5h5','M12 10l-6 6 6 6m8-12 6 6-6 6m-3-13-2 14','M12 8h8m-6 0v6l-6 10h16l-6-10V8m-7 11h10','M16 6l9 4v6q0 5-9 10-9-5-9-10v-6zM12 16l3 3 5-6','M8 17v7h16v-7M16 20V7m-6 6 6-6 6 6'][n]}
      stroke="currentColor" strokeWidth="2" fill="none" strokeLinejoin="round" strokeLinecap="round"/>
  </svg>;
}
const paths = {
  light:'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  dark:'M20 14.5A9 9 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z',
  auto:'M3 4h18v13H3z M12 17v3m-4 0h8',
  grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  board:'M3 4h18v16H3z M9 4v16 M15 4v16 M5 8h2m4 3h2m4-3h2',
  close:'M5 5l14 14M5 19L19 5', back:'M20 12H4m7-7-7 7 7 7',
  plus:'M12 4v16M4 12h16', exit:'M6 18 18 6M7 6h11v11',
  play:'M6 4l13 8-13 8Z', pause:'M8 5v14m8-14v14',
  search:'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0',
  alert:'M3 17h18l-2-4V9A7 7 0 0 0 5 9v4ZM10 20q2 3 4 0',
  factory:'M2 20V9l7 4V8l7 4V4h5v16ZM6 17h1m4 0h1m4 0h1',
  branch:'M6 3v13m0 0a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2M9 18Q18 17 18 8m0 0a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2'
};
function Icon({name}:{name:keyof typeof paths}) {
  return <svg className="ff-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}
type Theme = 'auto' | 'dark' | 'light';
const themeKey = 'devbaton.factory.theme';
function initialTheme():Theme {
  try {
    const value=localStorage.getItem(themeKey);
    if(value==='light'||value==='auto') return value;
  } catch { /* Private previews can disable storage. */ }
  return 'dark';
}
function Appearance({theme,change}:{theme:Theme;change:(v:Theme)=>void}) {
  const select=(value:Theme)=>{
    change(value);
    try {localStorage.setItem(themeKey,value);} catch { /* Keep the in-memory selection. */ }
  };
  const titles={auto:bi('跟随系统','System'),light:bi('浅色','Light'),dark:bi('深色','Dark')};
  return <div className="ff-appearance" role="group" aria-label={bi('外观','Appearance')}>
    {(['light','auto','dark'] as const).map(key=><button key={key} title={titles[key]}
      data-testid={'factory.theme.'+key} aria-label={titles[key]} aria-pressed={theme===key}
      onClick={()=>select(key)}><Icon name={key}/></button>)}
  </div>;
}
function models(info?:ProjectInfo|null) {
  return [info?.modelRoles?.planner?.model || info?.plannerAgent,info?.modelRoles?.developer?.model || info?.defaultAgent,
    info?.modelRoles?.qa?.model || info?.qaAgent,info?.modelRoles?.review?.model || info?.reviewAgent,
    info?.git?.target || info?.profile].map(v=>v || bi('未指定','Unassigned'));
}

function MapView({items,info,demo,project,show,newBrief}:{
  items:FactoryItem[];info?:ProjectInfo|null;demo:boolean;project:string;
  show:(g:Group,role?:number,focus?:string)=>void;newBrief:()=>void
}) {
  const w=words();
  const busy=items.filter(c=>['build','verify'].includes(c.lane));
  const open=items.filter(c=>c.lane !== 'end');
  const names=demo?demoActors:models(info);
  const waiting=items.filter(c=>c.lane==='attention').length,finished=items.length-open.length;
  const counts=demo?demoStages.map((_,i)=>open.filter(c=>c.role===i).length):lanes.map(l=>items.filter(c=>c.lane===l).length);
  const latest=(demo?[...busy,...open.filter(c=>!busy.includes(c))]:items.filter(c=>c.kind==='run'||c.kind==='tickets')).slice(0,5);
  return <div className="ff-map ff-enter" data-testid="factory.map">
    <div className="ff-subhead"><strong>{bi('流转总览','Overview')}</strong><span>{items.length} {bi('条记录','entries')}</span>
      <button className="ff-attention" onClick={()=>show('attention')}><Icon name="alert"/>{waiting} {w.groups[3]}</button>
    </div>
    <div className="ff-stats">
      <div className="ff-numbers">{[busy.length,waiting,finished].map((n,i)=><div key={i}>
        <b>{n.toLocaleString()}</b><span>{[bi('执行中','In progress'),w.groups[3],w.lanes[4]][i]}</span></div>)}</div>
      <button className="ff-lead" onClick={()=>show('all')}><RoleMark n={2}/><span><strong>{project}</strong>
        <small>{bi('主控台','Control room')} · {bi('并发上限','Max parallel')} {demo?8:info?.policy?.concurrency ?? info?.concurrency ?? '—'}</small></span><Icon name="exit"/></button>
      <div className="ff-bars">{counts.map((n,i)=><div key={i}><b>{n}</b><i style={{transform:'scaleY('+Math.max(.04,n/Math.max(...counts,1))+')',background:colors[i]}}/><small>{demo?demoSteps()[i]:w.lanes[i]}</small></div>)}</div>
    </div>
    <div className="ff-wires" aria-hidden="true">{colors.map((c,i)=><i key={c} style={{color:c,animationDelay:(-.7*i)+'s'}}/>)}</div>
    <div className="ff-five">{w.roles.map((name,i)=>{
      const queue=open.filter(c=>c.role===i);
      return <button key={name} className="ff-tile ff-role" onClick={()=>show('all',i)}>
        <div className="ff-row"><RoleMark n={i}/><div><strong>{name}</strong><small title={names[i]}>{names[i]}</small></div></div>
        <div className="ff-line"><span>{bi('未结束','Open')}</span><b style={{color:colors[i]}}>{queue.length}</b></div>
        <small key={queue[0]?.key} className="ff-ticker">{queue[0]?.title || bi('暂无任务','Idle')}</small>
      </button>;
    })}</div>
    <div className="ff-five ff-factories">{groups.map((g,i)=>{
      const list=items.filter(c=>inGroup(c,g));
      const active=list.filter(c=>c.lane!=='end');
      return <button key={g} data-testid={'factory.'+g} onClick={()=>show(g)} className="ff-tile ff-group">
        <div className="ff-line"><span className="ff-row"><Icon name="grid"/><strong>{w.groups[i]}</strong></span><Icon name="exit"/></div>
        <div className="ff-team">{active.length ? active.slice(0,9).map(c=><RoleMark key={c.key} n={c.role} small/>):'—'}</div>
        <div className="ff-line"><span>{list.length} {bi('条记录','entries')}</span><em>{bi('未结束 ','Open ')}{active.length}</em></div>
        <small className="ff-ticker" key={list[0]?.label}>{active[0]?.label || bi('暂无进行中的任务','No active work')}</small>
      </button>;
    })}<button className="ff-new" onClick={newBrief} data-testid="factory.new"><Icon name="plus"/><strong>{bi('新建需求','New brief')}</strong>
      <span>{bi('描述一个目标','Describe a goal')}</span></button></div>
    <div className="ff-section"><Icon name="branch"/>{bi('最近任务与运行','Recent tasks and runs')}</div>
    <div className="ff-five ff-recents">{latest.length?latest.map(c=>
      <button key={c.id} className="ff-recent" onClick={()=>show('all',undefined,c.key)}>
        <strong>{c.title}</strong><small><RoleMark small n={c.role}/>{c.label}</small>
      </button>)
      : <span>{bi('尚无运行记录','No runs yet')}</span>}</div>
  </div>;
}

function cardNote(c:FactoryItem) {
  const run=c.run;
  if(run?.mergePending) return run.dualPassed ? bi('双验收通过，等待核对仓库状态与授权','Evidence verified. Review PR and approval'):
    bi('自动合入已锁定，点下方状态查看缺失证据','Auto-merge locked. Inspect evidence below.');
  if(c.lane==='attention')return run?.message||run?.hold?.message||
    (run?.phase==='awaiting_acceptance'?bi('请核对候选和测试证据','Review candidate and test evidence'):
    run?.phase==='review'?bi('查看评审意见，核对缺少的证据','Inspect review findings and missing evidence'):
    run?.phase==='test'?bi('查看失败用例与操作截图','Inspect failed cases and captures'):run?.reason);
}

function shortTime(c:FactoryItem) {
  const date=new Date(c.run?.updatedAt || c.updatedAt || '');
  return Number.isNaN(date.valueOf())?'':date.toLocaleString(getLang()==='en'?'en-GB':'zh-CN',{
    month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
}

function Board({items,selected,choose,open,source,demo,paused,role,filter,approve,group,switchGroup}:{
  group?:Group;switchGroup:(g:Group)=>void;
  items:FactoryItem[];selected?:FactoryItem;choose:(item:FactoryItem)=>void;open:()=>void;
  source?:Source;demo:boolean;paused:boolean;role?:number;filter:(n?:number)=>void;approve:()=>void
}) {
  const w=words();
  const board=useFactoryMotion(items,selected,paused);
  const [showEmpty,setShowEmpty]=useState(false);
  const [archived,showHistory]=useState(false);
  const history=items.filter(c=>c.lane==='end');
  const lastLane=useRef(selected?.lane);
  useEffect(()=>{
    if(demo&&!archived&&lastLane.current!=='end'&&selected?.lane==='end'){
      const next=items.find(c=>c.lane==='build'||c.lane==='verify');
      if(next)choose(next);
    }
    lastLane.current=selected?.lane;
  },[demo,archived,selected?.lane,items,choose]);
  const count=new Set(items.map(c=>c.lane)).size;
  const compact=!demo && !showEmpty && count>0 && count<5;
  const info=source?.initial.info;
  const names=demo?demoActors:models(info);
  return <div className="ff-board">
    <aside>
      <small>{bi('当前目标','Focus')}</small><strong>{selected?.title || bi('暂无任务','No tasks')}</strong>
      <small>{bi('协作角色','Team')}</small>
      {w.roles.map((r,i)=><button key={i} className="ff-row" aria-pressed={role===i} title={r+' · '+names[i]}
        data-owner={selected?.role===i} style={{'--worker':colors[i]} as React.CSSProperties} onClick={()=>filter(role===i?undefined:i)}>
        <RoleMark n={i}/><div><strong>{r}</strong><small>{names[i]}</small></div>
      </button>)}
      <small>{bi('项目检查','Project checks')}</small>
      <div className="ff-rules">{(demo?['TDD',bi('视觉差异','Visual diff'),bi('独立评审','Review')]:info?.requiredChecks?.map(k=>labelCheck(k,info)) || []).join(' · ') || bi('尚未配置自动检查','No automated checks configured')}</div>
      {!demo && info?.git?.autoMerge && !info?.requiredChecks?.some(k=>k==='visual'||info.checkModes?.[k]==='visual') &&
        <div className="ff-lock">{bi('自动合入已锁定','Auto-merge locked')}<small>{bi('项目缺少视觉基准检查','No visual check configured')}</small></div>}
      {selected?.run?.candidateSha && <div className="ff-revision">
        <small>{bi('候选提交','Candidate')} · {selected.run.candidateSha.slice(0,8)}</small>
        {selected.run.round && <small>{bi('第 ','Round ')}{selected.run.round}{bi(' 轮验收','')}</small>}
        {selected.run.pr?.number && <small>PR #{selected.run.pr.number}</small>}
      </div>}
    </aside>
    <div className="ff-main">
      <div className="ff-board-top">
        <span>{items.length} {bi('条记录','entries')}</span>
        {role!==undefined && <button onClick={()=>filter()}>{w.roles[role]} ×</button>}
        {(['all','attention','checks'] as Group[]).map(g=><button key={g} className="ff-quick"
          aria-pressed={g===group} onClick={()=>switchGroup(g)}>{w.groups[groups.indexOf(g)]}</button>)}
        {!demo && count>0 && count<5 && <button data-testid="factory.layout" className="ff-layout" onClick={()=>setShowEmpty(!showEmpty)}>
          <Icon name="board"/>{showEmpty?bi('收起空列','Hide empty lanes'):bi('显示五列','Show all lanes')}</button>}
        <span className="ff-push">{selected?.label}</span>
        {demo&&<button data-testid="demo.history" aria-pressed={archived} onClick={()=>{showHistory(!archived);const next=archived?items.find(c=>c.lane!=='end'):history[0];if(next)choose(next)}}>{archived?bi('返回流转','Return'):bi('归档','History')+' '+history.length}</button>}
        {demo? <button className="ff-cta" disabled={!items.some(c=>c.lane==='attention')} onClick={approve}>
          {bi('模拟批量确认','Simulate approval')}</button>:
          <button className="ff-cta" disabled={!selected} data-testid="factory.detail" onClick={open}>
            {selected?.run?.phase==='awaiting_acceptance'?bi('去验收','Review candidate'):
              selected?.run?.pr?.number?bi('查看 PR','Inspect PR'):bi('打开详情','Open details')} <Icon name="exit"/></button>}
      </div>
      <div className="ff-lanes" ref={board} data-compact={compact} data-count={count}
        style={compact?{'--columns':count} as React.CSSProperties:undefined}>
        {!items.length && <div className="ff-none"><strong>{bi('没有匹配的工作','No matching work')}</strong>
          <button onClick={()=>{switchGroup('all');filter(undefined);}}>{bi('清除筛选','Clear filters')}</button></div>}{demo&&archived?<div className="ff-history-list">{history.length?history.map(c=>
          <button type="button" key={c.key} aria-pressed={selected?.key===c.key} onClick={()=>choose(c)}><strong>{c.title}</strong><small>{c.id} · {c.label}</small></button>):bi('没有匹配的结束记录','No finished work')}</div>:
        (demo?demoStages:lanes).map((lane,i)=>{
        const cards=items.filter(c=>demo?c.lane!=='end'&&c.role===i:c.lane===lane);
        return <div className="ff-lane" key={lane} data-empty={!cards.length} data-lane={lane} data-following={demo?selected?.role===i:lane===selected?.lane}
          style={{'--worker':colors[selected?.role??0]} as React.CSSProperties}>
          <div className="ff-line"><strong>{demo?demoSteps()[i]:w.lanes[i]}</strong><span>{cards.length}</span></div>
          <div className="ff-stack">{cards.length ? cards.map(c=>
            <button key={c.key} className="ff-card" data-card={c.key} aria-pressed={selected?.key===c.key} aria-controls="factory-monitors"
              onClick={()=>choose(c)} style={{'--worker':colors[c.role]} as React.CSSProperties}>
              <strong title={c.title}>{c.title}</strong>
              <span className="ff-row"><RoleMark small n={c.role}/>{c.ticket?bi('单任务','Task'):w.roles[c.role]}
                {compact && count<=3 && <time>{shortTime(c)}</time>}
                <small className="ff-push" title={c.id}>{c.run?.candidateSha?.slice(0,8)||c.id.slice(-8)}</small></span>
              {compact && cardNote(c) && <span className="ff-note">{cardNote(c)}</span>}
              <small className="ff-label">{c.label}</small>
              {c.progress!==undefined?<div className="ff-progress"><i style={{transform:'scaleX('+c.progress/100+')'}}/></div>:
                ['build','verify'].includes(c.lane) && <div className="ff-progress ff-pending"><i/></div>}
            </button>):<span className="ff-empty">—</span>}</div>
        </div>;
      })}</div>
      <FactoryMonitors card={selected} labels={demo?demoSteps():w.lanes} color={colors[selected?.role??0]}
        source={source&&!demo?{projectId:source.project.id,wf:source.wf,info,ticket:source.ticket}:undefined}/>
    </div>
  </div>;
}

function NewBrief({demo,cancel,start}:{demo:boolean;cancel:()=>void;start:(title:string)=>void}) {
  const [title,setTitle]=useState('');
  const [ready,setReady]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=dialog.current!;el.showModal();return ()=>el.close();},[]);
  return <dialog className="ff-prompt" ref={dialog} aria-label={bi('新建需求','New brief')} onCancel={cancel}>
    <div className="ff-line"><strong>{bi('这次想完成什么？','What should we build?')}</strong><button aria-label={bi('取消','Cancel')} onClick={cancel}><Icon name="close"/></button></div>
    <form onSubmit={e=>{e.preventDefault();if(title.trim())setReady(true);}}>
      <input maxLength={160} autoFocus value={title} onChange={e=>{setTitle(e.target.value);setReady(false);}}
        placeholder={bi('例如，修复夜间同步失败的问题','For example, fix overnight sync')}/>
      <button className="ff-cta" disabled={!title.trim()}>{bi('预览','Preview')}</button>
    </form>
    {ready&&<div className="ff-grid">{[
      [bi('目标','Goal'),title],[bi('角色','Team'),bi('规划 · 开发 · 验证','Plan · Build · Verify')],
      [bi('流程','Stages'),bi('需求 → 计划 → 运行','Brief → Plan → Run')],
      [bi('验收','Evidence'),bi('定义可复现的用例','Define a repeatable test')],
      [bi('权限','Permission'),bi('开工前确认','Confirm before starting')],
      [bi('交付','Delivery'),bi('沿用项目设置','Project policy')]].map(([k,v],i)=>
        <div key={k} style={{animationDelay:i*90+'ms'}}><small>{k}</small><strong>{v}</strong></div>)}</div>}
    <div className="ff-line"><small>{demo?bi('仅在本次演示中运行','Isolated demo only'):bi('仅带入需求编辑器，不保存或派发','Opens an unsaved brief. No dispatch.')}</small>
      {ready&&<button className="ff-cta" onClick={()=>start(title.trim())}>{demo?bi('启动演示','Start demo'):bi('继续编辑','Edit brief')}</button>}</div>
  </dialog>;
}

export function FactoryPanel(props:PanelProps){
  if(props.source&&props.startOnBoard)return <FactoryStudio key={props.source.project.id} {...props} source={props.source}/>;
  return <Overview {...props}/>;
}
function Overview({source,close,projects,choose,startOnBoard,startRunId,previewOnly}:PanelProps) {
  const [theme,setTheme]=useState<Theme>(initialTheme);
  const dialog=useRef<HTMLDialogElement>(null);
  const search=useRef<HTMLInputElement>(null);
  const surface=useRef<HTMLDivElement>(null);
  const [demo,setDemo]=useState(!source);
  const [group,setGroup]=useState<Group | undefined>(startOnBoard?'all':undefined);
  const [query,setQuery]=useState('');
  const [role,setRole]=useState<number>();
  const [focus,setFocus]=useState(startRunId?'run-'+startRunId:'');
  const [paused,pause]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [creating,create]=useState(false);
  const [tick,setTick]=useState(0);
  const [added,add]=useState('');
  const [cleared,clear]=useState(new Set<string>());
  const [snap,update]=useState(source?.initial);
  const [stale,setStale]=useState(false);
  const [origin,setOrigin]=useState('50% 52%');
  const w=words();
  const project=demo?'DevBaton Studio':source!.project.label;
  useEffect(()=>{
    const el=dialog.current!;
    // Let the dialog receive focus without opening the phone keyboard.
    el.setAttribute('autofocus','');
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    if (creating || (demo && paused)) return;
    let cancelled=false, timer:ReturnType<typeof setTimeout>;
    const refresh=async()=>{
      if (!document.hidden) {
        if (demo) setTick(t=>t+1);
        else if(source) {
          try {
            const next=await (source.refresh?.() ?? source.wf.snapshot(source.project.id));
            if(!cancelled){update(next);setStale(false);}
          } catch {if(!cancelled)setStale(true);}
        }
      }
      if(!cancelled) timer=setTimeout(refresh,demo?demoInterval:4000);
    };
    if (demo) timer=setTimeout(refresh,demoInterval);
    else void refresh();
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[demo,paused,creating,source?.project.id]);
  const lang=getLang();
  const items=React.useMemo(()=>demo?demoItems(tick,added,cleared):factoryItems(snap!),[demo,tick,added,cleared,snap,lang]);
  const filtered=React.useMemo(()=>items.filter(c=>inGroup(c,group||'all') && (role===undefined || c.role===role) &&
    (c.title+' '+c.id+' '+c.label).toLowerCase().includes(query.trim().toLowerCase())),[items,group,role,query]);
  const selected=filtered.find(c=>c.key===focus) || filtered.find(c=>c.follows?.includes(focus))
    || (demo && filtered.findLast(c=>c.lane==='build'))
    || filtered.find(c=>c.lane==='build'||c.lane==='verify') || filtered[0];
  // Keep following this run through phase changes, even if newer work arrives first.
  const follow=selected?.key;
  useEffect(()=>{if(group && follow) setFocus(follow);},[group,follow]);
  const currentSource=source && snap ? {...source, initial:snap} : undefined;
  function show(g?:Group,r?:number,key='') {setGroup(g);setRole(r);setFocus(key);setQuery('');}
  const toggle=()=>{show();setDemo(!demo);pause(matchMedia('(prefers-reduced-motion: reduce)').matches);};
  const cancel=()=>{if(query)setQuery('');else if(group)show();else close?.();};
  return createPortal(<dialog className="ff-shell" ref={dialog} data-testid={previewOnly?'demo.panel':'factory.panel'} data-appearance={theme} data-paused={demo && paused}
    aria-label="DevBaton" style={{'--zoom-from':origin} as React.CSSProperties}
    onCancel={e=>{e.preventDefault();if(!creating)cancel();}}
    onKeyDown={e=>{if(!creating && (e.metaKey || e.ctrlKey) && e.key==='k'){e.preventDefault();search.current?.focus();}}}
    onClickCapture={e=>{
      if(group || !surface.current) return;
      const frame=surface.current.getBoundingClientRect();
      setOrigin(e.clientX ? (e.clientX-frame.left)+'px '+(e.clientY-frame.top)+'px' : '50% 52%');
    }}>
    <header className="ff-head">
      <div className="ff-logo"><svg width="33" height="33" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="11" fill="#18213a"/>
        <g strokeLinecap="round" strokeWidth="6.2" fill="none"><path d="M8.5 21 16 28.5" stroke="#ffcb52"/><path d="M20 24.5 32 10" stroke="#fff"/><path d="M13 15 17.5 10" stroke="#ffcb52" strokeWidth="5"/></g></svg></div>
      <div><strong>DevBaton</strong>
        <small>{demo ? bi('交互演示 · 模拟数据','Interactive demo · Sample data') :
          source?.project.profile==='inbox'?bi('本地任务与需求','Local tasks and briefs'):bi('项目实况','Live project')}</small></div>
      {choose && <select aria-label={bi('切换项目','Switch project')} className="ff-project"
        data-testid="factory.projects" value={source?.project.id || '@preview'} onChange={e=>choose(e.currentTarget.value)}>
        {!source && <option value="@preview" disabled>{bi('选择项目','Select a project')}</option>}
        {projects?.filter(p=>p.online).map(p=><option key={p.id} value={p.id}>{p.label}</option>)}
        <option value="">{bi('查看全部或新建项目…','Browse or create project…')}</option>
      </select>}
      <label className="ff-search"><Icon name="search"/><input ref={search} value={query} type="search"
        onChange={e=>{setQuery(e.target.value);if(!group)setGroup('all');}}
        placeholder={bi('搜索任务或编号','Search work or ID')} aria-label={bi('搜索','Search')}/><kbd>⌘ K</kbd></label>
      <Appearance theme={theme} change={setTheme}/>
      {source?.newTask && !demo && <button data-testid="factory.task" className="ff-cta" onClick={source.newTask}>
        <Icon name="plus"/>{bi('新建任务','New task')}</button>}
      {source&&<button data-testid="factory.demo" className={'ff-switch'+(demo?' ff-demo':'')} onClick={toggle}>
        {demo?bi('返回项目','Exit demo'):bi('动效演示','Play demo')}</button>}
      {demo&&<button className="ff-switch ff-demo" onClick={()=>pause(!paused)} data-testid="factory.pause">
        <Icon name={paused?'play':'pause'}/>{paused?bi('继续','Play'):bi('暂停','Pause')}</button>}
      {previewOnly&&<button type="button" data-testid="merge.submit" className="ff-switch" disabled title={bi('演示不会改变项目','Demo never changes the project')}>{bi('合入 PR','Merge PR')}</button>}
      {close&&<button data-testid={previewOnly?'demo.exit':'factory.close'} aria-label={previewOnly?bi('退出演示','Exit demo'):bi('关闭工厂','Close factory')} onClick={close}>{previewOnly?bi('退出演示','Exit demo'):<Icon name="close"/>}</button>}
    </header>
    <div className="ff-body">
      <nav>{([['grid',undefined,bi('总览','Map')],['board','all',bi('看板','Board')],['alert','attention',w.groups[3]]] as const).map(([icon,g,title])=>
        <button key={icon} aria-label={title} title={title} aria-pressed={g===group} onClick={()=>show(g)}><Icon name={icon}/></button>)}
        <button title={bi('新建需求','New brief')} aria-label={bi('新建需求','New brief')} onClick={()=>create(true)}><Icon name="plus"/></button>
      </nav>
      <div className="ff-surface" ref={surface} key={group||'map'}>
        {!demo && !items.length ? <div className="ff-welcome">
          <div className="ff-team">{colors.map((c,i)=><RoleMark key={c} n={i}/>)}</div>
          <strong>{bi('从一个任务开始','Start with a task')}</strong>
          <p>{bi('写下要改什么和怎样算完成。可以先整理需求，确定计划后再派发。','Describe the change and how to verify it. Plan first and dispatch when ready.')}</p>
          <div className="ff-row">{source?.newTask&&<button className="ff-cta" onClick={source.newTask}>{bi('新建任务','New task')}</button>}
            <button className="ff-switch" onClick={()=>create(true)}>{bi('从需求开始','Start from a brief')}</button>
            <button onClick={toggle}>{bi('体验演示','Try demo')} ↗</button></div>
        </div>:group?<div className="ff-zoom">
          <div className="ff-subhead"><button onClick={()=>show()} data-testid="factory.back"><Icon name="back"/>{bi('流转总览','Overview')}</button>
            <strong>{w.groups[groups.indexOf(group)]}</strong><span>{project}</span></div>
          <Board group={group} switchGroup={show} items={filtered} selected={selected} source={currentSource} demo={demo} paused={demo && paused}
            choose={c=>setFocus(c.key)} role={role} filter={setRole}
            open={()=>{if(selected)source?.open(selected.kind,selected.id);}}
            approve={()=>clear(new Set([...cleared,...filtered.filter(c=>c.lane==='attention').map(c=>c.id)]))}/>
        </div>:<MapView items={items} info={snap?.info} project={project} demo={demo} show={show} newBrief={()=>create(true)}/>}
      </div>
    </div>
    <footer><span className={demo||stale?'ff-warn':'ff-green'}>● {demo?bi('模拟数据 · 不影响项目','Demo · isolated data'):stale?bi('连接中断 · 保留上次快照','Offline · last snapshot'):bi('项目实况','Live project')}</span>
      <span>{bi('待我处理','Needs you')} {items.filter(c=>c.lane==='attention').length}</span></footer>
    {creating&&<NewBrief demo={demo} cancel={()=>create(false)} start={title=>{
      create(false);
      // The new sample starts next in line and enters development on the next tick.
      if(demo){setTick(10);add(title);clear(new Set());pause(matchMedia('(prefers-reduced-motion: reduce)').matches);show('all',undefined,'D-6100');}
      else source?.open('brief','',title);
    }}/>}
  </dialog>,document.body);
}
