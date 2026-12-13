'use strict';
const {requireThat,revisionFor}=require('./protocol.cjs');
const {git,commitExists}=require('./git.cjs');
const {snapshot}=require('./model-store.cjs');
const {settingsFor}=require('./plan.cjs');

// An operator correction is a new immutable commit, not a rewrite of the
// rejected candidate. Keep its review and require every gate again.
async function localRepair(config,run,previous,candidate) {
  requireThat(run.profile==='local' && !run.testOnly && !run.autoDraftPR && !run.decision && !run.pr &&
    run.paused && !Object.keys(run.jobs).length && run.phase==='review' && run.hold?.stage==='review' &&
    run.hold.result?.status==='FAIL' && run.candidateSha===previous && run.settings===settingsFor(config),
    'Only a paused local review can accept a follow-up commit');
  const needsPreflight=!!(run.qualityChecks?.length && run.qualityChecks.some(name=>
    !(run.preflightEvidence||[]).some(e=>e.check===name && e.status==='PASS' && e.candidateSha===run.baseline?.baseSha)));
  requireThat(run.attempts+2+(needsPreflight?1:0)<=run.policy.maxAttempts,'Insufficient verification budget');
  const files=await correctionFiles(config,run,previous,candidate);
  const modelRoles=snapshot(config);
  const planHash=revisionFor([run.id,run.planHash,run.round,run.settings,previous,candidate,files,modelRoles||null]);
  return {previous,candidate,files,modelRoles,planHash,needsPreflight};
}
async function correctionFiles(config,run,previous,candidate) {
  await commitExists(config.repo,candidate);
  requireThat(await git(config.repo,['show','-s','--format=%P',candidate])===previous,'Expected a direct follow-up commit');
  const files=(await git(config.repo,['diff','--name-only','--no-renames','-z',previous,candidate],undefined,true)).split('\0').filter(Boolean);
  const paths=run.baseline.tasks.flatMap(t=>t.paths);
  requireThat(files.length && files.every(file=>paths.some(p=>file===p||file.startsWith(p+'/'))),'Correction exceeds approved scope');
  return files;
}
module.exports={localRepair,correctionFiles};
