import React,{useRef,useState} from 'react';
import type {RunSummary} from '../types';
import {studioCall} from './QuickDiscussion';
import '../styles/delivery-resume.css';

type Plan={title:string;sha?:string;target?:string;repository?:string;number?:number;demo:boolean;
  step:number;next:string;message?:string;settings?:boolean;confirm?:string;token?:string;receipt?:string;files?:string[]};

export function DeliveryResume({projectId,run,offline,refresh}:{projectId:string;run:RunSummary;offline:boolean;refresh:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const [plan,set]=useState<Plan>();
  const [busy,working]=useState(false);
  const [error,report]=useState('');
  async function check(token?:string){
    if(busy)return;
    working(true);report('');
    try{
      const view=await studioCall<Plan>(projectId,token?'delivery.confirm':'delivery.inspect',{runId:run.id,token});
      set(view);
      if(token||view.receipt)refresh();
    }catch(e){
      set(undefined);report((e instanceof Error?e.message:'无法读取交付进度')+' · 请刷新核对结果');
    }finally{working(false)}
  }
  return <>
    <button className="dr-trigger" type="button" disabled={offline||busy} data-testid="delivery.localResult"
      onClick={()=>{set(undefined);report('');ref.current?.showModal()}}>交付进度 ↗</button>
    <dialog ref={ref} className="dr-dialog" aria-label="继续交付">
      <header><b>{plan?.demo?'演示 · 无远端写入':'继续交付'}</b>
        <button aria-label="关闭" onClick={()=>ref.current?.close()}>×</button></header>
      <h2>{plan?.title||run.title||run.id}</h2>
      <ol>{['核对成果','交付权限','提交结果'].map((label,i)=>
        <li key={label} data-active={i<(plan?.step||1)}>{label}</li>)}</ol>
      <section aria-live="polite">
        <small>{[plan?.repository,plan?.target,plan?.number&&'PR #'+plan.number,(plan?.sha||run.candidateSha)?.slice(0,9)].filter(Boolean).join(' · ')}</small>
        <h3 data-testid="delivery.nextStep">{busy?'正在核对…':plan?.next||'核对当前成果'}</h3>
        <p>{error||plan?.message||(!plan?'先预览本次交付，只处理所选成果。':'仅执行下方操作，保留原有会话和任务。')}</p>
        {plan?.receipt&&<p>远端合入提交 · {plan.receipt}</p>}
        {!!plan?.files?.length&&<div className="dr-files">{plan.files.map(path=><div key={path}>{path}</div>)}</div>}
      </section>
      <footer>
        {plan?.settings&&<a href={'/?'+new URLSearchParams({view:'project-setup',settings:'delivery',projectId})}>项目交付设置</a>}
        <button disabled={busy||offline} data-testid="delivery.continue" onClick={()=>check()}>{plan||error?'刷新进度':'继续核对 →'}</button>
        {plan?.token&&<button className="dr-submit" disabled={busy||offline} data-testid="delivery.confirm"
          onClick={()=>check(plan.token)}>{plan.confirm}</button>}
      </footer>
    </dialog>
  </>
}
