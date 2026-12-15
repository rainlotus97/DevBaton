import { bi, formatDate, labelProgress } from './ui/i18n.js';

export const kinds={task:'任务',ui:'UI 改动',bug:'Bug 修复',tech:'技术改动'};
const kindLabel=k=>({task:bi('任务','Task'),ui:bi('UI 改动','UI Change'),bug:bi('Bug 修复','Bug Fix'),tech:bi('技术改动','Tech')})[k]||k;
const states={open:'待处理',doing:'进行中',verify:'待验收',done:'已完成'};
const purposes={auto:'自动',page:'页面',component:'组件',existing:'已有'};
const purposeLabel=p=>({auto:bi('自动','Auto'),page:bi('页面','Page'),component:bi('组件','Component'),existing:bi('已有','Existing')})[p]||p;
const date=value=>formatDate(value);
const stamp=item=>[item.createdAt&&bi('创建 ','Created ')+date(item.createdAt),item.updatedAt&&item.updatedAt!==item.createdAt&&bi('更新 ','Updated ')+date(item.updatedAt)].filter(Boolean).join(' · ');

export function taskHandoff(projectId,{taskId,version,kind}){
  const selection={projectId,taskId,version,mode:kind};
  const text='请用 DevBaton task 获取 '+JSON.stringify({projectId,action:'get',taskId})+
    ' 的最新记录。交接时为 v'+version+'，先核对进度和验收反馈，继续处理这一个任务，不新建需求。未经确认暂不开工或发布。';
  return {selection,receipt:{taskId,text,state:bi('已保存，复制指令到当前对话继续。','Saved. Copy prompt to continue in chat.')}};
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
  function syncStatusOptions(){
    for(const select of [$('taskStatus'),$('taskFilter')]){
      for(const opt of select.options){
        if(opt.value)opt.textContent=labelProgress(opt.value);
      }
    }
  }
  function screen(detail){
    $('taskDetail').hidden=$('taskTimeline').hidden=$('backTasks').hidden=!detail;
    $('taskBrowser').hidden=detail;
    $('taskPrompt').hidden=true;
    $('taskHeading').textContent=detail?bi('任务详情','Task Details'):bi('任务记录','Task Records');
    dialog.scrollTop=0;
  }
  // A slow search must never replace a detail view or results from a new project.
  async function read(args,render){
    const token=++serial;
    notify(bi('读取中…','Loading…'));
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
        const info=element('small',[item.taskId,kindLabel(item.kind),stamp(item)].filter(Boolean).join(' · '));
        info.append(element('span',labelProgress(item.status)));
        button.append(element('b',item.title||item.taskId),info);
        button.onclick=()=>get(item.taskId);
        $('taskList').append(button);
      }
      $('taskTotal').textContent=!total?(query||status?bi('没有匹配的任务','No matching tasks'):bi('暂无任务，选择「单任务」即可创建。','No tasks yet. Create a single task to start.')):
        total>items.length?bi('显示前 '+items.length+' 条，共 '+total+' 条，可搜索编号。','Showing '+items.length+' of '+total+'. Search by ID.'):bi('共 '+total+' 条',total+' total');
    });
  }
  function get(taskId){
    clearTimeout(timer);
    read({action:'get',taskId},detail);
  }
  function updateLabel(){
    const status=$('taskStatus').value;
    if(record.status==='verify'&&status==='doing'){
      $('updateTask').textContent=bi('打回修改','Return Changes');
      $('taskMessage').placeholder=bi('写下未通过的用例、实际表现和预期结果','Describe failed cases, actual vs expected behavior');
      return;
    }
    $('updateTask').textContent=status===record.status?bi('追加反馈','Add Note'):status==='done'?bi('确认验收','Accept'):status==='verify'?bi('提交验收','Submit for Review'):bi('保存进度','Save Progress');
    $('taskMessage').placeholder=status==='done'?bi('填写验收结果（必填）','Acceptance result (required)'):bi('补充反馈、进度或验收结果','Add feedback, progress, or acceptance notes');
  }
  function detail(item){
    record=item;
    screen(true);
    $('taskTitle').textContent=item.title||item.taskId;
    $('taskInfo').textContent=[item.taskId,'v'+item.version,kindLabel(item.kind),labelProgress(item.status),stamp(item)].filter(Boolean).join(' · ');
    const designs=(item.designs||[]).map(d=>[d.name,d.id,purposeLabel(d.use)].filter(Boolean).join(' · ')).join('\n');
    const runs=(item.runs||[]).map(run=>[run.id,run.phase,run.candidateSha?.slice(0,8)].filter(Boolean).join(' · ')).join('\n');
    $('taskDescription').textContent=[item.briefId&&bi('需求 v','Brief v')+item.briefVersion+' · '+item.briefId,
      item.dependsOn?.length&&bi('前置任务 · ','Depends on · ')+item.dependsOn.join('、'),item.note!==item.title&&item.note,item.expected&&bi('预期结果\n','Expected\n')+item.expected,
      designs&&bi('设计稿\n','Designs\n')+designs,item.draftId&&bi('关联草案 · ','Draft · ')+item.draftId,runs&&bi('交付记录\n','Runs\n')+runs].filter(Boolean).join('\n\n');
    $('taskDescription').hidden=!$('taskDescription').textContent;
    $('taskDescription').scrollTop=0;
    $('taskMessage').value='';
    $('taskStatus').value=item.status;
    $('deliverTask').hidden=!canDeliver();
    updateLabel();
    $('taskHistory').replaceChildren(...(item.history||[]).map((entry,i)=>{
      const row=element('li','');
      const back=entry.status==='doing'&&item.history[i-1]?.status==='verify';
      row.append(element('small',['v'+entry.version,back?bi('↩ 打回修改','↩ Returned'):labelProgress(entry.status),date(entry.at)].filter(Boolean).join(' · '),back?'flowAlert':''));
      row.append([entry.message||(entry.action==='create'?bi('创建任务','Created'):''),entry.expected&&bi('预期结果 · ','Expected · ')+entry.expected,
        entry.draftId&&bi('关联草案 · ','Draft · ')+entry.draftId].filter(Boolean).join('\n'));
      return row;
    }).reverse());
    $('taskHistory').scrollTop=0;
  }
  async function write(fn){
    if(writing||!record)return;
    writing=true;
    lock(true);
    $('taskDetail').inert=$('backTasks').disabled=$('closeTasks').disabled=true;
    notify(bi('处理中…','Saving…'));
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
      notify(status==='done'?bi('请填写验收结果。','Acceptance note required.'):bi('请填写反馈或更改状态。','Enter feedback or change status.'),true);
      return $('taskMessage').focus();
    }
    write(async()=>{
      const {taskId,version}=record;
      detail(await call('task',{projectId,action:'update',taskId,version,status,message}));
      dialog.dataset.updated='true';
      notify(bi('已更新 · ','Updated · ')+labelProgress(record.status));
    });
  };
  $('deliverTask').onclick=()=>write(async()=>{
    const {receipt,selection}=taskHandoff(projectId,record);
    receipt.state=bi('请复制指令到当前对话继续。','Copy prompt to continue in chat.');
    await deliver(receipt,selection);
    notify(receipt.state);
  });
  $('copyTask').onclick=async()=>{
    const token=serial;
    const {receipt}=taskHandoff(projectId,record);
    try{
      await navigator.clipboard.writeText(receipt.text);
      if(serial===token)notify(bi('已复制，粘贴到当前对话继续。','Copied. Paste into your chat.'));
    }catch{
      if(serial!==token)return;
      $('taskPrompt').value=receipt.text;
      $('taskPrompt').hidden=false;
      $('taskPrompt').select();
      notify(bi('按 ','Press ')+copyKey+bi(' 复制指令。',' to copy.'));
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
    syncStatusOptions();
    $('taskSearch').value=$('taskFilter').value='';
    $('taskList').replaceChildren();
    $('taskTotal').textContent='';
    screen(false);
    dialog.showModal();
    if(taskId)get(taskId);else list();
  };
}
