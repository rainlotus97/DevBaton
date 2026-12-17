'use strict';

const { estimateTokenCost } = require('./cost.cjs');
const { promptHistory, summarizeTokens } = require('../context.cjs');

function aggregateTokenSummary(run) {
  const summary=run?.tokenSummary || summarizeTokens(promptHistory(run||{}));
  const costs=estimateTokenCost(summary);
  let {input,output,cached,total}=costs;
  if(!total) for(const session of run?.sessions || []){
    const item=estimateTokenCost(session.tokenSummary);
    input+=item.input; output+=item.output; cached+=item.cached; total+=item.total;
  }
  return { input, output, cached, total: total || input + output };
}

function summarizeBlockers(run) {
  const blockers = [];
  if(run?.hold?.message)blockers.push(run.hold.message);
  if (run?.pause?.reason) blockers.push(run.pause.reason);
  if (run?.stop?.message) blockers.push(run.stop.message);
  if (run?.lastError) blockers.push(run.lastError);
  for (const row of run?.evidence || run?.checks || []) {
    if (row?.status !== 'PASS' && row?.summary) blockers.push(`${row.check}: ${row.summary}`);
  }
  return blockers.slice(0, 5);
}

function buildRunDigest(run, config = {}) {
  const tasks = Array.isArray(run?.baseline?.tasks) ? run.baseline.tasks : [];
  const taskStates = (run?.units && typeof run.units === 'object' ? run.units : null)
    || (run?.tasks && typeof run.tasks === 'object' ? run.tasks : {});
  let doneTasks = 0;
  let failedTasks = 0;
  for (const task of tasks) {
    const st = taskStates[task.id]?.state || taskStates[task.id]?.status || '';
    if (st === 'PASS' || st === 'done' || st === 'DONE') doneTasks += 1;
    else if (st === 'FAIL' || st === 'failed') failedTasks += 1;
  }

  const checks = run?.evidence || run?.checks || [];
  const scheduled = new Set(run.requiredChecks || checks.map(row=>row.check));
  const verified = [...scheduled].filter(name=>{
    const rows=checks.filter(row=>row.check===name);
    if(rows.length!==1 || rows[0].status!=='PASS')return false;
    if(['qa','review'].includes(name))return !!rows[0].agent && rows[0].context?.mode==='fresh';
    return !run.sessionMode || !!run.manual;
  });
  const passedChecks = verified.length;
  const failedChecks = checks.filter((c) => c.status === 'FAIL').length;

  const modelHint = run?.agent || config?.defaultAgent || '';
  const costSummary = estimateTokenCost(run?.tokenSummary || (run?.units ? summarizeTokens(promptHistory(run)) : aggregateTokenSummary(run)), modelHint);
  const blockers = summarizeBlockers(run);
  const status = run?.phase || run?.status || 'UNKNOWN';
  const usage = costSummary.source==='unknown'||!costSummary.total ? 'usage unknown'
    : (costSummary.source==='partial'?'partial ':'') + costSummary.total+' tok (~$'+costSummary.estimatedUsd+')';
  const headline = `${status} · round ${run?.round ?? 0} · tasks ${doneTasks}/${tasks.length}${failedTasks ? ` (${failedTasks} failed)` : ''} · checks ${passedChecks}/${scheduled.size}${failedChecks ? ` (${failedChecks} failed)` : ''} · ${usage}`;

  return {
    runId: run?.id || null,
    status,
    stage: run?.phase || run?.stage || null,
    round: run?.round ?? 0,
    tasksDone: doneTasks,
    tasksTotal: tasks.length,
    checksPassed: passedChecks,
    checksTotal: scheduled.size,
    blockers,
    fingerprints:run?.hold?.signatures || [],
    blockedCases:require('../gates.cjs').blocks(run).map(row=>row.id),
    headline,
    costSummary,
    updatedAt: run?.updatedAt || null,
  };
}

module.exports = {
  buildRunDigest,
  aggregateTokenSummary,
};
