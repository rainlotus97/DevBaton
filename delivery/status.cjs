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
