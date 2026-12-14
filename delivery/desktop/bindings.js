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
    $('bindingCount').textContent='已绑定目录 · '+rows.length;
    $('bindingList').replaceChildren(...rows.map(({directory,projectId,label,automatic})=>{
      const matched=projectRows.find(p=>p.id===projectId);
      const kind=matched?.profile==='inbox'?'独立项目':'执行项目';
      const row=element('div','','row'),info=element('div',(label||projectId)+'（'+kind+'）');
      if(automatic)info.append(element('span','自动','automatic'));
      info.append(element('small',directory));
      const confirm=directory===confirming;
      const edit=element('button',confirm?'取消':'修改','subtle');
      const remove=element('button',confirm?'确认解除':'解除','danger');
      edit.dataset.edit=remove.dataset.unbind=directory;
      edit.onclick=()=>{
        render();
        if(confirm)return;
        choose(directory,projectId);
        message(automatic?'保存后，此设置优先于自动匹配。':'选择新项目后保存，原绑定将更新。');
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
    message(change?'保存中…':'读取中…');
    let saved='';
    try{
      const result=await request(change);
      if(change)saved=change.projectId?'绑定已保存，请从当前对话重新打开工作台。':'已解除绑定。';
      const {bindings,projects}=result.bindings&&result.projects?result:await request();
      projectRows=projects;
      const hidden=new Set(projects.filter(p=>p.example&&!bindings.some(b=>!b.automatic&&b.projectId===p.id)).map(p=>p.id));
      rows=bindings.filter(b=>!hidden.has(b.projectId));
      const choices=projects.filter(p=>!hidden.has(p.id));
      if(change?.projectId===null&&rows.some(r=>r.directory===change.directory&&r.automatic)){
        saved='已解除手动绑定，恢复自动匹配。';
      }
      project.replaceChildren(new Option('选择项目',''),...choices.map(p=>new Option(
        p.label+(p.profile==='inbox'?'（独立项目）':'（执行项目）')+(p.online?'':'（离线）'),p.id)));
      choose(field.value,rows.find(r=>r.directory===field.value)?.projectId);
      $('saveBinding').disabled=!choices.length;
      render();
      message(saved||(!choices.length?'请先在收集扩展中添加项目。':''));
    }catch(e){
      if(!change||saved){
        $('saveBinding').disabled=true;
        $('bindingList').replaceChildren();
        $('bindingCount').textContent='已绑定目录';
      }
      message(e.name==='TimeoutError'?'服务响应超时，请刷新核对绑定。':saved+(change&&!saved?'保存失败，':'读取失败，请刷新。')+e.message,true);
    }finally{
      pending=dialog.inert=false;
    }
  }
  field.placeholder=mac?'例如 /Users/me/work/shop':'例如 C:\\work\\shop 或 /home/me/shop';
  field.oninput=project.onchange=()=>message('');
  $('bindingForm').onsubmit=e=>{
    e.preventDefault();
    const directory=field.value.trim();
    if(!/^(\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(directory)){
      message('请输入本机目录的绝对路径。',true);
      return field.focus();
    }
    if(!project.value){
      message('请选择要绑定的项目。',true);
      return project.focus();
    }
    field.value=directory;
    refresh({directory,projectId:project.value});
  };
  $('onboardRepo').onclick=async()=>{
    const directory=field.value.trim();
    if(!/^(\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(directory)){
      message('请先输入本机 Git 仓库的绝对路径。',true);
      return field.focus();
    }
    if(pending)return;
    pending=dialog.inert=true;
    message('正在检测仓库并启动执行服务…');
    try{
      const res=await fetch('/onboard-project',{
        signal:AbortSignal.timeout(25000),
        headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
        method:'POST',
        body:JSON.stringify({directory,apply:true,start:true})
      });
      const data=await res.json();
      if(!res.ok||data.error)throw Error(data.error||'接入失败');
      field.value=directory;
      pending=dialog.inert=false;
      await refresh();
      const next=new URL(location.href);
      next.searchParams.delete('settings');
      next.searchParams.delete('directory');
      next.searchParams.set('projectId',data.projectId);
      location.assign(next.toString());
      return;
    }catch(e){
      message(e.name==='TimeoutError'?'接入超时，请检查仓库后重试。':e.message,true);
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
