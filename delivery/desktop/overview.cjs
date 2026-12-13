// This projection is available only on the full local dashboard. Never return
// directories, repository details, credentials, run artifacts or raw logs.
async function overview(registry,id) {
  const project=await registry.resolve(id);
  const list=status=>registry.tasks.call(project,{action:'list',limit:1,...(status&&{status})});
  const all=list(), review=list('verify'),open=list('open');
  const task=(review.items[0]||open.items[0]||all.items[0]);
  const summary={total:all.total,verify:review.total,open:open.total,
    ...(task&&{task:{taskId:task.taskId,title:task.title,status:task.status}})};
  if(project.info.profile==='inbox'){
    summary.briefs=(await project.call('list_briefs')).briefs.length;
    return summary;
  }
  const [drafts,runs]=await Promise.allSettled([project.call('list_drafts'),project.call('list_runs')]);
  if(drafts.status==='fulfilled')summary.drafts=drafts.value.drafts.length;
  if(runs.status==='fulfilled'){
    const items=runs.value.runs;
    summary.runs=items.length;
    const pending=items.filter(r=>r.phase!=='complete');
    const blocked=r=>r.reason||r.paused;
    const waiting=r=>r.phase==='awaiting_acceptance';
    summary.attention=pending.filter(r=>blocked(r)||waiting(r)).length;
    const focus=pending.find(waiting)||pending.find(blocked)||pending[0]||items[0];
    if(focus){
      const {id,title,phase,paused,reason,testOnly}=focus;
      summary.run={id,title,phase,paused:!!paused,reason,testOnly:!!testOnly};
    }
  }
  if(drafts.status==='rejected'||runs.status==='rejected')summary.partial=true;
  return summary;
}
module.exports={overview};

// Keep the index compact. Only an expanded plan needs its task graph.
async function deliveryIndex(registry,id){
  const project=await registry.resolve(id);
  const {profile,defaultAgent,reviewAgent,qaAgent,policy,checkModes,testChecks}=project.info;
  const inbox=profile==='inbox';
  const [briefList,draftList,history]=await Promise.all([
    project.call('list_briefs').catch(()=>null),
    inbox?{drafts:[]}:project.call('list_drafts'),
    inbox?{runs:[]}:project.call('list_runs').catch(()=>null)
  ]);
  return {profile,defaultAgent,reviewAgent,qaAgent,concurrency:policy?.concurrency,
    engines:[...new Set((testChecks||[]).map(key=>checkModes?.[key]).filter(Boolean))],
    briefs:briefList?.briefs.map(({id,title,version,proposed,planTitle,createdAt,updatedAt})=>({id,title:planTitle||title,version,...(proposed&&{proposed:true}),...(createdAt&&{createdAt}),...(updatedAt&&{updatedAt})})),
    runs:history?.runs.map(({id,draftId,draftVersion,phase,round,paused,reason,testOnly,createdAt,updatedAt})=>
      ({id,draftId,draftVersion,phase,round,paused:!!paused,blocked:!!reason,testOnly:!!testOnly,...(createdAt&&{createdAt}),...(updatedAt&&{updatedAt})})),
    drafts:draftList.drafts.map(({id,title,version,briefId,createdAt,updatedAt})=>({id,title,version,briefId,...(createdAt&&{createdAt}),...(updatedAt&&{updatedAt})}))};
}
module.exports.deliveryIndex=deliveryIndex;

// Do not send prompts, paths, decisions, raw errors or evidence blobs to the board.
async function deliveryFlow(registry,{projectId,draftId,version,runId}){
  const {id,requireThat}=require('../protocol.cjs');
  id(draftId);
  requireThat(Number.isSafeInteger(version)&&version>0,'请选择草案版本');
  const project=await registry.resolve(projectId);
  requireThat(project.info.profile!=='inbox','仅执行项目有自动交付记录');
  const run=runId===undefined?null:await project.call('run_status',{runId:id(runId)});
  requireThat(!run||run.id===runId&&run.draftId===draftId&&run.draftVersion===version,'执行记录与草案版本不匹配');
  const {draft}=await project.call('get_draft',{draftId,version});
  requireThat(Array.isArray(draft.tasks),'草案尚未拆分任务');
  const behavior=new Map((draft.behaviors||[]).map(b=>[b.id,b.ui?.kind]));
  const tasks=draft.tasks.map(t=>{
    const unit=run?.units?.[t.id];
    const cases=(draft.cases||[]).filter(c=>c.owner===t.id).map(({id,check})=>{
      const matches=(run?.evidence||[]).filter(e=>e.check===check).flatMap(e=>e.cases||[]).filter(row=>row.id===id);
      return {id,check,status:matches.length===1?matches[0].status:undefined};
    });
    return {id:t.id,title:t.title,kind:t.kind,dependsOn:t.dependsOn||[],cases,
      ui:(t.behaviors||[]).some(key=>['new_page','modify_page','component'].includes(behavior.get(key))),
      agent:unit?.agent||t.agent,state:unit?.state,mode:unit?.execution?.mode||t.execution?.mode,
      repairs:unit?.repairs||0,returned:(run?.decisions||[]).filter(d=>d.action==='changes'&&cases.some(c=>c.id===d.caseId)).map(d=>d.caseId)};
  });
  const result={briefId:draft.origin?.briefId,sourceTask:draft.sourceTask?.taskId,tasks};
  if(!run)return result;
  const events=(run.events||[]).filter(e=>['ATTEMPT_FINISHED','CHANGES_REQUESTED','ACCEPTED','RETEST_REQUESTED','PAUSED','RESUMED'].includes(e.kind))
    .map(({kind,at,data})=>({kind,at,stage:data?.stage,unit:data?.unit,status:data?.status,caseId:data?.caseId}));
  const modelRoles=run.modelRoles&&Object.fromEntries(['developer','qa','review'].map(role=>{
    const {provider,model,effort}=run.modelRoles[role]||{};
    return [role,{provider,model,effort}];
  }));
  return {...result,run:{modelRoles,phase:run.phase,paused:!!run.paused,blocked:!!run.hold,round:run.round,
    waiting:!!run.waiting,autoDraftPR:!!run.autoDraftPR,pr:run.pr?.number,local:run.decision?.action==='local',
    testOnly:!!run.testOnly||run.profile==='candidate',review:run.requiredChecks?.includes('review'),
    preflight:!!run.qualityChecks?.length&&(run.profile!=='candidate'||run.requiredChecks?.includes('review')),events}};
}
module.exports.deliveryFlow=deliveryFlow;
