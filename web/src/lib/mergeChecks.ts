import type { RunDetail, MergeCheck } from '../types';
import { bi } from './i18n';

export function currentChecks(run?:RunDetail) {
  const gate=run?.mergeChecks;
  if(!run || !gate || gate.candidateSha!==run.candidateSha || gate.revision!==run.revision ||
    gate.round!==run.round || (run.gitHandoff?.baseSha && run.gitHandoff.baseSha!==gate.baseSha)) return;
  return gate;
}

export function verdict(check:MergeCheck) {
  if(check.status==='PASS') return bi('通过','Passed');
  if(check.status==='NOT_APPLICABLE') return bi('不适用','Not applicable');
  if(check.status==='FAIL') return bi('未通过','Failed');
  return check.status==='PENDING' ? bi('等待','Pending') : bi('未核验','Unverified');
}

export function mergeState(run:RunDetail) {
  const checks=currentChecks(run);
  if(['merged','already-merged'].includes(run.mergeResult?.status || '')) return bi('已合入','Merged');
  if(!checks?.eligible) return bi('禁止自动合入','Auto-merge blocked');
  if(run.mergeResult?.status==='waiting') return bi('等待 PR 就绪、审批与 CI','Waiting for ready PR, reviews and CI');
  if(run.mergeBase) return bi('等待合入授权','Awaiting merge approval');
  if(run.phase==='complete') return bi('未开放自动合入','Auto-merge unavailable');
  return bi('适用检查通过','Applicable checks passed');
}
