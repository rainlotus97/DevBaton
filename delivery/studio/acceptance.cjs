'use strict';
const fs=require('node:fs'),path=require('node:path');
const {database}=require('../jobs.cjs');
const {requireThat,revisionFor,HASH,SHA,PLATFORMS,id}=require('../protocol.cjs');
const {auditEvidence}=require('./independent-review.cjs');
const {publicText}=require('./sessions.cjs');

// The iframe event is only a notification. Verify the actual exercise at the
// trusted environment before crediting it to a build.
async function observed(env){
  const url=new URL(env.url);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port)return false;
  try{
    const response=await fetch(url.origin+'/trial?receipt='+env.receipt,
      {cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!response.ok)return false;
    const record=await response.json();
    return record.receipt===env.receipt&&record.build===env.build&&record.completed===true;
  }catch{return false}
}

// A waiting run needs a read-only projection, not a new trial or an inferred
// approval. Show the evidence actually linked to this candidate and task.
function overview(run,tasks,taskId,preview){
  const units=Object.values(run.units||{});
  const rows=run.evidence||[];
  const audit=auditEvidence(run);
  const verified=SHA.test(run.candidateSha)&&HASH.test(run.revision)&&PLATFORMS.includes(run.platform);
  const code=status=>({'缺失':'NOT_RUN','通过':verified?'PASS':'INVALID','未通过':'FAIL',
    '损坏':'INVALID','冲突':'CONFLICT','已过期':'STALE','不适用':'NOT_APPLICABLE'})[status]||'PENDING';
  const checkNames=new Set([...(run.requiredChecks||[]),...rows.map(r=>r.check)]);
  const checks=audit.checks.filter(r=>checkNames.has(r.check)||r.status==='不适用')
    .map(r=>({name:r.check,status:code(r.status)}));
  const cases=(run.caseExpectations||run.baseline?.cases||[])
    .filter(c=>!taskId||c.owner===taskId||(!c.owner&&tasks.length===1))
    .map(c=>{
      const check=checks.find(row=>row.name===c.check);
      const proof=rows.filter(r=>r.check===c.check).flatMap(r=>r.cases||[]).filter(r=>r.id===c.id);
      const status=!check?'NOT_RUN':!['PASS','FAIL'].includes(check.status)?check.status:
        proof.length>1?'CONFLICT':!proof.length?'NOT_RUN':proof[0].status;
      return {id:c.id,expected:publicText(c.expected||'').slice(0,220),status};
    });
  const merge=run.mergeResult;
  const merged=['merged','already-merged'].includes(merge?.status)&&SHA.test(merge.sha)&&
    Number.isSafeInteger(run.pr?.number)&&run.pr.number>0&&Number.isSafeInteger(run.round)&&run.round>0&&run.pr.candidateSha===run.candidateSha&&SHA.test(run.candidateSha);
  const title=tasks.find(t=>t.id===taskId)?.title||run.title;
  const blocker=run.hold?.message||({REVIEW_REQUIRED:'仓库还需要独立审批',CI_PENDING:'仓库检查尚未完成',
    CI_FAILED:'仓库检查未通过',PR_CHANGED:'分支提交已变化，需要重新验证',
    MERGE_AUTHORIZATION_REQUIRED:'本轮没有合入授权'})[merge?.code]||run.reason;
  return {title:title&&publicText(title).slice(0,160),phase:run.phase,paused:!!run.paused,
    done:units.filter(u=>u.state==='PASS').length,total:units.length,preview:!!preview,
    candidate:SHA.test(run.candidateSha)?run.candidateSha:undefined,
    pr:run.pr?.number,merged,blocker:blocker&&publicText(blocker).slice(0,250),
    checks,cases:cases.slice(0,80),caseCount:cases.length};
}

function createAcceptance({state,repo,project,getRun,deployment,rework,verifyTrial=observed,preview}){
  const directory=path.join(state,'studio',revisionFor([project,fs.realpathSync(repo)]));
  function local(fn){
    const db=database(directory,'acceptance');
    try{
      db.exec('CREATE TABLE IF NOT EXISTS trials(receipt TEXT,task TEXT,scope TEXT,body TEXT NOT NULL, PRIMARY KEY(receipt,task))');
      db.exec('BEGIN IMMEDIATE');
      const result=fn(db);db.exec('COMMIT');return result;
    }finally{db.close()}
  }
  function view(row){
    const {runId,taskId,status,evidence,receipt,version,trial,previous,round,archive,repair,decisionId}=row;
    return {runId,taskId,status,receipt,version,trial,previous,archive,repair,decisionId,
      verified:true,evidence,round:row.trialRound??row.round,build:evidence.build};
  }
  const rows=(db,scope)=>db.prepare('SELECT body FROM trials WHERE scope=? ORDER BY rowid').all(scope).map(r=>JSON.parse(r.body));
  const persist=(db,row)=>db.prepare('UPDATE trials SET body=? WHERE receipt=? AND task=?').run(JSON.stringify(row),row.receipt,row.taskId);
  const pending=new Map();
  async function deliver(row,access){
    const {runId,taskId,decisionId,receipt,note}=row;
    const repair=await rework('repair.return',{runId,taskId,decisionId,receipt,note},access);
    const saved={...row,repair,status:'已打回'};
    local(db=>persist(db,saved));
    return view(saved);
  }
  return async(action,args,access={})=>{
    requireThat(['accept.open','accept.trial','accept.confirm','accept.return','accept.archive','accept.history'].includes(action),'未知验收操作');
    const read=['accept.open','accept.archive','accept.history'].includes(action);
    requireThat(read||access.canRun===true&&access.actor,'无验收权限');
    const runId=id(args.runId),run=await getRun(runId);
    requireThat(run?.id===runId&&run.project===project,'验收项目不符');
    const tasks=Object.keys(run.units||{}).map(id=>({id,title:publicText(run.tasks?.find(t=>t.id===id)?.title||id).slice(0,160)}));
    if(action==='accept.history')return local(db=>tasks.flatMap(({id:task})=>
      rows(db,revisionFor([project,run.draftId||runId,task])).filter(r=>r.runId===runId&&r.archive)
        .map(r=>({taskId:task,receipt:r.receipt,build:r.archive.build,at:r.archive.at,round:r.trialRound??r.round,
          actor:r.archive.actor,digest:r.evidence.digest,commit:r.evidence.commit,pr:r.evidence.pr}))));
    const taskId=args.taskId||(tasks.length===1?tasks[0].id:undefined);
    if(taskId||!read)requireThat(Object.hasOwn(run.units||{},taskId),'未知任务');
    const summary=read?overview(run,tasks,taskId,preview):undefined;
    const unavailable=status=>({runId,verified:false,status,summary});
    const scope=taskId&&revisionFor([project,run.draftId||runId,taskId]);
    if(action==='accept.archive'){
      const archived=local(db=>(taskId?[{id:taskId}]:tasks).flatMap(t=>
        rows(db,revisionFor([project,run.draftId||runId,t.id])).reverse().filter(r=>r.archive&&r.runId===runId&&
          (!args.receipt||r.receipt===args.receipt))).filter((r,i,list)=>list.findIndex(x=>x.taskId===r.taskId)===i));
      if(!archived.length)return unavailable('暂无归档');
      if(archived.length===1)return view(archived[0]);
      return {...unavailable('选择归档'),tasks:tasks.filter(t=>archived.some(r=>r.taskId===t.id))};
    }
    let env;
    try { env=await deployment('deploy.verify',{runId},access); }
    catch(error){
      if(!read)throw error;
      return unavailable(summary.merged?'部署核对失败':'尚未合入');
    }
    if(!env.verified)return unavailable(env.status);
    const {receipt,round,build,commit,sourceSha,digest,smoke,pr,environment}=env;
    requireThat(HASH.test(receipt)&&env.project===project&&env.runId===runId&&round===run.round&&
      run.candidateSha===sourceSha&&commit===run.mergeResult?.sha&&pr===run.pr?.number&&smoke==='通过','构建版本不符');
    if(!taskId&&read)return tasks.length?{...unavailable('构建已就绪'),tasks,build}:unavailable('暂无任务');
    requireThat(read||receipt===args.receipt,'版本冲突');
    const evidence={build,commit,sourceSha,digest,smoke,pr,environment};
    if(action==='accept.trial')requireThat(await verifyTrial(env)===true,'未收到当前构建的实际体验记录');
    const next=local(db=>{
      const history=rows(db,scope);
      let row=history.find(r=>r.receipt===receipt);
      if(!row){
        requireThat(action==='accept.open'&&!history.some(r=>r.runId===runId&&r.round>=round),'版本冲突');
        row={receipt,taskId,runId,version:1,round,evidence,trial:false,status:'待体验',
          trialRound:history.length+1,previous:history.filter(r=>r.note).at(-1)?.note};
        db.prepare('INSERT INTO trials VALUES (?,?,?,?)').run(receipt,taskId,scope,JSON.stringify(row));
      }
      if(read){
        requireThat(!history.length||row.receipt===history.at(-1).receipt||!history.includes(row),'旧版本已失效');
        return row;
      }
      requireThat(history.at(-1)?.receipt===receipt,'版本冲突');
      const note=typeof args.note==='string'?args.note.trim():'';
      if(row.decisionId){
        requireThat(action==='accept.return'&&row.note===note&&row.actor===access.actor,'决定冲突');
        return row;
      }
      if(action==='accept.trial'&&row.trial&&row.actor===access.actor)return row;
      requireThat(row.version===args.version,'决定冲突');
      row.version++;
      const at=new Date().toISOString();
      if(action==='accept.trial'){
        row.trial=true;row.actor=access.actor;row.trialAt=at;row.status='已体验';
      }else{
        row.decisionId='decision-'+revisionFor([receipt,taskId,action]).slice(0,32);
        if(action==='accept.confirm'){
          requireThat(row.trial&&row.actor===access.actor,'请先完成体验');
          row.status='已归档';
          row.archive={build,evidence,actor:access.actor,at,trialAt:row.trialAt,rounds:history.length,
            originalPr:history[0].evidence.pr,revision:run.revision,planHash:run.planHash,
            checks:run.evidence||[],cases:run.caseExpectations||[],history:history.map(r=>({
              decisionId:r.decisionId,build:r.evidence.build,feedback:r.note,receipt:r.receipt}))};
        }else{
          requireThat(note&&note.length<=8192&&note===publicText(note),'请填写有效反馈');
          row.status='反馈待同步';row.note=note;row.actor=access.actor;row.returnedAt=at;
        }
      }
      persist(db,row);
      return row;
    });
    if(next.status==='反馈待同步'&&action==='accept.return'){
      const key=next.decisionId;
      if(!pending.has(key))pending.set(key,deliver(next,access).finally(()=>pending.delete(key)));
      return pending.get(key);
    }
    const result=view(next);
    if(next.trial&&!next.decisionId&&next.actor!==access.actor){
      result.trial=false;result.status='待体验';
    }
    return {...result,url:env.url,...(summary&&{summary})};
  };
}
module.exports={createAcceptance};
