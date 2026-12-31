import React,{useEffect,useRef,useState} from 'react';
import {bi} from '../lib/i18n';
import '../styles/studio-task.css';

type Props={projectId:string;close:()=>void;discuss:(text:string,files:File[])=>void;created:(id:string)=>void};
type Draft={note:string;expected:string;requestId:string;brief?:{briefId:string;briefVersion:number}};
const empty=():Draft=>({note:'',expected:'',requestId:crypto.randomUUID()});
const icons={
  task:'M9 4H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 14l3 3 5-6',
  close:'M6 6l12 12M6 18 18 6',arrow:'M4 12h16m-6-6 6 6-6 6',
  image:'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 17l5-5 4 4 4-4 5 5M14 9a1 1 0 1 0 2 0 1 1 0 0 0-2 0Z',
  chat:'M7 18H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 3v-3ZM8 10h8M8 13h5'
};
function Icon({name}:{name:keyof typeof icons}){
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>;
}

// Persist blobs separately from text. Typing in a long draft never rewrites a screenshot.
function openDrafts(){
  return new Promise<IDBDatabase>((ok,no)=>{
    const req=indexedDB.open('devbaton.board.tasks',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('drafts');
    req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error);
  });
}
function readDraft(db:IDBDatabase,key:string){
  return new Promise<[Draft,File[]]>((ok,no)=>{
    const tx=db.transaction('drafts');
    const store=tx.objectStore('drafts'),text=store.get(key),images=store.get(key+'/images');
    tx.oncomplete=()=>ok([text.result||empty(),images.result||[]]);tx.onabort=()=>no(tx.error);
  });
}
function persist(db:IDBDatabase,key:string,draft?:Draft,images?:File[]){
  return new Promise<void>((ok,no)=>{
    const tx=db.transaction('drafts','readwrite'),store=tx.objectStore('drafts');
    if(draft)store.put(draft,key);else store.delete(key);
    if(!draft||images?.length===0)store.delete(key+'/images');
    else if(images)store.put(images,key+'/images');
    tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);
  });
}
async function card<T>(name:string,args:object):Promise<T>{
  const res=await fetch('/card',{method:'POST',signal:AbortSignal.timeout(40000),
    headers:{'Content-Type':'application/json','X-UIForge-Inbox':'1'},body:JSON.stringify({name,arguments:args})});
  const data=await res.json();
  if(!res.ok)throw Error(data.error||bi('任务保存失败','Unable to save task'));
  return data;
}
function Thumbnail({file}:{file:File}){
  const [src,show]=useState('');
  useEffect(()=>{const url=URL.createObjectURL(file);show(url);return ()=>URL.revokeObjectURL(url)},[file]);
  return src?<img src={src} alt={file.name} data-testid="studioTask.image"/>:null;
}
// Only the local document-import endpoint consumes encoded PNG data.
// The task stores an immutable reference. Discussion receives the original File.
async function documentFile(file:File){
  let blob:Blob=file;
  if(file.type!=='image/png'){
    const bitmap=await createImageBitmap(file);
    try{
      if(bitmap.width*bitmap.height>16000000)throw Error(bi('截图过大，请分区域上传','Split this image into smaller regions'));
      const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
      canvas.getContext('2d')!.drawImage(bitmap,0,0);
      blob=await new Promise<Blob>((ok,no)=>canvas.toBlob(value=>value?ok(value):no(Error('PNG conversion failed'))));
    }finally{bitmap.close()}
  }
  if(blob.size>12*1024*1024)throw Error(bi('每张 PNG 不能超过 12 MiB','Each PNG must be at most 12 MiB'));
  const base64=await new Promise<string>((ok,no)=>{
    const reader=new FileReader();
    reader.onload=()=>ok(String(reader.result).split(',')[1]);reader.onerror=()=>no(reader.error);
    reader.readAsDataURL(blob);
  });
  return {name:file.name.replace(/\.[^.]*$/,'')+'.png',base64};
}
function TaskEditor({projectId,close,created,discuss}:Props){
  const [draft,setDraft]=useState<Draft>(),[files,setFiles]=useState<File[]>([]);
  const [busy,setBusy]=useState(false),[drag,highlight]=useState(false),[error,fail]=useState('');
  const storage=useRef<IDBDatabase|undefined>(undefined),input=useRef<HTMLInputElement>(null),note=useRef<HTMLTextAreaElement>(null);
  const locked=useRef(false),active=useRef(false),layer=useRef<HTMLDivElement>(null);
  const storageError=()=>fail(bi('无法保存本机草稿，请保留当前窗口。','Draft storage unavailable. Keep this window open.'));
  useEffect(()=>{
    let stopped=false;active.current=true;
    const focus=document.activeElement;
    const siblings=Array.from(layer.current!.parentElement!.children).filter((e):e is HTMLElement=>e instanceof HTMLElement&&e!==layer.current&&!e.inert);
    siblings.forEach(e=>e.inert=true);
    void openDrafts().then(async db=>{
      if(stopped){db.close();return}
      storage.current=db;
      const [saved,images]=await readDraft(db,projectId);
      if(!stopped){setDraft(saved);setFiles(images)}
    }).catch(()=>{if(!stopped){storageError();setDraft(empty())}});
    return ()=>{
      stopped=true;active.current=false;storage.current?.close();storage.current=undefined;
      siblings.forEach(e=>e.inert=false);
      if(focus instanceof HTMLElement&&focus.isConnected)focus.focus({preventScroll:true});
    };
  },[projectId]);
  useEffect(()=>{if(draft)note.current?.focus({preventScroll:true})},[!!draft]);
  function update(next:Partial<Draft>,images?:File[]){
    if(!draft||locked.current)return;
    const value={...draft,...next,requestId:crypto.randomUUID()};
    if(images||next.note!==undefined)delete value.brief;
    setDraft(value);if(images)setFiles(images);fail('');
    if(storage.current)void persist(storage.current,projectId,value,images).catch(storageError);
    else storageError();
  }
  function attach(items:File[]){
    if(!items.length||locked.current||!draft)return;
    const batch=[...files,...items];
    if(items.some(f=>!['image/png','image/jpeg','image/webp'].includes(f.type))){
      fail(bi('请添加 PNG、JPEG 或 WebP 截图。','Use PNG, JPEG or WebP screenshots.'));return;
    }
    if(batch.length>16||batch.reduce((n,f)=>n+f.size,0)>15*1024*1024){
      fail(bi('最多 16 张截图，合计不能超过 15 MiB。','Up to 16 screenshots, 15 MiB combined.'));return;
    }
    update({},batch);
  }
  async function save(){
    if(locked.current||!draft?.note.trim())return;
    locked.current=true;setBusy(true);fail('');
    const {requestId}=draft;
    const note=draft.note.trim(),expected=draft.expected.trim();
    let brief=draft.brief;
    try{
      if(files.length&&!brief){
        const docs=[];
        let bytes=0;
        for(const file of files){
          const doc=await documentFile(file);
          bytes+=doc.base64.length*3/4-(doc.base64.match(/=+$/)?.[0].length||0);
          if(bytes>15*1024*1024)throw Error(bi('转换后截图合计超过 15 MiB','Converted PNGs exceed 15 MiB'));
          docs.push(doc);
        }
        const result=await card<{briefId:string;version:number;projectId:string}>('compose_brief',{projectId,note,files:docs});
        if(!result.briefId||!result.version||result.projectId!==projectId)throw Error(bi('截图资料未确认','Screenshot reference unavailable'));
        brief={briefId:result.briefId,briefVersion:result.version};
        const pinned={...draft,brief};setDraft(pinned);
        if(storage.current)await persist(storage.current,projectId,pinned);
      }
      if(!active.current)return;
      const result=await card<{taskId:string}>('task',{projectId,action:'create',kind:'task',note,...(expected&&{expected}),...brief,requestId});
      if(!result.taskId)throw Error(bi('未收到任务编号，请重试。','Missing task ID. Retry to confirm.'));
      if(storage.current)await persist(storage.current,projectId);
      if(active.current)created(result.taskId);
    }catch(e){
      locked.current=false;setBusy(false);
      fail(e instanceof Error?e.message:bi('没有收到回执，请重试。','No receipt. Please retry.'));
    }
  }
  const ready=!!draft?.note.trim();
  const title=bi('新建任务','New task');
  return <div className="st-layer" ref={layer} onMouseDown={e=>{if(!locked.current&&e.target===e.currentTarget)close()}}
    onKeyDown={e=>{
      if(e.nativeEvent.isComposing)return;
      e.stopPropagation();
      if(e.key==='Escape'&&!locked.current){e.preventDefault();close()}
      if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();void save()}
      if(e.key==='Tab'){
        const controls=e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,textarea:enabled');
        const first=controls[0],last=controls[controls.length-1];
        if(e.target===first&&e.shiftKey){e.preventDefault();last?.focus()}
        else if(e.target===last&&!e.shiftKey){e.preventDefault();first?.focus()}
      }
    }}
    onDragOver={e=>{e.preventDefault();e.stopPropagation();highlight(true)}}
    onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))highlight(false)}}
    onDrop={e=>{e.preventDefault();e.stopPropagation();highlight(false);attach(Array.from(e.dataTransfer.files))}}
    onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();e.stopPropagation();attach(Array.from(e.clipboardData.files))}}}>
    <section className="st-panel" role="dialog" aria-label={title} aria-modal="true" aria-busy={busy} data-testid="studioTask.dialog" data-drag={drag}>
      <div className="st-heading"><Icon name="task"/><h2>{title}</h2><span>{projectId}</span>
        <button type="button" className="st-close" aria-label={bi('关闭并保留草稿','Close and retain draft')} data-testid="studioTask.close"
          disabled={busy} onClick={close}><Icon name="close"/></button>
      </div>
      <div className="st-main">
        <textarea className="st-note" ref={note} aria-label={bi('任务描述','Description')} rows={3} data-testid="studioTask.note" value={draft?.note||''}
          maxLength={64000} disabled={!draft||busy} placeholder={bi('描述要完成的任务…','What needs doing?')} onChange={e=>update({note:e.target.value})}/>
        <label className="st-criteria">{bi('验收标准','Acceptance criteria')}<span>{bi('可选','Optional')}</span>
          <textarea rows={2} data-testid="studioTask.expected" value={draft?.expected||''} maxLength={16000} disabled={!draft||busy}
            placeholder={bi('完成后，应该看到什么结果？','What should happen when this is done?')} onChange={e=>update({expected:e.target.value})}/>
        </label>
        {files.length>0&&<div className="st-images">{files.map((file,i)=><div key={i} title={file.name}>
          <Thumbnail file={file}/><button data-testid="studioTask.remove" type="button" aria-label={bi('移除 ','Remove ')+file.name} disabled={busy}
            onClick={()=>update({},files.filter((_,index)=>index!==i))}><Icon name="close"/></button>
        </div>)}</div>}
        {error&&<div className="st-alert" role="alert" data-testid="studioTask.error">{error}</div>}
      </div>
      <div className="st-actions">
        <input ref={input} data-testid="studioTask.files" type="file" hidden multiple accept="image/png,image/jpeg,image/webp"
          onChange={e=>{attach(Array.from(e.target.files||[]));e.target.value=''}}/>
        <button type="button" disabled={!draft||busy} data-testid="studioTask.attach" onClick={()=>input.current?.click()}
          title={bi('添加截图，支持粘贴或拖入','Attach, paste or drop screenshots')}><Icon name="image"/>{bi('添加截图','Attach')}</button>
        <span>{files.length?bi('随任务保存为资料','Saved as references'):bi('也可粘贴或拖入','Paste or drop')}</span>
        <button type="button" data-testid="studioTask.discuss" disabled={!draft||busy||(!ready&&!files.length&&!draft.expected.trim())}
          onClick={()=>{if(draft&&!locked.current)discuss([draft.note.trim(),draft.expected.trim()&&bi('验收标准：','Acceptance criteria: ')+draft.expected.trim()].filter(Boolean).join('\n\n'),files)}}>
          <Icon name="chat"/>{bi('去讨论','Discuss')}</button>
        <button type="button" className="st-save" data-testid="studioTask.save" title="⌘ / Ctrl + Enter" disabled={busy||!ready} onClick={save}>
          {busy?bi('正在保存…','Saving…'):bi('保存到看板','Save to board')}<Icon name="arrow"/></button>
      </div>
      {drag&&<div className="st-drop"><Icon name="image"/>{bi('松开添加截图','Drop screenshots here')}</div>}
    </section>
  </div>;
}
export function StudioTask(props:Props){return <TaskEditor key={props.projectId} {...props}/>}
