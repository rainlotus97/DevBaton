'use strict';
const {revisionFor,requireThat,HASH,VERSION}=require('../protocol.cjs');
const {publicText}=require('./sessions.cjs');

const clean=value=>publicText(value??'').slice(0,360);
function linkedEvidence(run,id,config){
  const own=(run.caseExpectations||run.baseline?.cases||[]).filter(c=>
    c.owner===id||(!c.owner&&Object.keys(run.units||{}).length===1));
  const cases=own.map(c=>{
    const checks=(run.evidence||[]).filter(r=>r.check===c.check);
    const check=checks[0];
    const matches=check?.cases?.filter(r=>r.id===c.id)||[];
    const row=matches[0];
    const status=checks.length>1||matches.length>1?'CONFLICT':!check||!row?'NOT_RUN':
      check.version!==VERSION||check.candidateSha!==run.candidateSha||check.revision!==run.revision||
      check.platform!==run.platform||(check.round!==undefined&&check.round!==run.round)||
      (check.project!==undefined&&check.project!==run.project)||(check.runId!==undefined&&check.runId!==run.id)?'STALE':
      check.status!=='PASS'?check.status:row.status!=='PASS'?row.status:
      c.check==='functional'&&!HASH.test(row.trace?.sha256||'')?'INVALID':'PASS';
    const item={id:c.id,check:c.check,expected:clean(c.expected),status};
    if(!['PASS','FAIL'].includes(status))return item;
    const spec=config?.checks?.[c.check];
    if(Number.isInteger(check.exitCode)){
      item.cli={input:clean(row.input||spec?.publicInput||spec?.command?.[0]||c.check),
        actual:clean(row.observed||row.summary),exitCode:check.exitCode};
      if(check.exitCode!==0)item.status='FAIL';
    }
    if(HASH.test(row.trace?.sha256||''))item.trace=row.trace.sha256;
    return item;
  });
  const checks=[...new Set(cases.map(c=>c.check))].filter(Boolean).map(name=>{
    const linked=cases.filter(c=>c.check===name);
    return {check:name,status:linked.every(c=>c.status==='PASS')?'PASS':'UNVERIFIED',cases:linked};
  });
  return {checks,cases};
}

function groupTasks({tasks,run,env,config,actor},read){
  const grouped=new Map(),plans=run.tasks||run.baseline?.tasks||[];
  for(const task of tasks){
    const plan=plans.find(t=>t.id===task.id);
    const rules=(config?.acceptanceEnvironment?.groups||[]).filter(s=>s.tasks?.includes(task.id));
    requireThat(rules.length<=1,'同一任务不能对应多个体验路径');
    const declared=rules[0]||plan?.acceptance;
    const {cases}=linkedEvidence(run,task.id,config);
    const platform=declared?.platform||(cases.length&&cases.every(c=>c.cli)?'cli':env.desktopPlatform||run.platform||'web');
    const owned=(run.caseExpectations||run.baseline?.cases||[]).filter(c=>c.owner===task.id);
    const routes=[...new Set(owned.map(c=>c.path||c.steps?.find(s=>s.action==='go')?.path))];
    const path=declared?.path||(routes.length===1&&routes[0])||'';
    const feature=declared?.feature||(plan?.behaviors?.length===1?plan.behaviors[0]:task.id);
    const key=revisionFor([run.project,run.id,run.revision,run.round,env.receipt,env.build,env.digest,
      actor,feature,platform,path,!path||!feature?task.id:null]);
    if(!grouped.has(key))grouped.set(key,{id:key,title:clean(feature),platform,path:clean(path),members:[]});
    const row=read(task.id);
    const status=row?.trial&&!row.decisionId&&row.actor!==actor?'待体验':row?.status||'待体验';
    grouped.get(key).members.push({...task,status,version:row?.version||0,cases});
  }
  const groups=[...grouped.values()];
  for(const group of groups){
    const states=new Set(group.members.map(m=>m.status));
    group.status=states.size===1?[...states][0]:states.has('已打回')||states.has('反馈待同步')?'需返修':'部分完成';
    group.canBatch=!!group.path&&group.members.every(m=>m.cases.length&&m.cases.every(c=>c.status==='PASS'&&
      (group.platform!=='cli'||c.cli?.actual)))&&['cli',env.desktopPlatform||run.platform||'web'].includes(group.platform);
  }
  return {verified:true,receipt:env.receipt,build:env.build,round:run.round,groups};
}

// All validation and updates share the same BEGIN IMMEDIATE transaction as
// single-item decisions. The caller verifies the actual trial outside SQLite.
function saveGroup(db,context,args,rows){
  const {run,env,actor,config}=context;
  const {receipt,round}=env;
  const scope=task=>revisionFor([run.project,run.draftId||run.id,task]);
  const history=task=>rows(db,scope(task));
  const project=()=>groupTasks(context,task=>history(task).find(r=>r.receipt===receipt));
  const group=project().groups.find(g=>g.id===args.groupId);
  requireThat(group?.canBatch&&args.receipt===receipt,'验收组、凭据或自动检查已失效');
  const {operation,members}=args;
  requireThat(['trial','confirm'].includes(operation)&&Array.isArray(members)&&members.length&&
    members.length<=group.members.length&&new Set(members.map(m=>m.id)).size===members.length,'批量选择无效');
  const token=revisionFor([group.id,operation,members.map(({id,version})=>[id,version]).sort()]);
  const at=new Date().toISOString();
  const changes=members.map(({id,version})=>{
    const item=group.members.find(m=>m.id===id);
    requireThat(item&&Number.isInteger(version),'成员不属于该体验路径');
    const past=history(id),latest=past.at(-1);
    const current=latest?.receipt===receipt;
    requireThat(current||!past.some(r=>r.receipt===receipt||r.runId===run.id&&r.round>=round),'版本冲突');
    const row=current?latest:{runId:run.id,taskId:id,receipt,round,version:0,trialRound:past.length+1,
      previous:past.filter(r=>r.note).at(-1)?.note,evidence:context.evidence};
    if(row.batchToken===token&&row.actor===actor)return null;
    requireThat(!row.decisionId&&row.version===version,'决定冲突');
    if(operation==='trial'){
      Object.assign(row,{trial:true,actor,trialAt:at,status:'已体验',groupId:group.id});
    }else{
      requireThat(row.trial&&row.actor===actor&&row.groupId===group.id,'请先完成同组体验');
      row.decisionId='decision-'+revisionFor([receipt,id,'accept.confirm']).slice(0,32);
      row.status='已归档';
      row.archive={build:env.build,evidence:row.evidence,actor,at,trialAt:row.trialAt,rounds:past.length,
        originalPr:past[0].evidence.pr,revision:run.revision,planHash:run.planHash,
        ...linkedEvidence(run,id,config),history:past.map(r=>({decisionId:r.decisionId,build:r.evidence.build,
          feedback:r.note,receipt:r.receipt}))};
    }
    row.version++;row.batchToken=token;
    return row;
  });
  const save=db.prepare('INSERT INTO trials(receipt,task,scope,body) VALUES (?,?,?,?) ON CONFLICT(receipt,task) DO UPDATE SET body=excluded.body');
  for(const row of changes.filter(Boolean))save.run(receipt,row.taskId,scope(row.taskId),JSON.stringify(row));
  return project();
}
module.exports={linkedEvidence,groupTasks,saveGroup};
