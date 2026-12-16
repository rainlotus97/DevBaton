import type { DraftSummary, RunSummary } from '../types';
import { classifyDeliveryStatus } from './i18n';

// A completed revision settles only that revision. An ongoing delivery still
// owns its draft. Test-only runs never consume a delivery draft.
export function draftState(draft: DraftSummary, deliveries: RunSummary[]) {
  const related = deliveries.filter(r => r.draftId === draft.id);
  const run = related.find(r => r.phase !== 'complete') ||
    related.find(r => r.draftVersion === draft.version) || null;
  const status = classifyDeliveryStatus(draft, run);
  return { run, status, settled: status === 'DONE' || status === 'ARCHIVED' };
}

export function homeFocus(runs: RunSummary[], drafts: DraftSummary[]) {
  const deliveries = runs.filter(r => !r.testOnly && r.profile !== 'candidate');
  const active = deliveries.filter(r => r.phase !== 'complete' && !r.simulation);
  const run = active.find(r => r.phase === 'awaiting_acceptance' || r.phase === 'manual') ||
    active.find(r => r.paused || r.reason) || active[0] || null;
  const draft = run
    ? drafts.find(d => d.id === run.draftId && d.version === run.draftVersion)
    : drafts.find(d => draftState(d, deliveries).status === 'PENDING');
  return { run, draft, deliveries };
}
