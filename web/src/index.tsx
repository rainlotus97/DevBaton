import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import './styles/tokens.css';
import './styles/components.css';
import type { Project, WorkbenchViewDeps } from './types';
import { FactoryPanel } from './components/FactoryPanel';
import { HomeView } from './views/HomeView';
import { PlanView } from './views/PlanView';
import { TestsView } from './views/TestsView';
import { ArchiveView } from './views/ArchiveView';

const roots = new WeakMap<HTMLElement, Root>();

function mountView(container: HTMLElement | null, node: React.ReactElement) {
  if (!container) return;
  let root = roots.get(container);
  if (!root) {
    container.replaceChildren();
    root = createRoot(container);
    roots.set(container, root);
  }
  root.render(node);
}

let langVersion = 0;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('devbaton:langchange', () => {
    langVersion += 1;
    for (const fn of listeners) fn();
  });
}

function subscribeLang(cb: () => void) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function renderFactoryPreview(container:HTMLElement|null,visible:boolean,projects:Project[],go:WorkbenchViewDeps['go']) {
  if(!container || (!visible && !roots.has(container)))return;
  mountView(container,visible?<FactoryPanel projects={projects} choose={id=>go(id?'factory':'home',id)}
    close={()=>go('home','')}/>:<></>);
}

export function createHomeView(deps: WorkbenchViewDeps) {
  let currentProject: Project | null = null;
  let renderNonce = 0;
  const paint = () => {
    if (!currentProject) return;
    mountView(
      deps.$('homeContent'),
      <HomeView key={currentProject.id} project={currentProject} deps={deps} renderNonce={renderNonce} langVersion={langVersion} />
    );
  };
  subscribeLang(() => {
    if (currentProject && !deps.$('projectHome')?.hidden) paint();
  });
  return {
    render(project: Project) {
      currentProject = project;
      renderNonce += 1;
      paint();
    }
  };
}

export function createPlanView(deps: WorkbenchViewDeps) {
  let currentProject: Project | null = null;
  let renderNonce = 0;
  let pollEnabled = true;

  const paint = () => {
    if (!currentProject) return;
    mountView(
      deps.$('planContent'),
      <PlanView key={currentProject.id}
        project={currentProject}
        deps={deps}
        renderNonce={renderNonce}
        pollEnabled={pollEnabled}
        langVersion={langVersion}
      />
    );
  };
  subscribeLang(() => {
    if (currentProject && !deps.$('planPage')?.hidden) paint();
  });

  return {
    render(project: Project) {
      currentProject = project;
      pollEnabled = true;
      renderNonce += 1;
      paint();
    },
    stopPoll() {
      if (!pollEnabled) return;
      pollEnabled = false;
      if (currentProject) paint();
    }
  };
}

export function createTestsView(deps: WorkbenchViewDeps) {
  let currentProject: Project | null = null;
  let renderNonce = 0;
  const paint = () => {
    if (!currentProject) return;
    mountView(
      deps.$('deliveryContent'),
      <TestsView key={currentProject.id} project={currentProject} deps={deps} renderNonce={renderNonce} langVersion={langVersion} />
    );
  };
  subscribeLang(() => {
    if (currentProject && !deps.$('testsPage')?.hidden) paint();
  });
  return {
    render(project: Project | null) {
      currentProject = project;
      renderNonce += 1;
      if (!project) {
        mountView(
          deps.$('deliveryContent'),
          <TestsView project={null} deps={deps} renderNonce={renderNonce} langVersion={langVersion} />
        );
        return;
      }
      paint();
    }
  };
}

export function createArchiveView(deps: WorkbenchViewDeps) {
  let currentProject: Project | null = null;
  let renderNonce = 0;
  const paint = () => {
    if (!currentProject) return;
    mountView(
      deps.$('archiveContent'),
      <ArchiveView key={currentProject.id} project={currentProject} deps={deps} renderNonce={renderNonce} langVersion={langVersion} />
    );
  };
  subscribeLang(() => {
    if (currentProject && !deps.$('archivePage')?.hidden) paint();
  });
  return {
    render(project: Project | null) {
      currentProject = project;
      renderNonce += 1;
      if (!project) return;
      paint();
    }
  };
}

import {QuickDiscussion,studioCall,type Opening} from './components/QuickDiscussion';
import {EnvironmentAcceptance} from './components/EnvironmentAcceptance';
import {StudioSettings} from './components/StudioSettings';
import {PipelinePanel} from './lib/api';

type Destination=Opening&{tab?:string;runId?:string;taskId?:string;archive?:boolean;receipt?:string};
type Layer={kind:'discuss'|'settings'|'acceptance';detail:Destination};

function readStorage(key:string){
  try{return sessionStorage.getItem(key)}catch{return null}
}
function remember(key:string,value?:string){
  try{if(value)sessionStorage.setItem(key,value);else sessionStorage.removeItem(key)}catch{/* Private window. */}
}
function Workspace({projectId,screen,runId}:{projectId:string;screen:string;runId?:string}){
  const {useEffect,useState}=React;
  const talkKey='db.openTalk.'+projectId,settingsKey='db.settings.'+projectId;
  const [layer,open]=useState<Layer|undefined>(()=>{
    const query=new URLSearchParams(location.search);
    if(screen==='factory'&&query.get('projectId')===projectId){
      const target=query.get('accept');
      const valid=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
      if(runId&&valid.test(runId)&&target&&valid.test(target)){
        return {kind:'acceptance',detail:{projectId,runId,taskId:target==='1'?undefined:target}};
      }
      if(query.get('settings')==='appearance')return {kind:'settings',detail:{projectId,tab:'appearance'}};
      if(query.get('compose')==='brief')return {kind:'discuss',detail:{projectId}};
      if(query.has('history')||query.has('compose')||query.has('brief')||query.has('draft')||runId)return;
    }
    const tab=readStorage(settingsKey);
    if(tab)return {kind:'settings',detail:{projectId,tab}};
    if(readStorage(talkKey))return {kind:'discuss',detail:{projectId}};
  });
  const [notice,notify]=useState('');
  const [factory,showBoard]=useState(screen==='factory');
  useEffect(()=>{
    const update=()=>showBoard(!!document.querySelector('.fb-root'));
    const observer=new MutationObserver(update);
    observer.observe(document.body,{childList:true});update();
    return ()=>observer.disconnect();
  },[screen]);
  useEffect(()=>{
    const controller=new AbortController();
    const listen=(key:string,func:(d:Destination)=>void)=>{
      window.addEventListener('devbaton:'+key,event=>{
        const detail=(event as CustomEvent).detail;
        if(detail?.projectId===projectId)func(detail);
      },{signal:controller.signal});
    };
    window.addEventListener('popstate',()=>{
      if(!new URLSearchParams(location.search).has('accept'))open(old=>old?.kind==='acceptance'?undefined:old);
    },{signal:controller.signal});
    listen('settings-tab',d=>remember(settingsKey,d.tab));
    for(const kind of ['settings','acceptance','discuss'] as const)listen(kind,detail=>{
      if(kind==='settings')remember(settingsKey,detail.tab||'appearance');
      else remember(settingsKey);
      if(kind==='acceptance'&&!detail.runId){
        notify('请先在看板选中一条运行记录。');return;
      }
      if(kind==='acceptance'&&!detail.archive&&detail.runId){
        const url=new URL(location.href);
        if(url.searchParams.get('view')==='factory'&&url.searchParams.get('projectId')===projectId){
          url.searchParams.set('run',detail.runId);
          url.searchParams.set('accept',detail.taskId||'1');
          url.searchParams.delete('history');
          history.pushState({fromBoard:true},'',url);
        }
      }
      notify('');
      open(old=>old?.kind==='discuss'&&kind==='discuss'?old:{kind,detail});
    });
    return ()=>controller.abort();
  },[projectId]);
  useEffect(()=>{
    let stopped=false,timer:number|undefined;
    const busy=(on:boolean)=>window.dispatchEvent(new CustomEvent('devbaton:busy',{detail:on}));
    const refresh=async()=>{
      const list=await studioCall<Array<{status:string;draft?:string;files:unknown[]}>>(projectId,'talk.list').catch(()=>[]);
      if(stopped)return;
      const active=list.some(t=>t.status==='running');
      busy(active||list.some(t=>!!t.draft||t.files?.length));
      if(active)timer=window.setTimeout(refresh,3000);
    };
    if(layer)busy(true);
    else if(factory)void refresh();
    return ()=>{stopped=true;window.clearTimeout(timer);busy(false)};
  },[layer,projectId,factory]);
  function close(){
    if(layer?.kind==='acceptance'&&history.state?.fromBoard){
      history.back();return;
    }
    const url=new URL(location.href);
    if(url.searchParams.get('projectId')===projectId){
      url.searchParams.delete('settings');
      url.searchParams.delete('accept');
      url.searchParams.delete('compose');
      if(url.href!==location.href)history.replaceState(history.state,'',url);
    }
    remember(settingsKey);open(undefined);notify('');
  }
  const info=layer?.detail;
  return <>
    {!layer&&!factory&&(screen==='plan'||screen==='tests')&&
      <PipelinePanel projectId={projectId} view={screen} runId={runId}
        studioCall={(p:string,a:string,args:object)=>studioCall(p,a==='review.audit'?'pipeline.review':a.startsWith('deploy.')?'pipeline.'+a:a,args)}
        onAccept={(id:string)=>open({kind:'acceptance',detail:{projectId,runId:id}})}/>}
    {layer?.kind==='discuss'&&<QuickDiscussion key={projectId} opening={layer.detail} close={close} plan={async row=>{
      try{
        const reply=await studioCall<{briefId:string}>(projectId,'requirements.prepare',{id:row.id,version:row.version});
        if(!reply.briefId)throw Error('未取得新需求的版本');
        if(new URLSearchParams(location.search).get('projectId')!==projectId)return;
        remember(talkKey);
        if(new URLSearchParams(location.search).get('view')==='factory'){
          close();
          window.dispatchEvent(new CustomEvent('devbaton:prepared',{detail:{projectId,briefId:reply.briefId}}));
        }else location.assign('/?'+new URLSearchParams({view:'factory',projectId,brief:reply.briefId}));
      }catch(e){notify(e instanceof Error?e.message:'整理失败，请保留草稿重试')}
    }}/>}
    {layer?.kind==='settings'&&<StudioSettings key={projectId} projectId={projectId} tab={info?.tab} runId={info?.runId||runId} close={close}/>}
    {layer?.kind==='acceptance'&&info?.runId&&<EnvironmentAcceptance key={projectId+info.runId} projectId={projectId}
      onTask={task=>{
        const url=new URL(location.href);
        if(!info.archive&&url.searchParams.has('accept')&&url.searchParams.get('run')===info.runId){
          url.searchParams.set('accept',task||'1');
          history.replaceState(history.state,'',url);
        }
      }}
      runId={info.runId} taskId={info.taskId} archive={info.archive} receipt={info.receipt} close={close}/>}
    {notice&&<div role="alert" style={{position:'fixed',zIndex:200,top:18,left:'50%',transform:'translateX(-50%)',
      padding:'10px 14px',background:'Canvas',color:'CanvasText',boxShadow:'0 5px 20px #0003',borderRadius:10}}>
      {notice} <button aria-label="关闭提示" onClick={()=>notify('')}>×</button></div>}
  </>;
}

let host:HTMLElement|undefined;
export function mountWorkspace(projectId:string|undefined,screen:string){
  if(!host){
    host=document.createElement('div');
    host.id='studio-overlays';
    document.body.append(host);
  }
  const query=new URLSearchParams(location.search);
  const runId=query.get('projectId')===projectId?query.get('run')||undefined:undefined;
  mountView(host,projectId?<Workspace key={JSON.stringify([projectId,screen,runId,query.get('accept'),query.get('compose')])} projectId={projectId} screen={screen} runId={runId}/>:<></>);
}
