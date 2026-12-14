import {sections,enableImport} from './sections.js';
import {delivery} from './delivery.js';
import {modelCenter} from './model-center.js';
import {handoffCenter} from './handoff-ui.js';
import sample from '../examples/ui-cases.json';

const commands=[
  ['full','完整工作台','Project workspace'],['panel','当前目录','Current folder'],
  ['task','新建任务','New task · UI, bug, technical change'],
  ['brief','需求规划','Plan from a brief'],['tasks','任务记录','Task history'],['assets','设计资源','Design assets'],
  ['workflow','项目交付','Project delivery'],['status','交付状态','Progress'],
  ['test','功能黑盒测试','Black-box tests'],['testui','导出 UI 测试','Export UI tests'],
  ['review','评审','Review'],['pr','合并请求','Pull requests'],['read','读取交接','Read handoff'],
  ['settings','目录绑定','Folder bindings'],['plan','任务编排','Plan tasks and assign agents'],['help','命令帮助','Command guide']
];
const progress={open:'待处理',doing:'进行中',verify:'待验收',done:'已完成'};
const phases={manual:'人工验收中',preflight:'基线检查',develop:'开发中',integrate:'集成中',test:'测试中',review:'评审中',
  awaiting_acceptance:'待验收',publish:'发布中',complete:'已结束'};
const date=v=>v?new Date(v).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'';
const stamp=item=>[item.createdAt&&'创建 '+date(item.createdAt),item.updatedAt&&item.updatedAt!==item.createdAt&&'改 '+date(item.updatedAt)].filter(Boolean).join(' · ');

async function request(path,data){
  const res=await fetch(path,{method:'POST',headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
    signal:AbortSignal.timeout(15000),body:JSON.stringify(data)});
  const body=await res.json();
  if(!res.ok)throw Error(body.error||'服务暂不可用');
  return body;
}

export function workbench({$,element,mac,standalone,initial,call,tasks,refresh,go,choose,projects,forget,activeProject,reloadDesigns}){
  const list=$('projectList');
  const pages=sections({$,element,request,refresh,choose,forget});
  const renderDelivery=delivery({$,element,go,request,call,mac,tasks});
  if(standalone)enableImport({$,request,active:activeProject,reload:reloadDesigns});
  let selected;
  let openModels = new URLSearchParams(location.search).get('models') === '1';
  const models=standalone&&modelCenter({$,element,request});
  const handoffs=standalone&&handoffCenter({$,element,request,refresh});
  function available(){
    return projects().filter(p=>!p.example);
  }
  function picker(){
    const query=$('searchProjects').value.trim().toLowerCase();
    const rows=available();
    list.replaceChildren();
    $('searchProjects').hidden=rows.length<6;
    for(const p of rows){
      if((p.label+' '+p.id).toLowerCase().indexOf(query)<0)continue;
      const row=element('li','');
      row.dataset.projectId=p.id;
      const link=element('button',p.label,'chooseProject');
      link.dataset.selectProject=p.id;
      link.onclick=()=>choose(p.id);
      if(selected?.id===p.id)link.setAttribute('aria-current','true');
      link.append(element('small',!p.online?'离线':p.profile==='inbox'?'独立项目':p.profile==='candidate'?'仅验证':'已接入执行器'));
      const remove=element('button','删除','removeProject');
      remove.setAttribute('aria-label','删除项目 '+p.label);
      remove.onclick=()=>pages.remove(p);
      row.append(link,remove);
      list.append(row);
    }
    $('emptyResults').hidden=!!list.childElementCount||!rows.length;
  }
  $('searchProjects').oninput=picker;
  $('switchProject').onclick=()=>{
    $('searchProjects').value='';
    picker();
    $('switchList').append($('pickerPanel'));
    $('pickProject').showModal();
    if(!$('searchProjects').hidden)$('searchProjects').focus();
  };
  $('pickProject').onclose=()=>{
    if(!$('pickProject').open)$('firstPick').append($('pickerPanel'));
  };
  for(const [key,screen] of Object.entries({home:'home',assets:'assets',planNav:'plan',testsNav:'tests',startTask:'task',startBrief:'brief'})){
    $(key).onclick=()=>go(screen);
  }
  $('archiveNav').onclick=()=>{if(selected)tasks(selected.id);};
  for(const id of ['moreMenu','newAction']){
    const menu=$(id);
    const trigger=menu.querySelector('summary'),panel=menu.querySelector('div');
    function place(){
      if(!menu.open||!trigger.getClientRects().length)return;
      const rect=trigger.getBoundingClientRect();
      const edge=8,gap=6;
      const width=document.documentElement.clientWidth,height=window.innerHeight;
      if(rect.bottom<=0||rect.top>=height){menu.open=false;return;}
      const below=height-rect.bottom-gap-edge,above=rect.top-gap-edge;
      const up=below<panel.scrollHeight+2&&above>below;
      const left=id==='moreMenu'&&width>920?rect.left:rect.right-panel.offsetWidth;
      panel.style.maxHeight=Math.max(0,up?above:below)+'px';
      panel.style.left=Math.max(edge,Math.min(left,width-edge-panel.offsetWidth))+'px';
      panel.style.top=(up?rect.top-gap-panel.offsetHeight:rect.bottom+gap)+'px';
    }
    menu.addEventListener('toggle',place);
    window.addEventListener('resize',place);
    window.addEventListener('scroll',place,{capture:true,passive:true});
    document.addEventListener('click',e=>{if(!menu.contains(e.target)||e.target.closest('button'))menu.open=false;});
    menu.addEventListener('keydown',e=>{if(e.key==='Escape'){menu.open=false;trigger.focus();}});
  }
  let version=0;
  function home(project){
    const requestId=++version;
    const area=$('liveRun');
    area.hidden=true;
    area.replaceChildren();
    $('homeLanes').replaceChildren();
    $('homeNotice').textContent='';
    const unified=project.online&&project.profile!=='inbox';
    $('homeTitle').hidden=unified;
    $('unifiedWorkbench').hidden=!unified;
    $('taskHeadingRow').hidden=!project.online||unified;
    $('homeLanes').hidden=unified;
    $('newAction').hidden=!project.online;
    if(!project.online){
      $('unifiedFrame').removeAttribute('src');
      delete $('unifiedFrame').dataset.project;
      $('homeNotice').textContent='执行服务离线，请启动项目后刷新。';
      const retry=element('button','刷新','subtle');
      retry.onclick=refresh;
      $('homeNotice').append(retry);
      return;
    }
    if(unified){
      const targetUrl='/workflows/'+encodeURIComponent(project.id)+'/';
      if($('unifiedFrame').dataset.project!==project.id){
        $('unifiedFrame').dataset.project=project.id;
        $('unifiedFrame').src=targetUrl;
      }
      return;
    }
    $('unifiedFrame').removeAttribute('src');
    delete $('unifiedFrame').dataset.project;
    $('homeRecords').onclick=()=>tasks(project.id);
    lanes(project,$('homeLanes'));
    if(project.profile==='inbox')return;
    request('/overview',{projectId:project.id}).then(({run,drafts})=>{
      if(requestId!==version)return;
      area.hidden=false;
      const a=element('a','');
      const title=run?(run.reason?'需要接管':run.paused?'已暂停':phases[run.phase]||'运行中'):'执行计划';
      a.append(element('b',title),element('span',run?.title||((drafts??0)+' 份草案')),element('strong',run?'查看进度 →':'任务编排 →'));
      a.href=run?'/workflows/'+encodeURIComponent(project.id)+'/?run='+encodeURIComponent(run.id):'/?view=plan&projectId='+encodeURIComponent(project.id);
      area.append(a);
    }).catch(()=>{if(requestId===version)$('homeNotice').textContent='未读取到交付状态，请刷新重试。';});
  }
  let active;
  function board(project){
    active=project;
    const records=()=>tasks(project.id);
    $('boardTitle').textContent=project.label||project.id;
    $('boardRecords').onclick=records;
    for(const mode of ['task','brief']){
      const button=$(mode==='task'?'boardTask':'boardBrief');
      button.hidden=!standalone;
      button.onclick=()=>{$('projectBoard').close();go(mode,project.id);};
    }
    $('boardPlan').hidden=!standalone;
    $('boardPlan').onclick=()=>{$('projectBoard').close();go('plan',project.id);};
    $('boardRuns').hidden=project.profile==='inbox';
    if(!$('boardRuns').hidden)$('boardRuns').href='/workflows/'+encodeURIComponent(project.id)+'/';
    else $('boardRuns').removeAttribute('href');

    if(!$('projectBoard').open)$('projectBoard').showModal();
    lanes(project,$('columns'));
  }
  function lanes(project,container){
    const records=()=>tasks(project.id);
    container.replaceChildren();
    let empty=0;
    // Use the same versioned task records in every kind of project. A run
    // never silently moves a ticket through a manual acceptance decision.
    for(const [status,label] of Object.entries(progress)){
      const column=element('div','','lane');
      const heading=element('b',label);
      column.append(heading,element('small','读取中…'));
      container.append(column);
      call('task',{projectId:project.id,action:'list',status,limit:12}).then(({items,total})=>{
        if(!column.isConnected)return;
        heading.textContent=label+' · '+total;
        column.replaceChildren(heading);
        if(!total){
          column.append(element('small','暂无任务'));
          if(++empty===4&&container===$('homeLanes')){
            const blank=element('div','','noTickets');
            blank.append(element('b','还没有任务'),element('small','点「＋ 新建」添加一项任务，或从需求开始。'));
            container.replaceChildren(blank);
          }
        }
        for(const item of items){
          const button=element('button',item.title);
          button.append(element('small',[item.taskId,stamp(item)].filter(Boolean).join(' · ')));
          button.onclick=()=>tasks(project.id,item.taskId);
          column.append(button);
        }
        if(total>items.length){
          const more=element('button','查看全部记录','subtle');
          more.onclick=records;
          column.append(more);
        }
      }).catch(e=>column.replaceChildren(heading,element('small',e.message)));
    }
  }
  $('projectBoard').onclose=()=>{if(!$('projectBoard').open)active=null;};
  function directory(view,project){
    selected=project;
    if(models)models(project);
    if(handoffs)handoffs(project);
    if(models && openModels && project && !$('modelsOpen').hidden){
      openModels=false;
      $('modelsOpen').click();
    }
    version++;
    const ready=!!project?.online,first=!project;
    const showingHome=!first&&(view==='home'||!ready);
    $('projectHome').hidden=!showingHome;
    $('firstPick').hidden=!first;
    $('welcome').hidden=true;
    $('switchProject').hidden=first;
    $('projectName').textContent=project?.label||'';
    $('switchProject').title=(project?.label||'')+' · 切换或管理项目';
    $('projectInitial').textContent=Array.from(project?.label||'')[0]||'';
    $('newAction').open=false;
    $('testsPage').hidden=!ready||!['plan','tests'].includes(view);
    $('sectionTitle').hidden=!(ready&&view==='assets');
    $('routeTitle').textContent='设计资源';
    const unified=ready&&project.profile!=='inbox';
    $('archiveNav').hidden=first;
    const showStudio=ready&&view==='assets'&&project.profile!=='inbox';
    $('openStudio').hidden=!showStudio;
    if(showStudio)$('openStudio').href='/workflows/'+encodeURIComponent(project.id)+'/?view=workbench';
    for(const [key,screen] of Object.entries({home:'home',assets:'assets',planNav:'plan',testsNav:'tests'})){
      $(key).hidden=first||(unified&&(key==='planNav'||key==='testsNav'));
      $(key).setAttribute('aria-pressed',key==='home'?showingHome||!view:screen===view);
    }
    document.body.classList.toggle('unifiedMode',showingHome&&unified);
    if(first||$('pickProject').open){
      $('searchProjects').value='';
      picker();
    }else list.replaceChildren();
    if(showingHome)home(project);
    else{
      $('unifiedFrame').removeAttribute('src');
      delete $('unifiedFrame').dataset.project;
    }
    renderDelivery(ready?view:'',project);
  }
  $('tasks').addEventListener('close',()=>{
    if(active&&$('projectBoard').open)board(active);
    if(selected&&!$('projectHome').hidden)home(selected);
  });
  for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>button.closest('dialog').close();
  const commandTip=$('commandTip').textContent;
  function search(){
    const q=$('commandSearch').value.trim().toLowerCase().replace(/^\$?devbaton\s*/,'').replace(/^--?/,'');
    const matches=commands.filter(item=>item.join(' ').toLowerCase().includes(q));
    $('commandRows').replaceChildren(...matches.map(([id,cn,en])=>{
      const cmd='$devbaton'+(['full','task','brief','plan','test','assets','read','help'].includes(id)?'-':' -')+id,button=element('button','');
      button.append(element('code',cmd),element('span',cn),element('small',en));
      button.onclick=async()=>{
        try{await navigator.clipboard.writeText(cmd);$('commandTip').textContent='已复制 / Copied  '+cmd;}
        catch{$('commandSearch').value=cmd;$('commandSearch').select();$('commandTip').textContent=mac?'按 ⌘ C 复制':'按 Ctrl C 复制';}
      };
      return button;
    }));
    $('commandTip').textContent=matches.length?commandTip:'无匹配命令 / No matches';
  }
  $('helpEntry').hidden=!standalone;
  $('helpEntry').onclick=()=>{
    $('commandSearch').value='';
    search();
    $('commands').showModal();
    $('commandSearch').focus();
  };
  $('commandSearch').oninput=search;
  $('commandSearch').onkeydown=e=>{
    if(e.key==='Escape'){e.preventDefault();$('commands').close();}
    if(e.key==='Enter'&&!e.isComposing)$('commandRows').firstChild?.click();
  };
  if(standalone)document.addEventListener('keydown',e=>{
    if(e.isComposing||document.querySelector('dialog[open]')||e.target.closest('textarea,input,select,[contenteditable]'))return;
    if(e.key==='?'||((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k')){
      e.preventDefault();
      $('helpEntry').click();
    }
  });
  if(standalone)window.addEventListener('message',e=>{
    if(e.origin!==location.origin||e.source!==$('unifiedFrame').contentWindow)return;
    if(e.data?.type==='devbaton:openTasks')tasks(selected?.id);
    else if(e.data?.type==='devbaton:openTaskCreate')go('task',selected?.id);
    else if(e.data?.type==='devbaton:openModels'){if(!$('modelsOpen').hidden)$('modelsOpen').click();}
    else if(e.data?.type==='devbaton:exportUi'){
      const cases=Array.isArray(e.data.cases)?e.data.cases:[];
      if(cases.length){
        $('caseInput').value=JSON.stringify({cases},null,2);
        $('exportSummary').textContent='已带入 '+cases.length+' 条用例，请选择导出格式。';
      }else{
        $('caseInput').value='';
        $('exportSummary').textContent='';
      }
      $('testKit').click();
    }
  });
  initExport($);
  return {directory,board,deepLink(){
    if(initial.get('view')==='help')$('helpEntry').click();
    if(initial.get('view')==='testui'){
      // Consume a one-time transfer from the same tab. Never infer a target from a project name.
      try{
        const key='devbaton.ui.export',saved=sessionStorage.getItem(key);
        sessionStorage.removeItem(key);
        if(saved){
          const data=JSON.parse(saved);
          if(!Array.isArray(data.cases)||!data.cases.length)throw Error('无可用的页面用例');
          $('caseInput').value=JSON.stringify(data,null,2);
          $('exportSummary').textContent='已带入 '+data.cases.length+' 条用例，请选择导出格式。';
        }
      }catch{
        $('caseInput').value='';
        $('exportSummary').textContent='未读取到用例，请重新导入。';
      }
      $('testKit').click();
    }
  }};
}

function initExport($){
  let target,output,version=0;
  const example=()=>JSON.stringify(sample,null,2);
  function reset(){
    ++version;
    output=null;
    $('generate').disabled=false;
    $('exportSummary').textContent='';
    for(const key of ['copyTests','downloadTests','exportCode'])$(key).hidden=true;
  }
  $('testKit').onclick=()=>$('uiKit').showModal();
  $('caseInput').placeholder='粘贴用例 JSON 或打开文件';
  $('caseInput').oninput=reset;
  $('restoreExample').onclick=()=>{$('caseInput').value=example();reset();};
  $('caseFile').onchange=async e=>{
    const file=e.target.files[0];
    if(!file)return;
    e.target.value='';
    reset();
    if(file.size>512*1024){$('exportSummary').textContent='请使用不超过 512 KiB 的 JSON 文件';return;}
    const v=version;
    try{
      const text=await file.text();
      if(version===v)$('caseInput').value=text;
    }catch{if(version===v)$('exportSummary').textContent='无法读取文件';}
  };
  const formats=document.querySelectorAll('[data-format]');
  for(const button of formats)button.onclick=()=>{
    target=button.dataset.format;
    for(const b of formats)b.setAttribute('aria-pressed',b===button);
    reset();
  };
  formats[0].click();
  $('generate').onclick=async()=>{
    reset();
    const v=version;
    $('generate').disabled=true;
    try{
      const input=JSON.parse($('caseInput').value);
      if(input?.version!==undefined&&!['devbaton/ui-cases/v1','uiforge/page-cases/v1'].includes(input.version))
        throw Error('无法识别用例版本');
      const result=await request('/export-ui',{target,cases:Array.isArray(input)?input:input.cases});
      if(v!==version)return;
      output=result;
      $('exportCode').value=output.source;
      for(const key of ['copyTests','downloadTests','exportCode'])$(key).hidden=false;
      $('exportSummary').textContent=output.filename+' · 尚未执行';
    }catch(e){if(v===version)$('exportSummary').textContent=e.message;}
    finally{if(v===version)$('generate').disabled=false;}
  };
  $('downloadTests').onclick=()=>{
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([output.source],{type:output.mime}));
    link.download=output.filename;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),10000);
  };
  $('copyTests').onclick=async()=>{
    try{await navigator.clipboard.writeText(output.source);$('exportSummary').textContent=output.filename+' · 已复制，尚未执行';}
    catch{$('exportCode').select();}
  };
}
