export const kinds={task:'任务',ui:'UI 改动',bug:'Bug 修复',tech:'技术改动'};
const states={open:'待处理',doing:'进行中',verify:'待验收',done:'已完成'};
const purposes={auto:'自动',page:'页面',component:'组件',existing:'已有'};
const date=value=>value?new Date(value).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'';
const stamp=item=>[item.createdAt&&'创建 '+date(item.createdAt),item.updatedAt&&item.updatedAt!==item.createdAt&&'更新 '+date(item.updatedAt)].filter(Boolean).join(' · ');

export function taskHandoff(projectId,{taskId,version,kind}){
  const selection={projectId,taskId,version,mode:kind};
  const text='请用 DevBaton task 获取 '+JSON.stringify({projectId,action:'get',taskId})+
    ' 的最新记录。交接时为 v'+version+'，先核对进度和验收反馈，继续处理这一个任务，不新建需求。未经确认暂不开工或发布。';
  return {selection,receipt:{taskId,text,state:'已保存，复制指令到当前对话继续。'}};
}

export function taskRecords({$,element,call,deliver,lock,copyKey,canDeliver}){
  const dialog=$('tasks'),result=$('taskResult');
  let projectId,record,timer,serial=0,writing=false;
  for(const [id,label] of Object.entries(states)){
    $('taskStatus').add(new Option(label,id));
    $('taskFilter').add(new Option(label,id));
  }
  function notify(text='',error=false){
    result.classList.toggle('danger',error);
    result.textContent=text;
  }
  function screen(detail){
    $('taskDetail').hidden=$('taskTimeline').hidden=$('backTasks').hidden=!detail;
    $('taskBrowser').hidden=detail;
    $('taskPrompt').hidden=true;
    $('taskHeading').textContent=detail?'任务详情':'任务记录';
    dialog.scrollTop=0;
  }
  // A slow search must never replace a detail view or results from a new project.
  async function read(args,render){
    const token=++serial;
    notify('读取中…');
    try{
      const data=await call('task',{projectId,...args});
      if(token!==serial||!dialog.open)return;
      notify();
      render(data);
    }catch(e){if(token===serial)notify(e.message,true);}
  }
  function list(){
    clearTimeout(timer);
    screen(false);
    record=null;
    const query=$('taskSearch').value.trim(),status=$('taskFilter').value;
    $('taskList').replaceChildren();
    $('taskTotal').textContent='';
    read({action:'list',limit:30,...(query&&{query}),...(status&&{status})},({items,total})=>{
      for(const item of items){
        const button=element('button','');
        button.dataset.taskId=item.taskId;
        const info=element('small',[item.taskId,kinds[item.kind],stamp(item)].filter(Boolean).join(' · '));
        info.append(element('span',states[item.status]));
        button.append(element('b',item.title||item.taskId),info);
        button.onclick=()=>get(item.taskId);
        $('taskList').append(button);
      }
      $('taskTotal').textContent=!total?(query||status?'没有匹配的任务':'暂无任务，选择「单任务」即可创建。'):
        total>items.length?'显示前 '+items.length+' 条，共 '+total+' 条，可搜索编号。':'共 '+total+' 条';
    });
  }
  function get(taskId){
    clearTimeout(timer);
    read({action:'get',taskId},detail);
  }
  function updateLabel(){
    const status=$('taskStatus').value;
    if(record.status==='verify'&&status==='doing'){
      $('updateTask').textContent='打回修改';
      $('taskMessage').placeholder='写下未通过的用例、实际表现和预期结果';
      return;
    }
    $('updateTask').textContent=status===record.status?'追加反馈':status==='done'?'确认验收':status==='verify'?'提交验收':'保存进度';
    $('taskMessage').placeholder=status==='done'?'填写验收结果（必填）':'补充反馈、进度或验收结果';
  }
  function detail(item){
    record=item;
    screen(true);
    $('taskTitle').textContent=item.title||item.taskId;
    $('taskInfo').textContent=[item.taskId,'v'+item.version,kinds[item.kind],states[item.status],stamp(item)].filter(Boolean).join(' · ');
    const designs=(item.designs||[]).map(d=>[d.name,d.id,purposes[d.use]].filter(Boolean).join(' · ')).join('\n');
    const runs=(item.runs||[]).map(run=>[run.id,run.phase,run.candidateSha?.slice(0,8)].filter(Boolean).join(' · ')).join('\n');
    $('taskDescription').textContent=[item.briefId&&'需求 v'+item.briefVersion+' · '+item.briefId,
      item.dependsOn?.length&&'前置任务 · '+item.dependsOn.join('、'),item.note!==item.title&&item.note,item.expected&&'预期结果\n'+item.expected,
      designs&&'设计稿\n'+designs,item.draftId&&'关联草案 · '+item.draftId,runs&&'交付记录\n'+runs].filter(Boolean).join('\n\n');
    $('taskDescription').hidden=!$('taskDescription').textContent;
    $('taskDescription').scrollTop=0;
    $('taskMessage').value='';
    $('taskStatus').value=item.status;
    $('deliverTask').hidden=!canDeliver();
    updateLabel();
    $('taskHistory').replaceChildren(...(item.history||[]).map((entry,i)=>{
      const row=element('li','');
      const back=entry.status==='doing'&&item.history[i-1]?.status==='verify';
      row.append(element('small',['v'+entry.version,back?'↩ 打回修改':states[entry.status],date(entry.at)].filter(Boolean).join(' · '),back?'flowAlert':''));
      row.append([entry.message||(entry.action==='create'?'创建任务':''),entry.expected&&'预期结果 · '+entry.expected,
        entry.draftId&&'关联草案 · '+entry.draftId].filter(Boolean).join('\n'));
      return row;
    }).reverse());
    $('taskHistory').scrollTop=0;
  }
  async function write(fn){
    if(writing||!record)return;
    writing=true;
    lock(true);
    $('taskDetail').inert=$('backTasks').disabled=$('closeTasks').disabled=true;
    notify('处理中…');
    try{await fn();}
    catch(e){notify(e.message,true);}
    finally{
      writing=false;
      lock(false);
      $('taskDetail').inert=$('backTasks').disabled=$('closeTasks').disabled=false;
    }
  }
  $('taskStatus').onchange=updateLabel;
  $('updateTask').onclick=()=>{
    const status=$('taskStatus').value,message=$('taskMessage').value.trim();
    if(!message&&(status==='done'||status===record.status)){
      notify(status==='done'?'请填写验收结果。':'请填写反馈或更改状态。',true);
      return $('taskMessage').focus();
    }
    write(async()=>{
      const {taskId,version}=record;
      detail(await call('task',{projectId,action:'update',taskId,version,status,message}));
      dialog.dataset.updated='true';
      notify('已更新 · '+states[record.status]);
    });
  };
  $('deliverTask').onclick=()=>write(async()=>{
    const {receipt,selection}=taskHandoff(projectId,record);
    receipt.state='请复制指令到当前对话继续。';
    await deliver(receipt,selection);
    notify(receipt.state);
  });
  $('copyTask').onclick=async()=>{
    const token=serial;
    const {receipt}=taskHandoff(projectId,record);
    try{
      await navigator.clipboard.writeText(receipt.text);
      if(serial===token)notify('已复制，粘贴到当前对话继续。');
    }catch{
      if(serial!==token)return;
      $('taskPrompt').value=receipt.text;
      $('taskPrompt').hidden=false;
      $('taskPrompt').select();
      notify('按 '+copyKey+' 复制指令。');
    }
  };
  $('taskSearch').oninput=()=>{
    ++serial;
    clearTimeout(timer);
    timer=setTimeout(list,220);
  };
  $('taskFilter').onchange=$('backTasks').onclick=list;
  $('closeTasks').onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(writing)e.preventDefault();};
  dialog.onclose=()=>{
    if(dialog.open)return;
    ++serial;
    clearTimeout(timer);
    record=null;
    $('taskPrompt').value='';
    for(const id of ['taskTitle','taskInfo','taskDescription','taskHistory','taskList'])$(id).replaceChildren();
  };
  return (project,taskId)=>{
    delete dialog.dataset.updated;
    projectId=project;
    $('taskSearch').value=$('taskFilter').value='';
    $('taskList').replaceChildren();
    $('taskTotal').textContent='';
    screen(false);
    dialog.showModal();
    if(taskId)get(taskId);else list();
  };
}
