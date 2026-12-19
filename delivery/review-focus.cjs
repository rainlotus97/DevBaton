'use strict';
const {revisionFor,artifactRef,SHA,VERSION}=require('./protocol.cjs');
const {contract,evaluate,ranges}=require('./review-coverage.cjs');

// One-hop continuation only. Never promote a whole REVIEW to a trusted base.
function prior(run,attempt,agent,artifacts){
  const row=attempt?.result?.check, ctx=row?.context;
  if(!attempt||attempt.status!=='REVIEW'||attempt.result?.status!=='REVIEW'||row?.status!=='REVIEW'||
    !Array.isArray(row.findings)||row.version!==VERSION||row.revision!==run.revision||row.platform!==run.platform||row.check!=='review'||
    row.agent!==agent||!SHA.test(row.candidateSha)||attempt.candidateSha!==row.candidateSha||
    row.evidenceGaps?.length!==0||ctx?.role!=='review'||ctx.mode!=='fresh'||ctx.reviewMode!=='full'||
    ctx.resumeRequested!==false||ctx.resumed!==false||!ctx.packetOnly||ctx.coverage?.version!==1)return;
  const fix=run.corrections?.at(-1);
  if(row.candidateSha!==run.candidateSha&&(fix?.previous!==row.candidateSha||fix.candidate!==run.candidateSha))return;
  try{
    const log=artifactRef(row.log);
    if(log.type!=='review/log'||!artifacts.get(log).length)return;
    return {sha:row.candidateSha,log:log.sha256,digest:ctx.coverage.digest,notes:row.findings};
  }catch{return}
}

// Retain only entire byte-identical Git sections whose original findings still
// verify. A new model decision on all goals, risk areas and open disputes is
// required. Never carry partial sections, unlocated blockers or test verdicts.
function focus(request,files,current,original){
  const parent=request.deliveryHistory?.priorAudit;
  if(!parent||!original||!current||!files.length)return;
  function sections(raw){
    const map=new Map();
    for(const part of raw.split(/(?=^diff --git )/m)){
      const name=/^diff --git a\/([\w./-]+) b\/\1\n/.exec(part)?.[1];
      if(!name||map.has(name)||/^Binary files /m.test(part))return;
      map.set(name,part);
    }
    return map;
  }
  const a=sections(original),b=sections(current);
  if(!a||!b||b.size!==files.length||files.some(p=>!b.has(p))||[...a.keys()].some(p=>!b.has(p)))return;
  const old=new Map(),anchors=ranges(original,old);
  const spec=contract(request,anchors,'full').spec;
  const audit=evaluate(spec,parent.notes,old);
  if(audit.digest!==parent.digest||audit.missing.some(m=>!m.startsWith('改动行 ')))return;
  const blockers=parent.notes.filter(n=>n.severity==='blocking');
  if(!blockers.length||blockers.some(n=>!a.has(n.path)))return;
  const keep=[],inspect=[];
  for(const f of files){
    if(a.get(f)===b.get(f)&&!audit.missing.includes('改动行 '+f)&&!blockers.some(n=>n.path===f))keep.push(f);
    else inspect.push(f);
  }
  if(!keep.length||!inspect.length)return;
  const kept=new Set(keep);
  const citations=audit.citations.filter(([name])=>kept.has(name));
  if(citations.length!==keep.length)return;
  return {files:inspect,citations,patch:inspect.map(p=>b.get(p)).join(''),blockers,
    reused:{sha:parent.sha,log:parent.log,digest:parent.digest,paths:keep,notesHash:revisionFor(parent.notes)}};
}
module.exports={prior,focus};
