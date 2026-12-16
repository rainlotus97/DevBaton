import { bi, formatDate } from './ui/i18n.js';

// Global views never operate on a paired conversation's selection.
export function sections({$,element,request,refresh,choose,forget}){
  function action(name,fn,cls=''){
    const button=element('button',name,cls);
    button.onclick=fn;
    return button;
  }
  let removing;
  function create(){
    if($('newProject').open)return;
    const preview=$('pickerPanel').dataset.preview==='true';
    $('newDescription').textContent=preview?bi('这是临时项目，关闭预览服务后数据会清除。','This project will be removed when the preview server stops.'):bi('先在本地整理需求和设计稿，稍后可接入代码仓库。','Start locally with briefs and designs. Connect a repository later.');
    $('newName').removeAttribute('aria-invalid');
    $('newName').value='';
    $('newError').textContent='';
    $('newProject').showModal();
    $('newName').focus();
  }
  $('newProjectEntry').onclick=$('createLocal').onclick=create;
  $('newProject').oncancel=e=>{if($('newLocal').inert)e.preventDefault();};
  $('newName').oninput=()=>{$('newError').textContent='';$('newName').removeAttribute('aria-invalid');};
  $('newLocal').onsubmit=async e=>{
    e.preventDefault();
    const form=e.currentTarget;
    if(form.inert)return;
    const label=$('newName').value.trim();
    if(!label){
      $('newName').setAttribute('aria-invalid','true');
      $('newError').textContent=bi('请输入项目名称。','Enter a project name.');
      $('newName').focus();
      return;
    }
    form.inert=true;
    form.setAttribute('aria-busy','true');
    try{
      const {project}=await request('/inbox/project',{action:'create',label});
      await refresh();
      $('newProject').close();
      choose(project.id,'home');
    }catch(e){$('newError').textContent=e.message;}
    finally{form.inert=false;form.removeAttribute('aria-busy');}
  };
  function remove(p){
    removing=p;
    $('deleteName').textContent=p.label;
    $('deleteError').textContent='';
    $('deleteInfo').textContent=bi('将从工作台和目录绑定中隐藏，可在回收站恢复。保留任务、设计稿和源文件。','Hidden from workspace and folder bindings; recoverable from Trash. Tasks, designs and source files stay intact.')+
      (p.profile==='inbox'?'':bi(' 已启动的后台任务会继续运行。',' Running background jobs continue.'));
    $('removeProject').showModal();
  }
  $('confirmDelete').onclick=async()=>{
    const button=$('confirmDelete');
    button.disabled=true;
    try{
      const {id,label}=removing;
      await request('/projects/recycle',{action:'remove',projectId:id,confirm:label});
      forget(id);
      $('removeProject').close();
      await refresh();
    }catch(e){$('deleteError').textContent=e.message;}
    finally{button.disabled=false;}
  };
  let generation=0;
  async function recycle(){
    const token=++generation;
    $('binStatus').textContent=bi('读取中…','Loading…');
    $('deletedList').replaceChildren();
    try{
      const {projects:rows}=await request('/projects/recycle',{action:'list'});
      if(token!==generation)return;
      $('binStatus').textContent=rows.length?'':bi('回收站为空','Trash is empty');
      for(const p of rows){
        const row=element('div','','deletedRow');
        const label=element('div',p.label);
        label.append(element('small',formatDate(p.removed)+(p.profile==='inbox'?bi(' · 独立项目',' · Standalone'):bi(' · 执行项目',' · Workflow'))));
        const button=action(bi('恢复','Restore'),async()=>{
          button.disabled=true;
          try{
            await request('/projects/recycle',{action:'restore',projectId:p.id,confirm:p.label});
            await refresh();
            await recycle();
          }catch(e){$('binStatus').textContent=e.message;button.disabled=false;}
        });
        row.append(label,button);
        $('deletedList').append(row);
      }
    }catch(e){$('binStatus').textContent=e.message;}
  }
  $('binEntry').onclick=()=>{$('recycle').showModal();recycle();};
  return {remove,create};
}

export function enableImport({$,request,active,reload}){
  let owner;
  function show(svg=''){
    owner=active();
    if(!owner)return;
    $('uploadForm').reset();
    $('svgInput').value=svg;
    $('svgGroup').value=owner.collection;
    $('uploadStatus').textContent='';
    $('uploadHeading').textContent=bi('导入 SVG · ','Import SVG · ')+$('project').selectedOptions[0].text;
    $('upload').showModal();
    $('svgName').focus();
  }
  $('importSVG').onclick=()=>show();
  document.addEventListener('paste',e=>{
    if(!document.body.classList.contains('assetsView')||document.querySelector('dialog[open]')||
      e.target.closest('input, textarea, [contenteditable]'))return;
    const text=e.clipboardData.getData('image/svg+xml')||e.clipboardData.getData('text/plain');
    if(!/<svg[\s>]/i.test(text))return;
    e.preventDefault();
    show(text);
  });
  $('svgFile').onchange=async e=>{
    const file=e.target.files[0];
    if(!file)return;
    if(file.size>16*1024*1024){$('uploadStatus').textContent=bi('单张文件最多 16 MiB','Max 16 MiB per SVG');return;}
    const text=await file.text();
    if(file!==e.target.files[0])return;
    $('svgInput').value=text;
    $('svgName').value||=file.name.replace(/\.svg$/i,'').slice(0,80);
    $('uploadStatus').textContent='';
  };
  $('uploadForm').onsubmit=async e=>{
    e.preventDefault();
    const form=e.currentTarget;
    if(form.inert||owner!==active())return;
    form.inert=true;
    try{
      const projectId=owner.projectId;
      const res=await fetch('/inbox/projects',{headers:{'X-UIForge-Inbox':'1'}});
      const p=(await res.json()).projects.find(row=>row.id===projectId&&row.online);
      if(!p?.binding)throw Error(bi('项目未连接，请刷新后重试','Project disconnected. Please refresh and try again.'));
      const collection=$('svgGroup').value.trim()||bi('未分组','Ungrouped');
      await request('/inbox/svg',{projectId,binding:p.binding,collection,name:$('svgName').value.trim(),svg:$('svgInput').value});
      $('upload').close();
      if(active()===owner){owner.collection=collection;$('query').value='';reload();}
    }catch(e){$('uploadStatus').textContent=e.message;}
    finally{form.inert=false;}
  };
}
