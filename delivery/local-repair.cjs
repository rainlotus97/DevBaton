'use strict';
const {requireThat,revisionFor}=require('./protocol.cjs');
const {git,commitExists}=require('./git.cjs');
const {snapshot}=require('./model-store.cjs');
const {settingsFor}=require('./plan.cjs');

// An operator correction is a new immutable commit, not a rewrite of the
// rejected candidate. Keep its review and require every gate again.
async function localRepair(config,run,previous,candidate) {
  // Legacy desktop handoffs keep the historical delivery profile, but are
  // restricted to local acceptance even after all independent gates pass.
  const localHandoff=run.profile==='delivery' && run.legacyLocalOnly===true &&
    run.sessionMode===false && !run.workflowSnapshot && !run.prAuthorization;
  const disputedQA=run.phase==='test' && run.hold?.stage==='test' && run.hold.code==='QA_DISAGREEMENT' &&
    run.evidence?.some(e=>e.check==='functional' && e.status==='PASS' && e.candidateSha===previous) &&
    run.evidence.some(e=>e.check==='qa' && e.status==='FAIL' && e.candidateSha===previous);
  requireThat((run.profile==='local' || localHandoff) && !run.testOnly && !run.autoDraftPR && !run.decision && !run.pr &&
    run.paused && !Object.keys(run.jobs).length && ((run.phase==='review' && run.hold?.stage==='review') || disputedQA) &&
    run.hold.result?.status==='FAIL' && run.candidateSha===previous && run.settings===settingsFor(config),
    'Only a paused local review or QA dispute can accept a follow-up commit');
  const needsPreflight=!!(run.qualityChecks?.length && run.qualityChecks.some(name=>
    !(run.preflightEvidence||[]).some(e=>e.check===name && e.status==='PASS' && e.candidateSha===run.baseline?.baseSha)));
  requireThat(run.attempts+2+(needsPreflight?1:0)<=run.policy.maxAttempts,'Insufficient verification budget');
  const files=await correctionFiles(config,run,previous,candidate,localHandoff);
  const modelRoles=snapshot(config);
  const planHash=revisionFor([run.id,run.planHash,run.round,run.settings,previous,candidate,files,modelRoles||null]);
  return {previous,candidate,files,modelRoles,planHash,needsPreflight};
}
async function correctionFiles(config,run,previous,candidate,allowSeries=false) {
  await commitExists(config.repo,candidate);
  const paths=run.baseline.tasks.flatMap(t=>t.paths);
  async function scopedFiles(from,to) {
    const raw=await git(config.repo,['diff','--name-only','--no-renames','-z',from,to,'--'],undefined,true);
    // runProcess keeps only the tail of oversized stdout.
    requireThat(raw.length < 2**20,'Correction file list too large to verify');
    const files=raw.split('\0').filter(Boolean);
    requireThat(files.every(file=>paths.some(p=>file===p||file.startsWith(p+'/'))),'Correction exceeds approved scope');
    return files;
  }
  const parent=await git(config.repo,['show','-s','--format=%P',candidate]);
  if(parent!==previous) {
    requireThat(allowSeries && previous!==candidate,'Expected a direct follow-up commit');
    await commitExists(config.repo,previous);
    // A desktop session may make separate evidence and source commits.
    // Verify the whole linear chain, including changes reverted later.
    const rows=await git(config.repo,['rev-list','--parents','--max-count=32',previous+'..'+candidate]);
    let current=candidate;
    for(const row of rows.split('\n')) {
      const [child,base,merge]=row.split(' ');
      requireThat(child===current && base && !merge,'Expected a linear correction');
      await scopedFiles(base,child);
      current=base;
    }
    requireThat(current===previous,'Expected a linear correction of at most 32 commits');
  }
  const files=await scopedFiles(previous,candidate);
  requireThat(files.length,'Correction exceeds approved scope or contains no changes');
  return files;
}
module.exports={localRepair,correctionFiles};
