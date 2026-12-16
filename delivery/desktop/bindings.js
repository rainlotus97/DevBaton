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
  function render(confirming){
    $('bindingCount').textContent=bi('已绑定目录 · ','Bound directories · ')+rows.length;
    $('bindingList').replaceChildren(...rows.map(({directory,projectId,label,automatic})=>{
      const matched=projectRows.find(p=>p.id===projectId);
      const kind=matched?.profile==='inbox'?bi('独立项目','Standalone'):bi('执行项目','Workflow');
      const row=element('div','','row'),info=element('div',(label||projectId)+' ('+kind+')');
      if(automatic)info.append(element('span',bi('自动','Auto'),'automatic'));
      info.append(element('small',directory));
      const confirm=directory===confirming;
      const edit=element('button',confirm?bi('取消','Cancel'):bi('修改','Edit'),'subtle');
      const remove=element('button',confirm?bi('确认解除','Confirm Unbind'):bi('解除','Unbind'),'danger');
      edit.dataset.edit=remove.dataset.unbind=directory;
      edit.onclick=()=>{
        render();
        if(confirm)return;
        choose(directory,projectId);
        message(automatic?bi('保存后，此设置优先于自动匹配。','Saving overrides auto-matching for this directory.'):bi('选择新项目后保存，原绑定将更新。','Choose a project and save to update this binding.'));
        project.focus();
      };
      remove.onclick=()=>confirm?refresh({directory,projectId:null}):render(directory);
      row.append(info,edit);
      if(!automatic)row.append(remove);
      return row;
    }));
  }
  async function refresh(change){
    if(pending)return;
    pending=dialog.inert=true;
    message(change?bi('保存中…','Saving…'):bi('读取中…','Loading…'));
    let saved='';
    try{
      const result=await request(change);
      if(change)saved=change.projectId?bi('绑定已保存，请从当前对话重新打开工作台。','Binding saved. Reopen the workbench from your chat.'):bi('已解除绑定。','Unbound.');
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
      render();
      message(saved||(!choices.length?bi('请先创建或接入项目。','Create or connect a project first.'):''));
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
  field.oninput=project.onchange=()=>message('');
  $('bindingForm').onsubmit=e=>{
    e.preventDefault();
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
  $('onboardRepo').onclick=async()=>{
    const directory=field.value.trim();
    if(!/^(\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(directory)){
      message('DB-DIR-001 · '+bi('请先输入本机 Git 仓库的绝对路径。','Enter an absolute local Git repository path first.'),true);
      return field.focus();
    }
    if(pending)return;
    pending=dialog.inert=true;
    message(bi('正在检测仓库并启动执行服务…','Detecting repository and starting runner…'));
    try{
      const res=await fetch('/onboard-project',{
        signal:AbortSignal.timeout(25000),
        headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
        method:'POST',
        body:JSON.stringify({directory,apply:true,start:true,retireEmptyInbox:true,...($('onboardPublish').checked&&{profile:'delivery',githubOrigin:true})})
      });
      const data=await res.json();
      if(!res.ok||data.error)throw Error(data.error||bi('接入失败','Onboarding failed'));
      field.value=directory;
      pending=dialog.inert=false;
      await refresh();
      const next=new URL('/',location.origin);
      next.searchParams.set('view','home');
      next.searchParams.set('projectId',data.projectId);
      if($('onboardPublish').checked)next.searchParams.set('setup','release');
      location.assign(next.toString());
      return;
    }catch(e){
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
  const open=async directory=>{
    field.value=directory;
    dialog.showModal();
    await refresh();
    if(directory)project.focus();else field.focus();
  };
  $('openBindings').hidden=false;
  $('openBindings').onclick=()=>open('');
  if(initial.get('settings')==='bindings')open(initial.get('directory')||'');
}
