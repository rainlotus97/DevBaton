'use strict';
const requests=new Map();
const names={session:'当前会话',codex:'Codex',agy:'AGY','agy-cli':'AGY',claude:'Claude'};
Object.assign(paths,{close:'M6 6l12 12M6 18L18 6',expand:'M4 10V4h6M20 14v6h-6M4 4l6 6m4 4 6 6',chat:'M4 4h16v13H9l-5 4zM8 9h8M8 13h5',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',test:'M8 3h8m-6 0v6L4 19q-1 2 2 2h12q3 0 2-2L14 9V3M7 14h10',shield:'M12 3l8 3v6q0 5-8 9-8-4-8-9V6zM9 11l2 2 4-4',send:'M12 20V4m-7 7 7-7 7 7',archive:'M3 4h18v4H3zM5 8v12h14V8M10 12h4'});
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const media=matchMedia('(prefers-color-scheme:dark)');
let S={},device={runners:[]},info={},page='',modal='',seq=0,toastTimer,changed,modalId='',models={},search='',form=[],thread,files=[],chatEngine,chatModel,large=false,viewMode='all';
const current=()=>S.p;
const call=(method,params={})=>new Promise((resolve,reject)=>{
  const id=String(++seq);requests.set(id,{resolve,reject});
  window.webkit.messageHandlers.devbaton.postMessage({id,method,params:{project:S.active||'',...params}});
});
const delay=t=>new Promise(r=>setTimeout(r,t));
function toast(text){clearTimeout(toastTimer);$('toast').textContent=text;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,4100)}
window.devbatonReceive=m=>{
  if(m.event==='settings'){if(page&&!modal)settings();return}
  if(m.event==='dropDirectory'){if(!modal)pick(null,m.payload.dir).catch(e=>toast(e.message));return}
  if(m.event==='warning')return toast(m.payload);
  if(m.event==='changed'){
    clearTimeout(changed);changed=setTimeout(()=>refresh().catch(e=>toast(e.message)),110);return;
  }
  if(m.event==='progress'){if($('progress'))$('progress').textContent=m.payload.text;return}
  if(m.event==='runtimeExit')return toast(m.payload.message);
  const r=requests.get(String(m.id));if(!r)return;requests.delete(String(m.id));
  m.error?r.reject(Error(m.error)):r.resolve(m.result);
};
function btn(action,label,cls='btn',value=''){return `<button type="button" class="${cls}" data-act="${action}" data-v="${esc(value)}">${label}</button>`}
function choice(action,values,value,cls='tabs'){return `<div class="${cls}">${values.map(([k,v])=>btn(action,esc(v),value===k?'on':'',k)).join('')}</div>`}
function section(name,html){return `<section><h4>${esc(name)}</h4>${html}</section>`}
function entry(title,note,action=''){return `<div class="entry between"><div class="fill"><h4>${esc(title)}</h4><small>${esc(note)}</small></div>${action}</div>`}
function label(title,id,value='',placeholder=''){return `<label for="${id}">${esc(title)}</label><input id="${id}" value="${esc(value)}" placeholder="${esc(placeholder)}">`}
function color(){document.documentElement.toggleAttribute('data-dark',S.theme==='dark'||(S.theme==='auto'&&media.matches))}
media.onchange=color;
function close(){
  if(modal==='chat'&&current()){current().scratch=draft;call('scratch',{text:draft}).catch(e=>toast(e.message))}
  modal='';modalId='';$('layer').hidden=true;$('layer').replaceChildren();$('main').removeAttribute('inert');$('bar').removeAttribute('inert')}
function sheet(key,title,body,foot='',cls='',tools=''){
  modal=key;const host=$('layer');host.hidden=false;
  $('main').setAttribute('inert','');$('bar').setAttribute('inert','');
  host.innerHTML=`<div role="dialog" aria-modal="true" class="sheetbox ${cls}"><div class="title between"><h3>${esc(title)}</h3><div class="row">${tools}${btn('close',icon('close'),'plain')}</div></div><div class="scroll" id="scroll">${body}</div>${foot?`<div class="foot">${foot}</div>`:''}</div>`;
  host.querySelector('[data-act=close]').ariaLabel='关闭';
}
function header(){
  const p=current(),home=page==='board'&&p;
  $('bar').innerHTML=`<div class="brand"><img src="assets/devbaton.svg" alt="">DevBaton${home?'<i></i>'+btn('projects',icon('folder')+'<span class="ellipsis">'+esc(p.name)+'</span>'+icon('down'),''):''}</div><div class="tools">${home?btn('show',icon('expand')+' 展示','')+btn('deliver',icon('check')+' 验收'+(count('returned')?' '+count('returned'):''),'')+btn('archive',icon('archive')+' 归档',''):''}${btn('settings',icon('sliders')+' 设置','')}${home?btn('new',icon('plus')+' 新建任务','btn primary'):S.active?btn('back','返回项目','btn'):''}</div>`;
}
function guide(kind,n,title,subtitle,artName,commands=''){
  document.body.classList.remove('show');page=kind;header();$('main').className='';
  const track=flows[kind].map((x,i)=>(i?`<span class="rail ${i<=n?'lit':''}"></span>`:'')+`<div class="piece ${i<n?'done':i===n?'active':''}"><span class="num">${i<n?icon('check'):i+1}</span>${x}</div>`).join('');
  $('main').innerHTML=`<div id="track" style="max-width:${kind==='first'?365:580}px">${track}</div><div id="scene" class="change">${art(artName)}<h1>${esc(title)}</h1><p>${esc(subtitle)}</p><div class="actions">${commands}</div></div>`;
}
function add(){close();guide('add',0,'从一个文件夹开始','自动识别技术栈和仓库。没有 Git 也能直接工作。','folder',btn('pick',icon('folder')+' 选择项目目录','cta'))}
async function pick(id,dropped){
  const dir=id?null:dropped||await call('pickFolder');if(!id&&!dir)return;
  close();guide('add',1,'正在识别项目','读取项目清单与 Git 配置，不会执行脚本。','scan');
  try{
    const [result]=await Promise.all([id?call('select',{id}):call('open',{dir}),delay(360)]);
    S=result;thread=null;draft='';files=[];search='';viewMode='all';
    guide('add',2,S.p.name+' 已就绪',[S.p.env.stack,S.p.env.manager,S.p.repo.host||'本地项目'].filter(Boolean).join('  ·  '),'done');
    await delay(680);if(page==='add')board();
  }catch(e){add();toast(e.message)}
}
const stages=['待开始','开发中','测试中','评审中','交付'],symbols=['clock','code','test','shield','send'];
const count=state=>current()?.tasks.filter(t=>t.state===state).length||0;
const lane=t=>({queued:0,paused:0,running:1,testing:2,review:3,returned:4,done:5})[t.state];
const status=t=>t.error||t.blocked||({queued:t.engine==='session'?'待领取':'排队中',paused:'已暂停',running:'正在执行',testing:'检查文件',review:'独立评审中',returned:t.result?.review?.status||'待验收',done:'已归档'})[t.state];
const task=id=>current().tasks.find(t=>t.id===id);
const activeTasks=()=>current().tasks.filter(t=>t.state!=='done'&&!t.hidden);
function grid(){
  const tasks=activeTasks().filter(t=>(viewMode==='all'||['running','testing','review'].includes(t.state))&&(t.text+' '+t.id+' '+names[t.engine]).toLowerCase().includes(search.toLowerCase()));
  $('grid').innerHTML=stages.map((s,i)=>{
    const items=tasks.filter(t=>lane(t)===i);
    const cards=items.map(t=>btn('detail',`<div class="taskmeta"><span>${names[t.engine]}</span><span>#${t.id.slice(0,5)}</span></div><b title="${esc(t.text)}">${esc(t.text.split('\n')[0])}</b><div class="taskmeta"><span>${esc(status(t))}</span></div>`,'card '+(i>0&&i<4?'live':''),t.id)).join('');
    return `<div class="lane"><h4 class="between"><div class="row">${icon(symbols[i])} ${s}</div><small>${items.length}</small></h4><div class="cards">${cards||'<div class="empty">暂无任务</div>'}</div></div>`;
  }).join('');
}
function workspaceHome(p){
  const connected=options().map(x=>x[1]).join('、');
  const stack=[p.env?.stack,p.env?.manager,p.repo?.host||'本地项目'].filter(Boolean);
  const tile=(key,symbol,title,note,shortcut)=>btn(key,
    '<span class="between">'+icon(symbol)+(shortcut?'<kbd>'+shortcut+'</kbd>':icon('arrow'))+'</span>'+
    '<strong>'+title+'</strong><small class="ellipsis">'+esc(note)+'</small>','launch');
  return '<section class="workspace"><div class="identity"><img src="assets/devbaton.svg" alt="">'+
    '<div><h2 class="ellipsis">'+esc(p.name)+'</h2><small class="ellipsis">'+esc(stack.join('  ·  '))+'</small></div></div>'+
    '<div class="launchers">'+tile('new','plus','新建任务','直接分派，支持并行执行','⌘ N')+
    tile('chat','chat','讨论需求',p.scratch?'继续上次的草稿':connected?'与 Agent 梳理范围和验收条件':'先记下想法，稍后连接 Agent','空格')+
    tile('settings','sliders','设置','外观、Agent 与项目交付','⌘ ,')+'</div>'+
    '<div class="quicklinks">'+btn('tab',icon('code')+esc(connected?connected+' 已连接':'配置 Agent'),'plain','agents')+
    btn('history',icon('clock')+' 讨论记录','plain')+
    (count('done')?btn('archive',icon('archive')+' 已归档 '+count('done'),'plain'):'')+'</div></section>';
}
function board(){
  page='board';header();
  const p=current(),el=$('main');el.className='board';
  if(!p)document.body.classList.remove('show');
  if(!p){el.innerHTML=`<div class="blank"><h2>项目目录暂不可用</h2>${btn('projects','切换项目')}</div>`;return}
  const open=activeTasks(),paused=open.filter(t=>t.state==='paused');
  const scroll=[...el.querySelectorAll('.cards')].map(c=>c.scrollTop);
  const prev=[...el.querySelectorAll('.card')].map(b=>[b.dataset.v,b.getBoundingClientRect()]);
  const flow=stages.map((name,i)=>{
    const group=open.filter(t=>lane(t)===i);
    return btn('stage',`<div class="between"><div class="row">${icon(symbols[i])} ${name}</div><strong>${group.length}</strong></div><div class="lineflow"></div><span class="ellipsis">${esc(group[0]?.text||['等待新任务','等待分派','等待结果','等待评审','等待交付'][i])}</span>`,'stage '+(group.length&&i&&i<4?'running':''),i)
  }).join('');
  const exit=btn('show','返回工作区 <kbd>Esc</kbd>','exit');
  const steps=stages.map((s,i)=>'<span>'+icon(symbols[i])+s+'</span>').join('');
  el.innerHTML=open.length?exit+`<div class="bar"><h2>任务看板</h2>${paused.length?btn('paused','暂停 '+paused.length):''}${open.length?`<input class="search" id="search" placeholder="搜索任务或编号" value="${esc(search)}">${choice('filter',[['all','全部'],['live','运行中']],viewMode)}`:''}</div><div class="flow">${flow}</div>`+
    '<div class="grid" id="grid"></div>'+
    `<div class="dock">${btn('chat',icon('chat')+' 讨论需求 <kbd>空格</kbd>','')}${btn('history',icon('clock')+' 历史','')}</div>`:
    exit+workspaceHome(p)+'<div class="steps">'+steps+'</div>';
  if(open.length){grid();el.querySelectorAll('.cards').forEach((c,i)=>c.scrollTop=scroll[i]||0);$('search').oninput=e=>{search=e.target.value;grid()}}
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)for(const el of document.querySelectorAll('.card')){
    const old=prev.find(([id])=>el.dataset.v===id)?.[1],r=el.getBoundingClientRect();
    if(old&&(old.left!==r.left||old.top!==r.top))el.animate([{transform:'translate('+(old.left-r.left)+'px,'+(old.top-r.top)+'px)'},{transform:'translate(0)'}],{duration:420,easing:'cubic-bezier(.2,.82,.2,1)'});
  }
}
async function refresh(){
  const focus=document.activeElement?.id;
  S=await call('state');
  if(page==='board'&&focus!=='search')board();
  if(modal==='chat'&&thread?.id&&thread.status==='running'){
    const next=await call('thread',{id:thread.id});
    if(next.status!=='running'&&modal==='chat'&&thread?.id===next.id){thread=next;drawChat()}
  }else if(modal==='detail'&&modalId&&task(modalId)&&!['record','revision'].includes(focus))detail(modalId);
}
const options=(taskMode=false)=>device.runners.filter(x=>x.ready&&(!taskMode||['codex','agy'].includes(x.engine))).map(x=>[x.engine,names[x.engine]]);
let menuOpen='';
function modelChoices(engine,model,act){
  if(engine==='session')return '<small>手动领取任务，不启动 CLI。可复制任务说明交给正在使用的会话。</small>';
  return '<div class="modelbar">'+btn('chooseModel',esc(model||'默认模型')+icon('down'),'plain',act)+
    (menuOpen===act?choice(act,[['','跟随 CLI'],...(models[engine]||[]).map(m=>[m,m])],model,'pick'):'')+'</div>';
}
let scan=0,completeScan;
async function detect(){
  const token=++scan,rows=['codex','agy','claude'].map(engine=>({engine,reason:'正在检查…'}));
  device={runners:rows};models={};
  const found=rows.map(async(r,i)=>{
    const runner=await call('detect',{engine:r.engine});if(scan!==token)return;
    rows[i]=runner;
    device.defaultEngine=rows.find(x=>x.ready)?.engine;
    if(runner.ready)void call('models',{engine:r.engine}).then(m=>{if(scan===token){models[r.engine]=m;if(menuOpen&&modal==='chat')drawChat();if(menuOpen&&modal==='create'){collect();drawForm()}}}).catch(()=>{});
    if(modal==='settings'&&$('agentRunners'))settings('agents');
    if(page==='board'&&!modal)board();
    if(modal==='chat'&&!thread&&runner.ready){chatEngine=chatEngine||device.defaultEngine;drawChat()}
    if(modal==='create'&&runner.ready){collect();drawForm()}
    return runner;
  });
  completeScan=Promise.all(found);
  await Promise.race([completeScan,Promise.any(found.map(async p=>{if(!(await p)?.ready)throw Error();})).catch(()=>completeScan),delay(2100)]);
}
function settings(tab='general'){
  const p=current();
  const tabs=choice('tab',[['general','通用'],['agents','Agent 与模型'],...(p?[['project','项目与交付']]:[])],tab);
  let body='',foot='';
  if(tab==='general'){
    body=section('外观',choice('theme',[['auto','跟随系统'],['light','浅色'],['dark','深色']],S.theme))+
      section('快捷键',entry('空格','快速讨论，输入时保留空格')+entry('F  /  Esc','切换展示  /  返回工作区')+entry('⌘ ,','打开设置'))+section('版本',entry('DevBaton '+info.version,'macOS · Apple Silicon · 本地工作区'));
  }else if(tab==='agents'){
    body='<div id="agentRunners"></div>'+section('设备上的执行器',device.runners.map(r=>entry(names[r.engine]||r.engine,r.ready?'已连接 · 复用本机登录':r.reason||'未连接',r.ready?'<span class="chip">可用</span>':'')).join('')||'检测中…');
    if(p)body+=section('项目成员 · 额外调用默认关闭',p.members.map((m,i)=>entry(m.name+' · '+names[m.provider]+' / '+m.model,[m.description,m.advice?'头脑风暴':'',m.review?'独立评审':''].filter(Boolean).join(' · '),btn('member','编辑','btn',i))).join('')+`<div class="actions">${btn('member',icon('plus')+' 添加成员')}</div>`)+
      '<small>讨论顾问只收到本轮文字。评审成员只在发起评审时读取候选变更与证据。模型仅由 CLI 指定时会标为未核实。</small>';
    foot=btn('rescan',icon('retry')+' 重新检测');
  }else{
    const e=p.env,r=p.repo;
    body=section('工作目录',entry(p.name,p.directory,btn('reveal','在 Finder 打开')))+
      section('开发环境',entry([e.stack,e.manager,e.runtime].filter(Boolean).join(' · ')||'未识别技术栈',Object.values(e.commands).filter(Boolean).join('  /  ')||'不影响需求讨论与任务管理',btn('handoff','复制给 AI','btn','dev')))+
      section('代码交付',entry(r.git?(r.host||'无远端')+' · '+(r.branch||'未选分支'):'本地文件夹',r.ambiguous?'主机或推送目标待确认，未连接远端':r.git?(r.identity?'已配置提交身份':'缺少提交身份'):'不会自动初始化 Git',btn('handoff','复制给 AI','btn',r.git&&!r.identity?'identity':'repo'))+entry('本地保存',p.access.reason||'可选检查远端权限。不会自动提交或推送。',r.host?btn('access','检查权限'):''));
    foot=btn('reload','重新识别');
  }
  sheet('settings','设置',section('',tabs)+body,foot);
}
async function handoff(kind){
  const {text}=await call('handoff',{scope:kind==='dev'?'environment':kind==='identity'?'identity':'hosting'});
  sheet('handoff','复制给 AI',section('即将复制的内容','<div class="note"><pre>'+esc(text)+'</pre></div>'),btn('tab','返回','btn','project')+btn('copy',icon('copy')+' 复制说明','btn primary',text));
}
let draftMember,index;
function member(i){
  if(i!==undefined){
    index=i===''?-1:Number(i);
    const engine=options()[0]?.[0]||'codex';
    draftMember={name:'',provider:engine==='agy'?'agy-cli':engine,model:models[engine]?.[0]||'',...current().members[index]};
  }
  const m=draftMember,engine=m.provider==='agy-cli'?'agy':m.provider;
  sheet('member','项目成员',section('',label('名称','memberName',m.name,'例如  可靠性评审'))+section('',label('职责','description',m.description,'重点关注什么？'))+
    section('执行器',choice('provider',options(),engine))+section('模型',choice('memberModel',(models[engine]||[]).map(x=>[x,x]),m.model,'pick')+label('指定模型 ID','memberModel',m.model))+
    section('参与环节',`<div class="pick">${engine==='agy'?'':btn('role','头脑风暴',m.advice?'on':'','advice')}${btn('role','独立评审',m.review?'on':'','review')}</div><small>${engine==='agy'?'AGY 可作为主讨论或独立评审。':'可同时参与两个环节。'}</small>`),
    (index>=0?btn('removeMember','移除','btn danger'):'')+btn('tab','取消','btn','agents')+btn('saveMember','保存','btn primary'));
}
function readMember(){Object.assign(draftMember,{name:$('memberName').value.trim(),description:$('description').value.trim(),model:$('memberModel').value.trim()})}
async function saveMember(remove){
  readMember();const list=current().members.slice();
  if(remove)list.splice(index,1);
  else{
    if(!draftMember.name||!draftMember.model)return toast('请填写名称与模型');
    if(index<0)list.push(draftMember);else list[index]=draftMember;
  }
  S=await call('members',{members:list});settings('agents')
}
let jobGroup='';
function newRow(text=''){return {text,paths:[],engine:'session',model:'',serial:false}}
function create(text=''){menuOpen='';jobGroup='';form=[newRow(text)];drawForm();$('job0').focus()}
function collect(){
  form.forEach((row,i)=>{row.text=$('job'+i).value.trim();row.paths=$('paths'+i).value.split(/[,，\n]/).map(x=>x.trim()).filter(Boolean)});
}
function drawForm(){
  const body=form.map((row,i)=>`<section class="article">
    <div class="between"><h4>任务 ${i+1}</h4>${i?choice('serial-'+i,[['no','并行'],['yes','等上一项完成']],row.serial?'yes':'no')+btn('remove',icon('close'),'plain',i):''}</div>
    <textarea rows="3" id="job${i}" placeholder="具体要实现什么，怎样算完成？">${esc(row.text)}</textarea>
    <div style="margin:12px 0">${choice('engine-'+i,[['session','当前会话'],...options(true)],row.engine)}</div>
    ${modelChoices(row.engine,row.model,'model-'+i)}
    <div style="margin-top:12px">${label('允许修改的文件 · 用逗号分隔','paths'+i,row.paths.join(', '),'如 src/app.ts，留空仅返回文字')}</div></section>`).join('');
  sheet('create','分配任务',body+section('','<small>仅复制列出的文件到独立工作副本。CLI 任务会发送给所选服务，交回的改动需确认后才会写入项目。</small>'),
    btn('row',icon('plus')+' 添加任务')+btn('start','确认分派 · '+form.length,'btn primary'),'wide');
}
let draft='',sending=false;
function startChat(t=null){
  thread=t;large=false;files=[];menuOpen='';draft=t?.draft||'';chatEngine=t?.engine||device.defaultEngine;chatModel=t?.model||'';
  drawChat();
}
function drawChat(){
  const t=thread,busy=t?.status==='running';
  const messages=(t?.messages||[]).map(m=>`<div class="msg ${m.role}">${esc(m.text)}${m.files?.length?'<small>'+esc(m.files.map(f=>f.name).join(' · '))+'</small>':''}</div>`).join('');
  if(messages.length>1600||draft.length>440)large=true;
  const roster=current().consults?.[t?.id];
  const body=(messages||'<h2>这次想做什么？</h2><small>先把需求聊清楚，确认后再分配任务。</small>')+
    (roster?.notice?'<pre>'+esc(roster.notice)+'</pre>':'')+
    (busy?'<div class="msg user">'+esc(t.draft)+'</div><small id="progress">正在等待回复…</small>':t?.error?'<div class="note">'+esc(t.error)+'</div>':'');
  sheet('chat',t?.title||'讨论需求',body,'',large?'full':'chat',
    (messages?btn('plan','拆分任务',''):'')+btn('history',icon('clock'),'plain')+btn('expand',large?'小窗':icon('expand'),'plain'));
  const box=document.createElement('div');box.className='chatbox';
  const filebar=files.map((f,i)=>btn('detach',esc(f.split('/').at(-1))+' ×','chip',i)).join('');
  box.innerHTML=`<div class="compact">${filebar}</div><textarea id="draft" rows="${large?4:3}" placeholder="描述需求，或添加文件和图片…" ${busy?'disabled':''}>${esc(busy?'':draft)}</textarea>
    <div class="between"><div class="compact">${btn('attach',icon('plus'),'plain')}${t?'<small>'+esc(names[t.engine]+' · '+(t.model||'默认模型'))+'</small>':choice('chatEngine',options(),chatEngine,'pick')}</div>
    ${busy?btn('cancelChat','停止'):chatEngine?btn('send',icon('send')+' 发送','btn primary'):btn('draftTask','转为本地任务','btn primary')}</div>
    ${!t&&chatEngine?'<div style="margin-top:8px">'+modelChoices(chatEngine,chatModel,'chatModel')+'</div>':''}`;
  $('scroll').after(box);$('scroll').scrollTop=$('scroll').scrollHeight;
  const input=$('draft');input.focus();input.oninput=()=>{
    draft=input.value;if(!large&&draft.length>440){large=true;drawChat()}
  };
}
async function sendChat(){
  if(sending||thread?.status==='running'||!draft.trim()&&!files.length)return;
  sending=true;
  try{
    const next=await call('chat',{id:thread?.id,engine:chatEngine,model:chatModel,text:draft,files});
    thread=next;draft='';files=[];current().scratch='';void call('scratch',{text:''});if(modal==='chat')drawChat();
  }finally{sending=false}
}
async function plan(){
  const scope=await call('scope',{id:thread.id});
  if(scope.pending.length)return toast('还有未澄清的冲突，请在原讨论里解决');
  const rows=scope.scope.filter(x=>['active','confirmed'].includes(x.state));
  if(!rows.length)return toast('请先完成一轮讨论');
  jobGroup=thread.title;form=rows.map(x=>({...newRow(x.text),origin:{thread:thread.id,round:x.round}}));drawForm();
}
function historyPanel(){
  const list=current().threads;
  sheet('history','项目讨论',list.map(t=>entry(t.title,names[t.engine]+' · '+(t.model||'默认模型'),btn('resume','继续','btn',t.id))).join('')||'暂无讨论',btn('fresh','新讨论','btn primary'));
}
function detail(id){
  const t=task(id);if(!t)return close();
  modalId=id;const r=t.result;
  const receipt=r?.source==='session'?'由当前会话交回':r?.reported?'已回报 '+r.reported:r?.sent?'已指定 '+r.sent+' · 未核实':'CLI 默认 · 未核实';
  let body=section('任务说明',`<pre>${esc(t.text)}</pre>`)+section('第 '+t.round+' 轮 · '+status(t),entry(names[t.engine],r?receipt:(t.model||'手动分派'),t.output?btn('result','打开副本','btn',id):''))+
    (t.paths.length?section('范围','<pre>'+esc(t.paths.join('\n'))+'</pre>'):'');
  if(t.origin)body+=section('需求来源',entry('第 '+t.origin.round+' 轮讨论','保留原会话',btn('resume','查看','btn',t.origin.thread)));
  if(t.depends.length)body+=section('前序任务',t.depends.map(d=>entry(task(d).text,status(task(d)),btn('detail','查看','btn',d))).join(''));
  let foot='';
  if(t.state==='queued')foot=(t.engine==='session'&&!t.blocked?btn('claim','领取任务','btn primary',id):'')+btn('stop','暂停','btn',id);
  if(t.state==='running'){
    if(t.engine==='session'){
      body+=section('当前会话 · 外部协作',`<small>将任务说明交给当前会话，在工作副本完成后回填结果。不会自动读取其他应用的聊天内容。</small><textarea id="record" rows="3" placeholder="填写结果和验证记录"></textarea>`);
      foot=btn('copy','复制任务','btn',t.text+'\n仅在工作副本 '+t.output+' 完成。范围 '+t.paths.join(', '))+btn('finish','交回结果','btn primary',id);
    }
    foot+=btn('stop','停止','btn',id);
  }
  if(r){
    body+=section('执行结果',`<div class="note"><pre>${esc(r.message)}</pre><small>${r.tokens?esc(JSON.stringify(r.tokens)):'用量未知'}</small></div>`);
    if(r.checks)body+=section('本地检查 · 未运行项目测试',r.checks.map(c=>entry(c.file,c.check+' · 通过')).join(''));
    if(r.review)body+=section('独立评审 · '+r.review.status+(r.review.crossVerified?' · 已核实跨模型':''),
      r.review.votes.map(v=>entry([v.member?.name,v.member?.model,v.modelSource==='reported'?'已核实':'未核实',v.status].join(' · '),
        [v.reason,...v.findings.map(f=>f.summary)].filter(Boolean).join('\n'))).join('')||entry('评审尚未完成',r.review.reason));
  }
  if(t.state==='returned'){
    foot=btn('revise','打回修改','btn',id)+(t.paths.length?btn('reviewOptions','独立评审','btn',id)+btn('diff','核对改动','btn primary',id):btn('accept','确认归档','btn primary',id));
  }
  if(t.state==='done'&&t.result?.tree)foot=btn('evidence','成果与回执','btn primary',id)+(t.paths.length?btn('release','继续交付','btn',id):'');
  if(t.state==='paused')foot=btn('hide',t.hidden?'放回看板':'暂时收起','btn',id)+btn('revise','调整后重试','btn primary',id);
  sheet('detail','任务详情',body,foot,'wide');
}
async function diff(id){
  const t=task(id),rows=await call('detail',{id});
  sheet('diff','核对本地改动',section('将写入 '+current().name+' · '+rows.length+' 个文件',rows.map(r=>'<div class="line">'+esc(r.file)+'</div>').join(''))+rows.map(r=>section(r.file,`<div class="diff"><div class="note"><small>原文件</small><pre>${esc(r.before??'尚未创建')}</pre></div><div class="note"><small>工作副本</small><pre>${esc(r.after??'已删除')}</pre></div></div>`)).join('')||'未产出指定文件的修改，不能写回。',
    btn('detail','返回','btn',id)+(rows.length?btn('integrate','写入 '+rows.length+' 个文件并归档','btn primary',id):''),'full');
}
let picked=new Set();
function delivery(){
  picked=new Set([...picked].filter(id=>task(id)?.state==='returned'));
  const list=current().tasks.filter(t=>t.state==='returned');
  const groups=Map.groupBy?Map.groupBy(list,t=>t.group||'本地任务'):list.reduce((m,t)=>{const k=t.group||'本地任务';m.set(k,[...(m.get(k)||[]),t]);return m},new Map());
  const body=[...groups].map(([title,jobs])=>section(title,jobs.map(t=>entry(t.text,t.result?.message?.slice(0,160)||'无文字回执',(!t.paths.length?btn('check',picked.has(t.id)?'已勾选':'勾选',picked.has(t.id)?'btn primary':'btn',t.id):'')+btn('detail','查看','btn',t.id))).join(''))).join('');
  sheet('delivery','本地验收',body||'<div class="blank"><h2>暂无待验收成果</h2><p>任务交回后，在这里查看执行结果和文件差异。</p></div>',picked.size?btn('batch','确认所选 · '+picked.size,'btn primary'):'','full');
}
function listing(title,items){
  sheet('list',title,items.map(t=>entry(t.text,names[t.engine]+' · '+status(t),btn('detail','查看','btn',t.id))).join('')||'暂无记录');
}
async function command(act,v){
  if(act==='chooseModel'){
    menuOpen=menuOpen===v?'':v;
    if(modal==='create'){collect();drawForm();return}
    return drawChat();
  }
  menuOpen='';
  if(act.startsWith('engine-')||act.startsWith('model-')||act.startsWith('serial-')){
    collect();const [key,i]=act.split('-');form[i][key]=key==='serial'?v==='yes':v;
    if(key==='engine')form[i].model='';drawForm();$('job'+i).scrollIntoView({block:'nearest'});return;
  }
  switch(act){
    case 'close':close();return;
    case 'projects':return sheet('projects','切换项目',S.projects.map(p=>entry(p.name,p.directory,btn('select',p.id===S.active?'当前项目':'打开','btn',p.id))).join(''),btn('add','添加目录','btn primary'));
    case 'pick':return pick();
    case 'select':return pick(v);
    case 'add':return add();
    case 'back':return board();
    case 'reload':return pick(S.active);
    case 'settings':return settings();
    case 'tab':return settings(v);
    case 'theme':S=await call('theme',{theme:v});color();return settings();
    case 'rescan':toast('正在检测…');await detect();settings('agents');return toast('检测完成');
    case 'reveal':return call('reveal',{path:current().directory});
    case 'result':return call('revealResult',{path:task(v).output});
    case 'access':return access();
    case 'probe':{
      const target=$('target').value;const result=await call('access',{target,policy:v,confirmedHost:current().repo.host});return access(result.access,target);
    }
    case 'evidence':{
      const selected=current().tasks.filter(t=>t.state==='done'&&t.group===task(v).group&&t.result?.tree).map(t=>({id:t.id,tree:t.result.tree,round:t.round}));
      const rows=await call('summary',{id:v,selected});
      return sheet('evidence','本组交付记录',trialEvidence(rows),btn('detail','返回','btn',v),'wide');
    }
    case 'release':return release(v);
    case 'candidate':{
      const a=task(v),target=$('branch').value;
      const r=await call('candidate',{id:v,target,host:current().repo.host,tree:a.result.tree});
      await refresh();return release(v,r);
    }
    case 'handoff':return handoff(v);
    case 'copy':await call('copy',{text:v});return toast('已复制');
    case 'member':return member(v);
    case 'provider':case 'memberModel':case 'role':
      readMember();
      if(act==='provider'){draftMember.provider=v==='agy'?'agy-cli':v;draftMember.model=models[v]?.[0]||'';if(v==='agy')draftMember.advice=false}
      if(act==='memberModel')draftMember.model=v;
      if(act==='role')draftMember[v]=!draftMember[v];return member();
    case 'saveMember':case 'removeMember':return saveMember(act==='removeMember');
    case 'show':document.body.classList.toggle('show');return;
    case 'new':return create();
    case 'remove':case 'row':
      collect();if(act==='row')form.push(newRow());else form.splice(+v,1);drawForm();$('scroll').scrollTop=$('scroll').scrollHeight;return;
    case 'start':
      collect();if(form.some(t=>!t.text))return toast('请为每项任务填写说明');
      S=await call('create',{tasks:form.map(t=>({...t,group:jobGroup}))});close();board();return toast('已分派 '+form.length+' 项任务');
    case 'filter':viewMode=v;return board();
    case 'chat':if(!thread&&!draft){
      if(current().scratch){draft=current().scratch;chatEngine=device.defaultEngine;chatModel='';return drawChat()}
      return startChat()
    }
    if(thread)thread=await call('thread',{id:thread.id});return drawChat();
    case 'fresh':return startChat();
    case 'history':return historyPanel();
    case 'resume':return startChat(await call('thread',{id:v}));
    case 'plan':return plan();
    case 'expand':large=!large;return drawChat();
    case 'attach':files.push(...await call('pickFiles'));return drawChat();
    case 'detach':files.splice(+v,1);return drawChat();
    case 'chatEngine':chatEngine=v;chatModel='';return drawChat();
    case 'chatModel':chatModel=v;return drawChat();
    case 'send':return sendChat();
    case 'cancelChat':return call('cancelChat',{id:thread.id});
    case 'draftTask':return create(draft);
    case 'stage':return listing(stages[+v],activeTasks().filter(t=>lane(t)===+v));
    case 'archive':return listing('归档与已收起',current().tasks.filter(t=>t.state==='done'||t.hidden).reverse());
    case 'paused':return listing('暂停的任务',current().tasks.filter(t=>t.state==='paused'));
    case 'detail':return detail(v);
    case 'reviewOptions':{
      const team=current().members.filter(m=>m.review);
      if(!team.length){settings('agents');return toast('请先添加成员并启用独立评审')}
      const codex=team.some(m=>m.provider==='codex');
      return sheet('reviewOptions','独立评审',section('本轮将发送候选改动与验证记录',
        team.map(m=>entry(m.name,names[m.provider]+' · '+m.model)).join(''))+
        (codex?'<small>核实型号会让 Codex 在本机保存本次只读评审会话，包含代码和证据。临时评审不保存 Codex 会话，若缺少型号回执，跨模型评审将保持待复核。</small>':''),
        btn('detail','返回','btn',v)+btn('review',codex?'临时评审':'开始评审',codex?'btn':'btn primary',v)+
        (codex?btn('verifiedReview','核实型号并评审','btn primary',v):''));
    }
    case 'review':case 'verifiedReview':{
      const id=task(v).id;
      task(id).state='review';detail(id);
      const pending=call('review',{id,retainReview:act==='verifiedReview'});
      try{await pending}finally{
        S=await call('state');
        if(page==='board')board();
        if(modal==='detail'&&modalId===id)detail(id)
      }
      return;
    }
    case 'claim':case 'stop':case 'hide':case 'finish':case 'retry':case 'integrate':
      S=await call(act,{id:v,round:task(v).round,key:task(v).key,text:$('record')?.value||$('revision')?.value});
      board();if(act==='integrate'){picked.clear();return delivery()}
      if(['retry','hide'].includes(act)){close();return}
      return detail(v);
    case 'revise':return sheet('revision','调整后重新分派','<textarea id="revision" rows="7">'+esc(task(v).text)+'</textarea>',btn('retry','重新分派','btn primary',v));
    case 'diff':return diff(v);
    case 'deliver':picked.clear();return delivery();
    case 'check':if(picked.size&&task([...picked][0]).group!==task(v).group)return toast('请选择同一组中的任务');if(picked.has(v))picked.delete(v);else picked.add(v);return delivery();
    case 'accept':case 'batch':
      S=await call('accept',{id:v||[...picked][0],ids:v?[v]:[...picked]});picked.clear();board();return delivery();
  }
}
document.addEventListener('click',async e=>{
  const button=e.target.closest('button[data-act]');
  if(!button){if(e.target===$('layer'))close();return}
  const {act,v}=button.dataset;
  button.disabled=true;
  try{await command(act,v)}catch(e){toast(e.message)}finally{button.disabled=false}
});
document.addEventListener('keydown',e=>{
  if(e.isComposing||e.repeat)return;
  const editing=e.target.matches('textarea,input,[contenteditable]');
  let act;
  if(e.key==='Escape'){if(modal)act='close';else document.body.classList.remove('show')}
  else if(e.key==='Enter'&&!e.shiftKey&&e.target.id==='draft')act=chatEngine?'send':'draftTask';
  else if(!editing&&!modal){
    if(e.metaKey&&e.key===',')act='settings';
    else if(page==='board'&&current()){
      if(e.key===' '&&!e.target.matches('button'))act='chat';
      if(e.key==='f'&&!e.metaKey&&!e.ctrlKey&&!e.altKey)act='show';
      if(e.key==='n'&&e.metaKey)act='new';
    }
  }
  if(act){e.preventDefault();command(act,'').catch(e=>toast(e.message))}
});
async function boot(){
  [S,info]=await Promise.all([call('state'),call('appInfo')]);color();
  if(S.active){board();await detect();if(page==='board'&&!modal)board();return}
  guide('first',0,'正在识别这台 Mac','只检查已安装的工具与登录状态。','device',btn('add','跳过，直接选目录','link'));
  await detect();if(page!=='first'){if(page==='board')board();return}
  const ready=options().map(x=>x[1]).join('、');
  guide('first',1,ready?'可以开始工作了':'先从本地开始',ready?'已识别 '+ready+'，使用已有登录。':'可以先整理需求。执行器状态随时可在设置中查看。','device',btn('add','添加第一个项目 '+icon('arrow'),'cta'));
}
const startup=boot().catch(e=>{toast(e.message);$('main').textContent=e.message;throw e});
window.batonSmoke=async()=>{
  await startup;
  await completeScan;
  const result={version:info.version,stage:page,ready:options().map(x=>x[0]),track:document.querySelectorAll('.piece').length};
  if(info.smokeDirectory){
    S=await call('open',{dir:info.smokeDirectory});board();
    const visible=selector=>document.querySelector(selector)?.getClientRects().length>0;
    result.home=visible('#bar [data-act=settings]')&&visible('.workspace [data-act=new]')&&visible('.workspace [data-act=chat]');
    document.querySelector('#bar [data-act=show]').click();
    result.presentation=visible('.exit')&&!visible('#bar');
    document.querySelector('.workspace [data-act=settings]').click();
    result.preferences=modal==='settings'&&visible('[data-act=theme]');
    close();
    document.querySelector('.exit').click();
    result.back=visible('#bar [data-act=projects]')&&visible('#bar [data-act=new]');
    S=await call('create',{tasks:[{text:'本地试运行',engine:'session'}]});
    const id=current().tasks[0].id;
    const claimed=await call('claim',{id});await call('finish',{id,key:claimed.p.tasks[0].key,text:'已完成'});
    S=await call('accept',{id,ids:[id]});board();result.archived=count('done');result.receipt=!!current().tasks[0].experience?.receipt;result.git=current().repo.git;
  }
  return result;
};

function access(report,target){
  const p={...current(),access:report||current().access},r=p.repo;
  const labels={commit:'本地提交',read:'读取仓库',push:'推送分支',create:'创建 PR',checks:'状态检查',rules:'分支规则',merge:'合入'};
  const status={allowed:'已确认',denied:'缺少权限',unknown:'未核实',disabled:'未启用'};
  sheet('access','交付能力',section('仅检查权限',entry(r.host+' · '+(r.provider||'自建 Gitea'),r.provider?'使用本机 GitHub CLI 授权，仅读取仓库权限。':'确认后会使用 DELIVERY_GITEA_TOKEN 向以上主机查询。'))+
    section('',label('目标分支','target',target||p.delivery.target,'如 dev'))+
    section(p.access.reason||'当前权限',Object.entries(p.access.states).map(([k,v])=>'<div class="line between">'+labels[k]+'<small>'+status[v]+'</small></div>').join('')),
    btn('probe','仅本地','btn','local')+btn('probe','检查 PR 权限','btn','pr')+btn('probe','检查自动合入权限','btn primary','auto'));
}
async function release(id,result){
  const item=await call('release',{id}),r=item.repo;
  const stage=result?.candidate?2:r.host?1:0;
  const progress=flows.release.map((label,i)=>'<div class="piece '+(stage>i?'done':stage===i?'active':'')+'"><span class="num">'+(stage>i?icon('check'):i+1)+'</span>'+label+'</div>').join('<span class="rail lit"></span>');
  const body='<div class="row" style="margin:6px 0 24px">'+progress+'</div>'+
    section('本地成果 · '+item.tree.slice(0,10),entry(task(id).text,item.paths.join(' · ')))+
    (item.candidate?section('已创建本地候选',entry(item.candidate.sha,'目标分支 '+item.candidate.target+' · 尚未推送，需要可信运行的门禁证据和签名发布作业。')):'')+
    (result?.reason?section('当前状态',entry(result.reason,'没有写入远端。')):'')+
    (!r.host?entry('仅本地保存','没有识别到远端。配置完成后重新识别即可。'):
      !result?.candidate?section('只处理此项',label('目标分支','branch',item.candidate?.target,'如 dev')+'<small>向 '+esc(r.host)+' 查询权限，使用已有登录或已配置的 Gitea 令牌。通过后只创建本地候选提交，不改变当前分支和暂存区。</small>'):'');
  sheet('release','继续交付',body,btn('detail','返回','btn',id)+(r.host&&!result?.candidate?btn('candidate','检查并准备本地提交','btn primary',id):btn('tab','项目设置','btn','project')));
}
