'use strict';
const {requireThat,id}=require('../protocol.cjs');
const {taskHistory}=require('../status.cjs');
const {verificationScope,changedFiles}=require('../verification-scope.cjs');
const {createDeployment}=require('./deployment.cjs');
const {createRework}=require('./rework.cjs');
const {createAcceptance}=require('./acceptance.cjs');
const {auditEvidence}=require('./independent-review.cjs');
const {deviceEvidence}=require('../merge-checks.cjs');

function createService(ctx){
  const {project,client,access,config={},preview,repo}=ctx;
  async function getRun(runId){
    const run=await ctx.getRun(id(runId));
    requireThat(run?.id===runId&&run.project===project,'项目与运行不匹配');
    return run;
  }
  const host={...ctx,getRun};
  const deployment=createDeployment({...host,environment:preview?undefined:config?.acceptanceEnvironment});
  const rework=createRework({...host,deployment});
  const acceptance=createAcceptance({...host,deployment,rework});
  async function draftFor(run){
    if(!run.draftId)return;
    const d=await client.call('get_draft',{draftId:run.draftId});
    if(run.draftVersion&&d.draftVersion!==run.draftVersion)return;
    return d.draft;
  }
  async function runs(){
    const {runs}=await client.call('list_runs',{});
    return runs.filter(r=>(preview||!r.simulation&&!r.testOnly)&&(!r.project||r.project===project))
      .sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')));
  }
  async function history({runId,taskId}){
    const current=await getRun(runId);
    requireThat(current.draftId&&Object.hasOwn(current.units||{},id(taskId)),'没有对应任务');
    const draftId=current.draftId;
    const siblings=(await runs()).filter(r=>r.id!==runId&&r.draftId===draftId);
    const items=[current];
    for(const row of siblings)items.push(await getRun(row.id));
    const result=taskHistory(items,{project,draftId,taskId});
    const draft=await draftFor(current).catch(()=>null);
    const briefId=draft?.origin?.briefId;
    if(briefId){
      result.briefId=briefId;
      const brief=await client.call('get_brief',{briefId,summaryOnly:true}).catch(()=>null);
      result.sessionId=brief?.original?.discussion?.id;
    }
    return result;
  }
  async function inspect(name,args){
    const runId=args.runId||(await runs())[0]?.id;
    if(!runId)return {message:'该项目还没有可核对的运行',canMerge:false,canApprove:false};
    const run=await getRun(runId);
    const identity=({candidateSha,revision,planHash,round})=>[candidateSha,revision,planHash,round];
    const original=identity(run);
    const draft=await draftFor(run).catch(()=>null)||{tasks:run.tasks,behaviors:run.planBehaviors,cases:run.caseExpectations};
    const checks=run.mergeChecks||{};
    const review=auditEvidence(run);
    const base=draft.baseSha||checks.baseSha;
    const actual=run.candidateSha&&!preview?await changedFiles(repo,base,run.candidateSha).catch(()=>[]):undefined;
    const scope=verificationScope({draft,changedPaths:actual,config:config||{},platform:run.platform});
    const merged=['merged','already-merged'].includes(run.mergeResult?.status);
    let deploy={status:merged?'等待核对':'尚未合入',verified:false};
    if(name.startsWith('pipeline.deploy.')){
      requireThat(!preview,'预览不可执行部署');
      deploy=await deployment(name.slice('pipeline.'.length),{runId},access);
    }
    // Loading a draft, reading Git and probing a deployment all yield to other
    // clients. Do not return controls or evidence for a superseded candidate.
    const latest=await getRun(runId);
    if(identity(latest).some((value,i)=>value!==original[i])){
      return {runId,title:latest.title,candidateSha:latest.candidateSha,
        message:'版本冲突，候选已变化，请重新核对当前版本。',checks:{state:'待重验',eligible:false},
        canMerge:false,canApprove:false};
    }
    const awaitingChecks=run.candidateSha&&run.round>1&&!run.evidence?.length;
    const stale=review.status==='已过期'||run.mergeResult?.code==='PR_CHANGED';
    const code=run.mergeResult?.code;
    const reason=run.mergeResult?.status==='authorization-required'?'未授权':
      ({REVIEW_REQUIRED:'仓库审批未满足',CI_FAILED:'持续集成未通过',CI_PENDING:'等待持续集成',MERGE_AUTHORIZATION_REQUIRED:'未授权',PR_CHANGED:'PR 已变化'})[code]||code;
    const repairing=run.phase==='develop'&&Object.values(run.units||{}).some(u=>u.repairs>0);
    const repairReason=repairing&&Object.values(run.units||{}).find(u=>u.state!=='PASS'&&u.repairs>0)?.failure?.cases?.[0]?.summary;
    const redStage=run.stageAttempts?.find(a=>a.stage==='tdd-red');
    const device=deviceEvidence(config,run);
    const matched=(!device||device.status==='PASS')&&JSON.stringify(device)===JSON.stringify(deviceEvidence(config,latest));
    const eligibility=matched&&review.eligible&&checks.eligible===true&&!stale;
    const first=(attempts,stage)=>attempts?.filter(a=>a.stage===stage).at(-1)?.result?.checks?.find(c=>c.check==='functional')?.cases;
    const cases=first(run.stageAttempts,'tdd-red')||[];
    const failed=cases.find(c=>c.status==='FAIL');
    const observed=run.evidence?.find(e=>e.check==='functional'&&e.candidateSha===run.candidateSha)?.cases?.find(c=>c.id===failed?.id);
    const summary=c=>({caseId:c?.id,actual:c?.lastAssertion?.observed??c?.observed,status:c?.status});
    return {runId,title:run.title,...(preview&&{message:'隔离预览，不可发布'}),candidateSha:run.candidateSha,scope,checks:{...checks,device,state:stale?'已过期':!matched?'未验证':awaitingChecks?'待重验':review.status,eligible:eligibility},
      review:{...review,eligible:eligibility},red:failed?summary(failed):{status:redStage?.status},green:summary(observed),device,
      pr:{head:run.mergeResult?.observedHead||run.pr?.candidateSha,state:merged?'已合入':run.pr?'等待合入':'尚未创建',
        blocker:run.hold?.message||reason||repairReason||(!matched&&'当前执行环境未满足设备要求')||
          (checks.visual?.status!=='NOT_APPLICABLE'&&checks.visual?.reason)||checks.tdd?.reason||undefined},
      mergeCount:merged?1:0,premergeCount:run.decisions?.filter(d=>!d.automatic&&d.action==='draft_pr').length||0,
      taskState:run.paused?'已暂停':repairing?'返修中':run.phase,
      deploy:{...deploy,sha:deploy.commit,state:deploy.status,canRetry:!!(!preview&&merged&&access.canRun&&config?.acceptanceEnvironment),
        canAccept:deploy.verified===true},canMerge:!!(!preview&&access.canRun&&!merged&&eligibility&&run.mergeBase),
      canApprove:!!(!preview&&access.canRun&&eligibility)};
  }
  function apiTrial(action,args){
    requireThat(preview,'接口试用仅在隔离项目中开放');
    const {randomUUID}=require('node:crypto');
    const db=require('../jobs.cjs').database(require('node:path').join(ctx.state,'studio','api-trials',id(project)),'requests');
    try{
      db.exec('CREATE TABLE IF NOT EXISTS requests(k TEXT PRIMARY KEY,n INTEGER NOT NULL,first TEXT); CREATE TABLE IF NOT EXISTS entries(k TEXT PRIMARY KEY,id TEXT UNIQUE)');
      db.exec('BEGIN IMMEDIATE');
      if(action==='trial.api'){
        const key=randomUUID();
        db.prepare('INSERT INTO requests VALUES(?,0,NULL)').run(key);
        db.exec('COMMIT');
        return {key,requests:0,persisted:0};
      }
      const key=args.key;
      requireThat(typeof key==='string'&&key.length===36,'无效请求编号');
      const history=db.prepare('SELECT n,first FROM requests WHERE k=?').get(key);
      requireThat(history&&(action!=='api.retry'||history.n>0),'请先在此项目发起请求');
      db.prepare('INSERT OR IGNORE INTO entries VALUES(?,?)').run(key,randomUUID());
      const row=db.prepare('SELECT id,count(*) AS count FROM entries WHERE k=?').get(key);
      db.prepare('UPDATE requests SET n=n+1,first=coalesce(first,?) WHERE k=?').run(row.id,key);
      db.exec('COMMIT');
      return {key,id:row.id,requests:history.n+1,persisted:row.count,sameId:history.first===row.id};
    }finally{db.close()}
  }
  async function coverage(){
    // Only the trusted host can provide a verified, commit-bound platform report.
    const report=await ctx.getPlatformEvidence?.(project);
    const covers=platform=>!!report?.candidateSha&&report.project===project&&
      report.rows?.some(row=>row.platform===platform&&row.sha===report.candidateSha&&row.verified===true)===true;
    const mac=covers('darwin'),windows=covers('win32');
    const bridge=await require('./project-ci.cjs').projectChecks(ctx);
    return {mac,windows,complete:mac&&windows,...(bridge?{bridge}:{})};
  }
  return async(name,args)=>{
    if(['trial.api','api.send','api.retry'].includes(name))return apiTrial(name,args);
    if(name==='coverage.audit')return coverage();
    if(name==='task.history')return history(args);
    if(['pipeline.sync','checks.compute','checks.verify','evidence.audit','pipeline.review','pipeline.deploy.verify','pipeline.deploy.retry'].includes(name))
      return inspect(name,args);
    if(name.startsWith('deploy.'))return deployment(name,args,access);
    if(name.startsWith('accept.'))return acceptance(name,args,access);
    if(['repair.get','repair.resume','repair.prepare','repair.verify'].includes(name))return rework(name,args,access);
    throw Error('不支持该项目操作');
  };
}
module.exports={createService};
