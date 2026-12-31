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
function FileChip({projectId,id,file,remove}:{projectId:string;id:string;file:RefFile;remove?:()=>void}){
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
    <span data-testid={remove?'talk.file':'message.file'}>{file.name}</span>
    {remove&&<button onClick={remove} aria-label="移除附件">×</button>}
    {zoom&&<button className="qd-zoom" aria-label="关闭预览" onClick={()=>setZoom(false)}><img src={src} alt={file.name}/></button>}
  </span>;
}

export function QuickDiscussion({opening,close,plan}:{opening:Opening;close:()=>void;plan:(s:Talk)=>void}){
  const {projectId}=opening;
  const [row,setRow]=useState<Talk>(),[list,setList]=useState<Talk[]>([]);
  const [expanded,expand]=useState(()=>sessionStorage.getItem('db.wide.'+projectId)==='1');
  const [draft,setDraft]=useState(''),[error,fail]=useState(''),[pending,pendingSet]=useState(false);
  const input=useRef<HTMLTextAreaElement>(null),upload=useRef<HTMLInputElement>(null),end=useRef<HTMLDivElement>(null);
  const current=useRef<Talk|undefined>(undefined),latest=useRef(''),queue=useRef(Promise.resolve()),mounted=useRef(false);
  const call=<T,>(act:string,args:object={})=>studioCall<T>(projectId,act,args);
  const running=row?.status==='running';
  const text=(s:string)=>{latest.current=s;setDraft(s)};
  function update(s:Talk,reset=false){
    current.current=s;if(!mounted.current)return;
    setRow(s);if(reset)text(s.draft);
    setList(old=>[s,...old.filter(v=>v.id!==s.id)]);
  }
  function enqueue(fn:()=>Promise<void>,block=true){
    if(block)pendingSet(true);
    const task=queue.current.then(async()=>{if(!mounted.current)return;fail('');await fn()});
    queue.current=task.catch(e=>fail(String(e.message||e))).finally(()=>{if(block)pendingSet(false)});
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
    update(s,true);requestAnimationFrame(()=>input.current?.focus());
  }
  async function attach(files:File[]){
    let s=await flush();
    for(const file of files){
      if(file.size>15*1024*1024)throw Error('单轮附件不能超过 15 MiB');
      const res=await fetch('/studio/file',{method:'POST',headers:{'X-UIForge-Inbox':'1','Content-Type':'application/octet-stream',
        'X-Project':encodeURIComponent(projectId),'X-Session':s.id,'X-Version':String(s.version),'X-Name':encodeURIComponent(file.name)},body:file});
      const updated=await res.json();if(!res.ok)throw Error(updated.error||'附件保存失败');
      update(s=updated);
    }
  }
  function remove(id:string){enqueue(async()=>{
    const s=await flush();
    update(await call<Talk>('talk.save',{id:s.id,version:s.version,fileIds:s.files.filter(f=>f.id!==id).map(f=>f.id)}));
  })}
  function dismiss(){enqueue(async()=>{if(current.current)await flush();close()})}
  useEffect(()=>{
    mounted.current=true;
    enqueue(async()=>{
      const rows=await call<Talk[]>('talk.list');setList(rows);
      const unfinished=rows.find(s=>s.draft||s.files.length||s.status==='running');
      const target=opening.session||(opening.text||opening.files?.length?undefined:unfinished?.id||rows.find(s=>!s.thread)?.id);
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
    const timer=setInterval(()=>enqueue(async()=>{
      if(!alive||current.current?.id!==row.id||current.current.status!=='running')return;
      const next=await call<Talk>('talk.get',{id:row.id});if(alive)update(next,true);
    },false),700);
    return ()=>{clearInterval(timer);alive=false};
  },[running,row?.id]);
  useEffect(()=>{end.current?.scrollIntoView({block:'nearest'})},[row?.messages.length,row?.progress?.length]);
  function send(){
    if(!row||running||pending||(!draft.trim()&&!row.files.length))return;
    enqueue(async()=>{const s=await flush();update(await call<Talk>('talk.send',{id:s.id,version:s.version}),true)});
  }
  return <div className="qd-layer" onKeyDown={e=>{if(e.key==='Escape'&&!e.defaultPrevented){e.stopPropagation();dismiss()}}}
    onMouseDown={e=>{if(e.target===e.currentTarget)dismiss()}}>
    <section role="dialog" aria-modal="true" aria-label="需求讨论" className={'qd'+(expanded?' expanded':'')}
      onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();e.stopPropagation();const fs=Array.from(e.dataTransfer.files);
        if(!running&&row&&fs.length)enqueue(()=>attach(fs))}}>
      <div className="qd-head"><strong>需求讨论</strong><small>{projectId}</small><span className="qd-push"/>
        <button onClick={()=>enqueue(()=>choose())} disabled={pending}>＋ 新讨论</button>
        <button data-testid="talk.expand" onClick={()=>{sessionStorage.setItem('db.wide.'+projectId,expanded?'0':'1');expand(!expanded)}}>{expanded?'收起':'展开'}</button>
        <button aria-label="关闭" onClick={dismiss}>×</button></div>
      <div className="qd-body">
        {expanded&&<div className="qd-history"><small>项目会话</small>{list.map(item=><button key={item.id}
          disabled={pending} aria-current={item.id===row?.id} onClick={()=>enqueue(()=>choose(item.id))}>{item.title}</button>)}</div>}
        <div className="qd-column">
        <div className="qd-context">{!expanded&&list.length>1&&row?<StudioSelect label="切换讨论" value={row.id} items={list.map(s=>({value:s.id,label:s.title}))}
          onChange={id=>enqueue(()=>choose(id))}/>:<b>{row?.title||'连接项目中…'}</b>}
          <small data-testid="talk.mode">{expanded?'完整会话':'快速讨论'}</small></div>
        <div className="qd-log">
          {row&&!row.messages.length&&!running&&<div className="qd-intro"><h2>这次想解决什么问题？</h2>
            <p>可以直接描述需求，或拖入截图和文件。先讨论范围、依赖与验收方式，确认后再生成任务。</p></div>}
          {row?.messages.map(m=><article key={m.seq} data-role={m.role}>
            <small>{m.role==='user'?'你':engines.find(e=>e.value===row.engine)?.label}</small>
            <div>{m.text}</div>
            {m.files.map(f=><FileChip key={f.id} id={row.id} file={f} projectId={projectId}/>)}</article>)}
          {running&&<article><div>{row.draft}</div><small role="status" data-testid="talk.progress">{row.progress?.at(-1)||'生成中'}</small></article>}
          <div ref={end}/></div>
        {row?.thread&&<div className="qd-context"><small title={row.thread}>原会话 · {row.thread.slice(0,12)}</small>
          <button disabled={pending||running} onClick={()=>enqueue(async()=>plan(await flush()))}>整理为需求 →</button></div>}
        {(error||row?.error)&&<div className="qd-error" role="alert" data-testid="talk.progress">{error||row?.error}
          {error&&<button onClick={()=>{if(row)current.current=undefined;enqueue(()=>choose(row?.id))}}>重新读取</button>}</div>}
        <div className="qd-compose">
          {row?.files.map(f=><FileChip key={f.id} id={row.id} projectId={projectId} file={f} remove={running?undefined:()=>remove(f.id)}/>)}
          <textarea data-testid="talk.input" aria-label="输入需求" value={running?'':draft} ref={input} disabled={!row||running}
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
            {running?<button data-testid="talk.cancel" onClick={()=>enqueue(async()=>{update(await call<Talk>('talk.cancel',{id:row.id,version:row.version}),true)})}>停止</button>:
              <button data-testid="talk.send" className="qd-send" disabled={!row||pending||!draft.trim()&&!row?.files.length} onClick={send}>发送 ↑</button>}
          </div>
        </div></div>
      </div>
    </section></div>
}
