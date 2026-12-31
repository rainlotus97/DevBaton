import { bi } from './ui/i18n.js';

// Only the full, local workspace can view or edit machine-specific settings.
export function enableBindings($,element,initial,mac){
  const dialog=$('bindings'),field=$('directory'),project=$('bindingProject'),status=$('bindingStatus');
  let pending=false,rows=[],projectRows=[];
  const message=(text,error=false)=>{
    status.textContent=text;
    status.classList.toggle('danger',error);
  };
  const request=async payload=>{
    const res=await fetch('/bindings',{
      signal:AbortSignal.timeout(15000),
      headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
      ...(payload?{method:'POST',body:JSON.stringify(payload)}:{})
    });
    const data=await res.json();
    if(!res.ok||data.error)throw Error(data.error||'请检查工作台服务');
    return data;
  };
  function choose(directory,projectId){
    field.value=directory;
    project.value=projectId||'';
    if(!project.value)project.value='';
  }
  let mode='', migration;
  const source=$('sourceProject'),preview=$('migrationPreview');
  function resetMigration(){
    migration=undefined;
    $('onboardRepo').disabled=false;
    preview.hidden=true;
    $('onboardRepo').textContent=bi('检查并接入','Check and connect');
  }
  function showForm(next,directory='',projectId=''){
    resetMigration();
    mode=next;
    choose(directory,projectId);
    const connect=mode==='connect';
    $('bindingForm').hidden=!mode;
    $('newBinding').setAttribute('aria-pressed',String(mode==='bind'));
    $('newWorkflow').setAttribute('aria-pressed',String(connect));
    $('bindingTarget').hidden=connect;
    const inboxes=projectRows.filter(p=>p.profile==='inbox');
    $('migrationSource').hidden=!connect||!inboxes.length;
    source.replaceChildren(new Option(bi('按目录绑定识别','Detect from folder'),''),...inboxes.map(p=>new Option(p.label,p.id)));
    if(connect&&inboxes.some(p=>p.id===projectId))source.value=projectId;
    $('onboardPublish').checked=false;
    $('onboardPublish').parentElement.hidden=!connect;
    $('onboardRepo').hidden=!connect;
    $('checkRepo').hidden=!connect;
    $('checkRepo').textContent=bi('检查目录','Check folder');
    $('saveBinding').hidden=connect;
    $('bindingHint').textContent=connect
      ?bi('为新的 Git 仓库启动执行器，默认仅本地交付。','Start a runner for a new Git repository. Delivery stays local by default.')
      :bi('把另一个目录指向已有项目，不会复制代码。','Link a folder to an existing project without copying files.');
    message('');
    if(mode)field.focus();
  }
  $('newBinding').textContent=bi('关联已有项目','Link existing project');
  $('newWorkflow').textContent=bi('接入新仓库','Connect new repository');
  $('newBinding').onclick=()=>showForm(mode==='bind'?'':'bind',field.value);
  $('newWorkflow').onclick=()=>showForm(mode==='connect'?'':'connect',field.value);
  function render(confirming){
    const manual=rows.filter(row=>!row.automatic);
    const detected=rows.filter(row=>row.automatic);
    $('bindingCount').textContent=bi('已关联项目 · ','Linked projects · ')+new Set(rows.map(r=>r.projectId)).size;
    const item=({directory,projectId,label,automatic})=>{
      const matched=projectRows.find(p=>p.id===projectId);
      const kind=matched?.profile==='inbox'?bi('独立项目','Standalone'):bi('执行项目','Workflow');
      const row=element('div','','row'),info=element('div',(label||projectId)+' ('+kind+')');
      if(automatic)info.append(element('span',bi('执行目录','Runner folder'),'automatic'));
      info.append(element('small',directory));
      const confirm=directory===confirming;
      if(confirm)info.append(element('small',bi('仅解除目录关联，保留文件和项目。','Only the link is removed. Files and project are kept.')));
      const edit=element('button',confirm?bi('取消','Cancel'):bi('更改项目','Change project'),'subtle');
      const remove=element('button',confirm?bi('确认解除','Confirm Unbind'):bi('解除关联','Unlink'),'danger');
      edit.dataset.edit=remove.dataset.unbind=directory;
      edit.onclick=()=>{
        render();
        if(confirm)return;
        showForm('bind',directory,projectId);
        message(automatic?bi('保存后，此设置优先于自动匹配。','Saving overrides auto-matching for this directory.'):bi('选择新项目后保存，原绑定将更新。','Choose a project and save to update this binding.'));
        project.focus();
      };
      remove.onclick=()=>confirm?refresh({directory,projectId:null}):render(directory);
      row.append(info,edit);
      if(!automatic)row.append(remove);
      return row;
    };
    const list=$('bindingList');
    list.replaceChildren(...manual.map(item));
    if(detected.length){
      const details=element('details','');
      details.open=!manual.length;
      details.append(element('summary',bi('执行器识别的目录','Runner folders')+' · '+detected.length),
        element('p',bi('由执行器配置自动识别，无需重复绑定。手动关联仅覆盖目录匹配。','Detected from runner settings. Manual links override matching only.')),
        ...detected.map(item));
      list.append(details);
    }
  }
  async function refresh(change){
    if(pending)return;
    pending=dialog.inert=true;
    message(change?bi('保存中…','Saving…'):bi('读取中…','Loading…'));
    let saved='';
    try{
      const result=await request(change);
      if(change)saved=change.projectId?bi('绑定已保存。请在侧栏点刷新，或从当前目录打开。','Binding saved. Refresh the side pane or open from this folder.'):bi('已解除绑定。','Unbound.');
      const {bindings,projects}=result.bindings&&result.projects?result:await request();
      projectRows=projects;
      const hidden=new Set(projects.filter(p=>p.example&&!bindings.some(b=>!b.automatic&&b.projectId===p.id)).map(p=>p.id));
      rows=bindings.filter(b=>!hidden.has(b.projectId));
      const choices=projects.filter(p=>!hidden.has(p.id));
      if(change?.projectId===null&&rows.some(r=>r.directory===change.directory&&r.automatic)){
        saved=bi('已解除手动绑定，恢复自动匹配。','Manual binding removed; restored auto-matching.');
      }
      project.replaceChildren(new Option(bi('选择项目','Select project'),''),...choices.map(p=>new Option(
        p.label+' ('+(p.profile==='inbox'?bi('独立项目','Standalone'):bi('执行项目','Workflow'))+(p.online?'':bi(' · 离线',' · Offline'))+')',p.id)));
      choose(field.value,rows.find(r=>r.directory===field.value)?.projectId);
      $('saveBinding').disabled=!choices.length;
      if(change)showForm('');
      render();
      message(saved||(!choices.length?bi('请先创建或接入项目。','Create or connect a project first.'):''));
      if(change?.projectId){
        const link=element('a',bi('打开项目 ↗','Open project ↗'));
        link.href='/?view=factory&projectId='+encodeURIComponent(change.projectId);
        status.append(' ',link);
      }
    }catch(e){
      if(!change||saved){
        $('saveBinding').disabled=true;
        $('bindingList').replaceChildren();
        $('bindingCount').textContent=bi('已绑定目录','Bound directories');
      }
      message(e.name==='TimeoutError'?bi('服务响应超时，请刷新核对绑定。','Request timed out. Refresh to verify.'):saved+(change&&!saved?bi('保存失败，','Save failed: '):bi('读取失败，请刷新。','Load failed: '))+e.message,true);
    }finally{
      pending=dialog.inert=false;
    }
  }
  field.placeholder=mac?bi('例如 /Users/me/work/shop','e.g. /Users/me/work/shop'):bi('例如 C:\\work\\shop 或 /home/me/shop','e.g. C:\\work\\shop or /home/me/shop');
  field.oninput=source.onchange=$('onboardPublish').onchange=project.onchange=()=>{resetMigration();message('');};
  $('bindingForm').onsubmit=e=>{
    e.preventDefault();
    if(mode==='connect')return $('onboardRepo').click();
    if(mode!=='bind')return;
    const directory=field.value.trim();
    if(!/^(\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(directory)){
      message(bi('请输入本机目录的绝对路径。','Enter an absolute local directory path.'),true);
      return field.focus();
    }
    if(!project.value){
      message(bi('请选择要绑定的项目。','Choose a project to bind.'),true);
      return project.focus();
    }
    field.value=directory;
    refresh({directory,projectId:project.value});
  };
  $('onboardPublishText').textContent=bi('新接入时启用 GitHub 提审（需 github.com 的 origin，仍需授权）','Enable PRs for a new project with a GitHub.com origin. Authorization required.');
  $('checkRepo').onclick=()=>checkDirectory(true);
  $('onboardRepo').onclick=()=>checkDirectory(false);
  async function checkDirectory(inspectOnly){
    const directory=field.value.trim();
    if(!/^(\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(directory)){
      message('DB-DIR-001 · '+bi('请先输入本机 Git 仓库的绝对路径。','Enter an absolute local Git repository path first.'),true);
      return field.focus();
    }
    if(pending)return;
    pending=dialog.inert=true;
    message(bi('正在检测仓库…','Checking repository…'));
    try{
      const send=async apply=>{
      const res=await fetch('/onboard-project',{
        signal:AbortSignal.timeout(apply?180000:25000),
        headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
        method:'POST',
        body:JSON.stringify({directory,apply,start:apply,sourceProjectId:source.value||undefined,migrationDigest:migration?.digest,...($('onboardPublish').checked&&{profile:'delivery',githubOrigin:true})})
      });
      const data=await res.json();
      if(!res.ok||data.error)throw Error(data.error||bi('接入失败','Onboarding failed'));
      return data;
      };
      if(!migration||inspectOnly){
        const check=await send(false);
        if(inspectOnly){
          resetMigration();
          message(check.alreadyRegistered?bi('已识别项目，可直接打开。','Project found. Ready to open.'):bi('目录可用，尚未接入。','Folder available. Not connected yet.'));
          return;
        }
        if(check.alreadyRegistered&&check.projectId){
          location.assign('/?view=factory&projectId='+encodeURIComponent(check.projectId));
          return;
        }
        if(check.migration){
          migration=check.migration;
          const {sourceLabel,tasks,events,designs,briefs,documents}=migration;
          preview.hidden=false;
          preview.textContent=bi(
            `从「${sourceLabel}」复制到「${check.detected.label}」 · ${tasks} 项任务（${events} 条历史）、${briefs} 份需求、${documents} 个附件、${designs} 张设计稿。校验后切换目录，原件保留，两边后续独立更新。`,
            `Copy from ${sourceLabel} to ${check.detected.label}: ${tasks} tasks, ${events} events, ${briefs} briefs, ${documents} files, ${designs} designs. Originals stay independent.`);
          if(migration.changedCheckout)preview.textContent+=bi(' 目录的 Git 身份已变化，请确认是同一个工作目录。',' Checkout identity changed. Verify this folder before copying.');
          if(!check.detected.config.checks.build)preview.textContent+=bi(' 未检测到构建命令，请在执行前配置。',' No build command detected. Configure one before running.');
          $('onboardRepo').textContent=bi('确认复制并接入','Copy and connect');
          message('');
          return;
        }
      }
      // A migration should land on the copied records so the operator can
      // verify them immediately. A newly bound, empty project opens the factory.
      const inspectCopy=!!migration?.tasks;
      const data=await send(true);
      field.value=directory;
      pending=dialog.inert=false;
      await refresh();
      const next=new URL('/',location.origin);
      next.searchParams.set('view',inspectCopy||$('onboardPublish').checked?'home':'factory');
      next.searchParams.set('projectId',data.projectId);
      if($('onboardPublish').checked)next.searchParams.set('setup','release');
      location.assign(next.toString());
      return;
    }catch(e){
      resetMigration();
      $('onboardRepo').disabled=inspectOnly||/拒绝访问|EACCES|EPERM|permission denied/i.test(e.message);
      message(e.name==='TimeoutError'?bi('接入超时，请检查仓库后重试。','Onboarding timed out. Check the repository and try again.'):e.message,true);
    }finally{
      pending=dialog.inert=false;
    }
  };
  $('reloadBindings').onclick=()=>refresh();
  $('closeBindings').onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(pending)e.preventDefault();};
  dialog.onclose=()=>{
    const url=new URL(location.href);
    if(url.searchParams.get('settings')==='bindings'){
      url.searchParams.delete('settings');
      url.searchParams.delete('directory');
      history.replaceState(null,'',url);
    }
  };
  const open=async (directory,sourceId)=>{
    showForm('',directory);
    projectRows=[];
    dialog.showModal();
    await refresh();
    if(sourceId&&!projectRows.some(p=>p.profile==='inbox'&&p.id===sourceId)){
      message(bi('无法确认临时项目，请刷新后重试。','Unable to verify the source project. Refresh and retry.'),true);
      return;
    }
    if(projectRows.some(p=>p.preview)){
      message(bi('模拟预览不会读取或修改本机绑定。','Preview cannot read or change local bindings.'));
      return;
    }
    if(sourceId)showForm('connect',rows.find(r=>r.projectId===sourceId)?.directory||'',sourceId);
    else if(directory)showForm('bind',directory,project.value);
    else {
      const id=new URLSearchParams(location.search).get('projectId');
      const matches=rows.filter(r=>r.projectId===id&&projectRows.some(p=>p.id===id&&p.profile!=='inbox'));
      showForm('connect',matches.length===1?matches[0].directory:'');
    }
  };
  dialog.addEventListener('upgrade',event=>open('',event.detail));
  $('openBindings').hidden=false;
  const isPreview=document.body.hasAttribute('data-standalone-preview');
  $('openBindings').onclick=()=>isPreview?open(''):location.assign('/?view=project-setup');
  if(initial.get('settings')==='bindings'){
    if(isPreview)open('');
    else location.replace('/?view=project-setup');
  }
}
