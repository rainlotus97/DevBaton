import React, {createElement as h, useEffect, useId, useRef, useState} from 'react';
import {bi} from './i18n';
import * as rawApi from '../../../delivery/desktop/ui/api.js';

export const requestJson: <T = any>(path: string, data: Record<string, unknown>, timeoutMs?: number) => Promise<T> =
  rawApi.requestJson;

export const downloadBase64File: (result: { base64: string; mime: string; filename: string }) => void =
  rawApi.downloadBase64File;

type Value = string | number | boolean;
type Verdict = string | {status?:string;reason?:string};
type Trace = {caseId?:string;actual?:Value;status?:string};
type PipelineSnapshot = {
  projectId?:string; runId?:string; candidateSha?:string; title?:string; message?:string;
  scope?:{visual?:string;reason?:string;contract?:string;tdd?:string;themes?:string[];blockers?:string[]};
  checks?:{visual?:Verdict;tdd?:Verdict;contract?:Verdict;state?:string;eligible?:boolean;candidateSha?:string};
  red?:Trace;green?:Trace;device?:{status?:string;actual?:string};
  review?:{status?:string;candidate?:string};pr?:{head?:string;state?:string;blocker?:string;number?:number};
  mergeCount?:number;premergeCount?:number;taskState?:string;canMerge?:boolean;canApprove?:boolean;
  deploy?:{sha?:string;commit?:string;build?:string;smoke?:string;status?:string;state?:string;canRetry?:boolean;canAccept?:boolean;verified?:boolean};
};
export type PipelinePanelProps = {
  projectId:string; runId?:string; view:'plan'|'tests';
  studioCall:(projectId:string, action:string, args:{runId?:string})=>Promise<unknown>;
  onAccept?:(runId:string)=>void;
};

function statusText(value?:Verdict) {
  const code=typeof value==='string'?value:value?.status;
  const labels:Record<string,[string,string]>={
    PASS:['通过','Passed'],FAIL:['未通过','Failed'],REQUIRED:['必需','Required'],NOT_APPLICABLE:['不适用','Not applicable'],
    UNVERIFIED:['未验证','Unverified'],NOT_RUN:['未验证','Unverified'],PENDING:['等待中','Pending'],STALE:['已过期','Stale'],
    UNAVAILABLE:['环境错误','Environment error'],ENVIRONMENT_ERROR:['环境错误','Environment error'],
    browser:['浏览器','Browser'],emulation:['浏览器模拟','Browser emulation'],native:['原生环境','Native'],physical:['真机','Physical device'],
    merged:['已合入','Merged'],'already-merged':['已合入','Merged'],waiting:['等待中','Waiting'],
    'return-to-developer':['返修中','In repair'],'authorization-required':['未授权','Not authorized'],
    REVIEW_REQUIRED:['仓库审批未满足','Review required'],CI_FAILED:['CI 未通过','CI failed'],
    CI_PENDING:['等待 CI','CI pending'],MERGE_AUTHORIZATION_REQUIRED:['未授权','Not authorized'],
    develop:['开发中','In progress'],review:['评审中','In review'],test:['验证中','Testing'],
    publish:['提审中','Publishing'],complete:['已完成','Complete'],awaiting_acceptance:['待验收','Ready for trial'],
    'base-changed':['基线已变化','Base changed'],PR_CHANGED:['已过期','Stale']
  };
  if(!code)return bi('未验证','Unverified');
  return Object.hasOwn(labels,code)?bi(...labels[code]):code;
}

const line:React.CSSProperties={display:'flex',gap:8,alignItems:'center',justifyContent:'space-between',minWidth:0};
const control:React.CSSProperties={appearance:'none',fontSize:12,lineHeight:'18px',fontWeight:550,padding:'6px 10px',
  border:'1px solid var(--db-focus-border)',borderRadius:9,background:'var(--db-focus-surface)',color:'inherit',cursor:'pointer'};
const quiet:React.CSSProperties={color:'var(--muted)',fontWeight:450};
function field(id:string,label:string,value?:Value) {
  const text=value===undefined || value===null || value===''?'—':String(value);
  return h('div',{key:id,style:{...line,gap:6}},
    h('span',{style:{...quiet,whiteSpace:'nowrap'}},label),
    h('span',{'data-testid':id,title:text,style:{fontWeight:550,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
      fontVariantNumeric:'tabular-nums',color:text===bi('通过','Passed')?'var(--db-focus-success)':undefined}},text));
}

function PipelineInspector({projectId,runId,view,studioCall,onAccept}:PipelinePanelProps) {
  const id=useId();
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [scopeView,setScopeView]=useState(false);
  const [data,setData]=useState<PipelineSnapshot>({});
  const [externalEntry,setExternalEntry]=useState(false);
  const sequence=useRef(0);
  const button=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLElement>(null);
  const isTest=view==='tests';
  const selected=runId || data.runId;
  const close=()=>{
    sequence.current++;
    setOpen(false);setBusy('');setData({});setError('');
    button.current?.focus({preventScroll:true});
  };
  useEffect(()=>()=>{sequence.current++;},[]);
  useEffect(()=>{
    if(!open)return;
    const esc=(e:KeyboardEvent)=>{
      if(e.key==='Escape' && !e.isComposing){
        e.preventDefault();e.stopPropagation();close();
      }
    };
    const other=(event:PointerEvent)=>{
      const target=event.target as Node;
      if(!panel.current?.contains(target)&&!button.current?.contains(target))close();
    };
    const detect=()=>setExternalEntry([...document.querySelectorAll('[data-testid="accept.open"]')]
      .some(node=>!panel.current?.contains(node)&&node.getClientRects().length>0));
    const observer=new MutationObserver(detect);
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});
    detect();
    panel.current?.focus({preventScroll:true});
    document.addEventListener('keydown',esc,true);
    document.addEventListener('pointerdown',other);
    return ()=>{
      observer.disconnect();
      document.removeEventListener('keydown',esc,true);
      document.removeEventListener('pointerdown',other);
    };
  },[open]);

  // Resolve the current run on first open. Every later action is pinned to that run.
  async function load(action:string,initial=false){
    if(busy)return;
    const ticket=++sequence.current;
    setBusy(action);setError('');
    try{
      const next=await studioCall(projectId,action,selected?{runId:selected}:{}) as PipelineSnapshot;
      if(ticket!==sequence.current)return;
      if(!next||typeof next!=='object'||(next.projectId&&next.projectId!==projectId)||
         (selected&&next.runId!==selected))throw Error(bi('记录已变化，请重新打开。','Run changed. Reopen this panel.'));
      setScopeView(action==='checks.compute'&&!initial);
      setData(next);
    }catch{
      if(ticket===sequence.current){
        setData(selected?{runId:selected}:{});
        setScopeView(false);
        setError(bi('验证服务暂不可用，请稍后重试。','Verification unavailable. Try again later.'));
      }
    }finally{if(ticket===sequence.current)setBusy('');}
  }

  const {scope,checks,review,pr,red,green,deploy,device}=data;
  const state=statusText(checks?.state);
  const stale=!!(checks?.candidateSha&&data.candidateSha&&checks.candidateSha!==data.candidateSha)||
    ['STALE','已过期','PR_CHANGED'].includes(checks?.state||'');
  const badRed=['环境错误','UNAVAILABLE','ENVIRONMENT_ERROR'].includes(red?.status||'');
  const verdict=(name:'visual'|'tdd'|'contract')=>statusText(scopeView ? scope?.[name] :
    stale ? 'STALE' : name==='tdd'&&badRed?'UNVERIFIED':checks?.[name]);
  const reason=scope?.reason || (typeof checks?.visual==='object' && checks.visual.reason) || undefined;
  const themes=scope?.themes;
  const blocker=pr?.blocker || scope?.blockers?.[0];
  const merged=!!pr?.state&&['merged','already-merged','已合入'].includes(pr.state);
  const canAccept=!!selected&&merged&&deploy?.canAccept===true&&deploy.verified!==false&&!!(deploy.sha||deploy.commit)&&!!deploy.build&&
    ['PASS','通过'].includes(deploy.smoke||'')&&!stale;
  const action=(key:string,label:string,available=true,onClick?:()=>void)=>{
    const disabled=!!busy||!available||!projectId;
    return h('button',{key,type:'button','data-testid':key,disabled,onClick:onClick||(()=>load(key==='evidence.audit'?'checks.verify':key)),
      style:{...control,opacity:disabled&&busy!==key?0.52:1,cursor:disabled?'default':'pointer',
        ...(busy===key||key==='accept.open'&&available?{background:'var(--db-focus-muted)',color:'var(--db-focus-accent)'}:{})}},label);
  };
  const group=(...children:React.ReactNode[])=>h('div',{style:{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',
    columnGap:22,rowGap:7,padding:'12px 0',borderTop:'1px solid var(--db-focus-border)'}},...children);
  const title=bi('交付核验','Delivery checks');
  const fixed:React.CSSProperties={position:'fixed',right:20,zIndex:48,color:'var(--ink,CanvasText)',
    background:'var(--db-focus-surface)',border:'1px solid var(--db-focus-border)',boxShadow:'0 5px 22px #1218271a'};
  return h(React.Fragment,null,
    h('button',{ref:button,type:'button','data-testid':'pipeline.open','aria-label':title,'aria-expanded':open,'aria-controls':open?id:undefined,
      onClick:()=>{if(open)close();else{setOpen(true);void load('checks.compute',true);}},
      style:{...control,...fixed,...line,bottom:18,padding:'8px 13px',borderRadius:22}},
      h('svg',{width:16,height:16,viewBox:'0 0 20 20',fill:'none',stroke:'var(--db-focus-accent)',strokeWidth:1.6,
        strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
        h('path',{d:'M2 6l2 2 4-5m3 3h7M2 14l2 2 4-5m3 3h7'})),title),
    open&&h('aside',{ref:panel,id,tabIndex:-1,'aria-label':title,'aria-busy':!!busy,
      style:{...fixed,bottom:65,width:'min(440px, calc(100vw - 40px))',boxSizing:'border-box',borderRadius:17,
        padding:'14px 17px',fontSize:12,lineHeight:'18px',maxHeight:'calc(100dvh - 84px)',overflowY:'auto',
        overscrollBehavior:'contain',boxShadow:'0 16px 50px #101a3326',outline:'none'}},
      h('header',{style:line},h('strong',{style:{fontSize:15}},title),
        h('span',{style:{...quiet,flex:1,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'},title:selected},
          data.title || selected || projectId),
        h('button',{type:'button','aria-label':bi('关闭','Close'),style:{...control,padding:'2px 7px',fontSize:17,border:'none'},onClick:close},'×')),
      h('div',{style:{display:'flex',gap:6,flexWrap:'wrap',margin:'12px 0'}},
        action('checks.compute',bi('影响范围','Scope')),action('checks.verify',bi('复核证据','Verify')),
        isTest?action('evidence.audit',bi('环境核对','Devices')):action('review.audit',bi('独立评审','Review')),
        !isTest&&action('pipeline.sync',bi('同步 PR','Sync PR'),!!selected)),
      h('div',{role:'status',style:{...quiet,overflowWrap:'anywhere',marginBottom:8}},
        busy?bi('正在核对…','Checking…'):error||data.message||(!selected?bi('暂无可核对的运行记录。','No run available.'):'')),
      group(
        field('checks.tdd','TDD',verdict('tdd')),field('checks.contract',bi('接口契约','Contract'),verdict('contract')),
        field('checks.visual',bi('视觉差异','Visual'),verdict('visual')),
        field('checks.themes',bi('主题','Themes'),themes?.includes('light')&&themes.includes('dark')?
          bi('深色和浅色','Light and dark'):themes?.join(' / ')),
        field('checks.reason',bi('影响','Impact'),reason),field('checks.state',bi('证据','Evidence'),stale?statusText('STALE'):state)),
      (isTest||red||green)&&group(
        field('checks.red',bi('基线','Baseline'),statusText(red?.status)),
        field('checks.green',bi('候选','Candidate'),statusText(green?.status)),
        field('checks.redCase',bi('红灯用例','Red case'),red?.caseId),
        field('checks.greenCase',bi('绿灯用例','Green case'),green?.caseId),
        field('checks.redActual',bi('原实际值','Before'),red?.actual),
        field('checks.greenActual',bi('新实际值','After'),green?.actual)),
      isTest?group(field('device.actual',bi('执行环境','Runtime'),statusText(device?.actual)),
        field('device.coverage',bi('覆盖','Coverage'),statusText(device?.status))):
        group(field('review.status',bi('独立评审','Review'),statusText(review?.status)),
          field('review.candidate',bi('待审提交','Candidate'),review?.candidate||data.candidateSha),
          field('pr.head',bi('分支头','PR head'),pr?.head),field('pr.state',pr?.number?'PR #'+pr.number:'PR',statusText(pr?.state)),
          field('merge.count',bi('合入次数','Merges'),data.mergeCount),field('human.premerge',bi('合入前验收','Pre-merge trials'),data.premergeCount),
          field('task.state',bi('责任任务','Task'),data.taskState?statusText(data.taskState):undefined),
          field('pr.blocker',bi('阻塞','Blocked by'),blocker?statusText(blocker):undefined)),
      !isTest&&group(field('deploy.sha',bi('合入提交','Merged commit'),deploy?.sha||deploy?.commit),
        field('deploy.build',bi('运行构建','Build'),deploy?.build),
        field('deploy.state',bi('版本核对','Version'),statusText(deploy?.state||deploy?.status)),
        field('deploy.smoke',bi('冒烟检查','Smoke'),statusText(deploy?.smoke)),
        field('deploy.status',bi('部署','Deploy'),statusText(deploy?.status))),
      h('footer',{style:{display:'flex',gap:6,flexWrap:'wrap',borderTop:'1px solid var(--db-focus-border)',paddingTop:12}},
        isTest?action('checks.approve',bi('验证环境','Verify environment'),!!data.canApprove&&!stale,()=>load('checks.verify')):
          action('merge.submit',merged?bi('已合入','Merged'):bi('核对合入','Check merge'),
            !!data.canMerge&&checks?.eligible===true&&!blocker&&!stale&&!merged&&!badRed&&!!selected,()=>load('pipeline.sync')),
        !isTest&&action('deploy.verify',bi('核对部署','Verify build'),!!selected&&merged),
        !isTest&&action('deploy.retry',bi('重试部署','Retry deploy'),!!selected&&deploy?.canRetry===true&&!stale),
        !isTest&&!externalEntry&&action('accept.open',bi('进入验收','Try build'),canAccept,()=>{
          if(!canAccept||!selected)return;
          close();
          if(onAccept)onAccept(selected);
          else window.dispatchEvent(new CustomEvent('devbaton:acceptance',{detail:{projectId,runId:selected}}));
        }))));
}

// Switching projects or runs must not carry forward a result or an in-flight callback.
export function PipelinePanel(props:PipelinePanelProps){
  return h(PipelineInspector,{...props,key:JSON.stringify([props.projectId,props.runId,props.view])});
}
