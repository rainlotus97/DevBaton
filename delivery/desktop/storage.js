const bi=(zh,en)=>document.documentElement.lang==='en'?en:zh;
const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';

export function storagePanel({$,element,request}){
  const open=$('storageOpen'),panel=$('storageDialog'),body=$('storageBody'),status=$('storageStatus');
  let project,version=0;
  const button=(title,handler)=>{
    const b=element('button',title);
    b.type='button';b.onclick=handler;
    return b;
  };
  async function load(action='inspect',revision){
    const seq=++version;
    body.setAttribute('aria-busy','true');
    body.replaceChildren(element('div','','db-loading-bar active'));
    status.textContent=bi('正在核对引用…','Checking references…');
    try{
      const params={projectId:project.id,action,revision};
      let message='';
      if(action!=='inspect'){
        const result=await request('/storage',params);
        if(seq!==version)return;
        message=action==='cache'?bi('已清空索引 ','Cleared indexes ')+result.cleared:bi('已释放 ','Released ')+size(result.released);
      }
      const s=await request('/storage',{projectId:project.id,action:'inspect'});
      if(seq!==version)return;
      body.replaceChildren();
      const name=element('b',project.label||project.id,'storage-project');
      if(s.available===false){
        const preview=s.reason==='preview';
        const note=element('section','','storage-empty');
        note.append(element('b',preview?bi('预览项目','Preview project'):bi('仅可查看项目','Read-only project')),
          element('p',preview?bi('示例数据与本机项目隔离。请在主工作台选择实际项目，查看占用并管理缓存。','Sample data is isolated. Use the main workspace to inspect storage for a real project.'):
          bi('当前服务未提供存储管理，请在项目所在的工作台查看。','Manage storage in the workspace that hosts this project.')));
        body.append(note);
        status.textContent='';
        return;
      }
      const metrics=element('div','','storage-metrics');
      for(const [label,value] of [[bi('工件大小','Artifacts'),size(s.bytes)],[bi('文件数','Files'),s.files],[bi('数据库','Database'),size(s.dbBytes)]]){
        const metric=element('div','');
        metric.append(element('small',label),element('strong',value));
        metrics.append(metric);
      }
      body.append(name,metrics);
      for(const [kind,label,count,detail] of [
        ['cache',bi('设计编译缓存','Design cache'),s.cacheCount,bi('下次读取时按需重新生成。','Rebuilt on demand.')],
        ['orphans',bi('无引用工件','Unused artifacts'),s.unused,bi('仅清理超过 24 小时的无引用文件。','Unreferenced files older than 24 hours only.')+' '+size(s.reclaim)]
      ]){
        const section=element('section','','storage-row');
        const text=element('div','');
        text.append(element('b',label+' · '+count),element('small',detail));
        const title=kind==='cache'?bi('清空缓存','Clear cache'):bi('删除工件','Delete unused');
        const confirm=button(bi('确认清理','Confirm'),()=>load(kind,s.revision));
        const cancel=button(bi('取消','Cancel'),()=>section.replaceChildren(text,manage));
        const actions=element('div','','storage-actions');
        actions.append(cancel,confirm);
        const manage=button(title,()=>section.replaceChildren(text,actions));
        manage.disabled=!count||s.busy||s.shared;
        section.append(text,manage);body.append(section);
      }
      status.textContent=[message,s.busy?bi('存在运行中或待验收任务，清理暂不可用。','Pending or active runs. Cleanup paused.'):
        s.shared?bi('共享工件目录仅支持查看。','Shared storage is read-only.'):
        bi('保留原稿、需求、历史记录和已关联的测试证据。','Sources, briefs, history and linked evidence are retained.')].filter(Boolean).join(' · ');
    }catch(e){
      if(seq!==version)return;
      body.replaceChildren();
      const message=String(e.message||'');
      status.textContent=/重新预览|运行中|正在维护|无法清理/.test(message)?message:
        bi('暂时无法读取项目存储，请检查项目连接后重试。','Storage unavailable. Check your project connection and retry.');
      body.append(button(bi('重新读取','Retry'),()=>load()));
    }finally{if(seq===version)body.removeAttribute('aria-busy');}
  }
  open.onclick=()=>{
    $('storageTitle').textContent=bi('存储管理','Storage');
    panel.showModal();load();
  };
  $('storageClose').onclick=()=>panel.close();
  panel.onclose=()=>{version++;body.replaceChildren();};
  return next=>{
    if(next?.id!==project?.id&&panel.open)panel.close();
    project=next;open.hidden=!project?.online;
    open.querySelector('span').textContent=bi('存储管理','Storage');
  };
}
