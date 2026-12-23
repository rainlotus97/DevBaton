const { id, requireThat, isRecord } = require('./protocol.cjs');

function executionFor(value, label, allowSkip = false) {
  if (value === undefined && allowSkip) return { mode: 'auto' };
  requireThat(isRecord(value) && (['auto', 'manual', 'scheduled'].includes(value.mode) || (allowSkip && value.mode === 'skip')),
    label + ': invalid execution mode');
  if (value.mode !== 'scheduled') {
    requireThat(value.notBefore === undefined, label + ': only scheduled tasks accept notBefore');
    return { mode: value.mode };
  }
  const { notBefore } = value;
  // Date.parse accepts local times and normalizes impossible days, e.g. February 30.
  const parts = typeof notBefore === 'string' &&
    /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(notBefore);
  requireThat(parts && Number.isFinite(Date.parse(notBefore)) &&
    new Date(parts[1] + 'T00:00:00Z').toISOString().slice(0, 10) === parts[1],
    label + ': notBefore must be a valid ISO date and time with timezone');
  return { mode: 'scheduled', notBefore };
}

// Keep the complete draft for approval hashing. Only the selected graph goes
// through validation, implementation, checks, and human acceptance.
function selectTasks(draft) {
  requireThat(Array.isArray(draft?.tasks) && draft.tasks.length, 'Behaviors, cases and tasks must be defined');
  const seen = new Set(), excluded = [], tasks = [];
  const active = new Set(), skipped = new Set();
  for (const task of draft.tasks) {
    const key = id(task?.id, 'task');
    requireThat(!seen.has(key), 'Duplicate task: ' + key);
    seen.add(key);
    const skip = executionFor(task.execution, key, true).mode === 'skip';
    if (skip) excluded.push(key);
    else tasks.push(task);
    if (Array.isArray(task.behaviors)) for (const behavior of task.behaviors) (skip ? skipped : active).add(behavior);
  }
  requireThat(tasks.length, '至少选择一个本次执行的任务');
  if (!excluded.length) return { draft, excluded };
  const omitted = new Set(excluded);
  for (const task of tasks) {
    if (!Array.isArray(task.dependsOn)) continue;
    for (const dep of task.dependsOn) requireThat(!omitted.has(dep), task.id + ': 请同时选择前置任务 ' + dep);
  }
  for (const key of active) requireThat(!skipped.has(key), key + ': 同一行为的任务不能拆分，请同时选择或跳过');
  requireThat(Array.isArray(draft.behaviors) && Array.isArray(draft.cases), 'Behaviors, cases and tasks must be defined');
  const behaviors = draft.behaviors.filter(row => !skipped.has(row?.id));
  const activeCases = new Set(), skippedCases = new Set(), instances = new Set();
  for (const behavior of draft.behaviors) {
    const skip = skipped.has(behavior?.id);
    if (Array.isArray(behavior?.cases)) for (const key of behavior.cases) (skip ? skippedCases : activeCases).add(key);
    if (!skip && Array.isArray(behavior?.ui?.bindings)) {
      for (const binding of behavior.ui.bindings) instances.add(binding?.instance);
    }
  }
  for (const key of activeCases) requireThat(!skippedCases.has(key), key + ': 验收用例跨越已选与跳过的行为，不能拆分');
  const cases = draft.cases.filter(row => {
    const skip = omitted.has(row?.owner);
    requireThat(!(skip && activeCases.has(row?.id)) && !(seen.has(row?.owner) && !skip && skippedCases.has(row?.id)),
      row?.id + ': 验收用例与所属任务必须一起执行');
    return !skip && !skippedCases.has(row?.id);
  });
  const selected = { ...draft, tasks, behaviors, cases };
  if (Array.isArray(draft.components)) selected.components = draft.components.filter(item => instances.has(item?.id));
  return { draft: selected, excluded };
}

// Bind the launch overlay to the approved hash, not the editable draft.
// The original graph and its revision remain available for future releases.
function bindPool(compiled, draft, pool) {
  if (pool === undefined) return compiled;
  requireThat(isRecord(pool) && compiled.profile !== 'candidate', '任务池仅适用于开发任务');
  const { batch } = require('./panel/pool-graph.js');
  const { revisionFor } = require('./protocol.cjs');
  const { groups, order, released } = batch(selectTasks(draft).draft.tasks, pool.selected);
  const execution = executionFor(pool.notBefore === undefined
    ? { mode:'auto' } : { mode:'scheduled', notBefore:pool.notBefore }, '任务池');
  const snapshot = { groups, released, execution };
  return { ...compiled, order, pool:snapshot, planHash:revisionFor([compiled.planHash, snapshot]) };
}

function rescheduleGroup(run, unitId, execution) {
  const group = run.pool?.groups.find(item => item.ids.includes(unitId));
  const ids = (group?.ids || [unitId]).filter(key => run.units[key]?.state !== 'PASS');
  requireThat(ids.includes(unitId), 'Only unstarted tasks can be rescheduled');
  const changed = ids.map(key => {
    const unit = run.units[key];
    const pending = Object.entries(run.jobs).find(([, job]) => job.unit === key && job.state === 'QUEUED');
    requireThat(unit?.state === 'READY' || pending, 'Only unstarted tasks can be rescheduled');
    return { unit, pending };
  });
  for (const { unit, pending } of changed) {
    unit.execution = execution;
    unit.scheduleVersion = (unit.scheduleVersion || 0) + 1;
    if (pending) {
      delete run.jobs[pending[0]];
      unit.state = 'READY';
    }
  }
  return ids;
}

function eligible(run, task) {
  // A reused contribution can already be PASS while an ancestor is being repaired.
  // Never build against the stale ancestor through that intermediate node.
  const seen = new Set();
  function ready(key) {
    const unit = run.units[key];
    if (unit.state !== 'PASS') return false;
    if (!unit.rebase || seen.has(key)) return true;
    seen.add(key);
    return (run.baseline.tasks.find(row => row.id === key).dependsOn || []).every(ready);
  }
  return run.units[task.id].state === 'READY' && (task.dependsOn || []).every(ready);
}

function runnable(unit, now = Date.now()) {
  const execution = unit.execution;
  return !execution || execution.mode === 'auto' || (execution.mode === 'scheduled' && Date.parse(execution.notBefore) <= now);
}

function syncBudget(run, now = Date.now()) {
  const idle = (run.waiting || run.paused) && !Object.values(run.jobs).some(job => job.state !== 'QUEUED');
  if (idle) run.budgetPausedAt ??= now;
  else if (run.budgetPausedAt !== undefined) {
    run.deadline += Math.max(0, now - run.budgetPausedAt);
    delete run.budgetPausedAt;
  }
}

function holdForSchedule(run, now = Date.now()) {
  const waiting = { manual: [], scheduled: [] };
  if ((run.phase === 'develop' || (run.pool && run.phase === 'preflight')) && !Object.keys(run.jobs).length && !Object.values(run.units).some(unit => unit.state === 'HELD')) {
    for (const task of run.baseline.tasks) {
      if (!eligible(run, task)) continue;
      const unit = run.units[task.id];
      if (runnable(unit, now)) {
        delete run.waiting;
        syncBudget(run, now);
        return false;
      }
      const { mode, notBefore } = unit.execution;
      waiting[mode].push(task.id);
      if (mode === 'scheduled' && (!waiting.nextAt || Date.parse(notBefore) < Date.parse(waiting.nextAt))) waiting.nextAt = notBefore;
    }
  }
  if (waiting.manual.length || waiting.scheduled.length) run.waiting = waiting;
  else delete run.waiting;
  syncBudget(run, now);
  return !!run.waiting;
}

module.exports = { bindPool, rescheduleGroup, selectTasks, executionFor, holdForSchedule, eligible, runnable, syncBudget };
