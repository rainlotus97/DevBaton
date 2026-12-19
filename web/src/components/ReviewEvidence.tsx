import React, { useEffect, useState } from 'react';
import type { Project, RunSummary, WorkbenchViewDeps } from '../types';
import { bi } from '../lib/i18n';

type Props = {project:Project; runs:RunSummary[]; deps:WorkbenchViewDeps; reload:()=>void};
type Link = {sourceId:string; caseId:string; rows:{expected?:string;steps?:number;id:string;assertions?:string[]}[]};
type Detail = {caseExpectations:{id:string;expected:string}[];reviewSupplements?:Link[];
  evidenceReview?:{added:number;remaining:number};supplementRevision?:string;lastSupplementRevision?:string};
const message = (e:unknown) => String(e instanceof Error ? e.message : e).replace(/^Error: /,'');

export function ReviewEvidence({project,runs,deps,reload}:Props) {
  const targets=runs.filter(r=>r.canSupplement && (!r.simulation||project.preview));
  const [id,setId]=useState('');
  const [open,setOpen]=useState(Boolean(project.preview));
  const target=targets.find(r=>r.id===id)||targets[0];
  if(!target)return null;
  return <details className="wb-card db-proof" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{bi('评审待补证','Review evidence')} · {targets.length}　{bi('关联记录不调用 AI','Linking runs uses no AI')}</summary>
    {open && <div className="wb-actions">
      <select aria-label={bi('待补证的交付','Delivery')} value={target.id} onChange={e=>setId(e.target.value)}>
        {targets.map(r=><option key={r.id} value={r.id}>{r.title} · {r.candidateSha?.slice(0,8)}</option>)}
      </select>
      <Attachments key={target.id+target.candidateSha} {...{project,runs,deps,reload,target}}/>
    </div>}
  </details>;
}

function Attachments({project,runs,deps,reload,target}:Props & {target:RunSummary}) {
  const [detail,setDetail]=useState<Detail>();
  const [caseId,setCase]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [sourceId,setSource]=useState('');
  const [nonce,refresh]=useState(0);
  const runId=target.id;
  const candidateSha=target.candidateSha;
  useEffect(()=>{
    let active=true;
    deps.wf.invoke(project.id,'run_status',{runId}).then(r=>{if(active)setDetail(r)})
      .catch(e=>{if(active)setNotice(message(e))});
    return ()=>{active=false};
  },[project.id,runId,nonce]);
  const links=detail?.reviewSupplements||[];
  const cases=detail?.caseExpectations||[];
  const original=cases.find(c=>c.id===caseId)||cases[0];
  const sources=runs.filter(r=>r.testOnly&&r.phase==='complete'&&!r.closed&&r.profile==='candidate'&&
    r.platform===target.platform&&r.candidateSha&&(!r.simulation||project.preview));
  const matching=sources.filter(r=>r.candidateSha===candidateSha);
  const stale=sources.filter(r=>r.candidateSha!==candidateSha);
  const selected=matching.find(r=>r.id===sourceId)||matching[0];
  const act=async (source?:RunSummary)=>{
    setBusy(true);setNotice('');
    try {
      const r=await deps.wf.invoke(project.id,'review_evidence',{runId,candidateSha,...(source
        ? {action:'attach',sourceId:source.id,caseId:original.id}
        : {action:'review',revision:detail?.supplementRevision,confirmed:true})});
      if(!source){reload();return}
      setNotice(r.added?bi('已关联，尚未复审','Linked, review pending'):bi('已关联，无需重复添加','Already linked'));
      refresh(n=>n+1);
    }catch(e){setNotice(message(e))}
    finally{setBusy(false)}
  };
  return <>
    {original && <select aria-label={bi('原验收用例','Original case')} disabled={busy} value={original.id}
      onChange={e=>{setCase(e.target.value);setNotice('')}}>
      {cases.map(c=><option key={c.id} value={c.id}>{c.expected||c.id}</option>)}
    </select>}
    {selected ? <>
      <select aria-label={bi('同提交补测记录','Matching test run')} disabled={busy} value={selected.id}
        onChange={e=>{setSource(e.target.value);setNotice('')}}>
        {matching.map(r=><option key={r.id} value={r.id}>{r.title} · {r.updatedAt?.slice(0,16).replace('T',' ')||r.id.slice(-8)}</option>)}
      </select>
      {original&&<button type="button" data-testid="review.fixture.add" disabled={busy} onClick={()=>act(selected)}>{bi('关联补测','Link run')}</button>}
    </> : <button type="button" onClick={()=>deps.go('tests',project.id)}>{bi('请在测试中心补测当前提交 →','Run tests for this commit →')}</button>}
    {stale.length>0 && <small>{bi('其他提交不可用','Other commits excluded')} · {stale.length}</small>}
    {project.preview&&original&&stale.length>0&&<button type="button" data-testid="review.fixture.stale" disabled={busy}
      onClick={()=>act(stale[0])}>{bi('演练跨提交拦截','Try a stale run')}</button>}
    <span>{bi('已关联','Linked')} <b aria-busy={busy} data-testid="review.evidence.count">{links.length}</b></span>
    <span role="status" data-testid="review.evidence.status">{notice}</span>
    {links.map(l=><small key={l.caseId+l.sourceId}>{l.caseId} · {l.rows.map(r=>r.assertions?r.id+' · '+r.assertions.length+bi(' 项断言',' assertions'):r.expected+' ('+r.steps+bi(' 步',' steps')+')').join(' · ')}</small>)}
    {detail?.evidenceReview&&<small>{detail.evidenceReview.remaining===0
      ?bi('已达同一提交复核上限，请核对争议项。仍待核证。','Limit reached. Resolve outstanding evidence gaps before proceeding.')
      :bi('新增证据 '+detail.evidenceReview.added+' · 剩余复核 '+detail.evidenceReview.remaining+' 次。请一次关联全部缺口。',
        detail.evidenceReview.added+' new results · '+detail.evidenceReview.remaining+' reviews left. Link all missing evidence together.')}</small>}
    {!project.preview && detail?.supplementRevision && <button type="button" className="primary"
      disabled={busy||detail.evidenceReview?.remaining===0||detail.evidenceReview?.added===0||detail.supplementRevision===detail.lastSupplementRevision}
      onClick={()=>act()}>{bi('确认调用 AI 复审一次','Request one AI review')}</button>}
  </>;
}
