'use strict';

const DEPTH_MODES = ['compact', 'standard', 'detailed'];
const CASE_PRIORITIES = ['L0', 'L1', 'L2'];

function normalizeDepth(value, fallback) {
  const clean = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return DEPTH_MODES.includes(clean) ? clean : fallback;
}

function normalizePriorities(values) {
  if (!Array.isArray(values)) return ['L0', 'L1'];
  const normalized = values
    .map((item) => (typeof item === 'string' ? item.trim().toUpperCase() : ''))
    .filter((item) => CASE_PRIORITIES.includes(item));
  const distinct = [...new Set(normalized)];
  return distinct.length ? distinct : ['L0', 'L1'];
}

function normalizePlanningProfile(config = {}) {
  const raw = config && typeof config.planning === 'object' && config.planning ? config.planning : {};
  const storyDepth = normalizeDepth(raw.storyDepth ?? config.storyDepth, 'standard');
  const exportMarkdown = Boolean(raw.exportMarkdown ?? config.exportMarkdown);
  const autoCases = raw.autoCases === undefined
    ? (config.autoCases === undefined ? true : Boolean(config.autoCases))
    : Boolean(raw.autoCases);
  const defaultCasePriorities = normalizePriorities(raw.defaultCasePriorities ?? config.defaultCasePriorities);

  return {
    storyDepth,
    exportMarkdown,
    autoCases,
    defaultCasePriorities,
    includeArchitecture: storyDepth !== 'compact',
    includeCodeDesign: storyDepth !== 'compact',
    includeDetailedFlows: storyDepth === 'detailed' || storyDepth === 'standard',
  };
}

module.exports = {
  DEPTH_MODES,
  CASE_PRIORITIES,
  normalizePlanningProfile,
};
