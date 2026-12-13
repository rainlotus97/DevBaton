// The guide is instructional. Only a versioned run may mark delivery steps complete.
const labels={plan:'任务拆分',preflight:'基线检查',develop:'开发',integrate:'集成',test:'测试',review:'评审',
  awaiting_acceptance:'验收',publish:'PR',complete:'完成'};
const guide=[
  ['需求','从文档和设计稿开始，也可以直接创建单个任务。'],
  ['拆分','按可验收的功能拆分任务，标出并行项、前置任务和最终组装。'],
  ['UI / 开发','按依赖派发给开发 Agent。涉及 UI 时，先确认设计稿和控件 ID。'],
  ['功能测试','核对 UI 外观，并由独立 QA 按控件 ID 操作真实页面，验证可见结果。'],
  ['评审','独立评审核对代码、规范、性能和测试证据。发现问题可打回开发，再次验证。'],
  ['验收 / PR','查看证据后验收或打回。仅在授权后创建 PR，也可本地结束。']
];
const stages={...labels,implement:'开发',worker:'开发'};
const states={READY:'待执行',RUNNING:'开发中',PASS:'开发完成',HELD:'待接管'};
const checks={functional:'功能黑盒',visual:'UI 比对',review:'代码评审'};
const results={PASS:'通过',FAIL:'失败',NOT_RUN:'未执行',UNAVAILABLE:'不可用'};
const events={CHANGES_REQUESTED:'验收打回',ACCEPTED:'验收通过',RETEST_REQUESTED:'重新测试',PAUSED:'已暂停',RESUMED:'继续执行'};

export function flowViews({element,button,link,request}){
  function path(parent,steps,current=-1,blocked=false){
    const rail=element('ol','','flowRail');
    steps.forEach((text,i)=>{
      const step=element('li','',i<current?'passed':i===current?blocked?'blocked':'current':'');
      if(current===i)step.setAttribute('aria-current','step');
      step.append(element('b',i<current?'✓':String(i+1)),element('span',text));
      rail.append(step);
    });
    parent.append(rail);
    return rail;
  }
  function explain(box){
    const note=element('p','','stepHint');
    note.hidden=true;
    const rail=path(box,guide.map(([name])=>name));
    for(const [i,item] of [...rail.children].entries()){
      const control=button('',()=>{
        const close=control.getAttribute('aria-expanded')==='true';
        for(const other of rail.querySelectorAll('button'))other.setAttribute('aria-expanded','false');
        control.setAttribute('aria-expanded',String(!close));
        note.textContent=guide[i][1];
        note.hidden=close;
      });
      control.setAttribute('aria-expanded','false');
      control.append(...item.children);
      item.append(control);
    }
    box.append(note);
  }
  function graph(box,data,index){
    const {tasks,run}=data;
    const brief=index.briefs?.find(b=>b.id===data.briefId);
    if((brief&&!index.drafts.some(d=>d.briefId===brief.id))||data.sourceTask)box.append(element('small',brief?'来源需求 · '+brief.title:'来源任务 · '+data.sourceTask));
    const only=run?.testOnly||index.profile==='candidate';
    if(run){
      const keys=['plan'];
      if(run.preflight||run.phase==='preflight')keys.push('preflight');
      if(!only)keys.push('develop','integrate');
      keys.push('test');
      if(run.review)keys.push('review');
      if(!only&&!run.autoDraftPR)keys.push('awaiting_acceptance');
      if(run.pr||run.phase==='publish'||run.autoDraftPR)keys.push('publish');
      keys.push('complete');
      const blocked=run.paused||run.blocked;
      path(box,keys.map(k=>labels[k]),keys.indexOf(run.phase),blocked);
      const summary=[run.round&&'第 '+run.round+' 轮',blocked?'待接管':run.waiting?'等待放行或预约':labels[run.phase],
        run.local&&'本地验收',run.pr&&'已创建 PR #'+run.pr].filter(Boolean);
      box.append(element('b',summary.join(' · '),blocked?'flowAlert':''));
      if(run.modelRoles){
        const settings=element('details','','flowLog');
        settings.append(element('summary','本次运行的 CLI 配置'));
        for(const [key,label] of [['developer','开发'],['qa','QA'],['review','评审']]){
          const role=run.modelRoles[key];
          if(role)settings.append(element('div',[label,role.provider,role.model||'CLI 默认',
            {high:'高',medium:'中',low:'低'}[role.effort]].join(' · ')));
        }
        box.append(settings);
      }
    }
    const names=new Map(tasks.map(t=>[t.id,t.title]));
    const ratings=new Map();
    // A draft may still be incomplete or contain circular dependencies.
    let remaining=tasks;
    while(remaining.length){
      const wave=remaining.filter(t=>t.dependsOn.every(id=>ratings.has(id)));
      if(!wave.length)break;
      for(const t of wave)ratings.set(t.id,true);
      remaining=remaining.filter(t=>!ratings.has(t.id));
      box.append(element('small',only?'验证范围':wave.length>1?'同层可并行 · '+wave.length+' 项':wave[0].dependsOn.length?'后续任务':'起始任务','wave'));
      const layer=element('div','','flowWave');
      for(const t of wave)task(layer,t,names,only,index);
      box.append(layer);
    }
    if(remaining.length){
      box.append(element('small','存在缺失或循环依赖，请先修正草案。','flowAlert'));
      for(const t of remaining)task(box,t,names,only,index);
    }
    if(!tasks.length)box.append(element('p','尚未拆分任务'));
    if(run?.events.length){
      const log=element('details','','flowLog');
      log.append(element('summary','执行历史 · '+run.events.length));
      for(const e of [...run.events].reverse()){
        const time=new Date(e.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
        const what=events[e.kind]||[e.stage==='implement'&&!e.unit?'集成':stages[e.stage]||e.stage,e.unit,results[e.status]||e.status].filter(Boolean).join(' · ');
        log.append(element('div',[time,what,e.caseId].filter(Boolean).join('　')));
      }
      box.append(log);
    }
  }
  function task(box,t,names,only,index){
    const item=element('div','','flowUnit');
    const title=element('div','','pageTitle');
    const state=t.state==='READY'&&t.mode==='manual'?'待放行':t.state==='READY'&&t.mode==='scheduled'?'已预约':states[t.state];
    title.append(element('b',t.title||t.id),element('small',only?'':state||'未派发'));
    const tags=[t.id,t.kind==='assembly'?'组装':t.kind==='component'?'UI 组件':t.ui?'UI':'',
      !only&&(t.agent||index.defaultAgent),t.dependsOn.length&&'依赖 '+t.dependsOn.map(id=>names.get(id)||id).join('、')];
    item.append(title,element('small',tags.filter(Boolean).join(' · ')));
    if(t.repairs||t.returned.length)item.append(element('small','↩ '+[t.repairs&&'自动打回 '+t.repairs+' 次',
      t.returned.length&&'验收打回 '+t.returned.join('、')].filter(Boolean).join(' · '),'flowAlert'));
    for(const c of t.cases)item.append(element('small',[checks[c.check]||c.check,c.id,results[c.status]||c.status||'暂无结果'].join(' · '),c.status==='FAIL'?'flowAlert':''));
    box.append(item);
  }
  function plan(box,p,draft,index,base){
    const runs=(index.runs||[]).filter(r=>r.draftId===draft.id);
    const details=element('details','','flowDetails'),latest=runs[0];
    const caption=latest?'最近执行 · v'+latest.draftVersion+' · '+(latest.paused||latest.blocked?'待接管':labels[latest.phase]||latest.phase):'任务与依赖';
    details.append(element('summary',caption));
    const choices=element('div','','flowChoices'),body=element('div','','flowBody');
    let seq=0;
    const load=async run=>{
      const token=++seq;
      body.textContent='正在读取…';
      for(const b of choices.children)b.setAttribute('aria-pressed',String(b.dataset.run===(run?.id||'')));
      try{
        const data=await request('/delivery-flow',{projectId:p.id,draftId:draft.id,version:run?.draftVersion??draft.version,runId:run?.id});
        if(token!==seq||!details.isConnected)return;
        body.replaceChildren();
        graph(body,data,index);
        if(run){
          const url=base+'?run='+encodeURIComponent(run.id);
          const actions=element('div','','flowChoices');
          actions.append(link('进度与接管 →',url+'#status'),link('测试证据 →',url+'#test'));
          if(!data.run.testOnly)actions.append(link('验收与 PR →',url+'#pr'));
          body.append(actions);
        }
        if(data.briefId)body.append(link('查看原始需求与拆分讨论 →',base+'?brief='+encodeURIComponent(data.briefId)));
      }catch(e){if(token===seq)body.textContent='暂时无法读取 · '+e.message;}
    };
    for(const [i,run] of [null,...runs].entries()){
      const name=run?(run.testOnly?'验证':'执行')+' '+(runs.length-i+1)+' · v'+run.draftVersion:'草案 v'+draft.version;
      const b=button(name,()=>load(run),'subtle');
      b.dataset.run=run?.id||'';
      choices.append(b);
    }
    choices.hidden=!runs.length;
    details.append(choices,body);
    details.ontoggle=()=>{if(details.open)load(latest);};
    box.append(details);
    if(latest&&index.runs[0]===latest)details.open=true;
  }
  return {explain,plan};
}
