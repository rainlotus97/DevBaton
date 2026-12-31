import {mountWorkspace} from '../../web/src/index.tsx';
import {App,applyDocumentTheme,applyHostStyleVariables} from '@modelcontextprotocol/ext-apps';
import '../../extensions/svg-inbox/select.js';
import {showProjectSetup} from '../../web/src/components/ProjectSetup.tsx';
import {startDevice} from './onboarding.js';
import {enableBindings} from './bindings.js';
import {workbench} from './workbench.js';
import {kinds,taskRecords,taskHandoff} from './task-records.js';
import {createMcpWorkbench} from './mcp-workbench.js';
import {getLang,setLang,applyStaticLabels,bi} from './ui/i18n.js';

const $=id=>document.getElementById(id);
const element=(tag,value,cls='')=>{
  const node=document.createElement(tag);
  node.textContent=value;
  node.className=cls;
  return node;
};
// Preview frames have their own local transport. Only MCP cards need a host handshake.
const embedded=window.parent!==window&&!document.body.hasAttribute('data-standalone-preview');
const app=embedded?new App({name:'DevBaton',version:'1.0.0'},{}):null;
const selections=new Map();
const mac=/Mac|iPhone|iPad/i.test(navigator.userAgentData?.platform||navigator.platform);
const captureKey=mac?'⌥ ⇧ U':'Alt + Shift + U', copyKey=mac?'⌘ C':'Ctrl + C';
const initial=embedded?null:new URLSearchParams(location.search);
const pairedKey=embedded?null:new URLSearchParams(location.hash.slice(1)).get('selection');
const paired=!!pairedKey&&/^[a-f0-9]{32}$/.test(pairedKey);
const standalone=!embedded&&pairedKey===null;
const modes=[...document.querySelectorAll('[data-mode]')];
const validMode=value=>value==='brief'||(embedded&&value==='workbench')||Object.hasOwn(kinds,value)?value:undefined;
let mode=validMode(initial?.get('mode')),pinned;
const single=()=>Object.hasOwn(kinds,mode);
let workspaceId,launchSeq=0,queuedLaunch;
let caps={},current,kind='design',offset=0,epoch=0,timer,busy=false,loaded=false,focused=false,chooseBound=false,projects=[];
const limit=18;
const selectedDesigns=()=>[...current.picks.values()].filter(row=>row.kind==='design');
$('capture').textContent='收集 SVG · '+captureKey;
$('capture').title='复制 SVG，用 '+captureKey+' 打开扩展，'+(mac?'⌘ V 粘贴，⌘ Enter 发送':'Ctrl + V 粘贴，Ctrl + Enter 发送');
function report(err){if(err)delete document.documentElement.dataset.starting;$('status').textContent=err?.message||err||'';}
function lock(value){
  $('switchBound').disabled=value;
  busy=$('project').disabled=$('refresh').disabled=$('board').inert=$('startMode').inert=value;
  if(!value&&queuedLaunch){
    const next=queuedLaunch;
    queuedLaunch=undefined;
    setup(next);
  }
}
const boardProject=p=>p?.online&&p.boundWorkspace&&!p.preview&&p.profile!=='inbox';
// Resolve the desktop destination before mounting any view. Paired handoffs,
// asset collections and explicit setup flows keep their own scoped screens.
function resolveBoard(project){
  if(!boardProject(project))return;
  const url=new URL(location.href),q=url.searchParams;
  if(q.has('collection')||q.get('settings')==='bindings'||q.get('setup')==='release'||
    (q.has('projectId')&&q.get('projectId')!==project.id)||
    (q.has('mode')&&!['task','brief'].includes(q.get('mode')))||
    (q.has('view')&&!['home','factory','plan','delivery','tasks','requirements','archive','history'].includes(q.get('view')))||
    (url.hash&&!['#tasks','#requirements','#review','#pr','#status'].includes(url.hash)))return;
  if(url.hash==='#status'||['archive','history'].includes(q.get('view')))q.set('history','1');
  if(q.has('mode'))q.set('compose',q.get('mode'));
  q.delete('mode');q.delete('setup');
  q.set('view','factory');q.set('projectId',project.id);url.hash='';
  if(url.href!==location.href)history.replaceState(history.state,'',url);
  mode=undefined;view='plan';
  try{localStorage.setItem('devbaton.lastProject',project.id)}catch{}
}
function route(){
  if(!standalone)return '';
  const url=new URLSearchParams(location.search);
  if(url.get('view')==='home'&&url.has('projectId')){
    const legacy={'#test':'tests','#tasks':'plan','#status':'archive','#requirements':'plan'};
    if(Object.hasOwn(legacy,location.hash))return legacy[location.hash];
  }
  if(['tests','testui'].includes(url.get('view')))return 'tests';
  if(['plan','factory'].includes(url.get('view')))return 'plan';
  if(url.get('view')==='archive')return 'archive';
  if(url.get('view')==='assets'||(!url.has('mode')&&url.has('projectId')&&url.has('collection')&&!url.has('view')))return 'assets';
  return url.has('mode')||['tasks','delivery'].includes(url.get('view'))?'':'home';
}
let view=route(),recentProject,allProjects=[];
const deliveryView=()=>view==='plan'||view==='tests'||view==='archive';
function choose(id,screen){
  const p=projects.find(p=>p.id===id);
  if(!p||p.example||busy)return;
  $('pickProject').close();
  const first=p.boundWorkspace&&!recentProject&&p.profile!=='inbox'&&!p.preview;
  go(p.online?(screen||(first?'factory':view||mode||'home')):'home',id);
}
function forget(id){
  selections.delete(id);
  if(recentProject===id){
    recentProject=null;
    $('pickProject').close();
    go('home','');
  }
}
function go(screen,id=recentProject,record=true){
  if(busy||!standalone)return;
  if(record&&boardProject(allProjects.find(p=>p.id===id))&&['home','plan'].includes(screen))screen='factory';
  view=screen==='factory'?'plan':['home','plan','tests','assets','archive'].includes(screen)?screen:'';
  mode=validMode(screen);
  projects=allProjects.filter(p=>!p.example||p.id===id);
  if(!projects.some(p=>p.id===id))id='';
  fillProjects();
  if(record){
    const url=new URL('/',location.origin);
    if(view&&view!=='home')url.searchParams.set('view',screen);
    if(mode)url.searchParams.set('mode',mode);
    if(id){
      if(view==='home')url.searchParams.set('view',view);
      url.searchParams.set('projectId',id);
    }
    if(url.href!==location.href)history.pushState(null,'',url);
  }
  if(!deliveryView()&&view!=='home'&&id&&selections.get(id)?.receipt)selections.delete(id);
  selectProject(id||'');
}
if(standalone)window.addEventListener('popstate',()=>{
  const params=new URLSearchParams(location.search);
  go(route()||validMode(params.get('mode'))||'home',params.get('projectId')||'',false);
});
const desk=workbench({$,element,mac,standalone,initial,call,go,choose,projects:()=>projects,
  async refreshProjects(){
    const token=++launchSeq;
    const data=await call('open_workspace');
    if(token!==launchSeq)return;
    allProjects=data.projects;
    projects=allProjects.filter(p=>!p.example||p.id===recentProject);
  },
  activeProject:()=>current,reloadDesigns:()=>browse(),forget,
  tasks:(id,taskId)=>openTasks(id,taskId),refresh:()=>$('refresh').onclick()
});
const canWorkbench=selected=>!!(embedded&&focused&&selected?.online&&selected.profile!=='inbox');
async function sendChat(text,statusEl){
  if(app&&caps.message){
    try{
      const res=await app.sendMessage({role:'user',content:[{type:'text',text}]});
      if(!res?.isError){
        if(statusEl)statusEl.textContent='已发送到当前对话。';
        return true;
      }
    }catch{}
  }
  if(app&&caps.updateModelContext){
    try{
      await app.updateModelContext({content:[{type:'text',text}]});
      if(statusEl)statusEl.textContent='已附加到当前对话，发送消息即可继续。';
      return true;
    }catch{}
  }
  try{
    await navigator.clipboard.writeText(text);
    if(statusEl)statusEl.textContent='已复制指令，粘贴到当前对话继续。';
    return true;
  }catch{
    if(statusEl)statusEl.textContent=text;
    return false;
  }
}
const mcpDesk=createMcpWorkbench({$,element,call,refresh:()=>$('refresh').onclick(),sendMessage:sendChat,openTasks:(id,taskId)=>openTasks(id,taskId)});
function modeState(){
  for(const button of modes)button.setAttribute('aria-pressed',button.dataset.mode===(single()?'task':mode));
}
function navigation(projectId){
  const selected=projects.find(p=>p.id===projectId);
  const full=standalone&&!focused;
  const allowDesk=canWorkbench(selected);
  if(!allowDesk&&mode==='workbench')mode=undefined;
  if(full){
    const screen=new URLSearchParams(location.search).get('view');
    document.body.classList.toggle('studio-board',screen==='factory'&&!!selected?.online);
    delete document.documentElement.dataset.starting;
    desk.directory(view,selected);
    mountWorkspace(selected?.online&&selected.profile!=='inbox'?selected.id:undefined,screen==='factory'?screen:view);
  }
  document.body.classList.toggle('assetsView',view==='assets');
  $('source').hidden=full&&(!selected?.online||view!=='');
  $('projectType').hidden=!selected||!full&&!focused;
  $('projectType').textContent=selected?.profile==='inbox'?'独立项目':'已连接执行器';
  $('startMode').hidden=full?!selected||!!view:!focused||!selected;
  $('modeWorkbench').hidden=!allowDesk;
  modeState();
  $('workspaceNav').hidden=!full;
  $('workflowEntry').hidden=!full||!selected||!!view;
  $('workflowLink').onclick=()=>go('home');
  $('panelBoard').hidden=!focused||!selected;
  $('panelBoard').onclick=()=>desk.board(selected);
}
function startHere(){
  if(!current||current.receipt||$('bindings').open||$('brief').value)return;
  if(single()&&kind!=='design')show('design');
  if(mode==='ui'){
    $('query').focus();
  }else if(mode)$('note').focus();
}
function changeMode(value){
  const wasHidden=$('library').hidden;
  mode=value;
  if(!embedded){
    const url=new URL(location.href);
    url.searchParams.set('mode',mode);
    history.replaceState(null,'',url);
  }
  if(current){
    const selected=projects.find(p=>p.id===current.projectId);
    if(value==='workbench'&&canWorkbench(selected)){
      $('board').hidden=true;
      $('mcpWorkbench').hidden=false;
      modeState();
      mcpDesk.load(selected);
      return;
    }
    const wasWorkbench=!$('mcpWorkbench').hidden;
    $('mcpWorkbench').hidden=true;
    if(wasWorkbench)$('board').hidden=false;
    updateButton();
    if(wasWorkbench){
      if(current.receipt)showReceipt();
      else edit();
      show('design');
    }else if(wasHidden&&!$('library').hidden)show('design');
    startHere();
  }else{
    modeState();
    $('project').focus();
  }
}
for(const button of modes)button.onclick=()=>changeMode(button.dataset.mode);
$('useTask').onclick=()=>go('task',current.projectId);
$('useBrief').onclick=()=>go('brief',current.projectId);
async function call(name,args={}){
  if(app&&workspaceId&&name!=='open_workspace')args={...args,workspaceId};
  const params={name,arguments:args};
  if(app){
    const result=await app.callServerTool(params);
    if(result.isError)throw Error(result.content?.[0]?.text||'项目连接失败');
    return name==='design_preview'?result._meta:result.structuredContent;
  }
  if(paired)params.selectionId=pairedKey;
  const res=await fetch('/card',{method:'POST',headers:{'Content-Type':'application/json','X-UIForge-Inbox':'1'},body:JSON.stringify(params)});
  const result=await res.json();
  if(!res.ok)throw Error(result.error);
  return result;
}
function selectProject(projectId,collection){
  if(busy)return;
  $('tasks').close();
  $('change').close();
  $('zoom').close();
  clearTimeout(timer);
  ++epoch;
  report();
  current=null;
  if(standalone){
    resolveBoard(projects.find(p=>p.id===projectId));
    recentProject=projectId;
    if(projects.some(p=>p.id===projectId&&p.online&&!p.example&&!p.preview)){
      try{localStorage.setItem('devbaton.lastProject',projectId)}catch{}
    }
    $('welcome').hidden=true;
    if(view==='home'||deliveryView()||!projects.find(p=>p.id===projectId)?.online){
      $('board').hidden=true;
      $('picks').replaceChildren();
      $('grid').replaceChildren();
      $('total').textContent='';
      $('review').hidden=true;
      $('reviewItems').replaceChildren();
      navigation(projectId);
      return;
    }
  }
  const selected=projects.find(p=>p.id===projectId);
  const showDesk=canWorkbench(selected)&&mode==='workbench';
  $('project').value=projectId;
  $('mcpWorkbench').hidden=!showDesk;
  $('board').hidden=!projectId||showDesk;
  $('welcome').hidden=!!projectId;
  navigation(projectId);
  if(!projectId){mcpDesk.clear();return;}
  if(view==='assets'&&selections.get(projectId)?.receipt)selections.delete(projectId);
  if(!selections.has(projectId))selections.set(projectId,{projectId,picks:new Map(),note:'',collection:''});
  current=selections.get(projectId);
  current.inbox=selected?.profile==='inbox';
  const targets=focused?[]:projects.filter(p=>p.online&&p.profile!=='inbox'&&p.id!==projectId);
  $('target').replaceChildren(new Option(paired?'只交接选中的设计稿':'只生成引用指令',''),...targets.map(p=>new Option(p.label,p.id)));
  if(!targets.some(p=>p.id===current.target))current.target='';
  $('target').value=current.target;
  for(const tab of document.querySelectorAll('[data-kind]'))tab.hidden=current.inbox&&tab.dataset.kind!=='design';
  $('brief').hidden=current.inbox;
  $('targetArea').hidden=focused||!current.inbox;
  if(collection!==undefined)current.collection=collection;
  $('note').value=current.note;
  $('expected').value=current.expected||'';
  $('brief').replaceChildren(new Option('新需求',''));
  $('collection').replaceChildren(new Option('全部收集组',''));
  if(showDesk){
    mcpDesk.load(selected,true);
    return;
  }
  if(view==='assets')current.showDesigns=true;
  if(current.receipt)showReceipt();
  else edit();
  show('design');
  startHere();
}
async function openExternal(url,statusEl){
  if(app&&caps.openLinks){
    try{if(!(await app.openLink({url}))?.isError)return true;}catch{}
  }
  try{
    await navigator.clipboard.writeText(url);
    if(statusEl)statusEl.textContent='链接已复制，请在浏览器打开。';
  }catch{
    if(statusEl)statusEl.textContent='请复制此链接到浏览器打开：'+url;
  }
  return false;
}
function showReview(items=[]){
  $('review').hidden=!items.length;
  $('reviewCommand').hidden=true;
  $('reviewStatus').textContent='';
  $('reviewItems').replaceChildren(...items.slice(0,3).map(({id,title,phase,reason})=>{
    const check=phase==='awaiting_acceptance';
    const manual=phase==='manual';
    const action=manual?'继续人工验收 '+id+'，先核对本地预览和检查项，不派发模型。'
      :check?'验收 '+id+'，先看证据，不发布。':'检查 '+id+' 的阻塞原因，暂不重试。';
    const command='DevBaton projectId='+pinned+' · '+action;
    const button=element('button','');
    button.dataset.run=id;
    button.title=[title,reason,command].filter(Boolean).join('\n');
    button.append(element('b',manual?'人工验收':check?'待验收':'需要你'),element('span',title||id),element('small',caps.message?'发送到对话':'复制指令'));
    button.onclick=async()=>{
      const field=$('reviewCommand');
      field.hidden=true;
      if(app&&caps.message){
        try{
          const res=await app.sendMessage({role:'user',content:[{type:'text',text:command}]});
          if(!res?.isError){
            if(button.isConnected)$('reviewStatus').textContent='已发送到当前对话。';
            return;
          }
        }catch{}
      }
      try{
        await navigator.clipboard.writeText(command);
        if(button.isConnected)$('reviewStatus').textContent='已复制，粘贴到当前对话继续。';
      }catch{
        if(!button.isConnected)return;
        field.value=command;
        field.hidden=false;
        field.select();
        $('reviewStatus').textContent='按 '+copyKey+' 复制，粘贴到当前对话继续。';
      }
    };
    return button;
  }));
}
function fillProjects(){
  const options=projects.map(p=>{
    const item=new Option(p.label+(p.online?'':'（离线）'),p.id);
    item.disabled=!p.online;
    return item;
  });
  $('project').replaceChildren(...(view==='assets'?[]:[new Option('选择项目','')]),...options);
  return options;
}
function setup(data){
  if(!data?.projects)return;
  if(busy){queuedLaunch=data;return;}
  if(embedded){
    // The host may reuse this very iframe for a different conversation.
    const switched=pinned!==data.projectId||workspaceId!==data.workspaceId;
    if(switched){
      mcpDesk.clear();
      selections.clear();
      $('projectBoard').close();
      for(const id of ['grid','picks','groups','reviewItems'])$(id).replaceChildren();
      for(const id of ['note','expected','files','query','prompt'])$(id).value='';
      mode=validMode(data.mode);
    }else if(data.mode)mode=validMode(data.mode);
    workspaceId=data.workspaceId;
    pinned=data.projectId;
    focused=!!data.focused;
  }else if(paired&&!pinned)pinned=data.projectId||initial.get('projectId');
  chooseBound=!!data.chooseBound;
  focused=chooseBound?false:focused||!!(data.focused||pinned);
  const requested=!loaded&&initial?.get('projectId');
  if(!loaded&&!mode)mode=validMode(data.mode);
  loaded=true;
  const scoped=pinned||data.projectId;
  allProjects=data.projects;
  projects=focused?allProjects.filter(p=>scoped?p.id===scoped:data.projects.length===1):
    allProjects.filter(p=>!p.example||p.id===requested||p.id===current?.projectId||deliveryView()&&p.id===recentProject);
  document.body.classList.toggle('focused',focused);
  document.body.classList.toggle('full',standalone&&!focused);
  $('expand').hidden=!(focused&&(!embedded||data.workflowUrl));
  $('project').hidden=focused||standalone||chooseBound;
  $('switchBound').hidden=!embedded||!workspaceId;
  $('boundChoices').hidden=!chooseBound;
  $('boundChoices').replaceChildren();
  if(chooseBound)for(const p of projects){
    const button=element('button','', 'bound-option');
    button.dataset.boundProject=p.id;
    button.disabled=!p.online;
    button.append(element('strong',p.label),element('small',p.id+' · '+(!p.online?'离线':p.profile==='inbox'?'独立项目':'执行项目')));
    button.onclick=()=>openPanel({chooseProject:true,projectId:p.id});
    $('boundChoices').append(button);
  }
  $('openBindings').hidden=embedded||pairedKey!==null;
  if(projects.some(p=>p.preview)){
    $('newWorkflow').disabled=$('newBinding').disabled=true;
    $('bindingChoices').hidden=true;
  }
  const active=chooseBound?null:projects.find(p=>p.id===scoped)||(projects.length===1?projects[0]:null);
  if(!mode&&canWorkbench(active))mode='workbench';
  if(focused&&embedded&&data.workflowUrl){
    $('expand').textContent='交付工作台 ↗';
    $('expand').href=data.workflowUrl;
    $('expand').onclick=e=>{if(!app)return;e.preventDefault();void openExternal($('expand').href,$('status'));};
  }else if(focused&&active){
    $('expand').textContent='完整工作台 ↗';
    $('expand').href='/?view=factory&projectId='+encodeURIComponent(active.id);
    $('expand').onclick=null;
  }
  $('currentProject').hidden=!focused;
  $('currentProject').textContent=active?.label||active?.id||'当前目录尚未绑定';
  $('currentProject').title=active?.id||'';
  showReview(focused&&active?.online&&active.profile!=='inbox'?data.review:[]);
  const options=fillProjects();
  const online=options.filter(o=>!o.disabled);
  if(standalone){
    if(recentProject===undefined)startDevice({$,initial,projects});
    const desired=requested||recentProject||projects.find(p=>p.preview&&p.defaultPreview)?.id;
    const candidates=projects.filter(p=>!p.example&&boardProject(p));
    const last=(()=>{try{return localStorage.getItem('devbaton.lastProject')}catch{return null}})();
    const auto=projects.find(p=>p.id===last&&p.online&&!p.example)||(candidates.length===1?candidates[0]:null);
    const choice=projects.find(p=>p.id===desired)||(!desired&&initial.get('view')!=='projects'?auto:null);
    selectProject(choice?.id||'',requested&&requested===choice?.id?initial.get('collection')||'':undefined);
    return;
  }
  const id=chooseBound?'':focused?active?.id:requested||data.projectId||current?.projectId||(options.length===1?options[0].value:'');
  const link=$('bindDirectory');
  link.hidden=!((chooseBound||focused&&!projects.length)&&data.settingsUrl);
  if(!link.hidden){
    link.textContent='在完整版设置中绑定目录';
    link.href=data.settingsUrl;
  }
  $('welcomeText').textContent=chooseBound&&projects.length?'选择本面板的项目':!link.hidden?'请绑定当前目录，完成后点刷新。':!online.length?'暂无在线项目 · 启动项目后刷新':'选择项目，组合需求资料';
  selectProject(online.some(o=>o.value===id)?id:'',requested&&requested===id?initial.get('collection')||'':data.collection);
  if(id&&!current&&online.length)$('welcomeText').textContent='项目离线，请检查工作流。';
}
$('bindDirectory').onclick=async e=>{
  if(!app)return;
  e.preventDefault();
  const url=$('bindDirectory').href;
  if(await openExternal(url,$('welcomeText')))return;
  $('bindDirectory').textContent=url;
};
$('project').onchange=async e=>{
  if(standalone&&!e.target.value)return go('home');
  selectProject(e.target.value);
};
async function openPanel(args={}){
  const token=++launchSeq;
  const start=epoch;
  $('boundChoices').inert=true;
  try {
    const data=await call('open_workspace',args);
    if(token!==launchSeq||(!embedded&&start!==epoch))return;
    setup(data);
  }catch(e){
    if(token!==launchSeq)return;
    if(embedded&&args.workspaceId){
      setup({projects:[],chooseBound:true});
      return openPanel({chooseProject:true});
    }
    if(paired){
      // Expired and rebound browser handoffs cannot fall back to a project.
      selectProject('');
      $('currentProject').textContent='交接已失效';
      $('expand').hidden=true;
      showReview([]);
    }
    if(!loaded||!current)$('welcomeText').textContent='工作台连接失败 · '+e.message;
    report(e);
  }finally{
    if(token===launchSeq)$('boundChoices').inert=false;
  }
}
$('switchBound').onclick=()=>openPanel({chooseProject:true});
$('refresh').onclick=()=>{
  if(standalone)desk.invalidate(recentProject);
  return openPanel(workspaceId?{workspaceId}:chooseBound?{chooseProject:true}:{});
};
function show(view){
  kind=view;
  $('capture').hidden=kind!=='design';
  document.querySelectorAll('[data-kind]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.kind===kind));
  $('query').value='';
  $('collection').hidden=kind!=='design';
  browse();
}
document.querySelectorAll('[data-kind]').forEach(b=>b.onclick=()=>show(b.dataset.kind));
$('query').oninput=()=>{
  ++epoch;
  clearTimeout(timer);
  timer=setTimeout(()=>browse(),180);
};
$('collection').onchange=e=>{current.collection=e.target.value;browse();};
$('prev').onclick=()=>browse(offset-limit);
$('next').onclick=()=>browse(offset+limit);

async function browse(start=0){
  clearTimeout(timer);
  if(!current||$('library').hidden)return;
  const token=++epoch;
  const {projectId,collection}=current;
  const query=$('query').value;
  offset=Math.max(0,start);
  report();
  const container=$('grid');
  const scope=JSON.stringify([projectId,kind]);
  if(container.dataset.scope!==scope||!container.childElementCount){
    const placeholder=element('div',document.documentElement.lang==='en'?'Loading…':'读取中…','empty db-page-loading');
    placeholder.prepend(element('div','','db-loading-bar active'));
    container.replaceChildren(placeholder);
    container.dataset.scope=scope;
  }
  container.inert=true;
  container.setAttribute('aria-busy','true');
  $('total').textContent='';
  for(const id of ['all','prev','next'])$(id).hidden=true;
  try{
    const design=kind==='design';
    const data=design?await call('design_catalog',{projectId,collection,offset,limit,query})
      :await call('find_reference',{projectId,kind,limit:60,query});
    if(token!==epoch)return;
    if(design){
      const groups=data.collections||[];
      $('groups').replaceChildren(...groups.map(g=>new Option(g,g)));
      $('collection').replaceChildren(new Option('全部收集组',''),...groups.map(g=>new Option(g,g)));
      if(collection&&!groups.includes(collection))$('collection').add(new Option(collection,collection));
      $('collection').value=collection;
      const chosen=$('brief').value;
      $('brief').replaceChildren(new Option('新需求',''),...(data.briefs||[]).map(b=>new Option('续接 · '+b.title+' / v'+b.version,b.id)));
      $('brief').value=chosen;
      if(!$('brief').value)$('brief').value='';
    }
    if(design&&offset>=data.total&&offset>0)return browse(Math.max(0,offset-limit));
    $('total').textContent=(data.total>data.items.length?(start+1)+'–'+(start+data.items.length)+' / ':'')+data.total+' 项';
    $('prev').hidden=!start;
    $('next').hidden=!design||start+limit>=data.total;
    const grid=$('grid');
    grid.inert=false;
    grid.removeAttribute('aria-busy');
    grid.classList.toggle('list',!design);
    grid.replaceChildren();
    if(!data.items.length){
      const tips={design:'还没有设计稿\n'+$('capture').title,document:'可添加 PNG、HTML、CSS、PDF、DOCX 或文本文件',case:'当前项目暂无可引用用例'};
      grid.append(element('div',data.warnings?.[0]||(query||design&&collection?'没有匹配项':tips[kind]),'empty'));
      return;
    }
    const previews=[],gallery=[];
    const entries=data.items.map(row=>{
      const key=design?row.id:JSON.stringify(row.ref);
      const b=element('button','',design?'tile':'ref');
      let tile=b;
      b.dataset.key=key;
      if(design){
        b.dataset.design=row.id;
        const img=document.createElement('img');
        img.alt='预览加载中';
        b.append(img);
        tile=element('div','','art');
        const enlarge=element('button','查看','enlarge');
        enlarge.setAttribute('aria-label','预览 '+row.name);
        const index=gallery.push({row,img})-1;
        enlarge.onclick=()=>openPreview(gallery,index);
        tile.append(b,enlarge);
        previews.push(async()=>{
          try{
            const result=await call('design_preview',{projectId,id:row.id});
            if(token===epoch){
              img.alt=row.name;
              img.onerror=()=>{img.alt='暂无预览';};
              img.src=imageURL(result);
            }
          }catch{img.alt='暂无预览';}
          if(token===epoch&&$('zoom').open&&$('zoom').dataset.id===row.id)displayPreview(gallery,index);
        });
      }
      b.title=design?[row.name,row.collection,row.id].join(' · '):row.name;
      b.append(element('b',row.name),element('small',design?row.id:row.detail));
      const pick={...row,kind,use:'auto'};
      b.onclick=()=>{
        if(token!==epoch)return;
        if(current.picks.has(key))current.picks.delete(key);
        else current.picks.set(key,pick);
        render();
      };
      grid.append(tile);
      return [key,pick];
    });
    $('all').hidden=!design;
    $('all').onclick=()=>{
      const remove=entries.every(([k])=>current.picks.has(k));
      if(token!==epoch)return;
      for(const [key,pick] of entries)if(remove)current.picks.delete(key);else if(!current.picks.has(key))current.picks.set(key,pick);
      render();
    };
    render();
    async function worker(){while(previews.length&&epoch===token)await previews.shift()();}
    await Promise.all([worker(),worker(),worker()]);
  }catch(e){if(token===epoch){container.inert=false;container.removeAttribute('aria-busy');container.replaceChildren();report(e);}}
}
function imageURL({png,svg}){
  if(png)return 'data:image/png;base64,'+png;
  if(!svg)throw Error('没有可用的预览');
  // Fragments copied from a web page may inherit XML namespaces. Keep them in
  // image mode throughout, including the enlarged view.
  const source=svg.replace(/<svg\b[^>]*>/i,tag=>{
    let attrs='';
    if(!/\sxmlns\s*=/.test(tag))attrs+=' xmlns="http://www.w3.org/2000/svg"';
    if(svg.includes('xlink:')&&!/\sxmlns:xlink\s*=/.test(tag))attrs+=' xmlns:xlink="http://www.w3.org/1999/xlink"';
    return tag.slice(0,4)+attrs+tag.slice(4);
  });
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(source);
}
function scale(large){
  $('canvas').classList.toggle('large',large);
  $('canvas').scrollTo(0,0);
  $('scale').textContent=large?'适应窗口':'放大';
  $('scale').setAttribute('aria-pressed',String(large));
}
function displayPreview(gallery,index){
  const {row,img}=gallery[index];
  $('zoom').dataset.id=row.id;
  $('zoomTitle').textContent=row.name;
  $('zoomInfo').textContent=[row.collection,row.id,(index+1)+' / '+gallery.length].join(' · ');
  $('full').alt=img.alt;
  if(img.src)$('full').src=img.src;
  else $('full').removeAttribute('src');
  $('back').disabled=index===0;
  $('forward').disabled=index===gallery.length-1;
  $('back').onclick=()=>displayPreview(gallery,index-1);
  $('forward').onclick=()=>displayPreview(gallery,index+1);
  $('scale').disabled=!img.src;
  scale(false);
}
function openPreview(gallery,index){
  displayPreview(gallery,index);
  $('zoom').showModal();
}
$('zoom').onkeydown=e=>{
  if(e.key==='ArrowLeft')$('back').click();
  if(e.key==='ArrowRight')$('forward').click();
};
$('zoom').onclose=()=>{
  $('full').removeAttribute('src');
  $('back').onclick=$('forward').onclick=null;
};
$('closeZoom').onclick=()=>$('zoom').close();
$('scale').onclick=()=>scale(!$('canvas').classList.contains('large'));

function manage(action){
  const owner=current,rows=selectedDesigns(),ids=rows.map(r=>r.id);
  if(!rows.length||busy)return;
  const remove=action==='remove',move=action==='collection';
  const form=$('changeForm'),dialog=$('change'),field=$(move?'editValue':'renameValue');
  $('changeTitle').textContent=remove?'确认移除 '+ids.length+' 张设计稿？':move?'移入收集组':'重命名设计稿';
  $('changeList').replaceChildren(...rows.map(r=>element('div',r.name+' · '+r.id)));
  $('groupLabel').hidden=!move;
  $('renameLabel').hidden=move||remove;
  $('removeWarning').hidden=!remove;
  field.value=move?'':rows[0].name;
  $('editError').textContent='';
  $('confirmChange').textContent=remove?'确认移除':move?'确认归组':'保存';
  $('confirmChange').classList.toggle('danger',remove);
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  // Desktop hosts may permit scripts while blocking form submissions.
  field.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing&&!e.defaultPrevented&&field.getAttribute('aria-expanded')!=='true')
      $('confirmChange').click();
  };
  $('confirmChange').onclick=async()=>{
    if(busy||current!==owner)return;
    const value=remove?true:field.value.trim();
    if(!value){$('editError').textContent='请输入名称';return;}
    lock(true);
    form.inert=true;
    try{
      const result=await call('design_manage',{projectId:owner.projectId,ids,[action]:value});
      if(result.updated!==ids.length)throw Error('部分设计稿未更新，请刷新后核对');
      for(const row of rows){
        if(remove)owner.picks.delete(row.id);
        else row[action]=value;
      }
      if(move)owner.collection=value;
      if(!remove)$('query').value='';
      dialog.close();
      render();
      if(kind==='design')await browse(remove?offset:0);
    }catch(err){$('editError').textContent=err.message;}
    finally{lock(false);form.inert=false;}
  };
  dialog.showModal();
  if(remove)$('cancelChange').focus();
  else field.select();
}
$('cancelChange').onclick=()=>$('change').close();
$('move').onclick=()=>manage('collection');
$('rename').onclick=()=>manage('name');
$('remove').onclick=()=>manage('remove');

function render(){
  const buttons=[...$('grid').querySelectorAll('button[data-key]')];
  buttons.forEach(b=>b.setAttribute('aria-pressed',current.picks.has(b.dataset.key)));
  $('all').textContent=buttons.every(b=>current.picks.has(b.dataset.key))?'取消本页':'选中本页';
  $('picks').replaceChildren();
  for(const [key,row] of current.picks){
    const chip=element('div','','chip');
    chip.title=[row.name,row.collection,row.id].filter(Boolean).join(' · ');
    chip.append(element('span',row.name));
    if(row.kind==='design'){
      const use=document.createElement('select');
      use.id='purpose-'+row.id;
      use.setAttribute('aria-label',row.name+' 的用途');
      for(const [id,name] of Object.entries({auto:'自动',page:'页面',component:'组件',existing:'已有'}))use.add(new Option(name,id));
      use.value=row.use;
      use.onchange=()=>{row.use=use.value;};
      chip.append(use);
    }
    const del=element('button','×');
    del.setAttribute('aria-label','取消选择 '+row.name);
    del.onclick=()=>{current.picks.delete(key);render();};
    chip.append(del);
    $('picks').append(chip);
  }
  const count=selectedDesigns().length;
  $('selection').textContent=count+' 张设计稿';
  $('rename').disabled=count!==1;
  $('rename').title=count===1?'修改设计稿名称':'仅可对单张设计稿改名';
  $('count').textContent='本轮资料 · '+current.picks.size;
  updateButton();
}
function handoffOnly(){
  return single()||current.inbox&&!current.target&&mode!=='brief';
}
function taskWarning(){
  if(current.picks.size!==selectedDesigns().length)return '单任务只接收文字和设计稿。请移除文档、用例，或切回「从需求开始」。';
  if(current.target)return '单任务保存在当前项目。请先清空目标工作流，或切回「从需求开始」。';
  return '';
}
function taskLibrary(){
  const optional=single()&&mode!=='ui';
  const folded=optional&&!current.showDesigns;
  $('library').hidden=folded;
  $('board').classList.toggle('textTask',folded);
  $('taskDesigns').hidden=!optional;
  $('taskDesigns').setAttribute('aria-expanded',String(!folded));
  $('taskDesigns').textContent=folded?(selectedDesigns().length?'查看设计稿':'＋ 添加设计稿'):'收起设计稿';
}
$('taskDesigns').onclick=()=>{
  current.showDesigns=!current.showDesigns;
  taskLibrary();
  if(current.showDesigns){
    show('design');
    $('query').focus();
  }else{
    ++epoch;
    $('note').focus();
  }
};
function updateButton(){
  if(current.receipt)return;
  taskLibrary();
  const task=single();
  const resume=!!$('brief').value;
  const collect=handoffOnly();
  const attached=[...current.picks.values()].some(row=>row.file);
  const warning=task?taskWarning():'';
  const text=current.note.trim();
  const designs=selectedDesigns().length;
  const assets=view==='assets';
  $('assetUse').hidden=!assets;
  $('assetRef').hidden=true;
  $('useTask').disabled=$('useBrief').disabled=!designs;
  $('startMode').hidden=assets||$('projectType').hidden||resume||!!current.receipt;

  $('brief').hidden=assets||task||current.inbox&&(mode!=='brief'||!!current.target)||!!current.receipt;
  if(current.inbox)$('target').options[0].text=mode==='brief'?'保存在本项目':paired?'只交接选中的设计稿':'只生成引用指令';
  $('targetArea').hidden=assets||focused||!current.inbox||resume||$('target').options.length<=1||task&&!current.target;
  for(const tab of document.querySelectorAll('[data-kind]'))tab.hidden=(assets||task||current.inbox)&&tab.dataset.kind!=='design';
  $('editor').classList.toggle('single',task);
  $('count').textContent=assets?'已选 '+designs+' 张':task?'任务描述':mode==='brief'?'需求资料':'本轮资料 · '+current.picks.size;
  $('expected').hidden=$('saveTask').hidden=!task;
  $('saveTask').disabled=!!warning||!text&&!(['ui','task'].includes(mode)&&designs);
  $('taskWarning').textContent=warning;
  $('taskWarning').hidden=!warning;
  $('note').setAttribute('aria-label',task?'任务描述':'需求目标');
  modeState();
  $('note').placeholder=mode==='brief'?'要为谁解决什么问题？怎样才算完成？':
    mode==='task'?'想改什么？可以描述问题、预期行为，或直接选一张设计稿。':
    mode==='bug'?'如何复现？实际发生了什么？':
    mode==='tech'?'要改动什么？有哪些技术约束？':
    mode==='ui'?'描述这个界面的布局、状态或交互':focused&&current.inbox?'选择设计稿后，可补充整理要求':'想解决什么问题？可直接用文档和设计稿开始';
  $('library').inert=resume||!!current.receipt;
  $('manage').hidden=resume||!selectedDesigns().length;
  $('attach').hidden=assets||task||resume||current.inbox&&collect;
  $('picks').hidden=$('note').hidden=resume;
  $('hint').textContent=assets?(designs?'':'选择设计稿，再归组或用于任务。'):resume?'继续上次讨论，已选资料会保留在本页。':
    task?(warning||mode==='task'?'':mode==='ui'?'选稿或填写描述，保存后可跟踪进度。':'填写任务描述即可，保存后可跟踪进度。'):
    collect&&attached?'已添加文档，请选择目标项目或取消选择文档。':
    focused&&collect?'只交接选稿。需要保存文档时选「从需求开始」。':
    mode==='brief'?(current.target?'只导入选中的稿件及本次输入。':'直接写需求，也可附上设计稿或文档。'):
    focused?'选资料或直接写需求，回到对话继续规划。':
    collect?(paired?'只交接编号和备注，暂不生成 IR。':'选择设计稿生成引用指令。提交规划时才生成 IR。'):
    '仅在提交规划时为所选 SVG 生成 IR。';
  if(assets){
    $('note').hidden=true;
    $('handoff').disabled=!designs;
    $('handoff').textContent='复制选稿引用';
    return;
  }
  $('handoff').disabled=task?$('saveTask').disabled:collect?attached||(!selectedDesigns().length&&!(mode&&current.note.trim())):
    current.inbox&&current.target?!selectedDesigns().length:!resume&&!current.picks.size&&!current.note.trim();
  $('handoff').textContent=current.inbox&&mode==='brief'&&!current.target&&!resume?(paired?'保存需求并交接 ↗':'保存需求并生成指令'):task?'只讨论，不保存':paired?(collect?'交给当前对话 ↗':resume?'继续讨论 ↗':'保存需求并交接 ↗'):collect&&!focused?'生成引用指令':resume?'继续讨论 ↗':caps.message?'交给当前对话 ↗':caps.updateModelContext?'附到当前对话':collect?'生成引用指令':'提交规划并生成指令';
  if(task&&!paired&&!embedded)$('saveTask').textContent='保存任务';
  $('handoff').title=mac?'⌘ Enter':'Ctrl + Enter';
}
$('target').onchange=e=>{current.target=e.target.value;updateButton();};
$('brief').onchange=updateButton;
$('note').oninput=e=>{current.note=e.target.value;updateButton();};
$('expected').oninput=e=>{current.expected=e.target.value;};
$('note').onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing&&(mac?e.metaKey:e.ctrlKey)){e.preventDefault();$('handoff').click();}
};
$('attach').onclick=()=>$('files').click();
$('files').onchange=e=>{
  for(const file of e.target.files)current.picks.set('file:'+file.name+':'+file.size+':'+file.lastModified,{name:file.name,file});
  e.target.value='';
  render();
};
const encode=file=>new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve({name:file.name,base64:reader.result.split(',')[1]});
  reader.onerror=()=>reject(Error('无法读取 '+file.name));
  reader.readAsDataURL(file);
});
async function pin(){
  if($('brief').value)return {projectId:current.projectId,briefId:$('brief').value};
  const picks=[...current.picks.values()];
  const uploads=picks.filter(r=>r.file);
  if(uploads.reduce((sum,r)=>sum+r.file.size,0)>15*1024*1024)throw Error('每组文档合计最多 15 MiB');
  const files=await Promise.all(uploads.map(r=>encode(r.file)));
  const designs=picks.filter(r=>r.kind==='design').map(({id,use})=>({id,use}));
  const references=picks.filter(r=>r.ref).map(r=>r.ref);
  const target=current.inbox?(current.target?{targetProjectId:current.target}:{local:true}):{};
  return call('compose_brief',{projectId:current.projectId,...target,note:current.note,files,designs,references});
}
function edit(){
  $('receipt').hidden=true;
  $('editor').hidden=$('library').inert=false;
  $('brief').hidden=current.inbox;
  render();
}
function showReceipt(){
  taskLibrary();
  const taskId=current.receipt.taskId;
  $('viewTask').hidden=!taskId;
  $('planSaved').hidden=!taskId||!standalone;
  $('planSaved').onclick=()=>go('plan',current.projectId);
  $('startMode').hidden=true;
  $('receipt').hidden=false;
  $('editor').hidden=$('brief').hidden=$('library').inert=true;
  $('count').textContent=taskId?'任务已保存 · '+taskId:current.receipt.collect?'引用已整理':'需求已保存';
  $('reset').textContent=taskId?'新任务':current.receipt.collect?'返回选择':'新需求';
  $('state').textContent=current.receipt.state;
  $('prompt').value=current.receipt.text;
  $('prompt').hidden=!!current.receipt.shared;
  $('copy').textContent=current.receipt.shared?'复制备用指令':'复制指令';
}
async function share(receipt,selection){
  try {
    const res=await fetch('/selection',{method:'POST',headers:{'Content-Type':'application/json','X-UIForge-Inbox':'1'},
      body:JSON.stringify({selectionId:pairedKey,...selection})});
    const result=await res.json();
    if(!res.ok||!result.submittedAt)throw Error(result.error||'未收到交接回执');
    receipt.shared=true;
    receipt.state='已准备好，回到对话说「读取右侧选择」';
  }catch(e){
    receipt.state='交接未完成，请复制指令继续。'+e.message;
  }
}
async function deliver(receipt,selection){
  if(paired)return share(receipt,selection);
  if(queuedLaunch){
    receipt.state='工作区已切换，本次内容未发送到对话。';
    return;
  }
  const content=[{type:'text',text:receipt.text}];
  try{
    if(caps.message){
      const result=await app.sendMessage({role:'user',content});
      if(!result?.isError){
        receipt.shared=focused;
        receipt.state='已交给当前对话';
      }
    }else if(caps.updateModelContext){
      await app.updateModelContext({content});
      receipt.shared=focused;
      receipt.state='已附加，在对话里说「'+(receipt.taskId?'继续处理任务':receipt.collect?'讨论本次选择':'继续规划')+'」';
    }
  }catch{receipt.state='宿主未确认，请复制指令继续';}
}
const openTasks=taskRecords({$,element,call,deliver,lock,copyKey,canDeliver:()=>paired||caps.message||caps.updateModelContext});
$('taskRecords').onclick=()=>openTasks(current.projectId);
$('viewTask').onclick=()=>openTasks(current.projectId,current.receipt.taskId);
$('saveTask').onclick=async()=>{
  if(busy||current.receipt||!single()||$('saveTask').disabled||taskWarning())return;
  lock(true);
  report();
  $('saveTask').textContent='正在保存…';
  try{
    const {projectId}=current;
    const designs=selectedDesigns().map(({id,use})=>({id,use}));
    const payload={projectId,action:'create',kind:mode,note:current.note.trim(),designs};
    if(current.expected?.trim())payload.expected=current.expected.trim();
    // Retry a failed response with the same key until the user changes the draft.
    const fingerprint=JSON.stringify(payload);
    if(current.request?.fingerprint!==fingerprint){
      const requestId=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
      current.request={fingerprint,requestId};
    }
    const item=await call('task',{...payload,requestId:current.request.requestId});
    const {selection,receipt}=taskHandoff(projectId,item);
    current.receipt=receipt;
    await deliver(receipt,selection);
    showReceipt();
  }catch(e){report(e);}
  finally{lock(false);$('saveTask').textContent=paired||embedded?'保存任务并交接':'保存任务';}
};
$('handoff').onclick=async()=>{
  if(busy||current.receipt||$('handoff').disabled)return;
  if(view==='assets'){
    const ref={projectId:current.projectId,designs:selectedDesigns().map(({id,use})=>({id,use}))};
    const text='请用 DevBaton design_catalog 核对所选稿件，暂不开工。'+JSON.stringify(ref);
    const source=current;
    try{
      await navigator.clipboard.writeText(text);
      if(view==='assets'&&current===source)$('handoff').textContent='已复制';
    }catch{
      if(view!=='assets'||current!==source)return;
      const field=$('assetRef');
      field.hidden=false;
      field.value=text;
      field.select();
      $('hint').textContent='按 '+copyKey+' 复制选稿引用';
    }
    return;
  }
  if(handoffOnly()){
    const picks=selectedDesigns().map(({id,use})=>({id,use}));
    const note=single()&&current.expected?.trim()?[current.note,'预期结果\n'+current.expected.trim()].filter(Boolean).join('\n\n'):current.note;
    const request={projectId:current.projectId,designs:picks,note,mode};
    const prompt=mode==='task'?'讨论下面这一个任务，先明确目标与验收方式。暂不开工。':mode==='ui'?'把以下内容作为一个 UI 任务讨论，先确认状态、交互和页面验收用例，暂不开工。':
      single()?'只讨论这一个'+kinds[mode]+'任务，澄清范围和验收方式，暂不保存或开工。':
      mode==='brief'?'根据以下输入梳理需求、依赖与验收用例，待确认后再保存，暂不开工。':
      '请使用 DevBaton design_catalog 核对以下独立收集项目中的设计稿，按用途归纳。'+
      (focused?'仅整理当前项目，暂不开工。':'先和我确认目标工作流项目，再传 targetProjectId 给 compose_brief，暂不开工。');
    current.receipt={collect:true,state:'复制指令，粘贴到当前 Agent',text:
      prompt+'\n'+JSON.stringify(request)};
    if(paired||focused){
      lock(true);
      try{await deliver(current.receipt,request);}finally{lock(false);}
    }
    return showReceipt();
  }
  lock(true);
  $('handoff').textContent='正在整理…';
  report();
  try{
    const {projectId,briefId,version}=await pin();
    const intent=$('brief').value?undefined:mode;
    const text='请用 DevBaton design_context '+JSON.stringify({projectId,briefId,version})+
      (current.inbox&&!current.target?' 读取本地需求资料，在本次对话讨论范围、任务依赖和验收用例。暂不开工。':intent==='ui'?' 按一个 UI 任务整理界面状态和基于 ID 的黑盒用例。暂不开工。':' 继续规划。先核对已确认的决定，按需读取资料，再澄清疑点、拆分 Story、任务依赖和基于 ID 的黑盒用例。暂不开工。');
    const receipt=current.receipt={text,state:'复制指令，粘贴到当前 Agent'};
    await deliver(receipt,{projectId,briefId,version,mode:intent});
    showReceipt();
  }catch(e){report(e);}
  finally{lock(false);updateButton();}
};
$('reset').onclick=()=>{
  if(current.receipt?.collect){delete current.receipt;return edit();}
  const {projectId,collection}=current;
  selections.delete(projectId);
  selectProject(projectId,collection);
};
$('copy').onclick=async()=>{
  const owner=current;
  try{await navigator.clipboard.writeText($('prompt').value);if(owner===current)$('state').textContent='已复制到剪贴板';}
  catch{if(owner===current){$('prompt').hidden=false;$('prompt').select();$('state').textContent='已选中，按 '+copyKey+' 复制';}}
};
function setupTheme(){
  const key='devbaton.theme';
  const root=document.documentElement;
  const picker=$('themePicker');
  function apply(value){
    const theme=value==='light'||value==='dark'?value:'auto';
    if(theme==='auto')delete root.dataset.theme;
    else root.dataset.theme=theme;
    picker.querySelector('input[value="'+theme+'"]').checked=true;
  }
  apply(root.dataset.theme);
  picker.onchange=e=>{
    const theme=e.target.value;
    apply(theme);
    try{
      if(theme==='auto')localStorage.removeItem(key);
      else localStorage.setItem(key,theme);
    }catch{report('当前浏览器未允许保存主题，本次切换仅在当前页面生效。');}
  };
  window.addEventListener('storage',e=>{
    if(e.key===key||e.key===null)apply(e.newValue);
  });
}
function setupLang(){
  const picker=$('langPicker');
  if(!picker)return;
  function apply(value){
    const lang=setLang(value);
    const radio=picker.querySelector('input[value="'+lang+'"]');
    if(radio)radio.checked=true;
    applyStaticLabels(document);
    $('capture').textContent=bi('收集 SVG · ','Capture SVG · ')+captureKey;
    $('caseInput').placeholder=bi('粘贴用例 JSON 或打开文件','Paste case JSON or open a file');
    document.title=bi('DevBaton · 交付工作台','DevBaton · Delivery Workbench');
  }
  apply(getLang());
  picker.onchange=e=>{
    apply(e.target.value);
    if(standalone&&recentProject!==undefined)desk.directory(view,projects.find(p=>p.id===recentProject));
  };
  window.addEventListener('storage',e=>{
    if(e.key==='devbaton.lang'){
      apply(e.newValue);
      if(standalone&&recentProject!==undefined)desk.directory(view,projects.find(p=>p.id===recentProject));
    }
  });
}
async function init(){
  if(!embedded){setupTheme();setupLang();}
  // Embedded MCP cards inherit the host's theme.
  const theme=ctx=>{
    if(!ctx)return;
    if(ctx.theme==='dark'||ctx.theme==='light'){
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme=ctx.theme;
    }
    if(ctx.styles?.variables)applyHostStyleVariables(ctx.styles.variables);
  };
  if(standalone){
    document.body.classList.add('full');
    $('workspaceNav').hidden=false;
    const local=!document.body.hasAttribute('data-standalone-preview');
    if(local&&initial.get('view')==='project-setup'){
      document.body.classList.remove('full');
      showProjectSetup($('deviceWelcome'));
      delete document.documentElement.dataset.starting;
      return;
    }
    if(local){
      const add=()=>location.assign('/?view=project-setup');
      $('newProjectEntry').onclick=$('createLocal').onclick=add;
    }
    enableBindings($,element,initial,mac);
  }
  if(!standalone)delete document.documentElement.dataset.starting;
  if(pairedKey!==null&&!paired){
    $('welcomeText').textContent='交接链接无效，请从当前对话重新打开。';
    $('refresh').disabled=true;
    return;
  }
  if(app){
    app.ontoolresult=result=>{
      ++launchSeq;
      $('boundChoices').inert=false;
      const data=result.structuredContent;
      if(data?.projects)return setup(data);
      // Directory probes can also update the side pane. Never leave the
      // previous project's data visible for an unbound or failed probe.
      if(result.isError||data&&Object.hasOwn(data,'projectId')){
        if(data?.projectId){
          setup({projects:[],chooseBound:true});
          void openPanel({projectId:data.projectId});
        }else if(pinned||workspaceId||current){
          setup({projects:[],chooseBound:true});
          void openPanel({chooseProject:true});
        }else{
          setup({projects:[],focused:true});
        }
      }
    };
    app.onhostcontextchanged=theme;
    await app.connect();
    caps=app.getHostCapabilities()||{};
    if(current)updateButton();
    theme(app.getHostContext());
  }
  if(!loaded&&!launchSeq)await $('refresh').onclick();
  if(!embedded&&view!=='plan'&&initial?.get('view')==='tasks'&&current)openTasks(current.projectId);
  if(!embedded&&view!=='plan'&&initial?.get('view')==='delivery'&&current)
    desk.board(projects.find(p=>p.id===current.projectId));
  if(standalone)desk.deepLink();
}
init().catch(report);
