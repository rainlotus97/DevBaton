const { VERSION } = require('../delivery/protocol.cjs');

function receipt(agent, role) {
  const context = { ...(role==='review'&&{coverage:{complete:true}}), role, mode: role === 'developer' ? 'initial' : 'fresh',
    promptBytes: 128, resumeRequested: false, resumed: false };
  if (role === 'developer') return { agent, context };
  const log = { version: VERSION, type: role === 'qa' ? 'test/qa-log' : 'review/log', sha256: 'e'.repeat(64) };
  return role === 'qa' ? { agent, context, log, summary: 'Observed the expected state', cases: [] }
    : { agent, context, log, findings: [{severity:'note',summary:'Controlled receipt for isolated runner test'}], evidenceGaps: [] };
}

module.exports = { receipt };
