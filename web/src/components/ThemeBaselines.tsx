import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {CaptureViewer,type CaptureKey} from './CaptureViewer';
import {DetailModal} from './DetailModal';
import {bi} from '../lib/i18n';

type Version={id:string;scene:string;route:string;width:number;height:number;sourceSha:string;issue?:string;snapshots?:Record<string,{before:{testId:string;state:string};recipe:{component:boolean}}>};
type Model={
  versions:Version[];selected?:Version;active:string|null;previous:string|null;
  revision:number;canManage:boolean;history:Array<{id:string;actor:string;at:string}>;
  preview?:{light?:string;dark?:string}
};
type Args=Record<string,unknown>;
type Props={projectId:string;call?:(action:string,args:Args)=>Promise<unknown>};

export function ThemeBaselines({projectId,call}:Props) {
  const key='devbaton.baseline.open.'+projectId;
  const [open,show]=useState(false);
  const [model,setModel]=useState<Model>();
  const [image,inspect]=useState<CaptureKey>();
  const focus=useRef<HTMLButtonElement|null>(null);
  const [busy,setBusy]=useState(false);
  const [failure,setFailure]=useState('');
  const [restore,setRestore]=useState(false);
  const button=useRef<HTMLButtonElement>(null);
  const seq=useRef(0);
  const selected=model?.selected;
  async function invoke(action:string,args:Args):Promise<Model>{
    if(call)return await call(action,args) as Model;
    const response=await fetch('/studio/project',{method:'POST',headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
      body:JSON.stringify({projectId,action,args})});
    const body=await response.json();
    if(!response.ok)throw Error(body.error||bi('无法读取基准','Baseline unavailable'));
    return body;
  }
  function close(){
    seq.current++;
    inspect(undefined);show(false);setModel(undefined);setBusy(false);setRestore(false);setFailure('');
    try {sessionStorage.removeItem(key)}catch{/* No storage permission. */}
    button.current?.focus();
  }
  async function load(action:'list'|'preview'|'confirm'|'verify'|'restore',id?:string,undo=false){
    const step=++seq.current;
    setBusy(true);setFailure('');
    try {
      let data=await invoke('baseline.'+action,{id,revision:model?.revision});
      if(step!==seq.current)return;
      if(!data.preview&&data.selected){
        const inspect=action==='list'?data.active||data.selected.id:data.selected.id;
        data=await invoke('baseline.preview',{id:inspect});
      }
      if(step===seq.current){setModel(data);setRestore(undo)}
    }catch(e){if(step===seq.current)setFailure(e instanceof Error?e.message:String(e))}
    finally{if(step===seq.current)setBusy(false)}
  }
  function openPanel(){
    try {sessionStorage.setItem(key,'1')}catch{/* Preview without persistence. */}
    show(true);void load('list');
  }
  useEffect(()=>{
    try {if(sessionStorage.getItem(key)==='1')openPanel()}catch{/* Use the manual entry. */}
    return ()=>{seq.current++};
  },[key]);

  const valid=!!(selected?.snapshots?.light&&selected.snapshots.dark&&model?.preview?.dark&&model.preview.light&&!selected.issue);
  const canSave=model?.canManage&&valid&&selected?.id!==model.active&&(!restore||selected.id===model.previous);
  return <>
    <button ref={button} type="button" data-testid="baseline.open" onClick={openPanel}>{bi('深浅色基准','Theme baselines')}</button>
    {open&&createPortal(<DetailModal open onClose={close}
      title={bi('深浅色基准','Theme baselines')} subtitle={projectId}
      footer={<>
        <span role="status" style={{marginRight:'auto'}} data-testid="baseline.access">
          {busy?bi('核对中…','Checking…'):model?.canManage?bi('可管理','Can manage'):bi('只读','Read only')}
        </span>
        <button type="button" onClick={close}>{bi('关闭','Close')}</button>
        <button type="button" data-testid="baseline.restore" disabled={busy||!model?.canManage||!model.previous}
          onClick={()=>void load('preview',model?.previous||undefined,true)}>{bi('回退','Restore')}</button>
        <button type="button" className="primary" data-testid="baseline.confirm" disabled={!canSave||busy||!!failure}
          onClick={()=>void load(restore?'restore':'confirm',selected?.id)}>{restore?bi('确认回退','Confirm restore'):bi('确认基准','Confirm pair')}</button>
      </>}>
      <div aria-busy={busy} style={{display:'grid',gap:14}}>
        <div className="wb-card-head">
          <strong>{bi('当前生效','Active')} <span data-testid="baseline.active">{model?.active||'—'}</span></strong>
          <span className="wb-sub">{bi('上一版','Previous')} <span data-testid="baseline.previous">{model?.previous||'—'}</span></span>
          <div className="db-gate-pills">
            <button type="button" data-testid="baseline.preview" disabled={busy} onClick={()=>void load('preview')}>{bi('预览最新','Preview latest')}</button>
            <button type="button" data-testid="baseline.verify" disabled={busy} onClick={()=>void load('verify')}>{bi('核对最新','Check latest')}</button>
          </div>
        </div>
        {failure&&<div role="alert">{failure}</div>}
        {!selected&&!failure&&!busy&&<p className="wb-sub">{bi('暂无参照。采集两种主题后，在这里预览并确认。','Capture both themes to review and approve them here.')}</p>}
        {selected&&model&&<>
          <div role="listbox" aria-label={bi('参照版本','Versions')} style={{display:'flex',gap:6,overflowX:'auto',padding:3}}>
            {[...model.versions].reverse().map(v=><button role="option" type="button" key={v.id} disabled={busy}
              aria-selected={v.id===selected.id} data-testid={'baseline.'+v.id}
              title={v.route+' · '+v.scene+' · '+v.width+'×'+v.height} onClick={()=>void load('preview',v.id)}
              className={v.id===selected.id?'db-badge blue':'subtle'}>{v.id}</button>)}
          </div>
          <div className="wb-card-head">
            <strong>{selected.scene}</strong>
            <small className="wb-sub">{selected.width} × {selected.height}　·　{selected.sourceSha.slice(0,9)}</small>
          </div>
          {selected.snapshots?.light&&<div className="vp-info"><code>{selected.snapshots.light.before.testId}</code>
            <span>{selected.snapshots.light.before.state}</span>
            <span>{selected.snapshots.light.recipe.component?bi('组件','Component'):bi('整页','Page')}</span></div>}
          {!selected.snapshots&&!selected.issue&&<p role="status">{bi('历史参考缺少实测场景，请重新采集','Historical reference without an observed scene. Recapture required.')}</p>}
          <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:12}}>
            {(['dark','light'] as const).map(theme=><div key={theme}>
              {theme==='dark'?bi('深色','Dark'):bi('浅色','Light')}　<small data-testid={'baseline.'+theme}>{model.preview?.[theme]?selected.id:'—'}</small>
              {model.preview?.[theme]&&<button type="button" className="vp-preview" data-testid={'baseline.inspect.'+theme}
                onClick={e=>{focus.current=e.currentTarget;inspect(theme==='dark'?'truth':'actual')}}>
                <img alt={theme+' '+selected.id} src={model.preview[theme]}/></button>}
            </div>)}
          </div>
          {image&&<CaptureViewer initial={image} items={[
            {key:'truth',label:bi('深色','Dark')+' · '+selected.id,src:model.preview?.dark},
            {key:'actual',label:bi('浅色','Light')+' · '+selected.id,src:model.preview?.light}
          ]} onClose={()=>{inspect(undefined);requestAnimationFrame(()=>focus.current?.focus({preventScroll:true}))}}/>}
          {selected.issue&&<div className="db-badge red" role="alert" data-testid="baseline.error">{
            ['缺少深色','缺少浅色'].includes(selected.issue)
              ? <span>缺少<span data-testid="baseline.missing">{selected.issue.slice(2)}</span></span>
              : selected.issue
          }</div>}
          <small className="wb-sub">{selected.route}　·　{bi('确认只影响后续计划，旧版证据保持不变。','Existing evidence remains unchanged.')}</small>
          {model.history.slice(-3).reverse().map((h,i)=><div key={i} className="wb-card-head wb-sub"><span>{h.id} · {h.actor}</span>
            <time dateTime={h.at}>{new Date(h.at).toLocaleString()}</time></div>)}
        </>}
      </div>
    </DetailModal>,document.body)}
  </>;
}
