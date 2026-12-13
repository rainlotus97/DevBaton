'use strict';
const {requireThat} = require('./protocol.cjs');
function repairGroups(run, sha, outstanding=[]) {
  requireThat(run.paused && ['test','review'].includes(run.phase) && !run.testOnly &&
    run.profile==='local' && !Object.keys(run.jobs).length && run.candidateSha===sha &&
    run.hold?.stage===run.phase && run.hold.result?.status==='FAIL','No matching failed local review');
  const groups=new Map();
  const findings=run.phase==='review'?run.hold.result.findings:outstanding.map(({round,index})=>{
    const review=run.stageAttempts.find(s=>s.round===round && s.stage==='review' && s.status==='FAIL');
    const finding=review?.result?.findings?.[index];
    requireThat(finding?.severity==='blocking','Missing review finding');
    return finding;
  });
  for(const finding of findings.filter(x=>x.severity==='blocking')){
    let tasks=run.baseline.tasks.filter(t=>t.paths.some(p=>finding.path===p || finding.path?.startsWith(p+'/')));
    if(!tasks.length && finding.behavior) tasks=run.baseline.tasks.filter(t=>t.behaviors.includes(finding.behavior));
    requireThat(tasks.length===1,'Review needs manual ownership');
    const id=tasks[0].id;
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(finding);
  }
  requireThat(groups.size>0,'No review blockers');
  const affected=new Set(groups.keys()), reused=[];
  for(const id of run.order){
    const task=run.baseline.tasks.find(t=>t.id===id);
    if(groups.has(id))requireThat(run.units[id].repairs<run.policy.maxRepairs,'Repair limit: '+id);
    if(task.dependsOn?.some(dep=>affected.has(dep))){
      affected.add(id);
      const unit=run.units?.[id];
      if(!groups.has(id) && unit?.state==='PASS' && unit.inputSha && unit.commit &&
          unit.commit!==unit.inputSha && unit.attempts?.at(-1)?.result?.status==='PASS'){
        reused.push(id);
      }
    }
  }
  requireThat(run.attempts+affected.size-reused.length+3<=run.policy.maxAttempts,'Insufficient attempts for repair, integration, test and review');
  groups.reused=reused;
  return groups;
}
module.exports={repairGroups};
