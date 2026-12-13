// A compact projection of recorded outcomes. Only the runner may decide whether
// a held task can be reassigned or resumed.
function renderRunEvidence(run,detail) {
  const header=detail.querySelector('.header-card');
  if(!header)return;
  const advanced=detail.querySelector('[data-testid="evidence.toggle"]')?.parentElement;
  const row=node('div',undefined,'actions');
  const add=(title,id,value)=>{
    const field=node('small',title+' · ');
    field.append(traceId(node('strong',String(value)),id));
    row.append(field);
  };
  const held=run.hold?.units||[];
  const attempts=run.modelAttempts||[];
  const dev=attempts.filter(a=>a.role==='developer');
  const unitId=held[0]||dev.at(-1)?.unit;
  const unit=run.units?.[unitId];
  const models=dev.filter(a=>a.unit===unitId).map(a=>a.model);
  const history=unit?.attempts||[];
  const agent=history.at(-1)?.result?.agent;
  const switched=agent && agent===unit.agent && history.length>models.length &&
    run.events.some(e=>e.kind==='REASSIGNED'&&e.data?.unitId===unitId&&e.data.agent===agent);
  if(switched)models.push(agent);
  if(run.sourceRun) {
    detail.querySelectorAll('button').forEach(b=>b.hidden=true);
    header.prepend(node('small','只读快照 · '+run.sourceRun,'muted'));
  }
  if(attempts.length) add('执行方式','run.execution','CLI');
  if(models.length){
    add(unitId+' · 开发尝试','run.attempts',models.join(' → '));
    add('次数','run.attemptCount',models.length);
    if(unit.state==='PASS'&&!switched)add('成功模型','run.actualModel',models.at(-1));
    const deps=run.tasks?.find(t=>t.id===unitId)?.dependsOn||[];
    if(deps.length)add('前置任务执行次数','run.completedTaskRuns',deps.reduce((n,id)=>n+run.units[id].attempts.length,0));
  }
  const offline=run.hold?.reason==='DESKTOP_OFFLINE';
  if(offline)add('CLI 尝试','run.cliCalls',attempts.length);
  const checks={visual:'视觉',functional:'页面功能',api:'接口',qa:'独立测试',review:'代码评审'};
  let blocked=false;
  for(const [name,title] of Object.entries(checks)){
    const result=run.evidence?.findLast(e=>e.check===name);
    const skip=run.notApplicable?.includes(name)||(name==='visual'&&run.requiredChecks&&!run.requiredChecks.includes(name));
    if(!result&&!skip)continue;
    const missing=result?.status==='UNAVAILABLE'&&result.category==='BROWSER_UNAVAILABLE';
    blocked||=missing;
    const status=missing?'环境缺失':({PASS:'通过',FAIL:'未通过',UNAVAILABLE:'不可用'})[result?.status];
    add(title,'checks.'+(name==='functional'&&skip?'ui':name),status||result?.status||'不适用');
  }
  if(run.paused)add('状态','run.state',offline?'等待桌面会话':blocked?'阻塞':'等待接管');
  const stages=run.stageAttempts||[];
  const returns=stages.filter(s=>s.stage==='review'&&s.status==='FAIL').length;
  if(returns){
    add('评审退回','evidence.returnCount',returns);
    if(Object.values(run.units).some(u=>u.attempts.some(a=>a.result?.context?.resumed)))
      add('上下文','evidence.resume','原开发已恢复');
  }
  if(run.decision?.action==='local'&&!run.pr&&!stages.some(s=>s.stage==='publish'))
    add('工作流推送','release.pushCount',0);
  if(row.childElementCount)(advanced||header).append(row);

  if(run.sourceRun||!run.paused||offline||held.length!==1||run.phase!=='develop')return;
  const choices=(project.developmentAgents||[]).filter(a=>!run.agentRoles?.[a]||run.agentRoles[a]==='developer');
  if(!choices.length)return;
  const box=fold('接管 '+unitId,'run.takeover');
  const actions=node('div',undefined,'actions');
  let selected;
  const resume=traceId(button('指定并继续',async()=>{
    await call('reassign',{runId:run.id,unitId,agent:selected});
    try{await call('resume_run',{runId:run.id});}finally{await refresh();}
  },true),'run.resume');
  resume.disabled=true;
  for(const name of choices){
    const pick=traceId(button(name,()=>{
      selected=name;
      for(const b of actions.children)if(b!==resume)b.setAttribute('aria-pressed',String(b===pick));
      resume.disabled=false;
    }),'run.choose'+name);
    pick.setAttribute('aria-pressed','false');
    actions.append(pick);
  }
  actions.append(resume);
  box.append(actions);
  header.append(box);
}
