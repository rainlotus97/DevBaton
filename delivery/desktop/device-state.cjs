'use strict';

// Device onboarding is independent of repository setup and safe to skip.
// Keep only an engine name and a completion marker, never CLI output or a path.
const doneKey = 'devbaton.device.completed';
const engineKey = 'devbaton.device.engine';
const runners = new Set(['codex', 'agy', 'claude', 'harness']);

function shouldWelcome(params, projects, storage) {
  if (projects.some(project => !project.example) ||
      [...params.keys()].some(key => !['setup', 'lang', 'theme'].includes(key)) ||
      (params.has('setup') && params.get('setup') !== '1')) return false;
  try { return storage.getItem(doneKey) !== '1'; } catch { return true; }
}

function detectChoice(report) {
  const ready = Array.isArray(report?.runners) ?
    report.runners.filter(r => r?.ready === true && runners.has(r.engine)) : [];
  const preferred = ready.find(r => r.engine === report.defaultEngine) ||
    ready.find(r => r.resume) || ready[0];
  return { selected: preferred?.engine || null, available: [...new Set(ready.map(r => r.engine))] };
}

function finishWelcome(storage, selected) {
  try {
    storage.setItem(doneKey, '1');
    if (runners.has(selected)) storage.setItem(engineKey, selected);
  } catch { /* Private browsing must still allow entry. */ }
}

module.exports = { shouldWelcome, detectChoice, finishWelcome };
