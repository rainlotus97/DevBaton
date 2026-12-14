// Navigation and preparation only. Dispatch and test confirmations live in the
// repository's original versioned draft editor and run monitor.
import {flowViews} from './flow.js';
const date=v=>v?new Date(v).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'';
const stamp=item=>item?[item.createdAt&&'创建 '+date(item.createdAt),item.updatedAt&&item.updatedAt!==item.createdAt&&'更新 '+date(item.updatedAt)].filter(Boolean).join(' · '):'';
export function delivery({$,element,go,request,call,mac,tasks}){
  const flow=flowViews({element,button,link,request});
  const content=$('deliveryContent');
  let generation=0;
  function button(name,fn,cls=''){
    const b=element('button',name,cls);
    b.onclick=fn;
    return b;
  }
  function link(label,href,cls=''){
    const a=element('a',label,cls);
    a.href=href;
    return a;
  }
  function section(title){
    const box=element('section','');
    const head=element('div','','pageTitle');
    head.append(element('h2',title));
    box.append(head);
    content.append(box);
    return {box,head};
  }
  function copyAction(box,title,command){
    const field=element('textarea',''),status=element('small','');
    status.setAttribute('role','status');
    field.readOnly=true;
    field.hidden=true;
    field.rows=5;
    field.setAttribute('aria-label',title);
    box.append(field,status);
    const copy=button(title,async()=>{
      const text=command();
      try{
        await navigator.clipboard.writeText(text);
        status.textContent='已复制，粘贴到项目的 Agent 对话中继续。';
      }catch{
        field.hidden=false;
        field.value=text;
        field.select();
        status.textContent='按 '+(mac?'⌘ C':'Ctrl + C')+' 复制到项目对话。';
      }
    });
    copy.reset=()=>{status.textContent='';field.hidden=true;field.value='';};
    return copy;
  }
  function setup(p,testing){
    const box=element('details',''),head=element('div','','pageTitle');
    box.open=true;
    box.append(element('summary',testing?'如何运行自动化测试？':'如何开启自动派发与模型配置？'),head);
    content.append(box);
    box.className='connectRunner';
    const onboardForm=element('div','','pickActions');
    const dirInput=document.createElement('input');
    dirInput.placeholder=mac?'本地 Git 仓库绝对路径，如 /Users/me/repo':'本地 Git 仓库绝对路径，如 C:\\work\\repo';
    dirInput.style.minWidth='260px';
    const onboardMsg=element('small','');
    const onboardBtn=button('立即接入并启动',async()=>{
      const directory=dirInput.value.trim();
      if(!directory){onboardMsg.textContent='请先填写本地 Git 仓库绝对路径。';dirInput.focus();return;}
      onboardBtn.disabled=true;
      onboardMsg.textContent='正在检测仓库并启动执行服务…';
      try{
        const res=await request('/onboard-project',{directory,apply:true,start:true});
        onboardMsg.textContent=res.alreadyRegistered?'该仓库已接入（'+res.projectId+'），正在切换…':'已接入并启动执行服务（'+res.projectId+'），正在刷新…';
        $('refresh').click();
        setTimeout(()=>go(testing?'tests':'plan',res.projectId),400);
      }catch(e){
        onboardMsg.textContent=e.message;
      }finally{
        onboardBtn.disabled=false;
      }
    },'primary');
    onboardForm.append(dirInput,onboardBtn,onboardMsg);
    box.append(onboardForm);
    const project=JSON.stringify({projectId:p.id});
    const btn=copyAction(box,'复制接入指令',()=>[
      '请为当前业务仓库准备 DevBaton 执行服务。来源项目 '+project+'。',
      '先确认业务 Git 根目录、当前目录绑定和源项目，核对项目清单、可用执行器与额度。保留原项目及所有绑定和资料，勿覆盖演练配置。',
      '根据 DevBaton 使用指南的「接入业务仓库」准备独立配置与检查步骤。',
      testing?'优先配置实际页面或设备的黑盒测试，核对控件 ID 和运行环境。':'安排具名开发执行器、独立 QA 和独立只读评审，核对并发上限、功能用例和预算。',
      '请先报告缺失条件和接入方案，等待我确认。暂不修改绑定、不启动任务、不发布。'
    ].join('\n'));
    head.append(btn);
    head.before(element('p',testing?'当前项目可设计用例。执行页面操作和采集证据需要连接业务仓库。':
      '当前项目可整理任务。自动派发、预约和暂停需要连接业务仓库。'));
  }
  function downloadBase64(result){
    const raw=atob(result.base64),bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    const linkEl=document.createElement('a');
    linkEl.href=URL.createObjectURL(new Blob([bytes],{type:result.mime}));
    linkEl.download=result.filename;
    linkEl.click();
    setTimeout(()=>URL.revokeObjectURL(linkEl.href),10000);
  }
  function testSuitePanel(box,p,draft,latest){
    const bar=element('div','','pickActions');
    const note=element('small','');
    const runExport=async mode=>{
      note.textContent='正在生成 .xlsx…';
      try{
        const res=await request('/export-xlsx',{projectId:p.id,draftId:draft.id,runId:latest?.id,mode});
        downloadBase64(res);
        note.textContent='已导出 '+res.filename+'（'+res.count+' 条用例）';
      }catch(e){note.textContent=e.message;}
    };
    bar.append(
      button('导出空白用例 (.xlsx)',()=>runExport('blank'),'subtle'),
      button('导出含结果 (.xlsx)',()=>runExport('with_results'),'subtle'),
      note
    );
    box.append(bar);
    const fold=element('details','','flowLog');
    const sum=element('summary','功能测试与打标 (PASS / FAIL / BLOCK)');
    const body=element('div','');
    fold.append(sum,body);
    let loaded=false;
    fold.ontoggle=async()=>{
      if(!fold.open||loaded)return;
      loaded=true;
      body.textContent='正在读取用例与结果…';
      try{
        const [full,stored]=await Promise.all([
          call('workflow',{projectId:p.id,action:'get_draft',input:{draftId:draft.id}}),
          request('/case-results',{projectId:p.id,draftId:draft.id,action:'get'})
        ]);
        const verdicts=stored.results||{};
        const cases=full.cases||[];
        const summaryLine=element('p','');
        const refreshSummary=()=>{
          let pass=0,fail=0,block=0,pending=0;
          for(const c of cases){
            const s=verdicts[c.id]?.status;
            if(s==='PASS')pass++;else if(s==='FAIL')fail++;else if(s==='BLOCK')block++;else pending++;
          }
          const gate=fail>0?'存在 FAIL 需修改':(pass+block>0&&pending===0)?'PASS + BLOCK 可通过':'待测试';
          summaryLine.textContent='汇总：'+pass+' 通过 · '+block+' 阻塞 · '+fail+' 失败 · '+pending+' 未测（'+gate+'）';
        };
        body.replaceChildren(summaryLine);
        refreshSummary();
        for(const c of cases){
          const item=element('div','','ticketRow');
          const info=element('div',c.id+' · '+c.expected);
          const cur=verdicts[c.id]||{};
          const sel=document.createElement('select');
          for(const [val,lbl] of [['','未测'],['PASS','PASS'],['FAIL','FAIL'],['BLOCK','BLOCK']]){
            sel.append(new Option(lbl,val,false,cur.status===val));
          }
          const remark=document.createElement('input');
          remark.placeholder='备注（BLOCK/FAIL 必填原因）';
          remark.value=cur.remark||'';
          const statusMsg=element('small','');
          const save=button('保存',async()=>{
            statusMsg.textContent='保存中…';
            try{
              const res=await request('/case-results',{projectId:p.id,draftId:draft.id,action:'set',caseId:c.id,status:sel.value,remark:remark.value});
              Object.assign(verdicts,res.results);
              if(!sel.value)delete verdicts[c.id];
              refreshSummary();
              statusMsg.textContent='已保存';
            }catch(e){statusMsg.textContent=e.message;}
          },'subtle');
          item.append(info,sel,remark,save,statusMsg);
          body.append(item);
        }
      }catch(e){body.textContent='无法读取用例 · '+e.message;}
    };
    box.append(fold);
  }
  function plans(p,index,testing){
    const base='/workflows/'+encodeURIComponent(p.id)+'/';
    const checkOnly=index.profile==='candidate';
    const {box,head}=section(testing?'功能测试':checkOnly?'验证计划':'任务池');
    head.append(link('进度与接管 →',base+'#status'));
    if(!testing&&!checkOnly){
      const team=element('div','','team');
      for(const [role,name] of [['开发',index.defaultAgent],['QA',index.qaAgent||'未配置'],['评审',index.reviewAgent],['并发上限',index.concurrency]]){
        const item=element('div','');
        item.append(element('small',role),element('b',String(name||'未配置')));
        team.append(item);
      }
      const teamInfo=element('details','','flowLog');
      teamInfo.append(element('summary','执行配置'),team);
      box.append(teamInfo);
    }
    const engines=index.engines.map(m=>({web:'Playwright',arkui:'UITest',visual:'视觉比对',command:'命令检查'})[m]||m);
    if(testing||checkOnly)box.append(element('p',testing?(engines.length?engines.join(' · ')+'　':'')+'核对步骤后运行测试，只测当前提交。':
      checkOnly?'此项目只验证提交，不派发开发任务。':'编辑任务分配开发执行器和前置依赖，校验通过后再确认执行。'));
    if(!index.runs)box.append(element('p','暂时无法读取执行记录，请刷新重试。'));
    for(const draft of index.drafts){
      const row=element('div','','runner'),info=element('div',draft.title);
      const source=index.briefs?.find(b=>b.id===draft.briefId);
      info.append(element('small',[source&&source.title!==draft.title&&'需求 · '+source.title,'第 '+draft.version+' 版',stamp(draft)].filter(Boolean).join(' · ')));
      const url=base+'?draft='+encodeURIComponent(draft.id);
      const latest=index.runs?.find(r=>r.draftId===draft.id&&r.draftVersion===draft.version&&!r.testOnly);
      if(!testing && source?.proposed){
        row.append(info,link('查看新版提案 →',base+'?brief='+encodeURIComponent(source.id),'primary'));
        info.append(link('已保存计划 v'+draft.version,url));
      }else if(!testing && latest){
        const state=latest.paused||latest.blocked?'接管':latest.phase==='awaiting_acceptance'?'去验收':latest.phase==='complete'?'查看记录':'查看进度';
        const destination=base+'?run='+encodeURIComponent(latest.id)+(state==='去验收'?'#pr':'#status');
        row.append(info,link(state+' →',destination,'primary'));
        info.append(link('查看计划',url));
      }else row.append(info,link(testing?'查看用例 →':checkOnly?'编辑用例 →':'编排与派发 →',url+(testing?'#test':''),'primary'));
      box.append(row);
      if(testing)testSuitePanel(box,p,draft,latest);
      if(!testing)flow.plan(box,p,draft,index,base);
    }
    if(!index.drafts.length&&!index.briefs?.length)box.append(link('创建计划 →',base+'?view=draft'));
    if(!testing)box.append(button('查看测试与证据 →',()=>go('tests',p.id),'subtle crossLink'));
    else box.append(link('运行记录 →',base+'#test','crossLink'));
  }
  function prepare(p,records,testing,index){
    const {box,head}=section(testing?'准备黑盒用例':'任务清单');
    if(!testing)head.append(button('从需求开始',()=>go('brief',p.id),'subtle'));
    head.append(button('＋ 新建任务',()=>go('task',p.id)));
    const all=records.items.filter(t=>!t.draftId);
    const items=all.filter(t=>t.status!=='done');
    const briefs=testing?[]:(index.briefs||[]).filter(b=>!index.drafts.some(d=>d.briefId===b.id));
    if(!testing&&!index.briefs)box.append(element('p','需求列表暂时不可用，刷新后重试。'));
    if(!all.length&&!briefs.length){
      if(index.drafts.length){box.remove();return;}
      if(testing||checkOnly)box.append(element('p',testing?'新建任务，写下要验证的行为和预期结果。':'添加需求交给 Agent 拆分，或直接新建一个任务。'));
      return;
    }
    const selected=new Map();
    const footer=element('div','','pickActions'),count=element('small','');
    const copy=copyAction(box,testing?'复制用例指令':'复制编排指令',()=>[
      '请使用 DevBaton。先核对当前目录绑定，项目不符或任务版本变化时停止并告诉我。只读取以下任务及必要引用。',
      JSON.stringify({projectId:p.id,tasks:[...selected.values()]}),
      testing?'为所选任务设计黑盒用例，列出前置条件、控件 ID、操作步骤、可见断言和证据，标明需要的设备或浏览器。未核实的 ID 请标为待确认。':
        '按依赖编排所选任务。给出可并行的任务组、允许修改的路径、开发执行器、组装顺序、独立 QA 与只读评审、黑盒用例及需要我放行的节点。遵守并发和额度限制。',
      '仅在当前对话给出方案，等待确认。暂不执行、修改任务或发布。'
    ].join('\n'));
    copy.className='primary';
    const sync=()=>{copy.disabled=!selected.size;count.textContent='已选 '+selected.size+' / '+items.length;copy.reset();};
    const insert=node=>box.insertBefore(node,box.querySelector(':scope > textarea'));
    const titles=new Map(records.items.map(t=>[t.taskId,t.title]));
    function ticket(t,parent){
      const row=element('div','','ticketRow');
      const label=element('label','','planTicket'),check=element('input','');
      check.type='checkbox';
      check.disabled=t.status==='done';
      check.onchange=()=>{
        if(check.checked)selected.set(t.taskId,{taskId:t.taskId,version:t.version});
        else selected.delete(t.taskId);
        sync();
      };
      const text=element('span',t.title);
      text.append(element('small',[t.taskId,t.designCount&&t.designCount+' 张设计稿',
        t.briefVersion&&'需求 v'+t.briefVersion,t.dependsOn?.length&&'依赖 '+t.dependsOn.map(id=>titles.get(id)||id).join('、'),stamp(t)].filter(Boolean).join(' · ')));
      label.append(check,text);
      const state={open:'待处理',doing:'进行中',verify:'待验收',done:'已完成'};
      const detail=button(state[t.status]+' ›',()=>{
        tasks(p.id,t.taskId);
        $('tasks').addEventListener('close',()=>{
          if(!row.isConnected)return;
          const latest=$('tasks').dataset.updated;
          if(latest)$('deliveryRefresh').click();
        },{once:true});
      },'subtle');
      detail.title='查看任务记录与反馈';
      row.append(label,detail);
      parent.append(row);
    }
    const groups=new Map();
    for(const t of all){
      const id=t.briefId||'';
      if(!groups.has(id))groups.set(id,[]);
      groups.get(id).push(t);
    }
    function group(id,brief){
      const rows=groups.get(id)||[];
      const area=element('div','','ticketGroup');
      const title=element('div','','pageTitle');
      const name=brief?.title||(id?'关联需求 · '+id:'独立任务');
      const caption=element('b',name);
      caption.append(element('small',[rows.length?rows.filter(t=>t.status==='done').length+' / '+rows.length+' 完成':brief?.proposed?'待评审':'讨论中',stamp(brief)].filter(Boolean).join(' · ')));
      title.append(caption);
      area.append(title);
      if(brief&&p.profile!=='inbox'){
        title.append(link(brief.proposed?'查看提案 →':'查看需求 →','/workflows/'+encodeURIComponent(p.id)+'/?brief='+encodeURIComponent(brief.id),'subtle'));
      }else if(brief){
        const action=copyAction(area,rows.length?'复制需求指令':'复制拆分指令',()=>[
          '请用 DevBaton 在当前工作目录核对项目，读取 design_context '+JSON.stringify({projectId:p.id,briefId:brief.id,version:brief.version})+'。',
          '先检查已有任务，按可验收的功能拆分，标出 UI、并行项、依赖、组装、独立 QA、黑盒用例和评审。只给出方案，等待确认。',
          p.profile==='inbox'?'确认保存后，按依赖顺序调用 task create，带上 briefId、briefVersion 和 dependsOn（前置 taskId 列表），保留原始需求。':'确认保存后，通过 propose_plan 和采纳流程生成一份包含依赖的交付草案。',
          '暂不开工，不发布。'
        ].join('\n'));
        action.className='subtle';
        title.append(action);
      }
      for(const row of rows.filter(t=>t.status!=='done'))ticket(row,area);
      const closed=rows.filter(t=>t.status==='done');
      if(closed.length){
        const fold=element('details','','flowLog');
        fold.append(element('summary','已完成 · '+closed.length));
        closed.forEach(t=>ticket(t,fold));
        area.append(fold);
      }
      insert(area);
      groups.delete(id);
    }
    for(const brief of briefs)group(brief.id,brief);
    for(const id of groups.keys())group(id);
    if(!items.length)return;
    sync();
    footer.append(count,copy);
    box.insertBefore(footer,box.querySelector(':scope > textarea'));
  }
  return async function render(view,p){
    const token=++generation;
    content.replaceChildren();
    if(view!=='tests'&&view!=='plan')return;
    const testing=view==='tests';
    $('deliveryTitle').textContent=testing?'测试中心':'任务编排';
    $('testKit').hidden=!testing;
    $('deliveryRefresh').onclick=()=>$('refresh').click();
    $('deliveryScope').hidden=!p;
    if(!p)return;
    const inbox=p.profile==='inbox';
    $('connection').textContent=p.example?'演练项目':!p.online?'离线':inbox?'本地规划':p.profile==='candidate'?'仅验证':'已接入执行器';
    if(!p.online){content.append(element('p','请启动此项目的执行服务，然后刷新。'));return;}
    content.textContent='正在读取项目…';
    try{
      const [index,records]=await Promise.all([
        request('/delivery-index',{projectId:p.id}),
        call('task',{projectId:p.id,action:'list',limit:100})
      ]);
      if(token!==generation)return;
      content.replaceChildren();
      if(!testing&&!index.runs?.length&&index.profile!=='candidate'){
        const guide=section('交付流程');
        guide.box.className='flowGuide';
        guide.head.append(element('small','点击步骤查看说明'));
        flow.explain(guide.box);
      }
      if(!inbox)plans(p,index,testing);
      if(records.total>records.items.length)content.append(element('p','仅列出最近 100 条记录中的未关联任务。可在项目看板搜索历史任务。'));
      if(inbox||records.items.some(t=>!t.draftId)||(!testing&&index.briefs?.length))prepare(p,records,testing,index);
      if(inbox)setup(p,testing);
    }catch(e){if(token===generation)content.textContent='无法读取项目 · '+e.message;}
  };
}
