import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {SetupHandoff} from './SetupHandoff';
import '../styles/project-setup.css';

type Scan = { name: string; policy: string; stack: string; manager: string; git: boolean; provider: string; branch: string };
type Phase = 'choose' | 'picker' | 'inspect' | 'connect' | 'ready';
const bi = (zh:string,en:string) => document.documentElement.lang === 'en' ? en : zh;

async function request<T>(setup: 'choose'|'inspect'|'connect', signal:AbortSignal, selection?:string):Promise<T> {
  const response=await fetch('/onboard-project',{
    method:'POST',signal,headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
    body:JSON.stringify({setup,selection})
  });
  const data=await response.json();
  if(!response.ok)throw Error(data.error || bi('暂时无法添加项目。','Cannot add project right now.'));
  return data;
}

function ProjectSetup() {
  const params=new URLSearchParams(location.search);
  const projectId=params.get('projectId')||undefined;
  const [settings,setSettings]=useState(params.get('settings')==='delivery');
  const [phase,setPhase]=useState<Phase>('choose');
  const [scan,setScan]=useState<Scan>();
  const [name,setName]=useState('');
  const [error,setError]=useState('');
  const pending=useRef<AbortController|null>(null);
  const timer=useRef<number|undefined>(undefined);
  const current=phase==='ready'?2:phase==='inspect'||phase==='connect'?1:0;
  const locked=phase==='connect'||phase==='ready';
  const back=()=>{
    if(settings&&!projectId){setSettings(false);return;}
    if(!locked){pending.current?.abort();location.replace(projectId?'/?'+new URLSearchParams({projectId}):'/');}
  };
  useEffect(()=>()=>{pending.current?.abort();clearTimeout(timer.current);},[]);
  useEffect(()=>{
    function handle(event:KeyboardEvent) { if(event.key==='Escape' && phase!=='picker')back(); }
    window.addEventListener('keydown',handle);
    return ()=>window.removeEventListener('keydown',handle);
  },[phase,settings]);

  async function choose(){
    if(phase==='picker'||locked)return;
    pending.current?.abort();
    const controller=new AbortController();
    const {signal}=controller;
    pending.current=controller;
    setScan(undefined);setError('');setName('');setPhase('picker');
    try {
      const pick=await request<{cancelled?:boolean;selection:string;name:string}>('choose',signal);
      if(signal.aborted)return;
      if(pick.cancelled){setPhase('choose');return;}
      setName(pick.name);setPhase('inspect');
      const result=await request<Scan>('inspect',signal,pick.selection);
      if(signal.aborted)return;
      setScan(result);setPhase('connect');
      const project=await request<{projectId:string}>('connect',signal,pick.selection);
      if(signal.aborted)return;
      setPhase('ready');
      const destination='/?'+new URLSearchParams({projectId:project.projectId,view:'home'});
      timer.current=window.setTimeout(()=>location.replace(destination),1400);
    }catch(e){
      if(signal.aborted)return;
      setPhase('choose');setScan(undefined);setError(e instanceof Error?e.message:String(e));
    }
  }

  if(settings)return <div className="dv-welcome ps-wrap">
    <div className="dv-center ps-body"><SetupHandoff projectId={projectId} onBack={back}/></div>
  </div>;
  const steps=[bi('选择目录','Choose folder'),bi('自动识别','Detect'),bi('项目就绪','Ready')];
  const status=phase==='ready'?bi('即将进入工作区','Opening workspace'):
    phase==='connect'?bi('正在打开项目…','Opening project…'):
    phase==='inspect'?bi('正在识别开发环境和代码仓库…','Detecting the environment and repository…'):
    phase==='picker'?bi('请在系统窗口中选择目录','Choose a folder in the system window'):
    bi('选择项目所在的文件夹，自动识别开发环境和代码仓库。','Select a folder to detect its tools and repository.');
  const git=scan?.git?[scan.provider||'Git',scan.branch].filter(Boolean).join(' · '):bi('未检测到仓库','No repository detected');
  return <div className="dv-welcome ps-wrap" data-testid="project.setup">
    <div className="dv-center ps-body">
      <div className="ps-heading">
        <h1>{bi('添加项目','Add project')}</h1>
        <button type="button" aria-label={bi('返回工作区','Return to workspace')} disabled={locked||phase==='picker'} onClick={back}>
          <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" aria-hidden="true">
            <path d="M5 5l10 10M15 5 5 15"/>
          </svg>
        </button>
      </div>
      <ol className="ps-steps" aria-label={bi('添加进度','Project setup')}>
        {steps.map((label,index)=><li key={label} data-active={current>=index} aria-current={current===index?'step':undefined}>
          <span>{current>index?'✓':index+1}</span>{label}
        </li>)}
      </ol>
      <div className="ps-selection" aria-live="polite">
        <svg width="42" height="42" viewBox="0 0 42 42" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 12a4 4 0 0 1 4-4h9l5 5h12a4 4 0 0 1 4 4v13a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z"/>
          <path d="M4 18h34v12a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z" fill="var(--db-blue-bg)"/>
        </svg>
        <div>
          <strong>{name||bi('本机目录','Local folder')}</strong>
          <p>{status}</p>
        </div>
      </div>
      {scan&&<dl className="ps-summary">
        <div><dt>{bi('开发环境','Environment')}</dt><dd>{[scan.stack,scan.manager].filter(Boolean).join(' · ')||bi('按需配置','Configure later')}</dd></div>
        <div><dt>{bi('代码仓库','Repository')}</dt><dd>{git}</dd></div>
        <div><dt>{bi('交付方式','Delivery')}</dt><dd data-testid="project.deliveryMode">{bi('仅本地','Local only')}</dd></div>
      </dl>}
      {error&&<p className="ps-error" role="alert">{error}</p>}
      {!locked&&<button type="button" className="dv-start" data-testid="project.selectDirectory" disabled={phase==='picker'} onClick={choose}>
        {phase==='inspect'?bi('更换目录','Change folder'):bi('选择项目目录','Choose project folder')}
      </button>}
      {phase==='choose'&&<div className="ps-secondary">
        <button type="button" data-testid="setup.delivery" onClick={()=>setSettings(true)}>{bi('交付设置','Delivery settings')}</button>
        <a href="/?view=new-project">{bi('创建空白项目','Start without a folder')}</a>
      </div>}
    </div>
  </div>;
}

export function showProjectSetup(host:HTMLElement){
  host.hidden=false;
  createRoot(host).render(<ProjectSetup/>);
}
