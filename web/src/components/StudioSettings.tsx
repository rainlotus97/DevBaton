import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {StudioSelect,StudioSwitch} from './StudioControls';
import {ThemeBaselines} from './ThemeBaselines';
import {StudioRolesEditor} from './StudioRoles';
import {preferredEngine} from '../lib/studioRoles';
import {engines,studioCall} from './QuickDiscussion';

type Props={projectId:string;close:()=>void;tab?:string;runId?:string};
type Theme='auto'|'dark'|'light';
const modes:Record<Theme,string>={auto:'跟随系统',dark:'深色',light:'浅色'};
const labels={appearance:'外观与展示',models:'Agent 与模型',roles:'角色与成员',review:'统计复核',mcp:'MCP 工具',baselines:'视觉基准'};
type Tab=keyof typeof labels;
const paths:Record<Tab,string>={
  appearance:'M3 4h18v13H3zM8 21h8m-4-4v4',
  models:'m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
  roles:'M15 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2m10-13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0m4-3a3.5 3.5 0 0 1 0 7m1 3a5 5 0 0 1 5 5v1',
  review:'m12 3 8 3v6q0 5-8 9-8-4-8-9V6zM8 12l3 3 5-6',
  mcp:'M8 4v5m8-5v5M5 9h14v2a7 7 0 0 1-14 0zm7 9v3',
  baselines:'M3 4h18v16H3zM12 4v16M3 16l4-4 5 5m0-4 4-4 5 5'
};
const delays=[{value:'0',label:'关闭'},{value:'10',label:'10 秒'},{value:'120',label:'2 分钟'},{value:'300',label:'5 分钟'}];
const themeKey='devbaton.factory.theme',idleKey='devbaton.factory.idleSeconds';
const read=(key:string)=>{try{return localStorage.getItem(key)}catch{return null}};
function initialTheme():Theme{
  const mode=read(themeKey)||read('devbaton.theme');
  return mode==='light'||mode==='auto'?mode:'dark';
}
function message(e:unknown){return e instanceof Error?e.message:'设置服务暂不可用'}
function Appearance(){
  const [saved,setSaved]=useState(initialTheme),[theme,setTheme]=useState(saved);
  const [delay,setDelay]=useState(()=>delays.find(d=>d.value===read(idleKey))?.value||'120');
  const [notice,show]=useState('');
  function save(){
    try{
      localStorage.setItem(idleKey,delay);
      localStorage.setItem(themeKey,theme);
      if(theme==='auto'){
        localStorage.removeItem('devbaton.theme');delete document.documentElement.dataset.theme;
      }else{
        localStorage.setItem('devbaton.theme',theme);document.documentElement.dataset.theme=theme;
      }
      const picker=document.querySelector<HTMLInputElement>('#themePicker input[value="'+theme+'"]');
      if(picker)picker.checked=true;
      setSaved(theme);show('已保存');
      window.dispatchEvent(new CustomEvent('devbaton:theme',{detail:theme}));
      window.dispatchEvent(new CustomEvent('devbaton:idle',{detail:Number(delay)}));
    }catch{show('无法保存，请检查本机存储权限')}
  }
  return <>
    <div className="ss-content">
      <div className="ss-line"><strong>外观主题</strong><small>当前 · <span data-testid="theme.active">{modes[saved]}</span></small></div>
      <div className="ss-themes" role="listbox" aria-label="选择外观主题">
        {(Object.keys(modes) as Theme[]).map(t=><button key={t} role="option" aria-selected={theme===t}
          data-testid={'theme.'+t} onClick={()=>{setTheme(t);show('')}}>
          <span className={'ss-sample '+t} aria-hidden="true">
            <svg viewBox="0 0 152 84" fill="none">
              <path d="M14 14h36M125 14h13" stroke="currentColor" opacity=".6" strokeWidth="4" strokeLinecap="round"/>
              <path d="M30 47h22c8 0 8-14 16-14h14c10 0 10 14 18 14h25M52 47c8 0 8 14 16 14h14c10 0 10-14 18-14" stroke="currentColor" opacity=".4" strokeWidth="2"/>
              {[ [28,47],[75,33],[75,61],[124,47] ].map(([x,y])=><rect key={x+'-'+y} x={x-12} y={y-7} width="24" height="14" rx="4" fill="currentColor"/>)}
            </svg>
          </span><span>{modes[t]}</span>
        </button>)}
      </div>
      <div className="ss-line"><div><strong>自动进入展示</strong><p>空闲时收起导航，保留任务流转。输入、拖放或运行中暂停计时。</p></div>
        <StudioSelect label="自动展示等待时间" value={delay} items={delays} onChange={v=>{setDelay(v);show('')}}/></div>
      <div className="ss-hint"><kbd>F</kbd> 切换展示 <kbd>空格</kbd> 开始讨论 <kbd>⌘ / Ctrl + ,</kbd> 设置 <kbd>Esc</kbd> 返回</div>
    </div>
    <footer><span role="status">{notice}</span><button className="ss-primary" data-testid="settings.save" onClick={save}>保存设置</button></footer>
  </>;
}

type Provider={mode:string;url:string;model:string;keyEnv:string;bridge:string};
type Probe={engine:string;version:string;installed:boolean;login:string;resume:boolean;readOnly:boolean;reason:string};
function Models({projectId,close}:Props){
  const [engine,pick]=useState(()=>preferredEngine()==='harness'?'codex':preferredEngine()),[probe,probed]=useState<Probe>();
  const [requests,count]=useState(0);
  function call<T>(action:string,args:object={}){
    if(action==='talk.send')count(n=>n+1);
    return studioCall<T>(projectId,action,args);
  }
  const [provider,setProvider]=useState<Provider>();
  const [busy,setBusy]=useState(''),[failure,fail]=useState(''),[status,report]=useState(''),[saved,mark]=useState('未修改');
  const [attempt,refresh]=useState(0);
  const alive=useRef(false);
  useEffect(()=>{
    alive.current=true;
    let active=true;
    call<Provider>('provider.get').then(c=>{
      if(active)setProvider({...c,model:c.model||'deepseek-chat'});
    }).catch(e=>{if(active)fail(message(e))});
    return ()=>{active=false;alive.current=false};
  },[projectId,attempt]);
  const login=probe?.login==='signed-out'?'未登录':probe?.login==='connected'?'已登录':probe?.installed?'无法确认':probe?'未安装':'未检测';
  const connected=probe?.engine===engine&&probe.login==='connected'&&probe.readOnly&&probe.resume;
  async function native(open=false){
    if(busy)return;
    setBusy('native');fail('');
    try{
      if(!open){probed(undefined);probed(await call<Probe>('native.probe',{engine}));return}
      if(!connected)return;
      const result=await call<{id:string}>('talk.create',{engine});
      if(alive.current){
        close();
        window.dispatchEvent(new CustomEvent('devbaton:discuss',{detail:{projectId,session:result.id}}));
      }
    }catch(e){fail(message(e))}finally{setBusy('')}
  }
  function edit(change:Partial<Provider>){
    setProvider(c=>c&&{...c,...change});fail('');report('');mark('未保存');
  }
  async function apply(test=false){
    if(!provider||busy)return;
    fail('');report('');setBusy(test?'test':'save');
    try{
      const {mode,url,model,keyEnv}=provider;
      const data=mode==='dsh'?{mode}:{mode,url:url.trim(),model:model.trim(),keyEnv:keyEnv.trim()};
      if(data.keyEnv&&!/^DEVBATON_MODEL_[A-Z][A-Z_0-9]{0,80}$/.test(data.keyEnv))
        throw Error('请填写专用环境变量名，勿粘贴密钥');
      if(test){
        const result=await call<{status:string}>('provider.test',data);
        report(result.status);
      }else{
        setProvider(await call<Provider>('provider.save',data));mark('已保存');
        window.dispatchEvent(new CustomEvent('devbaton-models-saved',{detail:{projectId}}));
      }
    }catch(e){if(test)report('连接失败');fail(message(e))}
    finally{setBusy('')}
  }
  return <>
    <div className="ss-content">
      <div>
        <div className="ss-line"><strong>本机执行器</strong><small>本页发送的对话请求 <span data-testid="request.count">{requests}</span></small></div>
        <div className="ss-line ss-native">
          <StudioSelect label="执行器" items={engines.filter(e=>e.value!=='harness')} value={engine} disabled={!!busy}
            onChange={value=>{pick(value);probed(undefined);fail('')}}/>
          <span data-testid="agent.login" role="status">{login}</span>
          <button data-testid="models.reload" disabled={!!busy} onClick={()=>native()}>{busy==='native'?'检测中…':'检测登录'}</button>
          <button data-testid="agent.run" disabled={!!busy||!connected} onClick={()=>native(true)}>打开讨论</button>
        </div>
        <p>{probe?.reason||(!probe?'沿用客户端登录和权限，检测时仅查询版本、登录与能力。':probe.version+' · 只读讨论 · 可续接原线程')}</p>
      </div>
      <div className="ss-divider">
        <div className="ss-line"><strong><span data-testid="engine.kind">自管</span>服务</strong>
          {provider&&<small>桥接 · <span data-testid="engine.bridge">{provider.bridge==='none'?'无':provider.bridge}</span></small>}</div>
        {provider?<div className="ss-fields">
          <div><small>接入方式</small><StudioSelect label="接入方式" disabled={!!busy} items={[{value:'compatible',label:'OpenAI 兼容 API'},{value:'dsh',label:'DSH 本机'}]}
            value={provider.mode} onChange={mode=>edit({mode,...(mode==='compatible'&&{keyEnv:'',model:'deepseek-chat'})})}/></div>
          {provider.mode==='dsh'?<p>使用本机 DSH 和 DEEPSEEK_API_KEY。连接检测仅检查本机配置。</p>:<>
            <label>服务地址<input data-testid="provider.url" autoComplete="off" spellCheck={false} disabled={!!busy} value={provider.url}
              placeholder="https://…/v1" onChange={e=>edit({url:e.target.value})}/></label>
            <label>模型名称<input data-testid="provider.model" autoComplete="off" spellCheck={false} disabled={!!busy} value={provider.model}
              onChange={e=>edit({model:e.target.value})}/></label>
            <label>密钥环境变量名（可选）<input data-testid="provider.keyEnv" autoComplete="off" spellCheck={false} disabled={!!busy}
              value={provider.keyEnv} placeholder="DEVBATON_MODEL_KEY" onChange={e=>edit({keyEnv:e.target.value})}/></label>
          </>}
        </div>:failure?<button onClick={()=>{fail('');refresh(n=>n+1)}}>重新读取</button>:<p>正在读取项目配置…</p>}
        {provider?.mode==='compatible'&&<p>只填写变量名。测试连接仅读取清单。生成能力需发送消息后核实。</p>}
      </div>
      {failure&&<div className="ss-error" role="alert">{failure}</div>}
    </div>
    <footer><span data-testid="provider.status" role="status">{status}</span><span data-testid="provider.saved">{saved}</span>
      <button disabled={!!busy||!provider} data-testid="provider.test" onClick={()=>apply(true)}>{busy==='test'?'检测中…':'测试连接'}</button>
      <button className="ss-primary" disabled={!!busy||!provider} data-testid="provider.save" onClick={()=>apply()}>保存服务</button></footer>
  </>;
}

type Policy={version:number;cross:boolean;model:string;configured:boolean;extraCalls:number;needsAuthorization?:boolean};
type Audit=Policy&{status:string;independent:boolean;extra?:{status?:string}};
function Review({projectId,runId}:Props){
  const [policy,setPolicy]=useState<Policy>(),[cross,setCross]=useState(false),[busy,setBusy]=useState('');
  const [report,setReport]=useState<Audit>(),[failure,fail]=useState(''),[notice,show]=useState('');
  const [revision,reload]=useState(0);
  useEffect(()=>{
    let active=true;
    studioCall<Policy>(projectId,'review.settings').then(p=>{if(active){setPolicy(p);setCross(p.cross)}})
      .catch(e=>{if(active)fail(message(e))});
    return ()=>{active=false};
  },[projectId,revision]);
  async function submit(run=false){
    if(!policy||busy)return;
    fail('');show('');setBusy(run?'run':'save');
    try{
      if(run){
        const result=await studioCall<Audit>(projectId,'review.run',{runId});
        setReport(result);setPolicy(result);setCross(result.cross);
      }else{
        const result=await studioCall<Policy>(projectId,'review.save',{cross,version:policy.version});
        setPolicy(result);setCross(result.cross);show('已保存');setReport(undefined);
      }
    }catch(e){fail(message(e))}
    finally{setBusy('')}
  }
  return <>
    <div className="ss-content">
      <div className="ss-line"><div><strong>验收统计复核</strong><p>允许附加模型检查脱敏的验收统计。主评审仍需独立完成代码审查。</p></div>
        <StudioSwitch label="多模型交叉复核" testId="review.cross" checked={cross}
          disabled={!policy||!!busy||(!cross&&!policy.configured)} onChange={v=>{setCross(v);show('');setReport(undefined)}}/></div>
      <div className="ss-box">
        <div className="ss-line"><span>附加模型</span><strong>{policy?.model||'尚未配置'}</strong></div>
        <div className="ss-line"><span>项目附加调用</span><strong data-testid="review.extraCalls">{policy?.extraCalls??'—'}</strong></div>
        <div className="ss-line"><span>独立复核通过</span><strong data-testid="review.independent">{report?.extra?.status==='通过'&&report.independent?'是':report?'否':'—'}</strong></div>
        <div className="ss-line"><small>{report?.status||(!runId?'请先选择有验收证据的运行':runId)}</small>
          <button data-testid="review.run" disabled={!!busy||!runId||!policy?.cross||!cross||policy.needsAuthorization}
            onClick={()=>submit(true)}>{busy==='run'?'复核中…':'运行复核'}</button></div>
      </div>
      <p>{policy?.needsAuthorization?'模型配置已变更，请核对后重新保存授权。':policy&&!policy.configured?'请先在 Agent 与模型中配置自管服务。':
        '保存仅更新本项目的授权。运行时需要与主评审不同的模型，不发送源码、凭据或对话。'}</p>
      {failure&&<div role="alert" className="ss-error">{failure} <button onClick={()=>{fail('');reload(n=>n+1)}}>重新读取</button></div>}
    </div>
    <footer><span role="status">{notice}</span><button className="ss-primary" data-testid="settings.save"
      disabled={!!busy||!policy||policy.cross===cross&&!policy.needsAuthorization} onClick={()=>submit()}>保存设置</button></footer>
  </>;
}

type Platform={project:string;mcp:boolean;connected:boolean;mode:string;execution:string;platform:string;arch:string};
function Tools({projectId}:Props){
  const [data,load]=useState<Platform>(),[error,fail]=useState(''),[attempt,retry]=useState(0);
  useEffect(()=>{
    let active=true;
    studioCall<Platform>(projectId,'platform.info').then(result=>{
      if(!active)return;
      if(result.project!==projectId)throw Error('当前项目已切换，请重新检查');
      load(result);
    }).catch(e=>{if(active)fail(message(e))});
    return ()=>{active=false};
  },[projectId,attempt]);
  const allowed=data?.project===projectId&&data.connected&&data.mcp&&data.mode!=='preview';
  function check(){fail('');load(undefined);retry(n=>n+1)}
  return <div className="ss-content">
    <div><strong>项目连接</strong><p>跟随当前工作目录，只使用本项目已授权的工具。</p></div>
    <div className="ss-box">
      <div className="ss-line"><span>项目服务 · <strong data-testid="service.state">{error?'离线':!data?'检查中…':data.connected?'已连接':'离线'}</strong></span>
        <button data-testid="service.connect" disabled={!data&&!error} onClick={check}>{data?.connected?'刷新连接':'重新连接'}</button></div>
      <div className="ss-line"><span>MCP 权限</span><strong data-testid="mcp.access">{error?'无法确认':!data?'检查中…':allowed?'已授权':'未授权'}</strong></div>
      <div className="ss-line"><span>运行平台</span><span>{data?[data.platform,data.arch].join(' · '):'—'}</span></div>
      <div className="ss-line"><span>执行环境</span><span>{data?.execution||'—'}</span></div>
      <div className="ss-line"><small>{data?.mode==='preview'?'隔离预览不调用项目工具':'仅核对当前项目的工具权限'}</small>
        <button data-testid="mcp.invoke" disabled={!allowed} onClick={check}>核对权限</button></div>
    </div>
    {error&&<div className="ss-error" role="alert">{error}</div>}
  </div>;
}

function SettingsPanel({projectId,tab,close,runId}:Props){
  const [page,setPage]=useState<Tab>(tab&&Object.hasOwn(labels,tab)?tab as Tab:'appearance');
  const dialog=useRef<HTMLElement>(null);
  const [mode,apply]=useState(initialTheme);
  useLayoutEffect(()=>{
    const original=document.activeElement;
    const layer=dialog.current!.parentElement;
    const siblings=Array.from(document.body.children).filter((e):e is HTMLElement=>e instanceof HTMLElement&&e!==layer&&!e.inert&&!e.matches('.db-modal-backdrop'));
    siblings.forEach(e=>e.inert=true);
    dialog.current?.focus({preventScroll:true});
    const change=()=>apply(initialTheme());
    window.addEventListener('devbaton:theme',change);
    return ()=>{
      window.removeEventListener('devbaton:theme',change);
      siblings.forEach(e=>e.inert=false);
      if(original instanceof HTMLElement&&original.isConnected)original.focus({preventScroll:true});
    };
  },[]);
  const props={projectId,close,runId};
  function change(next:Tab){
    setPage(next);
    window.dispatchEvent(new CustomEvent('devbaton:settings-tab',{detail:{projectId,tab:next}}));
  }
  return createPortal(<div className="ss-overlay" style={{colorScheme:mode==='auto'?'light dark':mode}}
    onMouseDown={e=>{if(e.target===e.currentTarget)close()}}>
    <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="项目设置" className="ss-panel"
      onKeyDown={e=>{
        if(e.defaultPrevented||e.nativeEvent.isComposing||document.querySelector('.db-modal-backdrop'))return;
        if(e.key==='Escape'){e.stopPropagation();close()}
        if(e.key==='Tab'){
          const fields=Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:enabled,input:enabled'));
          const first=fields[0],last=fields.at(-1);
          if(e.shiftKey&&(document.activeElement===first||document.activeElement===dialog.current)){e.preventDefault();last?.focus()}
          else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}
        }
      }}>
      <aside>
        <div className="ss-title">项目设置</div>
        <span className="ss-project" title={projectId} data-testid={document.querySelector('.fb-root [data-testid="project.current"]')?'settings.project':'project.current'}>{projectId}</span>
        <nav aria-label="设置分类">
          {(Object.keys(labels) as Tab[]).map(k=><button key={k} aria-current={k===page?'page':undefined} data-testid={'settings.'+k} onClick={()=>change(k)}>
            <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[k]}/></svg>
            {labels[k]}</button>)}
        </nav>
      </aside>
      <div className="ss-body">
        <header><h2>{labels[page]}</h2><button aria-label="关闭设置，放弃未保存的修改" title="关闭设置" data-testid="settings.cancel" onClick={close}>×</button></header>
        {page==='appearance'?<Appearance/>:page==='models'?<Models {...props}/>:page==='roles'?<StudioRolesEditor projectId={projectId}/>:page==='review'?<Review key={runId} {...props}/>:
          page==='mcp'?<Tools {...props}/>:<div className="ss-content">
            <div className="ss-line"><div><strong>成对确认深浅色基准</strong><p>查看采集结果，核对两个主题后一起确认。可恢复上一版。</p></div>
            <ThemeBaselines projectId={projectId}/></div>
          </div>}
      </div>
    </section>
  </div>,document.body);
}
export function StudioSettings(props:Props){return <SettingsPanel key={props.projectId} {...props}/>}
