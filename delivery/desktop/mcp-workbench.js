const stages={standards:'代码规范',performance:'性能',memory:'内存',quality:'质量检查',implement:'开发',build:'构建',functional:'功能验证',visual:'视觉比对',qa:'独立测试',review:'代码评审',manual:'人工验收',preflight:'基线检查',awaiting_acceptance:'待人工验收',develop:'开发中',integrate:'集成中',test:'测试中',publish:'发布中',complete:'已交付'};
const unitStates={PASS:'通过',FAIL:'失败',REVIEW:'待确认',NOT_RUN:'未执行',UNAVAILABLE:'不可用',CANCELED:'已停止',READY:'就绪',RUNNING:'运行中',HELD:'等待处理',STOPPING:'停止中',QUEUED:'待派发'};
const DELIVERY_LABELS={DRAFTING:'规划中',PENDING:'待执行',SCHEDULED:'已预约',IN_PROGRESS:'执行中',PAUSED:'已暂停',AWAITING_ACCEPTANCE:'待验收',DONE:'已交付',ARCHIVED:'已归档'};
const date=value=>value?new Date(value).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'';
const stamp=(createdAt,updatedAt)=>[createdAt&&'创建 '+date(createdAt),updatedAt&&createdAt&&updatedAt!==createdAt&&'更新 '+date(updatedAt)].filter(Boolean).join(' · ');
const fmtTokens=n=>n>=1000000?(n/1000000).toFixed(2)+'M':n>=1000?(n/1000).toFixed(1)+'K':String(n||0);

function classifyStatus(draft,run){
  if(run&&(run.phase!=='complete'||!draft||run.draftVersion===draft.version)){
    if(run.deliveryStatus&&DELIVERY_LABELS[run.deliveryStatus])return run.deliveryStatus;
    if(run.phase==='complete')return (run.closed||run.manualAccepted)?'ARCHIVED':'DONE';
    if(run.phase==='awaiting_acceptance'||run.phase==='manual')return 'AWAITING_ACCEPTANCE';
    if(run.paused||run.reason||run.waiting?.manual?.length)return 'PAUSED';
    if(run.waiting?.scheduled?.length)return 'SCHEDULED';
    return 'IN_PROGRESS';
  }
  return draft?'PENDING':'DRAFTING';
}

function phaseLabel(run){
  if(!run)return '';
  if(run.phase==='manual')return '人工验收中';
  if(run.decision?.action==='closed'||run.closed)return '已终止归档';
  if(run.decision?.manual||run.manualAccepted)return '已人工归档';
  if(run.paused)return run.hold?.code==='QUOTA'||run.reason==='QUOTA'?'额度不足':run.testOnly&&run.canRetest?'检查未通过':'已暂停 · '+(stages[run.phase]||run.phase);
  if(run.waiting?.manual?.length)return '等待放行';
  if(run.waiting?.scheduled?.length)return '等待预约时间';
  return stages[run.phase]||run.phase||'运行中';
}

export function createMcpWorkbench({$,element,call,sendMessage,openTasks}){
  const root=$('mcpWorkbench');
  let projectId='',info=null,drafts=[],runs=[],tickets={items:[],total:0},selected=null,seq=0,loading=false;

  const activeDraftRun=id=>runs.find(r=>r.draftId===id&&!r.testOnly&&r.phase!=='complete')||null;
  const settledDraftRun=(id,version)=>{
    const matched=runs.filter(r=>r.draftId===id&&r.draftVersion===version&&!r.testOnly&&r.phase==='complete');
    return matched.find(r=>!r.closed)||matched[0]||null;
  };
  const draftRunFor=(id,version)=>activeDraftRun(id)||settledDraftRun(id,version);

  function unifiedPartition(){
    const deliveryRuns=runs.filter(r=>!r.testOnly&&r.profile!=='candidate');
    const items=[];
    for(const draft of drafts){
      const related=deliveryRuns.filter(r=>r.draftId===draft.id);
      const activeRun=related.find(r=>r.phase!=='complete');
      const versionRun=related.find(r=>r.draftVersion===draft.version&&r.phase==='complete');
      const run=activeRun||versionRun||null;
      const status=classifyStatus(draft,run);
      items.push({
        kind:'draft',
        id:draft.id,
        runId:run?.id||'',
        title:draft.title||draft.id,
        version:draft.version,
        status,
        settled:status==='DONE'||status==='ARCHIVED',
        meta:[DELIVERY_LABELS[status]||status,'v'+draft.version,stamp(draft.createdAt,run?.updatedAt||draft.updatedAt),run?.tokens?.total?'Token '+fmtTokens(run.tokens.total):''].filter(Boolean).join(' · ')
      });
    }
    for(const run of deliveryRuns){
      if(run.draftId&&drafts.some(d=>d.id===run.draftId))continue;
      const status=classifyStatus(null,run);
      items.push({
        kind:'run',
        id:run.id,
        runId:run.id,
        title:run.title||run.id,
        status,
        settled:status==='DONE'||status==='ARCHIVED',
        meta:[DELIVERY_LABELS[status]||status,run.draftVersion&&'v'+run.draftVersion,stamp(run.createdAt,run.updatedAt),run.tokens?.total?'Token '+fmtTokens(run.tokens.total):''].filter(Boolean).join(' · ')
      });
    }
    return {
      activeItems:items.filter(item=>!item.settled),
      archivedItems:items.filter(item=>item.settled),
      activeRuns:runs.filter(r=>r.phase!=='complete')
    };
  }

  async function openDraft(id){
    const token=++seq;
    const result=await call('workflow',{projectId,action:'get_draft',input:{draftId:id}});
    if(token!==seq||!projectId)return;
    selected={type:'draft',id,data:result};
    render();
  }

  async function openRun(runId){
    const token=++seq;
    const result=await call('workflow',{projectId,action:'run_status',input:{runId}});
    if(token!==seq||!projectId)return;
    selected={type:'run',id:runId,data:result};
    render();
  }

  function modeLabel(){
    if(!info)return '读取中…';
    if(info.simulatedPR)return '本地演练';
    if(info.profile==='candidate')return '仅验证提交';
    if(info.profile==='local')return '仅本地交付';
    return info.repository&&info.target?info.repository+' → '+info.target:'交付工作流';
  }

  function renderDetail(detailBox,{activeRuns}){
    detailBox.replaceChildren();
    const statusLine=element('small','','mcp-status-note');
    statusLine.setAttribute('role','status');

    if(selected?.type==='draft'){
      const result=selected.data;
      const draft=result.draft||{};
      const match=draftRunFor(result.draftId,result.draftVersion);
      const done=match?.phase==='complete';
      const closed=!!match?.closed;
      const poolState=!match?'待排':done?(closed?'已终止归档':match.manualAccepted?'已人工归档':'已交付归档'):phaseLabel(match);

      const head=element('div','','mcp-detail-head');
      head.append(element('h3',draft.title||'未命名草案'));
      const badge=element('span',poolState,'mcp-badge');
      badge.dataset.testid='mcp.poolState';
      head.append(badge);

      const meta=element('small',['第 '+result.draftVersion+' 版',draft.platform,draft.baseSha?.slice(0,10),stamp(result.createdAt,result.updatedAt)].filter(Boolean).join(' · '));
      const counts=element('small',[(draft.behaviors?.length||0)+' 条需求',(draft.tasks?.length||0)+' 项任务',(draft.cases?.length||0)+' 条用例'].join(' / '));
      const note=element('p',!match?'当前草案待排，可发送到对话立即执行，或建立 /schedule 定时巡检。':done?(closed?'该版本运行已终止归档，无需重复执行。':'该版本需求已完成交付并归档'+(match.candidateSha?'（候选 '+match.candidateSha.slice(0,8)+'）':'')+'，无需重复执行。'):'当前草案已有进行中的交付（'+poolState+'），暂不重复开工。','mcp-note');

      const tasks=element('ul','','mcp-tasks');
      for(const t of draft.tasks||[]){
        const li=element('li','');
        li.append(element('span',t.id+' · '+(t.title||t.id)),element('small',done?(closed?'已终止':'已完成'):match?phaseLabel(match):'待排'));
        tasks.append(li);
      }

      const actions=element('div','','mcp-actions');
      if(match){
        const viewBtn=element('button',done?(closed?'查看归档记录 →':'查看验收记录 →'):'查看运行进度 →','primary');
        viewBtn.dataset.testid='mcp.viewRun';
        viewBtn.onclick=()=>openRun(match.id).catch(err=>{statusLine.textContent=err.message;});
        actions.append(viewBtn);
      }else{
        const execBtn=element('button','发送到对话执行','primary');
        execBtn.dataset.testid='mcp.execute';
        execBtn.onclick=async()=>{
          const cmd='请在当前会话按 DevBaton 流程校验并执行草案 '+result.draftId+'（第 '+result.draftVersion+' 版，项目 '+(info?.project||projectId)+'），不要新建需求，完成测试与独立评审后等我验收。';
          await sendMessage(cmd,statusLine);
        };
        actions.append(execBtn);
      }
      detailBox.append(head,meta,counts,note,tasks,actions,statusLine);
      return;
    }

    if(selected?.type==='run'){
      const run=selected.data;
      const head=element('div','','mcp-detail-head');
      head.append(element('h3',run.title||run.id));
      const badge=element('span',phaseLabel(run),'mcp-badge');
      badge.dataset.testid='mcp.runState';
      head.append(badge);

      const meta=element('small',[run.profile==='candidate'?'仅测试':'交付',run.draftVersion&&'第 '+run.draftVersion+' 版',stamp(run.createdAt,run.updatedAt)].filter(Boolean).join(' · '));
      const sha=run.candidateSha?element('small','候选提交 · '+run.candidateSha.slice(0,12)):null;
      const reasonText=run.reason||run.pausedReason||run.hold?.message||'';
      const note=reasonText?element('p',reasonText,'mcp-note'):null;

      const ts=run.tokenSummary;
      let tokenEl=null;
      if(ts?.total?.hasUsage){
        const roleMap={planner:'规划',developer:'开发',qa:'测试',review:'评审'};
        const parts=Object.entries(ts.byStage||{}).filter(([,v])=>v.hasUsage).map(([k,v])=>(roleMap[k]||k)+' '+fmtTokens(v.total));
        tokenEl=element('small',['Token 总计 '+fmtTokens(ts.total.total)+'（输入 '+fmtTokens(ts.total.input)+' / 输出 '+fmtTokens(ts.total.output)+'）',...parts].join(' · '));
      }

      const units=element('ul','','mcp-tasks');
      for(const [id,unit] of Object.entries(run.units||{})){
        const taskTitle=run.tasks?.find(t=>t.id===id)?.title;
        const unitTokens=ts?.byUnit?.[id]?.hasUsage?' · '+fmtTokens(ts.byUnit[id].total):'';
        const li=element('li','');
        li.append(element('span',id+(taskTitle?' · '+taskTitle:'')),element('small',(unitStates[unit.state]||unit.state)+unitTokens));
        units.append(li);
      }

      const actions=element('div','','mcp-actions');
      if(run.phase!=='complete'&&(run.phase==='awaiting_acceptance'||run.phase==='manual'||run.paused||run.reason)){
        const label=run.phase==='awaiting_acceptance'?'发送到对话验收':run.phase==='manual'?'继续人工验收':'发送到对话处理阻塞';
        const btn=element('button',label,'primary');
        btn.dataset.testid='mcp.continueRun';
        btn.onclick=async()=>{
          const cmd=run.phase==='awaiting_acceptance'?'请验收运行 '+run.id+'，先展示测试证据与改动范围，待我确认。':run.phase==='manual'?'继续人工验收 '+run.id+'，先核对本地预览与检查项。':'检查运行 '+run.id+' 的当前阻塞原因并继续处理。';
          await sendMessage(cmd,statusLine);
        };
        actions.append(btn);
      }
      detailBox.append(head,meta,...(sha?[sha]:[]),...(tokenEl?[tokenEl]:[]),...(note?[note]:[]),units,...(actions.childElementCount?[actions]:[]),statusLine);
      return;
    }

    const focus=activeRuns.find(r=>r.phase==='awaiting_acceptance')||activeRuns[0];
    const head=element('div','','mcp-detail-head');
    head.append(element('h3',focus?focus.title||focus.id:'交付工作台'));
    if(focus){
      const badge=element('span',phaseLabel(focus),'mcp-badge');
      head.append(badge);
      const actions=element('div','','mcp-actions');
      const jump=element('button','查看当前运行 →','primary');
      jump.onclick=()=>openRun(focus.id).catch(err=>{statusLine.textContent=err.message;});
      actions.append(jump);
      detailBox.append(head,element('p','当前有进行中的交付记录，点击查看状态或从左侧选择任务。','mcp-note'),actions,statusLine);
    }else{
      const emptyMsg=drafts.length||runs.length
        ?'所有交付任务均已归档。可在左侧展开「已归档」查看详情，或切换「新建任务」「从需求开始」。'
        :'暂无交付任务。可切换到「新建任务」或「从需求开始」创建。';
      detailBox.append(head,element('p',emptyMsg,'mcp-note'),statusLine);
    }
  }

  function render(){
    const part=unifiedPartition();
    const head=element('div','','mcp-head');
    const summary=element('div','','mcp-summary');
    summary.append(
      element('span',modeLabel(),'mcp-mode'),
      element('small',['待办交付 '+part.activeItems.length,'进行中 '+part.activeRuns.length,'任务记录 '+(tickets.total||0)].join(' · '))
    );
    const tools=element('div','','mcp-tools');
    const ticketBtn=element('button','任务记录','subtle');
    ticketBtn.dataset.testid='mcp.tasks';
    ticketBtn.onclick=()=>openTasks(projectId);
    const reloadBtn=element('button',loading?'读取中…':'刷新','subtle');
    reloadBtn.dataset.testid='mcp.refresh';
    reloadBtn.disabled=loading;
    reloadBtn.onclick=()=>load({id:projectId},true);
    tools.append(ticketBtn,reloadBtn);
    head.append(summary,tools);

    const grid=element('div','','mcp-grid');
    const pane=element('div','','mcp-pane');

    const listTitle=element('div','','mcp-group-head');
    listTitle.append(element('b','交付任务'),element('small',String(part.activeItems.length)));
    const listBox=element('div','','mcp-list');
    const makeBtn=item=>{
      const btn=element('button','','mcp-item');
      btn.dataset.id=item.id;
      btn.dataset.status=item.status;
      if((selected?.type==='draft'&&item.kind==='draft'&&selected.id===item.id)||
         (selected?.type==='run'&&item.runId&&selected.id===item.runId)){
        btn.setAttribute('aria-current','true');
      }
      btn.append(element('span',item.title),element('small',item.meta));
      btn.onclick=()=>{(item.kind==='run'?(item.runId&&openRun(item.runId)):openDraft(item.id)).catch(()=>{});};
      return btn;
    };
    if(part.activeItems.length){
      for(const item of part.activeItems)listBox.append(makeBtn(item));
    }else{
      listBox.append(element('p',part.archivedItems.length?'暂无待办任务':'暂无交付任务','mcp-empty'));
    }
    if(part.archivedItems.length){
      const fold=element('details','','mcp-archive');
      const selectedArchived=part.archivedItems.some(item=>(selected?.type==='draft'&&item.id===selected.id)||(selected?.type==='run'&&item.runId===selected.id));
      if(selectedArchived)fold.open=true;
      const sum=element('summary','已归档 · '+part.archivedItems.length);
      sum.dataset.testid='mcp.draftArchive';
      fold.append(sum,...part.archivedItems.map(makeBtn));
      listBox.append(fold);
    }

    pane.append(listTitle,listBox);
    const detailBox=element('div','','mcp-detail');
    renderDetail(detailBox,part);
    grid.append(pane,detailBox);
    root.replaceChildren(head,grid);
  }

  async function load(project,force=false){
    const id=project?.id;
    if(!id)return;
    const same=id===projectId;
    if(!same){
      projectId=id;
      selected=null;
    }
    if(loading&&same&&!force)return;
    const token=++seq;
    loading=true;
    if(!same||!info)render();
    try{
      const [projInfo,draftData,runData,taskData]=await Promise.all([
        call('workflow',{projectId:id,action:'project_info'}),
        call('workflow',{projectId:id,action:'list_drafts'}),
        call('workflow',{projectId:id,action:'list_runs'}),
        call('task',{projectId:id,action:'list',limit:20}).catch(()=>({items:[],total:0}))
      ]);
      if(token!==seq||projectId!==id)return;
      info=projInfo;
      drafts=draftData?.drafts||[];
      runs=runData?.runs||[];
      tickets=taskData||{items:[],total:0};
      if(selected?.type==='draft'){
        const fresh=await call('workflow',{projectId:id,action:'get_draft',input:{draftId:selected.id}}).catch(()=>null);
        if(token===seq)selected=fresh?{type:'draft',id:selected.id,data:fresh}:null;
      }else if(selected?.type==='run'){
        const fresh=await call('workflow',{projectId:id,action:'run_status',input:{runId:selected.id}}).catch(()=>null);
        if(token===seq)selected=fresh?{type:'run',id:selected.id,data:fresh}:null;
      }
    }catch(err){
      if(token===seq){
        root.replaceChildren(element('p','读取工作台失败：'+err.message,'mcp-empty'));
        loading=false;
        return;
      }
    }
    if(token===seq){
      loading=false;
      render();
    }
  }

  function clear(){
    ++seq;
    projectId='';
    info=null;
    drafts=[];
    runs=[];
    tickets={items:[],total:0};
    selected=null;
    root.replaceChildren();
  }

  return {load,clear};
}
