import React,{createElement as h,useState,useRef,useEffect} from 'react';
import {createRoot} from 'react-dom/client';

// Keep the opaque view key out of requests for static files, referrers and links.
const view=location.hash.slice(1);
const endpoint='/codex/session';
const request=(url,init)=>fetch(url,{...init,redirect:'error',headers:{...init.headers,'X-Baton-View':view}});
const Panel=window.createDevBatonPanel(React,request);

function Annotation({target,close}){
  const brief=target.kind==='brief';
  const dialog=useRef(null),sending=useRef(false);
  const [text,edit]=useState(''),[error,report]=useState(''),[busy,lock]=useState(false);
  useEffect(()=>{
    const el=dialog.current;
    el.showModal();
    el.querySelector('textarea').focus();
    return ()=>el.close();
  },[]);
  async function save(){
    if(!text.trim()||sending.current)return;
    sending.current=true;lock(true);
    try{
      const response=await request(endpoint,{method:'POST',
        headers:{'Content-Type':'application/json','X-DevBaton':'1','X-Baton-Note':'1'},
        body:JSON.stringify({...target,text})});
      const data=await response.json();
      if(!response.ok)return report(data.error);
      close(brief?'已保存并关联新需求。可在当前会话继续讨论。':'已关联 '+data.count+' 条批注，在原会话说「读取批注」。');
    }catch{report('连接中断，请在原会话核对是否已收到批注。')}
    finally{sending.current=false;lock(false)}
  }
  return h('dialog',{ref:dialog,className:'db-sheet db-prompt','aria-label':'会话批注',
    onCancel:e=>{e.preventDefault();if(!busy)close()}},
    h('div',{className:'db-head'},h('strong',null,brief?'新需求':target.title)),
    h('div',{className:'db-body'},
      h('div',{className:'db-quote-label'},target.subject),
      h('textarea',{className:'db-annotation','aria-label':'批注内容',maxLength:2000,value:text,disabled:busy,
        placeholder:brief?'描述要解决的问题、使用场景和期望结果…':'补充需求，或指出需要核对的细节…',onChange:e=>edit(e.target.value)}),
      !brief&&h('span',{className:'db-muted'},'仅在本次面板保留。回到原会话说「读取批注」即可继续。'),
      error&&h('div',{role:'alert'},error)),
    h('div',{className:'db-submit'},h('button',{disabled:busy,onClick:()=>close()},'取消'),
      h('button',{className:'db-primary',disabled:busy||!text.trim(),onClick:save},busy?'关联中…':brief?'保存并关联':'关联到当前会话')));
}
function SidePanel(){
  const [target,edit]=useState(null),[message,show]=useState(''),[revision,reload]=useState(0);
  const accessory=target?h(Annotation,{target,close:n=>{edit(null);show(n);if(n)reload(x=>x+1)}}):
    message?h('div',{role:'status',className:'db-row db-action'},
      h('span',{className:'db-grow'},message),
      h('button',{onClick:()=>show(0)},'关闭')):null;
  return h(Panel,{sessionId:'current',endpoint,accessory,revision,quote:(reference,projectId,metadata)=>{
    edit({reference,projectId,...metadata});
  }});
}
const root=createRoot(document.getElementById('root'));
root.render(/^[a-f0-9-]{36}$/.test(view)?h(SidePanel):'请在当前项目的 Codex 会话里说「打开 DevBaton 工作台」。');
window.addEventListener('hashchange',()=>location.reload());
