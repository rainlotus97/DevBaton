// Global views never operate on a paired conversation's selection.
export function sections({$,element,request,refresh,choose,forget}){
  function action(name,fn,cls=''){
    const button=element('button',name,cls);
    button.onclick=fn;
    return button;
  }
  let removing;
  function create(){
    $('newName').value='';
    if($('newRepo'))$('newRepo').value='';
    $('newError').textContent='';
    $('newProject').showModal();
    $('newName').focus();
  }
  $('createLocal').onclick=()=>create();
  $('newLocal').onsubmit=async e=>{
    e.preventDefault();
    const form=e.currentTarget;
    if(form.inert)return;
    form.inert=true;
    try{
      const directory=$('newRepo')?.value.trim();
      if(directory){
        $('newError').textContent='正在检测仓库并启动执行服务…';
        const res=await request('/onboard-project',{directory,label:$('newName').value.trim(),apply:true,start:true});
        await refresh();
        $('newProject').close();
        choose(res.projectId);
      }else{
        const {project}=await request('/inbox/project',{action:'create',label:$('newName').value});
        await refresh();
        $('newProject').close();
        choose(project.id);
      }
    }catch(e){$('newError').textContent=e.message;}
    finally{form.inert=false;}
  };
  function remove(p){
    removing=p;
    $('deleteName').textContent=p.label;
    $('deleteError').textContent='';
    $('deleteInfo').textContent='将从工作台和目录绑定中隐藏，可在回收站恢复。保留任务、设计稿和源文件。'+
      (p.profile==='inbox'?'':'已启动的后台任务会继续运行。');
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
    $('binStatus').textContent='读取中…';
    $('deletedList').replaceChildren();
    try{
      const {projects:rows}=await request('/projects/recycle',{action:'list'});
      if(token!==generation)return;
      $('binStatus').textContent=rows.length?'':'回收站为空';
      for(const p of rows){
        const row=element('div','','deletedRow');
        const label=element('div',p.label);
        label.append(element('small',new Date(p.removed).toLocaleString('zh-CN')+(p.profile==='inbox'?' · 独立项目':' · 执行项目')));
        const button=action('恢复',async()=>{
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
    $('uploadHeading').textContent='导入 SVG · '+$('project').selectedOptions[0].text;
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
    if(file.size>16*1024*1024){$('uploadStatus').textContent='单张文件最多 16 MiB';return;}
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
      if(!p?.binding)throw Error('项目未连接，请刷新后重试');
      const collection=$('svgGroup').value.trim()||'未分组';
      await request('/inbox/svg',{projectId,binding:p.binding,collection,name:$('svgName').value.trim(),svg:$('svgInput').value});
      $('upload').close();
      if(active()===owner){owner.collection=collection;$('query').value='';reload();}
    }catch(e){$('uploadStatus').textContent=e.message;}
    finally{form.inert=false;}
  };
}
