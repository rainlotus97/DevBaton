import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {StudioSelect} from './StudioControls';
import '../styles/discussion.css';
import {useStudioRoles,preferredEngine,modelSummary,type Invocation} from '../lib/studioRoles';

type RefFile={id:string;mime:string;size:number;name:string};
type Msg={seq:number;invocation?:Invocation;role:string;text:string;files:RefFile[]};
type Talk={model?:string;updatedAt?:number;seq?:number;id:string;title:string;version:number;draft:string;engine:string;thread?:string;
  files:RefFile[];messages:Msg[];progress?:string[];status:string;error?:string};
export type Opening={projectId:string;projectLabel?:string;history?:boolean;text?:string;files?:File[];session?:string};
export const engines=[{label:'Codex',value:'codex'},{label:'AGY',value:'agy'},
  {label:'Claude Code',value:'claude'},{label:'自管模型',value:'harness'}];
export async function studioCall<T>(projectId:string,action:string,args:object={}):Promise<T>{
  const response=await fetch('/studio/project',{method:'POST',headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
    body:JSON.stringify({projectId,action,args}),signal:AbortSignal.timeout(40000)});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'项目服务暂不可用');
  return data;
}
// Hold only the unacknowledged edit in this tab. Never put file bytes or a
// recognised credential into browser storage, even during the debounce window.
const sensitive=/data:[^\s,]{0,120};base64,|\b(?:api[_-]?key|access[_-]?token|authorization|password)\s*["']?\s*[:=]|\bbearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{18,}|-----BEGIN [\w ]*PRIVATE KEY-----/i;
function cacheDraft(key:string,s:Talk,value:string){
  try{
    if(value===s.draft||sensitive.test(value)||value.length>131072)sessionStorage.removeItem(key+s.id);
    else sessionStorage.setItem(key+s.id,JSON.stringify({version:s.version,value}));
  }catch{/* The service still saves the draft if storage is unavailable. */}
}
function readDraft(key:string,s:Talk){
  try{
    const entry=JSON.parse(sessionStorage.getItem(key+s.id)||'null');
    if(typeof entry?.value==='string'&&entry.value!==s.draft)return entry as {version:number;value:string};
  }catch{}
}
function FileChip({projectId,id,file,remove,reuse,recent}:{projectId:string;id:string;file:RefFile;remove?:()=>void;reuse?:()=>void;recent?:boolean}){
  const [src,setSrc]=useState(''),[zoom,setZoom]=useState(false);
  useEffect(()=>{
    if(!file.mime.startsWith('image/'))return;
    let url='',alive=true;
    fetch('/studio/preview',{method:'POST',headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
      body:JSON.stringify({projectId,id,fileId:file.id})}).then(async r=>{
        if(!r.ok)return;
        const blob=await r.blob();if(alive)setSrc(url=URL.createObjectURL(blob));
      }).catch(()=>{});
    return ()=>{alive=false;if(url)URL.revokeObjectURL(url)};
  },[projectId,id,file.id]);
  return <span className="qd-file" title={file.name}>
    {src&&<button onClick={()=>setZoom(true)} aria-label="预览图片"><img src={src} alt={file.name}/></button>}
    <span data-testid={remove?'talk.file':recent?'message.file':undefined}>{file.name}</span>
    {remove&&<button onClick={remove} aria-label="移除附件">×</button>}
    {reuse&&<button onClick={reuse} data-testid={recent?'file.previous':undefined} aria-label={'再次引用 '+file.name}><span data-testid={recent?'file.relink':undefined}>再次引用</span></button>}
    {zoom&&<button autoFocus onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setZoom(false)}}} className="qd-zoom" aria-label="关闭预览" onClick={()=>setZoom(false)}><img src={src} alt={file.name}/></button>}
  </span>;
}

// Discover only when the user asks. A catalogue is never a paid connection test.
export function ModelMenu({projectId,engine,model,select,disabled=false,compact=false}:{
  projectId:string;engine:string;model:string;select:(value:string)=>void;disabled?:boolean;compact?:boolean}){
  const [models,set]=useState<string[]>(),[loading,wait]=useState(false);
  const request=useRef(0);
  useEffect(()=>{request.current++;set(undefined);wait(false)},[engine,projectId]);
  if(!['codex','agy','agy-cli'].includes(engine))return null;
  const load=async()=>{
    const id=++request.current;
    wait(true);
    try{
      const list=await studioCall<string[]>(projectId,'native.models',{engine});
      if(id===request.current)set(Array.isArray(list)?list:[]);
    }catch{if(id===request.current)set([])}
    finally{if(id===request.current)wait(false)}
  };
  return <div className="sr-catalogue">
    {models?.length?<StudioSelect label="本机型号清单" value={model} disabled={disabled}
      items={[{value:'',label:'默认型号'},...models.map(value=>({value,label:value}))]} onChange={select}/>:
    <button type="button" title="只读取本机型号清单" data-testid="models.catalogue" disabled={disabled||loading} onClick={load}>
      {loading?'读取中…':models?'重新读取':compact?model||'选择型号':'查看清单'}</button>}
  </div>;
}

const scratch='~new';
function hasContent(s:Talk){
  return !!(s.thread||s.files.length||s.draft.trim()||s.status==='running'||s.messages?.length||s.seq||s.error);
}
const caption=(s:Talk)=>((s.title!=='新讨论'&&s.title)||s.messages?.find(m=>m.role==='user')?.text||s.draft.trim()||s.files[0]?.name||'新的讨论').replace(/\s+/g,' ').slice(0,62);
function stamp(t?:number){
  if(!t)return '';
  const now=new Date(),d=new Date(t);
  return d.toDateString()===now.toDateString()?d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):d.toLocaleDateString('zh-CN',{month:'short',day:'numeric'});
}
const paths={
 close:'M6 6l12 12M18 6 6 18',up:'M12 20V4M5 11l7-7 7 7',add:'M5 12h14M12 5v14',
 wide:'M14 4h6v6m0-6-7 7M4 14v6h6m-6 0 7-7',small:'M14 4v6h6m-6 0 7-7M4 14h6v6m0-6-7 7',
 edit:'M14 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-7M17 4l3 3m-9 8-3 1 1-4 9-9 3 3z',
 history:'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3.5 2',side:'M3 5h18v14H3zM9 5v14',
 project:'M3 6a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
 chat:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2z',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',stop:'M6 6h12v12H6z'
};
function Glyph({name}:{name:keyof typeof paths}){
 return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" strokeWidth="1.7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" fill={name==='stop'?'currentColor':'none'}><path d={paths[name]}/></svg>
}
export function QuickDiscussion({opening,close,plan}:{opening:Opening;close:()=>void;plan:(s:Talk)=>void}){
  const {projectId}=opening;
  const {planner}=useStudioRoles(projectId);
  const [solo,onlyLead]=useState(false);
  const [override,selectModel]=useState<string>();
  const role=useRef(planner);role.current=planner;
  const consult=!!planner.enabled&&!!planner.members?.length;
  const activeKey='db.openTalk.'+projectId,widthKey='db.wide.'+projectId,draftKey='db.talkDraft.'+projectId+'.';
  const follow=useRef(true),blocks=useRef(0),generation=useRef(0);
  const [uploadStatus,setUploadStatus]=useState('');
  const [sent,setSent]=useState(0),[created,setCreated]=useState(0);
  const [recovery,setRecovery]=useState<string>();
  const [row,setRow]=useState<Talk>(),[list,setList]=useState<Talk[]>([]);
  // Only a reload resumes an open window's size. A fresh launcher always starts compact.
  const [expanded,expand]=useState(()=>!!opening.history||!!sessionStorage.getItem(activeKey)&&sessionStorage.getItem(widthKey)==='1');
  const keepSmall=useRef(false),priorCount=useRef(0),log=useRef<HTMLDivElement>(null);
  const [composing,setComposing]=useState(false);
  const [side,showSide]=useState(true),[query,filter]=useState('');
  const surface=useRef<HTMLElement>(null),closing=useRef(false);
  const [dragging,drag]=useState(false);
  const theme=document.querySelector<HTMLElement>('.fb-root')?.dataset.appearance||localStorage.getItem('devbaton.theme')||'auto';
  const label=opening.projectLabel||document.querySelector('.fb-head [role=combobox] span')?.textContent||projectId;
  const [draft,setDraft]=useState(''),[error,fail]=useState(''),[pending,pendingSet]=useState(false);
  const input=useRef<HTMLTextAreaElement>(null),upload=useRef<HTMLInputElement>(null),end=useRef<HTMLDivElement>(null);
  const current=useRef<Talk|undefined>(undefined),latest=useRef(''),queue=useRef(Promise.resolve()),mounted=useRef(false);
  const call=<T,>(act:string,args:object={})=>studioCall<T>(projectId,act,args);
  const running=row?.status==='running';
  const text=(s:string)=>{
    latest.current=s;setDraft(s);
    if(current.current)cacheDraft(draftKey,current.current,s);
  };
  function update(s:Talk,reset=false){
    current.current=s;if(!mounted.current)return;
    setRow(s);
    if(reset){latest.current=s.draft;setDraft(s.draft)}
    else cacheDraft(draftKey,s,latest.current);
    setList(old=>[s,...old.filter(v=>v.id!==s.id&&v.id!==scratch)]);
  }
  function enqueue(fn:()=>Promise<void>,block=true){
    if(block){blocks.current++;pendingSet(true)}
    const task=queue.current.then(async()=>{if(!mounted.current)return;fail('');await fn()});
    queue.current=task.catch(e=>fail(String(e.message||e))).finally(()=>{
      if(block&&--blocks.current===0)pendingSet(false);
    });
  }
  async function flush(requireSession=false){
    let s=current.current;
    if(!s)throw Error('会话不可用');
    if(s.id===scratch){
      if(!requireSession&&!latest.current.trim())return s;
      const saved=await call<Talk>('talk.create',{engine:s.engine,model:s.model});
      if(!mounted.current)return saved;
      sessionStorage.setItem(activeKey,saved.id);
      update(saved);sessionStorage.removeItem(draftKey+scratch);
      s=saved;
    }
    if(s.draft===latest.current||s.status==='running')return s;
    const saved=await call<Talk>('talk.save',{id:s.id,version:s.version,draft:latest.current});update(saved);return saved;
  }
  async function choose(id?:string,engine?:string){
    if(current.current)await flush();
    const fresh:Talk={id:scratch,engine:preferredEngine(engine,current.current?.engine,sessionStorage.getItem(activeKey+'.engine'),role.current.provider),
      version:0,status:'idle',messages:[],title:'新讨论',draft:'',files:[]};
    const s=id&&id!==scratch?await call<Talk>('talk.get',{id}):fresh;
    if(!mounted.current)return;
    sessionStorage.setItem(activeKey,s.id);
    sessionStorage.setItem(activeKey+'.engine',s.engine);
    if(mobileHistory()&&current.current)showSide(false);
    setSent(0);selectModel(undefined);
    if(!id)setCreated(1);
    const patch=readDraft(draftKey,s);
    // A previous reply may already be long. Reopening via Space should still land
    // in a small window until the next turn, unless resuming a specific session.
    priorCount.current=!current.current&&!opening.session?s.messages.length:0;
    follow.current=true;keepSmall.current=false;setRecovery(undefined);
    update(s,true);
    if(patch&&s.status!=='running'&&patch.version===s.version)text(patch.value);
    else if(patch)setRecovery(patch.value);
    else cacheDraft(draftKey,s,s.draft);
    requestAnimationFrame(()=>input.current?.focus());
  }
  async function attach(files:File[]){
    let s=await flush(true);
    try{for(const [index,file] of files.entries()){
      setUploadStatus('正在保存附件 '+(index+1)+' / '+files.length+' · '+file.name);
      if(file.size>15*1024*1024)throw Error('单轮附件不能超过 15 MiB');
      const res=await fetch('/studio/file',{method:'POST',signal:AbortSignal.timeout(60000),headers:{'X-UIForge-Inbox':'1','Content-Type':'application/octet-stream',
        'X-Project':encodeURIComponent(projectId),'X-Session':s.id,'X-Version':String(s.version),'X-Name':encodeURIComponent(file.name)},body:file});
      const updated=await res.json();if(!res.ok)throw Error(updated.error||'附件保存失败');
      update(s=updated);
    }}finally{setUploadStatus('')}
  }
  function remove(id:string){enqueue(async()=>{
    const s=await flush();
    update(await call<Talk>('talk.save',{id:s.id,version:s.version,fileIds:s.files.filter(f=>f.id!==id).map(f=>f.id)}));
  })}
  function reuse(id:string){enqueue(async()=>{
    const s=await flush();
    update(await call<Talk>('talk.save',{id:s.id,version:s.version,fileIds:[...s.files.map(f=>f.id),id]}));
  })}
  function mobileHistory(){return window.innerWidth<820}
  async function morph(reverse=false,from?:DOMRect){
    const el=surface.current;
    if(!el||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const box=el.getBoundingClientRect();
    const start=from||document.querySelector('.db-dock')?.getBoundingClientRect();
    if(!start?.width||!box.width)return;
    const x=start.left+start.width/2-box.left-box.width/2,y=start.top+start.height/2-box.top-box.height/2;
    const h=Math.max(0,(box.height-start.height)/2),w=Math.max(0,(box.width-start.width)/2);
    const frames=[{transform:'translate('+x+'px,'+y+'px)',clipPath:'inset('+h+'px '+w+'px round 24px)',opacity:.18},
      {transform:'translate(0,0)',clipPath:'inset(0 0 round '+(el.classList.contains('expanded')?'0':'22px')+')',opacity:1}];
    const anim=el.animate(reverse?frames.reverse():frames,{duration:reverse?220:390,easing:reverse?'cubic-bezier(.4,0,.85,.6)':'cubic-bezier(.18,.82,.24,1)',fill:reverse?'forwards':'none'});
    await anim.finished.catch(()=>{});
  }
  useLayoutEffect(()=>{
    void morph();
    const origin=document.activeElement as HTMLElement|null;
    return ()=>{if(origin?.isConnected)origin.focus({preventScroll:true})};
  },[]);
  function dismiss(){
    if(closing.current)return;
    closing.current=true;
    enqueue(async()=>{
      try{if(current.current)await flush()}catch(e){closing.current=false;throw e}
      sessionStorage.removeItem(activeKey);sessionStorage.removeItem(widthKey);
      surface.current?.parentElement?.classList.add('closing');
      await morph(true);close();
    });
  }
  function toggle(manual=true){
    const rect=surface.current?.getBoundingClientRect();
    if(!manual)follow.current=true;
    keepSmall.current=expanded;
    if(!expanded)showSide(!mobileHistory());
    expand(!expanded);
    requestAnimationFrame(()=>{
      void morph(false,rect);
      if(manual)input.current?.focus({preventScroll:true});
      else if(log.current)log.current.scrollTop=log.current.scrollHeight;
    });
  }
  useEffect(()=>{
    mounted.current=true;
    const token=++generation.current;
    enqueue(async()=>{
      if(generation.current!==token)return;
      const rows=(await call<Talk[]>('talk.list')).filter(hasContent);setList(rows);
      const savedId=sessionStorage.getItem(activeKey);
      const unfinished=rows.find(s=>s.draft||s.files.length||s.status==='running');
      const previous=rows.find(s=>s.id===sessionStorage.getItem(activeKey));
      const target=opening.session||(opening.text||opening.files?.length?undefined:
        savedId===scratch?scratch:previous?.id||unfinished?.id||rows[0]?.id);
      await choose(target);
      if(opening.text){text(opening.text);await flush()}
      if(opening.files?.length)await attach(opening.files);
    });
    return ()=>{mounted.current=false};
  },[projectId]);
  useEffect(()=>{
    if(!row||running||draft===row.draft)return;
    const t=setTimeout(()=>enqueue(async()=>{await flush()},false),230);
    return ()=>clearTimeout(t);
  },[draft,row?.id,running]);
  useEffect(()=>{
    const busy=!!draft||list.some(s=>s.status==='running'||s.files.length||s.draft);
    window.dispatchEvent(new CustomEvent('devbaton:busy',{detail:busy}));
  },[draft,list]);
  useEffect(()=>{
    if(!row||!running)return;
    let alive=true;
    let timer:ReturnType<typeof setTimeout>;
    const schedule=()=>{timer=setTimeout(()=>enqueue(async()=>{
      if(!alive||current.current?.id!==row.id||current.current.status!=='running')return;
      try{
        const next=await call<Talk&{unchanged?:boolean}>('talk.get',{id:row.id,ifVersion:current.current.version});
        if(!alive)return;
        if(next.unchanged)setRow(item=>item?.id===row.id?{...item,progress:next.progress}:item);
        else update(next,true);
      }finally{if(alive&&current.current?.status==='running')schedule()}
    },false),700)};
    schedule();
    return ()=>{clearTimeout(timer);alive=false};
  },[running,row?.id]);
  useLayoutEffect(()=>{
    if(!closing.current)sessionStorage.setItem(widthKey,expanded?'1':'0');
    const container=log.current;
    if(!container)return;
    const pin=()=>{if(follow.current)container.scrollTop=container.scrollHeight};
    pin();
    // The history column and wrapped lines settle after an expanded layout.
    const resize=new ResizeObserver(pin);
    resize.observe(container);
    for(const message of container.children)resize.observe(message);
    return ()=>resize.disconnect();
  },[expanded,row?.id,row?.messages.length,row?.progress?.length,running]);
  useLayoutEffect(()=>{
    if(!row||expanded||keepSmall.current||closing.current||composing||!input.current||!log.current)return;
    // Measure wrapped lines and the actual transcript, including attachments. Short replies
    // stay centred. A manually collapsed thread may scroll until the user expands it.
    const field=input.current,history=log.current;
    const line=parseFloat(getComputedStyle(field).lineHeight);
    const longDraft=!!draft&&!running&&field.scrollHeight>line*6.9;
    const longThread=row.messages.length>priorCount.current&&history.scrollHeight>history.clientHeight+1;
    if(longDraft||longThread)toggle(false);
  },[draft,row?.messages,running,expanded,composing]);
  useEffect(()=>{
    if(!running&&document.activeElement===document.body&&!closing.current)input.current?.focus({preventScroll:true});
  },[running]);
  // On reload the panel may mount before the underlying factory. Keep keyboard
  // focus inside the discussion even if a later render focuses a board control.
  useEffect(()=>{
    const fallback=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.isComposing||event.defaultPrevented||
        (event.target instanceof Element&&event.target.closest('.qd-layer,dialog[open],[role=listbox]')))return;
      event.preventDefault();dismiss();
    };
    window.addEventListener('keydown',fallback);
    return ()=>window.removeEventListener('keydown',fallback);
  });
  const roleModel=(row?.engine==='agy'?'agy-cli':row?.engine)===planner.provider?planner.model:'';
  const chosenModel=override??row?.model??roleModel;
  function send(){
    if(!row||running||pending||(!draft.trim()&&!row.files.length))return;
    enqueue(async()=>{const s=await flush();update(await call<Talk>('talk.send',{id:s.id,version:s.version,...(!s.thread&&chosenModel&&{model:chosenModel}),...(solo||!consult?{solo:true}:{consultants:planner.members})}),true);setSent(n=>n+1)});
  }
  const draftCount=list.filter(s=>(s.id===row?.id?draft:s.draft)||s.files.length).length;
  const lastFileMessage=React.useMemo(()=>row?.messages.slice().reverse().find(m=>m.role==='user'&&m.files.length),[row?.messages]);
  const threads=list.filter(t=>t.id!==scratch&&hasContent(t));
  const items=threads.filter(t=>caption(t).toLowerCase().includes(query.trim().toLowerCase()));
  const blank=!row?.messages.length&&!running;
  const engine=engines.find(e=>e.value===row?.engine)?.label;
  const title=row?.thread||row?.messages.length?caption(row):'需求讨论';
  const newChat=()=>enqueue(async()=>{filter('');await choose();input.current?.focus()});
  return <div className="qd-layer" data-theme={theme} onKeyDown={e=>{
      if(e.nativeEvent.isComposing||e.defaultPrevented)return;
      if(e.key==='Escape'){
        e.stopPropagation();
        if(expanded&&side&&mobileHistory())showSide(false);
        else dismiss();
      }
      if(e.key==='Tab'){
        const fields=Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),textarea:not(:disabled),input:not([hidden])')).filter(el=>el.offsetWidth);
        const start=fields[0],last=fields.at(-1);
        if(start&&last&&((e.shiftKey&&e.target===start)||(!e.shiftKey&&e.target===last))){e.preventDefault();(e.shiftKey?last:start).focus()}
      }
    }}
    onMouseDown={e=>{if(e.target===e.currentTarget)dismiss()}}>
    <section ref={surface} role="dialog" aria-modal="true" aria-label="需求讨论" className={'qd'+(expanded?' expanded':'')+(dragging?' dragging':'')}
      onDragOver={e=>{e.preventDefault();if(e.dataTransfer.types.includes('Files'))drag(true)}}
      onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))drag(false)}}
      onDrop={e=>{e.preventDefault();e.stopPropagation();drag(false);const fs=Array.from(e.dataTransfer.files);
        if(!running&&row&&fs.length)enqueue(()=>attach(fs))}}>
      {expanded&&side&&<aside className="qd-history">
        <div className="qd-brand"><svg viewBox="0 0 40 40" width="26" height="26" aria-hidden="true">
          <rect width="40" height="40" rx="11" fill="#18213a"/><g strokeLinecap="round" strokeWidth="6.2" fill="none">
          <path d="M8.5 21 16 28.5" stroke="#ffcb52"/><path d="M20 24.5 32 10.5" stroke="#fff"/><path d="M13 15 17.5 10" stroke="#ffcb52" strokeWidth="5"/></g>
        </svg>DevBaton<button aria-label="收起侧栏" onClick={()=>showSide(false)}><Glyph name="side"/></button></div>
        <button className="qd-new" data-testid="talk.new" disabled={pending} onClick={newChat}><Glyph name="edit"/>新建讨论</button>
        <label className="qd-search"><Glyph name="search"/><input value={query} onChange={e=>filter(e.target.value)} type="text" placeholder="搜索会话" aria-label="搜索会话"/></label>
        <div className="qd-project"><Glyph name="project"/><strong>{label}</strong><small>{threads.length}</small></div>
        <div className="qd-threads">{items.map(item=><button key={item.id} data-session={item.id}
          disabled={pending} aria-current={item.id===row?.id} onClick={()=>enqueue(()=>choose(item.id))}>
          <span>{caption(item)}</span><small>{item.status==='running'?'生成中':item.draft||item.files.length?'草稿':stamp(item.updatedAt)}</small></button>)}
          {!items.length&&<small className="qd-muted">{query?'没有匹配的会话':'讨论记录会保存在这里'}</small>}</div>
      </aside>}
      <div className="qd-main">
        <div className="qd-head">
          {expanded&&!side&&<button aria-label="展开侧栏" onClick={()=>showSide(true)}><Glyph name="side"/></button>}
          {!expanded&&<Glyph name="chat"/>}
          <strong title={title}>{title}</strong>
          {row&&/^[A-Za-z]{1,4}[-_]?\d{1,6}$/.test(row.id)&&<small data-testid="talk.currentId">{row.id}</small>}
          {(!expanded||!side)&&<small className="qd-project-name">{label}</small>}
          <span className="qd-push"/>
          {!expanded&&<>
            <button title="新建讨论" aria-label="新建讨论" data-testid="talk.new" onClick={newChat} disabled={pending}><Glyph name="edit"/></button>
            <button title="项目会话" aria-label="项目会话" onClick={()=>{toggle();showSide(true)}}><Glyph name="history"/></button>
          </>}
          <button data-testid="talk.expand" title={expanded?'切回快速讨论':'展开完整会话'} aria-label={expanded?'收起':'展开'} aria-expanded={expanded} onClick={()=>toggle()}><Glyph name={expanded?'small':'wide'}/></button>
          <button aria-label="关闭" title="关闭 · Esc" onClick={dismiss}><Glyph name="close"/></button>
        </div>
        <div className="qd-sr" role="status">
          <span data-testid="talk.mode">{expanded?'完整会话':'快速讨论'}</span>
          {created>0&&<> · 新会话 <span data-testid="talk.newCount">{created}</span></>}
          草稿 <span data-testid="talk.draftCount">{draftCount}</span> · 附件 <span data-testid="talk.fileCount">{row?.files.length||0}</span>
        </div>
        <div className={'qd-column'+(blank?' empty':'')}>
        {blank&&expanded&&<div className="qd-intro">
          <div><Glyph name="project"/>{label}</div>
          <h2>想在这个项目里做什么？</h2>
        </div>}
        <div ref={log} className="qd-log" onScroll={e=>{const n=e.currentTarget;follow.current=n.scrollHeight-n.scrollTop-n.clientHeight<72}}>
          {row?.messages.map(m=><article key={m.seq} data-role={m.role}>
            <small>{m.role==='user'?'你':engines.find(e=>e.value===row.engine)?.label}</small>
            <div>{m.text}</div>
            {m.invocation&&<small className="qd-proof" data-testid="talk.receipt">{modelSummary(m.invocation)}</small>}
            {lastFileMessage===m&&<small><span data-testid="request.fileMode">文件引用</span> · <span data-testid="message.attachmentCount">{m.files.length}</span></small>}
            {m.files.map(f=><FileChip key={f.id} id={row.id} file={f} projectId={projectId} recent={lastFileMessage===m&&m.files[0]===f}
              reuse={pending||running||row.files.some(x=>x.id===f.id)?undefined:()=>reuse(f.id)}/>)}</article>)}
          {running&&<article><div>{row.draft}</div><small role="status" data-testid="talk.progress">{row.progress?.at(-1)||'生成中'}</small></article>}
          <div ref={end}/></div>
        {row?.thread&&<div className="qd-context"><small>{engine} · 已连接原会话</small>
          <button disabled={pending||running||!!draft||!!row.files.length||row.status!=='idle'} title={draft||row.files.length?'请先处理草稿或附件':undefined}
            onClick={()=>enqueue(async()=>{await plan(await flush())})}>整理为需求 →</button></div>}
        {(error||row?.error)&&<div className="qd-error" role="alert" data-testid={running?undefined:'talk.progress'}>{error.startsWith('拒绝访问')?
          <><b data-testid="file.state">拒绝访问</b>{error.slice(4)} · 本次已发送 <span data-testid="talk.sent">{sent}</span></>:error||row?.error}
          {error&&<button onClick={()=>{if(row)current.current=undefined;enqueue(()=>choose(row?.id))}}>重新读取</button>}</div>}
        {recovery!==undefined&&<div className="qd-error" role="alert">有未同步的本地草稿
          <button disabled={pending||running} onClick={()=>{text(draft?draft+'\n'+recovery:recovery);setRecovery(undefined)}}>追加到当前输入</button></div>}
        {uploadStatus&&<small role="status">{uploadStatus}</small>}
        <div className="qd-compose">
          {!!row?.files.length&&<div className="qd-attachments">{row.files.map(f=><FileChip key={f.id} id={row.id} projectId={projectId} file={f} remove={running?undefined:()=>remove(f.id)}/>)}</div>}
          {consult&&<button type="button" className="qd-team" data-testid="talk.consult" disabled={pending||running}
            aria-pressed={!solo} onClick={()=>onlyLead(!solo)} title={planner.members?.map(m=>m.name+' · '+m.provider+' / '+m.model).join('\n')}>
            {solo?'仅主模型 · 点击恢复头脑风暴':'头脑风暴 · '+planner.members?.map(m=>m.name+' / '+m.model).join('、')+' · 点击关闭'}
          </button>}
          <textarea data-testid="talk.input" aria-label="输入需求" value={running?'':draft} ref={input} disabled={!row||running} readOnly={pending}
            onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}
            rows={2} placeholder={running?'正在处理…':blank?'描述你的想法，或拖入文件和图片…':'补充细节或继续提问…'} onChange={e=>text(e.target.value)}
            onPaste={e=>{const fs=Array.from(e.clipboardData.files);if(fs.length){e.preventDefault();enqueue(()=>attach(fs))}}}
            onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!composing&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();send()}}}/>
          <div className="qd-actions">
            <input type="file" multiple hidden ref={upload} onChange={e=>{const fs=Array.from(e.target.files||[]);e.target.value='';if(fs.length)enqueue(()=>attach(fs))}}/>
            <button disabled={!row||running||pending} onClick={()=>upload.current?.click()} title="添加附件" aria-label="添加附件"><Glyph name="add"/></button>
            {row&&<StudioSelect label="执行器，切换后新开讨论" value={row.engine} items={engines} disabled={pending||running}
              onChange={value=>{if(value!==row.engine)enqueue(async()=>{
                const old=await flush();if(old.files.length)throw Error('已有附件，请先移除或另开讨论');
                await choose(undefined,value);if(!old.thread&&old.draft){text(old.draft);await flush()}
              })}}/>}
            {row&&!row.thread&&<ModelMenu key={row.engine} projectId={projectId} engine={row.engine} model={chosenModel}
              select={selectModel} disabled={pending||running} compact/>}
            <span className="qd-push"/>
            {draft.trim()&&!running&&row&&<small>{row.draft===draft?'草稿已保存':pending?'保存中…':''}</small>}
            {running?<button data-testid="talk.cancel" className="qd-send" aria-label="停止" onClick={()=>enqueue(async()=>{update(await call<Talk>('talk.cancel',{id:row.id,version:row.version}),true)})}><Glyph name="stop"/></button>:
              <button data-testid="talk.send" className="qd-send" title="发送 · Enter" aria-label="发送" disabled={!row||pending||!draft.trim()&&!row?.files.length} onClick={send}><Glyph name="up"/></button>}
          </div>
        </div>
        {blank&&expanded&&!draft&&!row?.files.length&&<div className="qd-suggestions">
          {['梳理需求','拆分任务','设计验收用例'].map((hint,i)=><button key={hint} disabled={!row||pending}
            onClick={()=>{text(['请先向我澄清需求和范围，再整理可行方案。我的想法是','请帮我拆分可并行的任务，标明串行依赖和风险。目标是','请围绕以下需求设计正常、边界和异常验收用例，说明验证环境。需求是'][i]);input.current?.focus()}}>{hint}</button>)}
        </div>}
        {!expanded&&blank&&threads.some(s=>s.id!==row?.id)&&<div className="qd-recent">
          <small>继续讨论</small>
          {threads.filter(s=>s.id!==row?.id).slice(0,2).map(item=><button key={item.id} disabled={pending}
            onClick={()=>enqueue(()=>choose(item.id))}><Glyph name="history"/><span>{caption(item)}</span><small>{item.draft?'草稿':stamp(item.updatedAt)}</small></button>)}
        </div>}
        </div>
      </div>
      {dragging&&<div className="qd-drop">松开以添加到当前会话</div>}
    </section></div>
}
