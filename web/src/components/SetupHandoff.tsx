import React,{useEffect,useRef,useState} from 'react';

type Scope = 'environment'|'identity'|'hosting';
type Guidance = {text:string; observed:string; missing:string; canShare:boolean; included:boolean};
const choices = [['environment','开发环境'],['identity','Git 身份'],['hosting','托管配置']] as const;

export function SetupHandoff({projectId,onBack}:{projectId?:string;onBack:()=>void}){
  const [scope,setScope]=useState<Scope>('hosting');
  const [include,setInclude]=useState(false);
  const [preview,setPreview]=useState(false);
  const [result,setResult]=useState<Guidance>();
  const [message,setMessage]=useState('');
  const [epoch,recheck]=useState(0);
  const [busy,setBusy]=useState(true);
  const text=useRef<HTMLTextAreaElement>(null);
  function refresh(){
    setBusy(true);setResult(undefined);setMessage('');setInclude(false);recheck(n=>n+1);
  }
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    setBusy(true);setResult(undefined);setMessage('');
    fetch('/setup-handoff',{method:'POST',headers:{'Content-Type':'application/json','X-UIForge-Inbox':'1'},
      body:JSON.stringify({scope,projectId,includeRepository:include}),signal})
      .then(async r=>{
        const data=await r.json();
        if(!r.ok)throw Error(data.error||'无法重新检测');
        if(!signal.aborted)setResult(data);
      })
      .catch(e=>{if(!signal.aborted)setMessage(e.message);})
      .finally(()=>{if(!signal.aborted)setBusy(false);});
    return ()=>controller.abort();
  },[projectId,scope,include,epoch]);
  async function copy(){
    if(!result||busy)return;
    try{await navigator.clipboard.writeText(result.text);setMessage('已复制，可以交给其他 AI。');}
    catch{ text.current?.focus();text.current?.select();setMessage('请用 ⌘ C 或 Ctrl C 复制已选内容。'); }
  }
  return <div className="ps-help">
    <div className="ps-heading">
      <h1 data-testid={preview?'handoff.title':undefined}>{preview?'复制给 AI':'交付设置'}</h1>
      <button type="button" onClick={onBack}>返回</button>
    </div>
    <div className="ps-scopes" aria-label="配置范围">
      {choices.map(([key,label])=><button type="button" key={key} aria-pressed={key===scope}
        onClick={()=>{if(key!==scope){setScope(key);refresh();}}}>{label}</button>)}
    </div>
    {!preview&&<div className="ps-note">
      <strong>{result?.observed||(busy?'正在读取本机配置…':'无法确认当前配置')}</strong>
      <p>{result?.missing}</p>
    </div>}
    {preview&&<>
      <textarea className="ps-preview" ref={text} readOnly aria-label="即将复制的配置说明" spellCheck={false} value={result?.text||''}/>
      {result?.canShare&&<button type="button" className="ps-sharing" aria-pressed={result.included}
        onClick={()=>{setResult(undefined);setInclude(!include);}}>
        {result.included?'已包含仓库主机和名称 · 点击移除':'仅本次加入仓库主机和名称'}
      </button>}
    </>}
    <div role="status" className="ps-message">{message||(preview?'只复制预览文字，不会发送给外部服务。':'可稍后配置，本地工作不受影响。')}</div>
    <div className="ps-actions">
      <button type="button" onClick={refresh} disabled={busy}>重新检测</button>
      {preview?<button type="button" className="dv-start" disabled={busy||!result} onClick={copy}>复制说明</button>:
        <button type="button" className="dv-start" data-testid="setup.aiHelp" onClick={()=>setPreview(true)}>复制给 AI</button>}
    </div>
  </div>;
}
