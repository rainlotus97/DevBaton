import React,{useState} from 'react';
import {briefDocument,planGaps} from '../../../delivery/panel/documents.js';
import {bi} from '../lib/i18n';
import {requestJson,downloadBase64File} from '../lib/api';
import type {DraftDoc} from '../types';

export function PlanDocuments({plan,version}:{plan:DraftDoc;version?:number|null}){
  const [message,setMessage]=useState('');
  const decisions=plan.documents;
  const story=decisions?.story?.generate;
  const suite=decisions?.cases?.generate;
  if(!decisions)return null;
  const name='DevBaton-v'+(version??'draft');
  const cases=plan.cases?.filter(c=>c.check==='functional')||[];
  const gaps=story||suite?planGaps(plan):[];
  const text=story?briefDocument({plan,version:version??'—'},'Story'):'';
  async function xlsx(){
    try{
      const res=await requestJson('/export-xlsx',{draft:plan,filename:name+'-IR-SR',mode:'blank'});
      downloadBase64File(res);setMessage(res.filename);
    }catch(e){setMessage(String(e));}
  }
  function markdown(){
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([text],{type:'text/markdown;charset=utf-8'}));
    a.download=name+'-Story.md';
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  return <section className="wb-details" data-testid="plan.documents" style={{overflowWrap:'anywhere'}}>
    <div className="wb-actions" style={{flexWrap:'wrap'}}>
      <strong>{bi('拆分与验收标准','Delivery criteria')}</strong>
      {story&&<button type="button" className="subtle" data-testid="plan.story" onClick={markdown}>Story · Markdown ↓</button>}
      {suite&&<button type="button" className="subtle" data-testid="plan.cases.xlsx" onClick={xlsx}>IR / SR · Excel ↓</button>}
    </div>
    {(['story','cases'] as const).map(k=>decisions[k]?.reason&&<p key={k} className="wb-sub">
      {k==='story'?'Story':'IR / SR'} · {decisions[k]?.generate?'生成':'跳过'} · {decisions[k]?.reason}</p>)}
    {story&&<details><summary>Story · {bi('预览详设','Preview')}</summary>
      <pre style={{whiteSpace:'pre-wrap',font:'inherit',lineHeight:1.7}}>{text}</pre></details>}
    {suite&&<details open><summary>IR / SR · {cases.length} {bi('条黑盒用例','black-box cases')}</summary>
      {cases.map(c=>{
        const b=plan.behaviors?.find(b=>b.sr===c.sr);
        return <div key={c.id} style={{padding:'12px 0',borderBottom:'1px solid var(--line)'}}>
          <small>{c.sr?.split('.')[0]} · {b?.irName} / {c.sr} · {b?.requirement}</small>
          <div><strong>{c.title}</strong> · {c.type} · {c.priority}</div>
          <small>{c.id} · {c.precondition}</small>
          <div style={{whiteSpace:'pre-wrap',margin:'6px 0'}}>{c.stepsText}</div>
          <div>{bi('预期','Expected')} · {c.expected}</div>
          {b?.exceptionExemption&&<small>异常不适用 · {b.exceptionExemption}</small>}
        </div>;
      })}</details>}
    {gaps.length>0&&<details className="wb-sub"><summary>{bi('待核对','Check')} · {gaps.length}</summary>
      <ul>{gaps.map((text:string,i:number)=><li key={i}>{text}</li>)}</ul>
    </details>}
    {message&&<small role="status">{message}</small>}
  </section>;
}
