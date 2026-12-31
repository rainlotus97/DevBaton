import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {studioCall} from './QuickDiscussion';
import '../styles/acceptance.css';

type Props={projectId:string;runId:string;taskId?:string;close:()=>void;archive?:boolean;receipt?:string};
type Evidence={
  commit?:string; sourceSha?:string; digest?:string; smoke?:string; pr?:number; environment?:string;
};
type Archive={
  build:string; rounds:number; originalPr?:number; actor?:string; at?:string; trialAt?:string;
  evidence?:Evidence; revision?:string; planHash?:string;
  cases?:{id:string;expected?:string;status?:string}[];
  checks?:{check:string;status:string;summary?:string}[];
  history?:{receipt:string;build:string;feedback?:string}[];
};
type Result={
  runId?:string; taskId?:string; tasks?:{id:string;title:string}[];
  verified:boolean; build?:string; receipt?:string; version?:number; url?:string; round?:number;
  status:string; trial?:boolean; previous?:string; error?:string;
  evidence?:Evidence; archive?:Archive;
  repair?:{count:number;feedback?:string;thread?:string;owner?:string;round?:number};
};
type Action='open'|'trial'|'archive'|'confirm'|'return';

const icons={
  exit:'M6 6l12 12M6 18 18 6',back:'M8 5 3 10l5 5M3 10h11a6 6 0 0 1 6 6v2',
  tick:'m5 12 4 4 10-10',open:'M14 4h6v6m0-6L10 14M11 5H4v15h15v-7',
  proof:'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h5',
  screen:'M3 4h18v13H3z M12 17v3m-4 0h8',next:'m9 6 6 6-6 6',
  retry:'M20 10a8 8 0 1 0-1 7M20 4v6h-6'
};
function Glyph({name}:{name:keyof typeof icons}){
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]}/></svg>;
}

function environmentURL(value?:string){
  if(!value)return;
  try{
    const url=new URL(value);
    if(url.username||url.password||url.origin===location.origin)return;
    if(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port)return url;
  }catch{}
}
function readTheme(){
  const active=document.querySelector<HTMLElement>('.fb-root')?.dataset.appearance;
  if(active)return active;
  try{return localStorage.getItem('devbaton.factory.theme')||localStorage.getItem('devbaton.theme')||'auto'}
  catch{return 'auto'}
}
function EvidencePane({result:r}:{result:Result}){
  const item=r.archive;
  const data=item?.evidence||r.evidence;
  return <div className="ea-reading" tabIndex={0}>
    {item&&<div className="ea-banner">
      <strong data-testid="archive.state">已归档</strong>
      <span>构建 <b data-testid="archive.build">{item.build}</b></span>
      <span>共 <b data-testid="archive.rounds">{item.rounds}</b> 轮</span>
      <span>原始 PR #<b data-testid="archive.originalPr">{item.originalPr??'—'}</b></span>
      {item.actor&&<span>验收人 {item.actor}</span>}
      {item.at&&<time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>}
    </div>}
    <h3>部署凭据</h3>
    <dl>
      <dt>构建编号</dt><dd data-testid="evidence.build">{item?.build||r.build||'—'}</dd>
      <dt>验收环境</dt><dd>{data?.environment||'—'}</dd>
      <dt>冒烟测试</dt><dd>{data?.smoke||'—'}</dd>
      <dt>变更请求</dt><dd>{data?.pr?'#'+data.pr:'—'}</dd>
      <dt>候选提交</dt><dd><code>{data?.sourceSha||'—'}</code></dd>
      <dt>合入提交</dt><dd><code>{data?.commit||'—'}</code></dd>
      <dt>产物摘要</dt><dd><code>{data?.digest||'—'}</code></dd>
      {item?.trialAt&&<><dt>体验时间</dt><dd>{new Date(item.trialAt).toLocaleString()}</dd></>}
      {item?.planHash&&<><dt>计划指纹</dt><dd><code>{item.planHash}</code></dd></>}
    </dl>
    {!!item?.checks?.length&&<><h3>检查结果</h3>{item.checks.map((check,i)=><p key={i}><b>{check.check} · {check.status}</b> {check.summary}</p>)}</>}
    {!!item?.cases?.length&&<><h3>验收用例</h3>{item.cases.map((c,i)=><p key={i}><b>{c.id} {c.status}</b> {c.expected}</p>)}</>}
    {!!item?.history?.length&&<><h3>各轮记录</h3>{item.history.map((record,i)=><p key={i}>
      <b>第 {i+1} 轮 · 构建 {record.build}</b> {record.feedback}
    </p>)}</>}
  </div>;
}

// Remount on scope changes so no pending action can follow the user into another run.
export function EnvironmentAcceptance(props:Props){
  return <Acceptance key={JSON.stringify([props.projectId,props.runId,props.taskId,props.archive,props.receipt])} {...props}/>;
}

function Acceptance({projectId,runId,taskId,close,archive,receipt}:Props){
  const [result,setResult]=useState<Result>();
  const [choice,setChoice]=useState<{id:string;title:string}>();
  const [error,setError]=useState('');
  const [action,setAction]=useState<Action>();
  const [evidence,inspect]=useState(!!archive);
  const [writing,write]=useState(false);
  const [note,edit]=useState('');
  const [theme]=useState(readTheme);
  const [navHeight,setNavHeight]=useState<number>();
  const area=useRef<HTMLDivElement>(null);
  const frame=useRef<HTMLIFrameElement>(null);
  const active=useRef(0);
  const inFlight=useRef(false);
  const ready=result?.verified===true&&!!result.receipt&&!!result.taskId&&result.version!=null;
  const link=ready?environmentURL(result?.url):undefined;
  const decided=!!result?.archive||result?.status==='已归档'||result?.status==='已打回';
  const conflict=error.includes('决定冲突')?'决定冲突':error.includes('版本冲突')?'版本冲突':'';
  const status=conflict||result?.status||(error?'读取失败':'正在核对环境');
  const eligible=!!ready&&!decided&&!conflict&&['待体验','已体验'].includes(status);
  const trial=eligible&&result?.trial===true&&status==='已体验';
  const transfer=action==='confirm'||action==='return';
  const canExit=!transfer;
  const repairCount=result?.repair?.count??0;
  const archiveCount=result?.archive?1:0;
  const dismiss=()=>{
    if(!canExit)return;
    window.dispatchEvent(new CustomEvent('devbaton:acceptance-state',{detail:{
      projectId,runId,taskId:result?.taskId||taskId,status,repairCount,archiveCount
    }}));
    close();
  };

  const request=async(kind:Action,selected?:string)=>{
    if(inFlight.current)return;
    const read=kind==='open'||kind==='archive';
    if(!read&&!ready)return;
    if(!runId){setError('当前没有可验收的运行，请先选择一项交付。');return}
    const target=selected||result?.taskId||choice?.id||taskId;
    const nonce=++active.current;
    inFlight.current=true;
    setAction(kind);
    setError('');
    try{
      const next=await studioCall<Result>(projectId,'accept.'+kind,{
        runId,taskId:target,...(kind!=='open'?{receipt:result?.receipt||receipt,version:result?.version}:{}),
        ...(kind==='return'?{note:note.trim()}:{})
      });
      if(nonce!==active.current)return;
      if(next.error)throw Error(next.error);
      if(kind==='archive'&&next.archive&&(result?.receipt||receipt)&&next.receipt!==(result?.receipt||receipt))throw Error('版本冲突');
      if((next.runId&&next.runId!==runId)||(target&&next.taskId&&target!==next.taskId)||
        (!read&&next.verified&&(next.receipt!==result?.receipt||String(next.build)!==String(result?.build)))||
        (next.archive&&next.build&&String(next.archive.build)!==String(next.build)))throw Error('版本冲突');
      // A confirmed trial may refresh the service version without changing the
      // deployment. Keep the same iframe and its component state in that case.
      setResult(!read&&next.verified&&next.receipt===result?.receipt?{...next,url:result?.url}:next);
      if(kind!=='trial'){
        write(false);edit('');
        inspect(!!next.archive||kind==='archive');
      }
    }catch(err){
      if(nonce!==active.current)return;
      const message=err instanceof Error?err.message:'暂时无法读取验收环境';
      setError(message);
      if(/决定冲突|版本冲突/.test(message))write(false);
    }finally{
      if(nonce===active.current){setAction(undefined);inFlight.current=false}
    }
  };
  useLayoutEffect(()=>{
    const host=area.current!;
    const previous=document.activeElement as HTMLElement|null;
    const others=Array.from(document.body.children).filter((x):x is HTMLElement=>x instanceof HTMLElement&&x!==host);
    const restore=others.map(node=>node.inert);
    others.forEach(node=>node.inert=true);
    const navigation=document.querySelectorAll<HTMLElement>('nav,header,[role=navigation],#top,.fb-head');
    setNavHeight(Array.from(navigation).reduce((height,node)=>height+node.offsetHeight,0));
    host.focus({preventScroll:true});
    return ()=>{
      others.forEach((node,i)=>node.inert=restore[i]);
      previous?.focus({preventScroll:true});
    };
  },[]);
  useEffect(()=>{
    void request(archive?'archive':'open');
    return ()=>{active.current++;inFlight.current=false};
  },[]);
  useEffect(()=>{
    if(!link||!eligible||trial||action||writing)return;
    const receive=(event:MessageEvent)=>{
      if(event.origin!==link.origin||event.source!==frame.current?.contentWindow||
        event.data?.type!=='devbaton:trial'||event.data.receipt!==result?.receipt)return;
      void request('trial');
    };
    window.addEventListener('message',receive);
    return ()=>window.removeEventListener('message',receive);
  },[link?.origin,eligible,trial,action,writing,result]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.isComposing||e.defaultPrevented||e.key!=='Escape')return;
      e.preventDefault();
      if(writing)write(false);
      else if(evidence&&!decided)inspect(false);
      else dismiss();
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  });

  const title=choice?.title||result?.taskId||taskId||projectId;
  return createPortal(<div ref={area} className="ea-root" role="dialog" aria-modal="true" aria-label="最终验收" tabIndex={-1} data-appearance={theme}>
    <div className="ea-heading">
      <div className="ea-context">
        <button type="button" className="ea-icon" data-testid="accept.exit" aria-label="退出验收" onClick={dismiss} disabled={!canExit}><Glyph name="exit"/></button>
        <div><small>最终验收　/　{projectId}</small><h2>{title}</h2></div>
      </div>
      {result?.build&&<div className="ea-build">
        <span>构建 <b data-testid="accept.build">{result.build}</b></span>
        <span>第 <b data-testid="trial.count">{result.round??1}</b> 轮</span>
        {result.evidence?.pr&&<span>PR #{result.evidence.pr}</span>}
      </div>}
      <span className="ea-space"/>
      {eligible&&<div className="ea-tabs" role="group" aria-label="切换视图">
        <button type="button" data-testid="accept.trial" aria-pressed={!evidence} onClick={()=>inspect(false)}><Glyph name="screen"/>亲自体验</button>
        <button type="button" data-testid="accept.evidence" aria-pressed={evidence} onClick={()=>inspect(true)}><Glyph name="proof"/>验收证据</button>
      </div>}
    </div>
    {result?.previous&&<div className="ea-feedback"><b>上轮反馈</b><span data-testid="accept.previous" title={result.previous}>{result.previous}</span></div>}
    <div className="ea-body">
      {result?.tasks?.length?<div className="ea-pick">
        <h3>选择要验收的任务</h3>
        {result.tasks.map(t=><button type="button" key={t.id} disabled={!!action} onClick={()=>{setChoice(t);void request(archive?'archive':'open',t.id)}}>
          <code>{t.id}</code><span>{t.title}</span><Glyph name="next"/>
        </button>)}
      </div>:decided&&result?.archive?<EvidencePane result={result}/>:result?.status==='已打回'?<div className="ea-message">
        <Glyph name="back"/><h3>已打回原任务</h3>
        <p data-testid="repair.feedback">{result.repair?.feedback}</p>
        {result.repair?.owner&&<small>负责人 {result.repair.owner}　·　第 {result.repair.round} 轮</small>}
      </div>:eligible&&result?<>
        {link?<iframe key={result.receipt} ref={frame} title="验收环境" data-testid="trial.frame" src={link.href}
          onLoad={()=>frame.current?.contentWindow?.postMessage({type:'devbaton:environment',receipt:result.receipt,build:result.build},link.origin)}
          sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" hidden={evidence||writing}/>:
          !evidence&&!writing&&<div className="ea-message"><h3>无法嵌入当前环境</h3><p>请核对部署地址，或在已连接的验收环境中体验后登记。</p></div>}
        {evidence&&!writing&&<EvidencePane result={result}/>}
        {writing&&<div className="ea-form">
          <h3>打回修改</h3>
          <p>反馈将回到原任务。已合入的提交会保留，修复将在下一轮继续。</p>
          <textarea data-testid="return.note" autoFocus rows={6} maxLength={8192} value={note} aria-label="返修反馈" placeholder="遇到了什么问题？期望看到什么结果？" disabled={transfer} onChange={e=>edit(e.target.value)}/>
          <div><button type="button" disabled={transfer} onClick={()=>write(false)}>取消</button>
            <button type="button" data-testid="return.submit" className="ea-primary" disabled={!note.trim()||!!action} onClick={()=>request('return')}>提交反馈</button></div>
        </div>}
      </>:<div className="ea-message">
        <Glyph name="proof"/><h3>{status}</h3>
        {!action&&<p>{conflict?'该构建已有更新。请重新读取最新状态。':error||'没有匹配的已验证构建。本次没有提交决定。'}</p>}
      </div>}
    </div>
    <div className="ea-actions">
      <span className="ea-status" role="status" data-ready={trial||!!result?.archive}>
        <i/><span data-testid="accept.status">{eligible?<span data-testid="trial.state">{status}</span>:status}</span>
      </span>
      <span className="ea-sr" data-testid="layout.navigationHeight">{navHeight}</span>
      <span className="ea-sr">返修 <span data-testid="repair.count">{repairCount}</span> · 归档 <span data-testid="archive.count">{archiveCount}</span></span>
      {error&&(eligible||decided)&&<span className="ea-error" role="alert">{error}</span>}
      {link&&eligible&&!writing&&<a href={link.href} target="_blank" rel="noopener noreferrer" title="在新窗口体验" aria-label="在新窗口体验"><Glyph name="open"/></a>}
      <span className="ea-space"/>
      {decided?<>{result?.archive&&<button type="button" disabled={!!action} data-testid="archive.open" onClick={()=>request('archive')}><Glyph name="proof"/>读取归档</button>}
        <button type="button" className="ea-primary" onClick={dismiss}>完成</button></>:
        !writing&&!result?.tasks&&<>
          {!eligible&&<button type="button" disabled={!!action} onClick={()=>request(archive?'archive':'open')}><Glyph name="retry"/>重新读取</button>}
          {eligible&&!trial&&<button type="button" data-testid="trial.record" disabled={!!action} onClick={()=>request('trial')}>我已体验</button>}
          {eligible&&<button type="button" data-testid="accept.return" disabled={!!action} onClick={()=>{setError('');write(true)}}><Glyph name="back"/>打回修改</button>}
          <button type="button" className="ea-primary" data-testid="accept.confirm" disabled={!trial||!!action} onClick={()=>request('confirm')}><Glyph name="tick"/>确认归档</button>
        </>}
    </div>
  </div>,document.body);
}
export default EnvironmentAcceptance;
