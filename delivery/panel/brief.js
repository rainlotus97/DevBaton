'use strict';

const briefRoom = (() => {
  let collecting = false, currentBrief, files = [], designs = [], poll, busy = false;
  const input = $('brief-message'), agent = $('brief-agent'), thread = $('brief-thread');
  const composer=referenceComposer(input,()=>currentBrief,()=>files);
  let events, navigation=0;
  function disconnect(){navigation++;clearTimeout(poll);events?.close();composer.dismiss();}
  const labels = { auto:'交给 Agent 判断', page:'页面设计', component:'独立组件', existing:'复用已有' };
  const key = item => ({ briefId:item.briefId, version:item.version });
  const pending = () => input.value.trim() || files.length || designs.length;
  const preserve = () => !pending() || confirm('放弃尚未提交的资料和消息？');
  const sourceName = row => row.name || row.id;
  const stamp = (createdAt, updatedAt) => typeof formatStamp === 'function'
    ? formatStamp(createdAt, updatedAt)
    : [createdAt && '创建 ' + new Date(createdAt).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }),
       updatedAt && createdAt && updatedAt !== createdAt && '更新 ' + new Date(updatedAt).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })].filter(Boolean).join(' · ');
  function controls() {
    const pinned = !!currentBrief, running = currentBrief?.busy;
    $('brief-upload').hidden = pinned;
    $('brief-save').hidden = pinned;
    $('brief-send').hidden = !!running;
    $('brief-stop').hidden = !running || running === 'saving';
    $('brief-adjust').hidden = !project.hasPlanning || !draftVersion;
    $('brief-stamp').textContent = pinned ? ['已固定 · ' + currentBrief.digest.slice(0,8), stamp(currentBrief.createdAt, currentBrief.updatedAt)].filter(Boolean).join(' · ') : (files.length + designs.length || '可多选');
    $('brief-state').textContent = busy ? '正在保存…' : running ? running + ' 规划中…' :
      currentBrief?.proposed ? '待你确认' : currentBrief?.error ? '需要处理' : pinned ? '已保存' : '新讨论';
    $('brief-state').classList.toggle('working', !!running || busy);
    $('brief-compose').inert=busy;
    $('brief-preview').inert=busy;
    $('brief-upload').inert=busy;
    $('brief-library').inert=busy;
    $('brief-title').textContent = currentBrief?.title || '和 Agent 讨论';
    input.placeholder = pinned ? '继续讨论，例如：合并两个列表任务，保留独立的空态验收。' : '粘贴需求，或告诉 Agent 你希望解决什么问题…';
    const desktop = agent.value === 'desktop';
    $('brief-send').textContent = desktop ? '保存补充' : pinned ? '发送' : '开始讨论';
    $('brief-hint').textContent = desktop ? (currentBrief?.messages?.at(-1)?.role==='user'?'已保存，等待桌面 Agent 读取':'在桌面会话继续讨论，结果会同步到这里。') :
      '将调用本机 ' + agent.value + ' CLI 读取资料，消耗模型额度。';
    if (project.demo) $('brief-hint').textContent += ' 示例项目仅演练告警设置。';
    for (const el of [agent,input,$('brief-send'),$('brief-save'),$('brief-recent'),$('brief-reset'),$('brief-manual')]) el.disabled = busy;
  }
  async function select(item) {
    if (!preserve()) { $('brief-recent').value=currentBrief?.briefId||''; return; }
    // Stop the previous stream before awaiting the new document. A late
    // stop/refresh for A must never invalidate the pending selection of B.
    disconnect();
    const request=navigation;
    try {
      const value=await call('get_brief',{briefId:item});
      if (request===navigation && view==='brief' && !busy) display(value);
    } catch(error) {
      if(request===navigation && view==='brief')display(currentBrief,true);
      throw error;
    }
  }
  async function historyList() {
    const { briefs, planners } = await call('list_briefs');
    $('brief-recent').replaceChildren(new Option('最近讨论 · '+briefs.length,''),...briefs.map(r=>new Option(r.createdAt?r.title+' · '+stamp(r.createdAt):r.title,r.id)));
    $('brief-recent').value=currentBrief?.briefId||'';
    const previous = agent.value;
    agent.replaceChildren(new Option('桌面对话 · MCP','desktop'), ...planners.map(name=>new Option('本机 · '+name,name)));
    agent.value = previous || 'desktop';
  }
  action('continue-brief',async()=>open());
  async function open(id, fresh = false) {
    if(busy)return;
    if (fresh && currentBrief && !pending()) display();
    navigate('brief');
    const request=++navigation;
    await historyList();
    if (request!==navigation || busy || view!=='brief') return;
    if (!fresh && view==='brief' && !id && !currentBrief && !pending() && $('brief-recent').options.length>1) id=$('brief-recent').options[1].value;
    if (id && id!==currentBrief?.briefId) return select(id);
    if (currentBrief) {
      const value=await call('get_brief',{briefId:currentBrief.briefId});
      if(request===navigation && !busy && view==='brief')display(value,true);
      return;
    }
    display(undefined,true);
  }
  async function approvalReceipt(item, target) {
    const [{runs},latest]=await Promise.all([call('list_runs'),call('get_draft',{draftId:item.draftId})]);
    if(!target.isConnected)return;
    const matching=runs.filter(run=>run.draftId===item.draftId && run.draftVersion===latest.draftVersion && !run.testOnly);
    const label=latest.draftVersion!==item.draftVersion?'需重新确认':matching.length?'已开工':'待确认开工';
    const stage=node('span',label);
    stage.dataset.testid='brief.stage';
    const count=node('span',String(matching.reduce((sum,run)=>sum+run.attempts,0)));
    count.dataset.testid='brief.dispatchCount';
    target.replaceChildren(stage,' · 最新计划已派发 ',count,' 次');
  }
  function display(item, keep = false) {
    if (keep && item?.briefId!==currentBrief?.briefId) return;
    const focused=keep && (thread.contains(document.activeElement) || $('brief-preview').contains(document.activeElement))
      ? document.activeElement.dataset.testid : undefined;
    disconnect();
    currentBrief=item;
    collecting=false;
    if (!keep) {composer.reset();files=[];designs=[];input.value='';}
    $('brief-recent').value=item?.briefId||'';
    if (view==='brief') updateLocation();
    controls();
    library();
    thread.replaceChildren();
    const answer=$('brief-preview');
    answer.replaceChildren();
    const compact=!!item?.plan && agent.value==='desktop';
    $('brief').classList.toggle('has-plan',compact);
    $('brief-history').hidden=!compact;
    if(!keep)$('brief-history').setAttribute('aria-expanded','false');
    $('brief-history').onclick=()=>{
      const expanded=$('brief-history').getAttribute('aria-expanded')!=='true';
      $('brief-history').setAttribute('aria-expanded',String(expanded));
      $('brief').classList.toggle('show-history',expanded);
    };
    $('brief').classList.toggle('show-history',$('brief-history').getAttribute('aria-expanded')==='true');
    if (!item) {
      const welcome=node('div',undefined,'brief-welcome');
      welcome.append(deskIcon('spark',27),node('h2','从一段描述或一份文档开始'));
      const prompts=node('div',undefined,'toolbar');
      for(const [title, text] of [
        ['梳理 Story','请先梳理角色、主要流程和异常场景，标出需要我决定的问题。'],
        ['按设计拆分','请对照多份设计，合并状态变体，区分复用组件、独立页面和最后组装。'],
        ['补验收用例','请按控件 ID 编写可执行的组件验收和完整流程用例。']]) {
        prompts.append(button(title,()=>{input.value+=(input.value?'\n':'')+text;input.focus();}));
      }
      welcome.append(prompts);
      thread.append(welcome);
      return;
    }
    const message=(role,text,who,tools)=>{
      const bubble=node('article',undefined,'brief-bubble '+role);
      bubble.append(node('small',who),node('p',text));
      if(tools?.length)bubble.append(toolActivity(tools));
      thread.append(bubble);
      return bubble;
    };
    const receipt=node('div',undefined,'brief-receipt');
    for(const [key,value] of [['pendingCount',item.openQuestions?.length||0],['answeredCount',item.decisions?.length||0]]){
      const total=node('span',String(value));
      total.dataset.testid='brief.'+key;
      receipt.append(key==='pendingCount'?'待确认 ':' · 已确认 ',total);
    }
    if(item.openQuestions?.length||item.decisions?.length){
      const refresh=button('刷新',async()=>{
        const ticket=navigation;
        const latest=await call('get_brief',{briefId:item.briefId});
        if(ticket===navigation && !busy && view==='brief')display(latest,true);
      });
      refresh.dataset.testid='brief.refresh';
      receipt.append(refresh);
    }
    thread.append(receipt);
    if (item.original.note) message('user',item.original.note,'原始需求');
    for(const row of item.messages) {
      const usage=row.usage?.tokens;
      const cost=usage ? ' · '+usage.input+' 输入 / '+usage.output+' 输出 token' : '';
      message(row.role,row.text,row.role==='user'?'你':(row.agent==='desktop'?'桌面 Agent':row.agent||'系统')+cost,row.tools);
    }
    if (item.decisions?.length) {
      const row=message('system',item.decisions.slice(0,-1).join('\n'),'已确认');
      const latest=node('span',item.decisions.at(-1));
      latest.dataset.testid='brief.latestChoice';
      row.querySelector('p').append(item.decisions.length>1?'\n':'',latest);
    }
    if (item.openQuestions?.length){
      const questions=message('system',item.openQuestions.join('\n'),'待确认 · '+item.openQuestions.length);
      if(compact)answer.append(questions);
    }
    if (item.error) message('system',item.error,'未更新计划',item.errorTools);
    if (item.busy) message('agent',item.busy==='saving'?'正在保存…':'正在分析资料与依赖…',item.busy).id='brief-live';
    if (!thread.children.length) message('agent','资料已固定，可以继续提问。','工作台');
    if (item.plan) {
      const title=node('div',undefined,'section-head');
      title.append(node('h2',item.plan.title));
      if (item.proposed) title.append(button('采纳并放入任务池',async()=>{
        if (!preserve() || !canReplaceDraft()) return;
        const result=await call('adopt_plan',key(item));
        loadDraft(result);
        disconnect();
        composer.reset();
        currentBrief=undefined;
        input.value='';
        showDraft();
        const state=node('small',undefined,'muted');
        $('draft-summary').append(state);
        await syncDrafts();
        await approvalReceipt(result,state);
      },true));
      else if(item.draftId) {
        const state=node('small',undefined,'muted');
        const verify=button('核对开工状态',()=>approvalReceipt(item,state));
        verify.dataset.testid='brief.checkApproval';
        title.append(state,verify,button('打开已保存计划',()=>openDraft(item.draftId)));
      }
      if(item.proposed)title.querySelector('button').dataset.testid='brief.adopt';
      answer.append(title);
      const summary=node('small',item.plan.tasks.length+' 个任务 · '+(item.proposed?'采纳后待排，不会自动执行':item.draftId?'已入池':'上次方案 · 等待更新'));
      answer.append(summary);
      if(item.error)answer.append(node('p',item.error));
      const list=node('div',undefined,'plan-rows');
      for(const t of item.plan.tasks){
        const row=node('div');
        row.append(node('small',t.id),node('span',t.title),node('small',t.dependsOn?.length?'依赖 '+t.dependsOn.join(' / '):'可独立开始'));
        list.append(row);
      }
      answer.append(list);
      renderBriefDocs(item,answer);
      const extra=node('details');
      extra.append(node('summary','任务依赖与微调'));
      answer.append(extra);
      const lane=node('div',undefined,'brief-lane');
      const depth=new Map();
      function level(task) {
        if (depth.has(task.id)) return depth.get(task.id);
        depth.set(task.id,0);
        const dependencies=(task.dependsOn || []).map(id=>item.plan.tasks.find(t=>t.id===id)).filter(Boolean);
        const value=dependencies.length ? Math.max(...dependencies.map(level))+1 : 0;
        depth.set(task.id,value);
        return value;
      }
      for(const task of item.plan.tasks) level(task);
      for(const n of [...new Set(depth.values())].sort((a,b)=>a-b)) {
        const batch=node('div');
        const tasks=item.plan.tasks.filter(t=>depth.get(t.id)===n);
        batch.append(node('small','第 '+(n+1)+' 组'+(tasks.length>1?' · 可并行':'')));
        for(const task of tasks) {
          const tile=button('',()=>{
            if(compact&&!$('brief').classList.contains('show-history'))$('brief-history').click();
            input.value+=(input.value?'\n':'')+'请调整「'+task.title+'」('+task.id+')，';
            input.focus();
          });
          tile.className='brief-task';
          tile.title='讨论此任务 · '+task.paths.join('、');
          const kind=({component:'独立 UI',assembly:'组装',feature:'功能'})[task.kind];
          tile.append(node('strong',task.title),node('small',[kind,task.id,task.agent||project.defaultAgent,
            executionLabel(task.execution),task.dependsOn?.length?'依赖 '+task.dependsOn.join('、'):''].filter(Boolean).join(' · ')));
          batch.append(tile);
        }
        if (lane.children.length) lane.append(deskIcon('arrow'));
        lane.append(batch);
      }
      extra.append(lane);
    }
    thread.scrollTop=thread.scrollHeight;
    if (focused) {
      const replacement=[...thread.querySelectorAll('[data-testid]'),...answer.querySelectorAll('[data-testid]')]
        .find(el=>el.dataset.testid===focused);
      (replacement || input).focus();
    }
    if (view==='brief') {
      const streamVersion=navigation;
      events=discussionStream(item,()=>{if(streamVersion===navigation&&currentBrief===item){clearTimeout(poll);poll=setTimeout(check,20);}});
      poll=setTimeout(check,item.busy?1500:5000);
    }
  }
  async function check() {
    clearTimeout(poll);
    const previous=currentBrief, ticket=navigation;
    if (!previous || view!=='brief') return;
    try {
      if (!busy && !document.hidden) {
        const result=await call('get_brief',{briefId:previous.briefId});
        if (ticket!==navigation || previous!==currentBrief || busy) return;
        if (result.version!==previous.version || result.busy!==previous.busy) return display(result,true);
      }
    } catch(e) { report(e); }
    if (ticket===navigation && previous===currentBrief && view==='brief') poll=setTimeout(check,busy||document.hidden?1500:events?.readyState===1?30000:previous.busy?1200:4200);
  }
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && view==='brief' && currentBrief) void check();
  });
  function library() {
    const list=$('brief-library');
    list.replaceChildren();
    const rows=currentBrief ? [...currentBrief.original.sources,...(currentBrief.addedDesigns||[]),...(currentBrief.supplements||[]),...files] : [...files,...designs];
    for(const row of rows) {
      const card=node('div',undefined,'source-row');
      const isDoc=row.type==='document' || files.includes(row);
      const label=node('div');
      label.append(node('strong',sourceName(row)));
      card.append(deskIcon(isDoc?'file':'layers'),label);
      if (currentBrief && !files.includes(row)) {
        label.append(node('small',isDoc ? row.length+' 字符' : (labels[row.type]||'设计')+' · '+row.count+' 节点'));
        const read=node('details');
        const briefId=currentBrief.briefId;
        read.append(node('summary','预览'));
        const load=async offset=>{
          const result=await call('read_brief_source',{briefId,sourceId:row.id,offset});
          read.querySelector('button')?.remove();
          read.append(node('pre',result.text));
          if (result.next) read.append(button('更多',()=>load(result.next)));
        };
        read.ontoggle=()=>{if(read.open && read.childElementCount===1) load(0).catch(report);};
        label.append(read,button(isDoc?'下载原件':'下载 IR',async()=>{
          let offset=0;
          const chunks=[];
          do {
            const chunk=await call('read_brief_source',{briefId,sourceId:row.id,offset,raw:true});
            chunks.push(Uint8Array.from(atob(chunk.base64),c=>c.charCodeAt(0)));
            offset=chunk.next;
          } while(offset!==null);
          const link=node('a');
          link.href=URL.createObjectURL(new Blob(chunks,{type:'application/octet-stream'}));
          link.download=isDoc?row.name:row.name+'.ir.json';
          link.click();
          setTimeout(()=>URL.revokeObjectURL(link.href),30000);
        }));
      } else {
        if(!isDoc) {
          const select=node('select');
          select.setAttribute('aria-label',row.name+' 的用途');
          for(const [value,title] of Object.entries(labels)) select.add(new Option(title,value));
          select.value=row.use;
          select.onchange=()=>{row.use=select.value;};
          label.append(select);
        }
        const remove=button('×',()=>{files=files.filter(v=>v!==row);designs=designs.filter(v=>v!==row);library();});
        remove.title='移除 '+row.name;
        card.append(remove);
      }
      list.append(card);
    }
    if(currentBrief?.original.libraryUnavailable) list.append(node('small','用例库未能加载，可自定义用例。'));
    if(currentBrief?.original.library) list.append(node('small',currentBrief.plan && currentBrief.plan.baseSha!==currentBrief.original.baseSha?'开发基线已变，请重新核对用例库':'已关联项目用例库'));
    if (currentBrief && !rows.length) list.append(node('small','本次根据文字讨论'));
    controls();
  }
  const drop=$('brief-drop');
  function add(list) {
    for(const file of list) if(!files.some(r=>r.name===file.name && r.lastModified===file.lastModified && r.size===file.size)) files.push(file);
    library();
  }
  $('brief-files').onchange=e=>{add(e.target.files);e.target.value='';};
  drop.onclick=()=>$('brief-files').click();
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('hover');};
  drop.ondragleave=()=>drop.classList.remove('hover');
  drop.ondrop=e=>{e.preventDefault();drop.ondragleave();add(e.dataTransfer.files);};
  $('brief-svg').onclick=()=>{collecting=true;navigate('workbench');};
  async function addDesign(row) {
    if (currentBrief && collecting) {
      const before=currentBrief.briefId;
      await open(before);
      if (view==='brief' && currentBrief?.briefId===before)composer.insertDesign(row);
      return;
    }
    if (currentBrief && !preserve()) return;
    if (currentBrief) display();
    if (!designs.some(d=>d.bundleId===row.bundleId && d.itemId===row.itemId)) designs.push(row);
    await open(null,true);
  }
  action('brief-designs',async()=>{
    const result=await call('list_components');
    const list=$('picker-rows');
    list.replaceChildren();
    for(const bundle of result.bundles) for(const item of bundle.items||[]) {
      const label=node('label');
      const tick=node('input');
      tick.type='checkbox';
      const same=row=>row.itemId===item.id && row.bundleId===bundle.id;
      tick.checked=designs.some(same);
      tick.onchange=()=>{
        if(tick.checked) designs.push({bundleId:bundle.id,itemId:item.id,name:item.name,use:'auto'});
        else designs=designs.filter(row=>!same(row));
        library();
      };
      label.append(tick,node('span',item.name),node('small',bundle.title));
      list.append(label);
    }
    if(!list.children.length) list.append(node('p','还没有设计稿，可先去粘贴 SVG 并保存到归档。'));
    $('picker-search').value='';
    $('brief-picker').showModal();
  });
  $('picker-search').oninput=e=>{
    for (const row of $('picker-rows').children) row.hidden=!row.textContent.toLowerCase().includes(e.target.value.toLowerCase());
  };
  $('picker-done').onclick=()=>$('brief-picker').close();
  async function filePayload() {
    if(files.reduce((n,f)=>n+f.size,0)>15*1024*1024) throw new Error('每份需求文档合计最多 15 MiB，请拆分资料。');
    const data=await Promise.all(files.map(async file=>{
      const bytes=new Uint8Array(await file.arrayBuffer());
      let text='';
      for(let i=0;i<bytes.length;i+=24576) text+=String.fromCharCode(...bytes.subarray(i,i+24576));
      return {name:file.name,base64:btoa(text)};
    }));
    return data;
  }
  async function save() {
    const item=await call('create_brief',{input:{files:await filePayload(), designs, references:composer.values(), note:input.value.trim()}});
    display(item);
    await historyList();
    return item;
  }
  async function send(onlySave) {
    if(busy || currentBrief?.busy) return;
    busy=true;
    controls();
    report(null);
    try {
      let item=currentBrief;
      const message=item?input.value.trim():'';
      if (!item) item=await save();
      if (onlySave) return;
      const desktop=agent.value==='desktop';
      if (!desktop || message || files.length || (item.draftId && !item.proposed)) {
        item=await call('brief_turn',{...key(item),message,agent:agent.value,references:composer.values(),files:await filePayload()});
        display(item);
        if(item.busy)$('brief-live')?.scrollIntoView({block:'nearest'});
      }
    } catch(e){report(e);}
    finally {busy=false;controls();}
  }
  $('brief-send').onclick=()=>send(false);
  $('brief-save').onclick=()=>send(true);
  $('brief-stop').onclick=async()=>{
    const item=currentBrief, request=navigation;
    try {
      const stopped=await call('stop_planning',key(item));
      if (request===navigation && item===currentBrief) display(stopped,true);
    } catch(e){if(request===navigation && item===currentBrief) report(e);}
  };
  agent.onchange=controls;
  input.onkeydown=e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter') send(false);};
  $('brief-recent').onchange=e=>{if(e.target.value) select(e.target.value).catch(report);};
  $('brief-reset').onclick=()=>{if(preserve()) display();};
  action('brief-manual',async()=>{
    if(!canReplaceDraft()) return;
    await syncProject();
    loadDraft({draft:blankDraft()});
    showDraft();
  });
  action('brief-adjust',async()=>{
    if(busy)return;
    const request=++navigation, editing=draftId(), revision=draftVersion;
    if(dirty()) throw new Error('请先保存手动修改，Agent 将基于保存版本调整。');
    if(!preserve()) return;
    const origin=draftBody().origin;
    let item=origin && await call('get_brief',{briefId:origin.briefId});
    if(request!==navigation || editing!==draftId() || revision!==draftVersion || view!=='draft')return;
    if (item?.draftId!==draftId()) item=await call('create_brief',{input:{draftId:draftId(),version:draftVersion}});
    if (item.draftVersion !== draftVersion) {
      if (item.proposed && !confirm('计划已有手动修改。放弃未采纳提案并基于最新保存版继续？')) return;
      item=await call('brief_turn',{...key(item),refresh:true});
    }
    if(request!==navigation || editing!==draftId() || revision!==draftVersion || view!=='draft')return;
    navigate('brief');
    await historyList();
    if(request!==navigation || busy || view!=='brief')return;
    display(item);
    input.focus();
  });
  window.addEventListener('beforeunload',e=>{if(pending()){e.preventDefault();e.returnValue=true;}});
  return {open,addDesign,disconnect,pending,collecting:()=>collecting || (!currentBrief && !!pending()),id:()=>currentBrief?.briefId};
})();
