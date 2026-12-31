import React,{useEffect,useRef,useState} from 'react';
import {StudioSelect} from './StudioControls';
import '../styles/discussion.css';

type RefFile={id:string;mime:string;size:number;name:string};
type Msg={seq:number;role:string;text:string;files:RefFile[]};
type Talk={id:string;title:string;version:number;draft:string;engine:string;thread?:string;
  files:RefFile[];messages:Msg[];progress?:string[];status:string;error?:string};
export type Opening={projectId:string;text?:string;files?:File[];session?:string};
export const engines=[{label:'Codex',value:'codex'},{label:'agy',value:'agy'},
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

export function QuickDiscussion({opening,close,plan}:{opening:Opening;close:()=>void;plan:(s:Talk)=>void}){
  const {projectId}=opening;
  const activeKey='db.openTalk.'+projectId,draftKey='db.talkDraft.'+projectId+'.';
  const follow=useRef(true),blocks=useRef(0),generation=useRef(0);
  const [uploadStatus,setUploadStatus]=useState('');
  const [sent,setSent]=useState(0),[created,setCreated]=useState(0);
  const [recovery,setRecovery]=useState<string>();
  const [row,setRow]=useState<Talk>(),[list,setList]=useState<Talk[]>([]);
  const [expanded,expand]=useState(()=>sessionStorage.getItem('db.wide.'+projectId)==='1');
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
    setList(old=>[s,...old.filter(v=>v.id!==s.id)]);
  }
  function enqueue(fn:()=>Promise<void>,block=true){
    if(block){blocks.current++;pendingSet(true)}
    const task=queue.current.then(async()=>{if(!mounted.current)return;fail('');await fn()});
    queue.current=task.catch(e=>fail(String(e.message||e))).finally(()=>{
      if(block&&--blocks.current===0)pendingSet(false);
    });
  }
  async function flush(){
    const s=current.current;
    if(!s)throw Error('会话不可用');
    if(s.draft===latest.current||s.status==='running')return s;
    const saved=await call<Talk>('talk.save',{id:s.id,version:s.version,draft:latest.current});update(saved);return saved;
  }
  async function choose(id?:string,engine?:string){
    if(current.current)await flush();
    const s=await call<Talk>(id?'talk.get':'talk.create',id?{id}:{engine:engine||current.current?.engine||'codex'});
    if(!mounted.current)return;
    sessionStorage.setItem(activeKey,s.id);
    setSent(0);
    if(!id)setCreated(n=>n+1);
    const patch=readDraft(draftKey,s);
    follow.current=true;setRecovery(undefined);
    update(s,true);
    if(patch&&s.status!=='running'&&patch.version===s.version)text(patch.value);
    else if(patch)setRecovery(patch.value);
    else cacheDraft(draftKey,s,s.draft);
    requestAnimationFrame(()=>input.current?.focus());
  }
  async function attach(files:File[]){
    let s=await flush();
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
  function dismiss(){enqueue(async()=>{
    if(current.current)await flush();
    sessionStorage.removeItem(activeKey);close();
  })}
  useEffect(()=>{
    mounted.current=true;
    const token=++generation.current;
    enqueue(async()=>{
      if(generation.current!==token)return;
      const rows=await call<Talk[]>('talk.list');setList(rows);
      const unfinished=rows.find(s=>s.draft||s.files.length||s.status==='running');
      const previous=rows.find(s=>s.id===sessionStorage.getItem(activeKey));
      const target=opening.session||(opening.text||opening.files?.length?undefined:previous?.id||unfinished?.id||rows.find(s=>!s.thread)?.id||rows[0]?.id);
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
  useEffect(()=>{if(follow.current)end.current?.scrollIntoView({block:'nearest'})},[row?.id,row?.messages.length,row?.progress?.length]);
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
  function send(){
    if(!row||running||pending||(!draft.trim()&&!row.files.length))return;
    enqueue(async()=>{const s=await flush();update(await call<Talk>('talk.send',{id:s.id,version:s.version}),true);setSent(n=>n+1)});
  }
  const draftCount=list.filter(s=>(s.id===row?.id?draft:s.draft)||s.files.length).length;
  const lastFileMessage=React.useMemo(()=>row?.messages.slice().reverse().find(m=>m.role==='user'&&m.files.length),[row?.messages]);
  return <div className="qd-layer" onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing&&!e.defaultPrevented){e.stopPropagation();dismiss()}}}
    onMouseDown={e=>{if(e.target===e.currentTarget)dismiss()}}>
    <section role="dialog" aria-modal="true" aria-label="需求讨论" className={'qd'+(expanded?' expanded':'')}
      onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();e.stopPropagation();const fs=Array.from(e.dataTransfer.files);
        if(!running&&row&&fs.length)enqueue(()=>attach(fs))}}>
      <div className="qd-head"><strong>需求讨论</strong><small>{projectId}</small>
        {row&&<small data-testid="talk.currentId" title={row.id} style={{maxWidth:'9ch',overflow:'hidden',textOverflow:'ellipsis'}}>{row.id}</small>}<span className="qd-push"/>
        <button onClick={()=>enqueue(()=>choose())} disabled={pending}>＋ 新讨论</button>
        <button data-testid="talk.expand" onClick={()=>{sessionStorage.setItem('db.wide.'+projectId,expanded?'0':'1');expand(!expanded)}}>{expanded?'收起':'展开'}</button>
        <button aria-label="关闭" onClick={dismiss}>×</button></div>
      <div className="qd-body">
        {expanded&&<div className="qd-history"><small>项目会话</small>{list.map(item=><button key={item.id}
          disabled={pending} aria-current={item.id===row?.id} onClick={()=>enqueue(()=>choose(item.id))}>{item.title}</button>)}</div>}
        <div className="qd-column">
        <div className="qd-context">{!expanded&&list.length>1&&row?<StudioSelect label="切换讨论" value={row.id} disabled={pending} items={list.map(s=>({value:s.id,label:s.title}))}
          onChange={id=>enqueue(()=>choose(id))}/>:<b>{row?.title||'连接项目中…'}</b>}
          <small><span data-testid="talk.mode">{expanded?'完整会话':'快速讨论'}</span>
            {created>0&&<> · 新建 <span data-testid="talk.newCount">{created}</span></>}</small></div>
        <div className="qd-log" onScroll={e=>{const n=e.currentTarget;follow.current=n.scrollHeight-n.scrollTop-n.clientHeight<72}}>
          {row&&!row.messages.length&&!running&&<div className="qd-intro"><h2>这次想解决什么问题？</h2>
            <p>可以直接描述需求，或拖入截图和文件。先讨论范围、依赖与验收方式，确认后再生成任务。</p></div>}
          {row?.messages.map(m=><article key={m.seq} data-role={m.role}>
            <small>{m.role==='user'?'你':engines.find(e=>e.value===row.engine)?.label}</small>
            <div>{m.text}</div>
            {lastFileMessage===m&&<small><span data-testid="request.fileMode">文件引用</span> · <span data-testid="message.attachmentCount">{m.files.length}</span></small>}
            {m.files.map(f=><FileChip key={f.id} id={row.id} file={f} projectId={projectId} recent={lastFileMessage===m&&m.files[0]===f}
              reuse={pending||running||row.files.some(x=>x.id===f.id)?undefined:()=>reuse(f.id)}/>)}</article>)}
          {running&&<article><div>{row.draft}</div><small role="status" data-testid="talk.progress">{row.progress?.at(-1)||'生成中'}</small></article>}
          <div ref={end}/></div>
        {row?.thread&&<div className="qd-context"><small title={row.thread}>原会话 · {row.thread.slice(0,12)}</small>
          <button disabled={pending||running||!!draft||!!row.files.length||row.status!=='idle'} title={draft||row.files.length?'请先处理草稿或附件':undefined}
            onClick={()=>enqueue(async()=>{await plan(await flush())})}>整理为需求 →</button></div>}
        {(error||row?.error)&&<div className="qd-error" role="alert" data-testid={running?undefined:'talk.progress'}>{error.startsWith('拒绝访问')?
          <><b data-testid="file.state">拒绝访问</b>{error.slice(4)} · 本次已发送 <span data-testid="talk.sent">{sent}</span></>:error||row?.error}
          {error&&<button onClick={()=>{if(row)current.current=undefined;enqueue(()=>choose(row?.id))}}>重新读取</button>}</div>}
        {recovery!==undefined&&<div className="qd-error" role="alert">有未同步的本地草稿
          <button disabled={pending||running} onClick={()=>{text(draft?draft+'\n'+recovery:recovery);setRecovery(undefined)}}>追加到当前输入</button></div>}
        {uploadStatus&&<small role="status">{uploadStatus}</small>}
        <div className="qd-compose">
          {row?.files.map(f=><FileChip key={f.id} id={row.id} projectId={projectId} file={f} remove={running?undefined:()=>remove(f.id)}/>)}
          <textarea data-testid="talk.input" aria-label="输入需求" value={running?'':draft} ref={input} disabled={!row||running} readOnly={pending}
            placeholder={running?'正在处理…':'输入需求，或拖入文件和图片…'} onChange={e=>text(e.target.value)}
            onPaste={e=>{const fs=Array.from(e.clipboardData.files);if(fs.length){e.preventDefault();enqueue(()=>attach(fs))}}}
            onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send()}}}/>
          <div className="qd-actions">
            <input type="file" multiple hidden ref={upload} onChange={e=>{const fs=Array.from(e.target.files||[]);e.target.value='';enqueue(()=>attach(fs))}}/>
            <button disabled={!row||running||pending} onClick={()=>upload.current?.click()} title="添加附件" aria-label="添加附件">＋</button>
            {row&&<StudioSelect label="执行器，切换后新开讨论" value={row.engine} items={engines} disabled={pending||running}
              onChange={value=>{if(value!==row.engine)enqueue(async()=>{
                const old=await flush();if(old.files.length)throw Error('已有附件，请先移除或另开讨论');
                await choose(undefined,value);if(!old.thread&&old.draft){text(old.draft);await flush()}
              })}}/>}
            <span className="qd-push"/>
            <small title="项目中的草稿 · 本轮引用的附件">草稿 <span data-testid="talk.draftCount">{draftCount}</span> · 附件 <span data-testid="talk.fileCount">{row?.files.length||0}</span></small>
            {running?<button data-testid="talk.cancel" onClick={()=>enqueue(async()=>{update(await call<Talk>('talk.cancel',{id:row.id,version:row.version}),true)})}>停止</button>:
              <button data-testid="talk.send" className="qd-send" disabled={!row||pending||!draft.trim()&&!row?.files.length} onClick={send}>发送 ↑</button>}
          </div>
        </div></div>
      </div>
    </section></div>
}
