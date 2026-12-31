'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {revisionFor}=require('../protocol.cjs');

// Read only the fields required by the board. No feedback, evidence blobs,
// session IDs or approval rights flow back into the scheduler.
function decisionsFor({repo,state,project}){
  if(!repo||!state||!project||!fs.existsSync(repo))return ()=>undefined;
  const root=path.join(state,'studio',revisionFor([project,fs.realpathSync(repo)]));
  function read(name,sql){
    const file=path.join(root,name+'.sqlite');
    if(!fs.existsSync(file))return [];
    const db=new DatabaseSync(file,{readOnly:true});
    try{
      db.exec('PRAGMA busy_timeout = 1000');
      return db.prepare(sql).all();
    }finally{db.close()}
  }
  const groups=new Map(),replaced=new Set();
  try{
    for(const row of read('acceptance',`SELECT task,scope,receipt,
        body->>'runId' AS runId, body->>'round' AS round, body->>'decisionId' AS decisionId,
        body->>'$.evidence.commit' AS sha, body->>'$.evidence.sourceSha' AS source,
        body->>'$.evidence.pr' AS pr, body->>'status' AS status
        FROM trials WHERE body->>'decisionId' IS NOT NULL ORDER BY rowid`)){
      if(!groups.has(row.runId))groups.set(row.runId,[]);
      groups.get(row.runId).push(row);
    }
    if(groups.size)for(const row of read('rework',`SELECT k,body->>'$.evidence.receipt' AS receipt FROM repairs
      WHERE body->>'status'='已合入' AND body->>'repairRunId' IS NOT NULL`))replaced.add(row.k+':'+row.receipt);
  }catch{
    // An unavailable registry never counts as acceptance.
    return ()=>undefined;
  }
  return run=>{
    if(!groups.has(run.id)||!['merged','already-merged'].includes(run.mergeResult?.status))return;
    const result={total:Object.keys(run.units||{}).length,archived:0,returned:[],replaced:0};
    for(const r of groups.get(run.id)){
      if(r.round!==run.round||r.sha!==run.mergeResult.sha||r.source!==run.candidateSha||r.pr!==run.pr?.number||
         !Object.hasOwn(run.units||{},r.task)||r.scope!==revisionFor([project,run.draftId||run.id,r.task]))continue;
      if(r.status==='已归档')result.archived++;
      else if(replaced.has(revisionFor([run.id,r.task,r.decisionId])+':'+r.receipt))result.replaced++;
      else result.returned.push(r.task);
    }
    return result.archived||result.replaced||result.returned.length?result:undefined;
  };
}
module.exports={decisionsFor};
