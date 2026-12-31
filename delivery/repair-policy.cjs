'use strict';
const {revisionFor} = require('./protocol.cjs');

// Decide the entire batch before touching a candidate, any unit or its repair counter.
function routeFailures(run, stage, result) {
  const stop = (code, message) => ({code, message});
  const checks = result.checks || [];
  if (checks.some(c => c.check === 'qa' && c.status === 'FAIL' && (c.assessments?.length || !c.cases?.length)) &&
      checks.some(c => c.check === 'functional' && c.status === 'PASS')) {
    return stop('QA_DISAGREEMENT','黑盒已通过，独立 QA 有异议。保留提交，请核对争议用例。');
  }
  if (run.profile === 'candidate' || run.testOnly || run.retesting || result.status !== 'FAIL' ||
      !['test','review'].includes(stage)) return null;
  const groups = new Map(), signatures = new Set();
  const ambiguous = () => stop('REPAIR_UNASSIGNED','无法确定唯一责任任务，已保留提交。');
  function add(owner, kind, row, key) {
    if (!run.units[owner] || run.units[owner].state !== 'PASS') return false;
    if (!groups.has(owner)) groups.set(owner,{status:'FAIL',source:stage,cases:[],findings:[]});
    groups.get(owner)[kind].push(row);
    signatures.add(revisionFor([stage,owner,key]));
    return true;
  }
  if (stage === 'review') {
    for (const f of result.findings || []) {
      if (f.severity !== 'blocking') continue;
      const owners = run.baseline.tasks.filter(t => f.path ?
        t.paths.some(p => f.path === p || f.path.startsWith(p+'/')) :
        f.behavior && t.behaviors.includes(f.behavior));
      const summary = String(f.summary || '').toLowerCase().replace(/\s+/g,' ').trim();
      if (owners.length !== 1 || !add(owners[0].id,'findings',f,[f.path,f.behavior,summary])) return ambiguous();
    }
  } else {
    const { classifyTestFailure } = require('./verify/test-dev.cjs');
    for (const check of checks) {
      if (check.status === 'PASS') continue;
      if (check.status !== 'FAIL') return null;
      const failed = (check.cases || []).filter(c => c.status === 'FAIL');
      if (!failed.length) return null;
      for (const c of failed) {
        const valueMismatch = (c.action === 'text' || c.action === 'value' || (c.control?.unique && ['checked','enabled','selected'].includes(c.action))) &&
          typeof c.observed === 'string' && typeof c.expected === 'string' &&
          !/^(未找到|控件不可见|同 ID)/.test(c.observed);
        if (c.timeout && !valueMismatch) return stop('TEST_TIMEOUT','同一用例复测仍超时，已停止重试，请检查测试环境。');
        const spec = run.baseline.cases.find(item => item.id === c.id);
        const verdict=run.mergeChecks;
        const confirmed=verdict?.visual?.reproduced===true && verdict.visual.status==='FAIL' &&
          verdict.visual.check===check.check && verdict.visual.owner===spec?.owner &&
          verdict.candidateSha===run.candidateSha && verdict.round===run.round && verdict.revision===run.revision;
        const triage = confirmed ? {kind:'app_bug'} : classifyTestFailure({...c,summary:c.summary||check.summary});
        if(!['app_bug','test_script'].includes(triage.kind) && (run.workflowSnapshot || triage.kind!=='unknown'))
          return {...stop('DIAGNOSE_'+triage.kind.toUpperCase(),triage.reason),
            signatures:[revisionFor([check.check,c.id,c.step,c.testId,triage.kind])],ownerRole:'diagnose'};
        const enriched = {
          ...c,
          failureKind: triage.kind,
          ownerRole: triage.kind === 'test_script' ? 'test-dev' : 'developer',
          summary: confirmed ? verdict.visual.reason : c.summary || check.summary
        };
        if (!spec || (check.check !== 'qa' && spec.check !== check.check) ||
            !add(spec.owner, 'cases', enriched, [check.check, c.id, c.step, c.testId])) return ambiguous();
      }
    }
  }
  if (!groups.size) return null;
  if ([...signatures].some(id=>(run.repairBatches||[]).filter(batch=>batch.signatures.includes(id)).length >=
      (run.workflowSnapshot?.repair.sameDefectRepairs??1)))
    return stop('REPEATED_DEFECT','同一问题返修后仍未通过，已停止重复派发。');
  const affected = new Set(groups.keys()), reused = [];
  const fullChecks = ['functional','qa','review'].every(c => run.requiredChecks.includes(c));
  for (const key of run.order) {
    const task = run.baseline.tasks.find(t => t.id === key);
    const unit = run.units[key];
    if (groups.has(key) && unit.repairs >= run.policy.maxRepairs)
      return stop('REPAIR_LIMIT',key+' 已达返修上限。');
    if (!task.dependsOn?.some(d => affected.has(d))) continue;
    affected.add(key);
    // The integration worker replays each single-parent contribution in DAG order.
    // Never reuse approval, test results or a previous candidate.
    if (!groups.has(key) && fullChecks && unit.state === 'PASS' && unit.inputSha && unit.commit &&
        unit.commit !== unit.inputSha && unit.attempts.at(-1)?.result?.status === 'PASS') reused.push(key);
  }
  const needed = affected.size - reused.length + 2 + Number(run.requiredChecks.includes('review')) + Number(!!run.autoDraftPR);
  const remaining = run.policy.maxAttempts - run.attempts;
  if (remaining < needed || Date.now() >= run.deadline)
    return {...stop('REPAIR_BUDGET','返修和复验至少需 '+needed+' 次派发，剩余 '+remaining+' 次。已保留原提交。'),needed,remaining};
  return {groups, reused, needed, signatures:[...signatures]};
}
module.exports={routeFailures};
