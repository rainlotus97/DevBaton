'use strict';
const {SHA,HASH,revisionFor,requireThat,verifyGate}=require('../protocol.cjs');
const {independentGaps}=require('../agents.cjs');
const {mergeAllowed}=require('../gates.cjs');
const {evaluate}=require('../merge-checks.cjs');
const {settingsFor}=require('../plan.cjs');

// The intent is an authorization for a single outcome, not a project-wide
// permission to publish the backlog. No credentials or code in this object.
function releaseIntent(project,task,grant){
  requireThat(task?.state==='done'&&HASH.test(task.result?.tree||'')&&task.lease?.root===project.directory,
    '未取得可追溯的本地成果');
  const identity={project:project.id,task:task.id,round:task.round,tree:task.result.tree,
    provider:grant.provider,host:grant.host,repository:grant.repo,target:grant.target};
  return {...identity,id:revisionFor(identity),policy:grant.policy,
    authorization:revisionFor([grant.policy,grant.credentialRef,grant.projectId,identity])};
}
function sameIntent(intent,saved){
  return !!saved&&intent.id===saved.id&&intent.authorization===saved.authorization&&saved.selected===true;
}

// Re-evaluate a trusted runner's receipts. The desktop "reviewed" flag, a
// task message and arbitrary PASS labels never authorize publication.
function runnerProof(verification,intent,targetSha){
  const {config,run,store}=verification||{};
  if(!run||!config||!store||run.project!==intent.project||run.baseline?.baseSha!==targetSha||
    !SHA.test(run.candidateSha||'')||!HASH.test(run.revision||'')||!HASH.test(run.planHash||'')||
    run.settings!==settingsFor(config)||run.simulation||!mergeAllowed(run))return;
  const required=run.requiredChecks||[];
  const cfg={...config,modelRoles:run.modelRoles};
  if(!required.includes('review')||!required.includes('functional')||!Array.isArray(run.evidence)||
    verifyGate(run,run.evidence,required).length||
    independentGaps(cfg,required,run.evidence,run,run.agentRoles,verification.localHistory).length||
    run.evidence.some(e=>e.status!=='PASS'||e.findings?.some(f=>f.severity==='blocking')))return;
  const verified=evaluate(config,run,store);
  if(!verified.eligible)return;
  return {candidateSha:run.candidateSha,baseSha:targetSha,runId:run.id,round:run.round,
    revision:run.revision,planHash:run.planHash,checks:required,
    digest:revisionFor([intent.id,run.id,run.planHash,run.round,run.candidateSha,run.evidence,verified])};
}
module.exports={releaseIntent,sameIntent,runnerProof};
