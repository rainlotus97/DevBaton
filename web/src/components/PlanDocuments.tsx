import React from 'react';
import {briefDocument,planGaps} from '../../../delivery/panel/documents.js';
import {bi} from '../lib/i18n';
import type {DraftDoc} from '../types';

export function PlanDocuments({plan,version}:{plan:DraftDoc;version?:number|null}){
  const gaps=planGaps(plan);
  const save=(kind:string)=>{
    const text=briefDocument({plan,version:version??'—'},kind);
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([text],{type:'text/markdown;charset=utf-8'}));
    a.download='DevBaton-v'+(version??'draft')+'-'+kind+'.md';
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  };
  return <section className="wb-details" data-testid="plan.documents">
    <div className="wb-actions" style={{flexWrap:'wrap'}}>
      <strong>{bi('交付文档','Documents')}</strong>
      <button type="button" className="subtle" data-testid="plan.story" onClick={()=>save('Story')}>{bi('导出 Story 详设','Story design')} ↓</button>
      <button type="button" className="subtle" data-testid="plan.cases.md" onClick={()=>save('用例')}>{bi('导出用例','Test cases')} ↓</button>
    </div>
    {gaps.length>0&&<details className="wb-sub"><summary style={{cursor:'pointer'}}>{bi('待核对','Check')} · {gaps.length}</summary>
      <ul>{gaps.map((text:string,i:number)=><li key={i}>{text}</li>)}</ul>
    </details>}
  </section>;
}
