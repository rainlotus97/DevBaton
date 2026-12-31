'use strict';

const DELIVERY_STATUS = Object.freeze({
  DRAFTING: 'DRAFTING',
  PENDING: 'PENDING',
  SCHEDULED: 'SCHEDULED',
  IN_PROGRESS: 'IN_PROGRESS',
  PAUSED: 'PAUSED',
  AWAITING_ACCEPTANCE: 'AWAITING_ACCEPTANCE',
  DONE: 'DONE',
  ARCHIVED: 'ARCHIVED'
});

const DELIVERY_STATUS_LABELS = Object.freeze({
  DRAFTING: '规划中',
  PENDING: '待执行',
  SCHEDULED: '已预约',
  IN_PROGRESS: '执行中',
  PAUSED: '已暂停',
  AWAITING_ACCEPTANCE: '待验收',
  DONE: '已交付',
  ARCHIVED: '已归档'
});

function classifyRunStatus(run) {
  if (!run) return DELIVERY_STATUS.PENDING;
  if (run.phase === 'complete') {
    const isArchived = run.decision?.action === 'closed' || !!run.closed || !!run.decision?.manual || !!run.manualAccepted;
    return isArchived ? DELIVERY_STATUS.ARCHIVED : DELIVERY_STATUS.DONE;
  }
  if (run.phase === 'manual' && run.manual?.localOnly && run.manual.checkStatus !== 'PASS') return DELIVERY_STATUS.PAUSED;
  if (run.phase === 'awaiting_acceptance' || run.phase === 'manual') {
    return DELIVERY_STATUS.AWAITING_ACCEPTANCE;
  }
  if (run.paused || run.hold || run.reason || run.waiting?.manual?.length) {
    return DELIVERY_STATUS.PAUSED;
  }
  if (run.waiting?.scheduled?.length) {
    return DELIVERY_STATUS.SCHEDULED;
  }
  return DELIVERY_STATUS.IN_PROGRESS;
}

function classifyDeliveryItem(draft, latestRun) {
  if (latestRun && (latestRun.phase !== 'complete' || (draft && latestRun.draftVersion === draft.version))) {
    return classifyRunStatus(latestRun);
  }
  if (draft) return DELIVERY_STATUS.PENDING;
  return DELIVERY_STATUS.DRAFTING;
}

// Waiting for a commit is a substate, not a new lifecycle phase.
function waitingForCandidate(run) {
  const units = Object.values(run.units || {});
  return !!run.sessionMode && run.phase === 'develop' &&
    classifyRunStatus(run) === DELIVERY_STATUS.IN_PROGRESS &&
    units.length > 0 && units.every(unit => unit.state === 'PASS');
}

module.exports = {
  waitingForCandidate,
  DELIVERY_STATUS,
  DELIVERY_STATUS_LABELS,
  classifyRunStatus,
  classifyDeliveryItem
};

// Public projection only. A matching source is not a deployment or acceptance grant.
// Never expose the private executor checkpoint or its credentials to the workbench.
function taskHistory(runs,{project,draftId,taskId}) {
  if (![project,draftId,taskId].every(k=>typeof k==='string'&&k.length)) throw Error('Missing task scope');
  const snapshots=new Map();
  for(const run of runs) {
    if(!run?.id || run.project!==project || run.draftId!==draftId || !Object.hasOwn(run.units||{},taskId))continue;
    const round=Number.isSafeInteger(run.round)&&run.round>0?run.round:1;
    const key=JSON.stringify([run.id,round]);
    const prev=snapshots.get(key);
    if(prev&&(prev.updatedAt||'')>=(run.updatedAt||''))continue;
    const dep=run.deployment, candidate=run.candidateSha;
    const build=dep?.build==null?null:String(dep.build);
    const verifiedSource=!!build&&/^[a-f0-9]{40}$/.test(candidate)&&dep.sourceSha===candidate&&
      /^[a-f0-9]{40}$/.test(dep.commit);
    snapshots.set(key,{runId:run.id,draftVersion:run.draftVersion,round,updatedAt:run.updatedAt,
      attemptIds:(run.units[taskId]?.attempts||[]).map(a=>a.id).filter(Boolean),
      candidate,pr:run.pr?.number,build,commit:dep?.commit,verifiedSource,
      checks:(run.evidence||[]).map(e=>({check:e.check,status:candidate&&e.candidateSha===candidate?e.status:'UNVERIFIED'}))});
  }
  const rounds=[...snapshots.values()].sort((a,b)=>a.round-b.round||
    String(a.updatedAt||'').localeCompare(String(b.updatedAt||''))||a.runId.localeCompare(b.runId));
  return {project,draftId,taskId,rounds,current:rounds.at(-1)?.round??null};
}
module.exports.taskHistory=taskHistory;
