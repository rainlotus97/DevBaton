'use strict';
const fs = require('node:fs');
const path = require('node:path');
const relay = path.resolve(__dirname, '../.delivery-state/self/relay.cjs');

// Only the local pilot relay implements the heartbeat protocol.
function desktopStatus(spec, now = Date.now(), stat = fs.statSync) {
  if (spec.provider || spec.args?.[0] !== relay) return null;
  try {
    const age = now - stat(path.join(path.dirname(relay), 'desktop.heartbeat')).mtimeMs;
    return age >= 0 && age < 60000;
  } catch { return false; }
}
function dispatchInfo(config, tasks, checks) {
  const rows = [];
  function add(role, name) {
    const spec = require('./agents.cjs').assertAgentRole(config, name, role);
    const online = desktopStatus(spec);
    const policy = config.modelRoles?.[role];
    const primary = {developer:config.defaultAgent,qa:config.qaAgent,review:config.reviewAgent}[role];
    rows.push({role, name, type:online !== null ? 'desktop' : spec.provider==='pi' ? 'embedded' : spec.provider ? 'cli' : 'custom',
      ...(online !== null && {offline:!online}), ...(spec.provider && {provider:spec.provider,
        model:name === primary && policy ? policy.model : spec.model || ''})});
  }
  for (const name of new Set(tasks.map(t => t.agent || config.defaultAgent))) add('developer',name);
  if (checks.includes('qa')) add('qa',config.qaAgent);
  if (checks.includes('review')) add('review',config.reviewAgent);
  return rows;
}
module.exports = {desktopStatus,dispatchInfo};
