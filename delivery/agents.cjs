const { id, isRecord, requireThat, artifactRef } = require('./protocol.cjs');

const roles = ['developer', 'qa', 'review', 'planner', 'test-dev'];
const { providers, resolveAgent } = require('./model-policy.cjs');

// A profile identifies a role, not a vendor. Two independent profiles may
// legitimately use the same executable or model.
function assertAgentRole(config, name, role, assignments = {}) {
  id(name, 'agent profile');
  requireThat(roles.includes(role), 'Unknown agent role');
  const raw = config.agents?.[name];
  requireThat(Object.hasOwn(config.agents || {}, name) && isRecord(raw), 'Agent profile is not configured: ' + name);
  const primary = { developer: config.defaultAgent, qa: config.qaAgent,
    review: config.reviewAgent, planner: config.planningAgent, 'test-dev': config.testDevAgent };
  const fallback = config.fallbackAgents?.includes(name);
  // Role preferences apply to the primary profile, or to a direct invocation
  // without an alias. A reassignment must keep its own vendor, model and CLI.
  const usePolicy = primary[role] ? primary[role] === name : !fallback;
  const spec = resolveAgent(raw, role, usePolicy ? config.modelRoles : undefined);
  const bound = Object.hasOwn(assignments, name) ? assignments[name] : undefined;
  requireThat((spec.role === undefined || spec.role === role) && (!bound || bound === role) &&
    (!fallback || role === 'developer') &&
    !Object.entries(primary).some(([owner, agent]) => agent === name && owner !== role),
    name + ': 开发、QA、评审必须使用独立的具名执行器，不能跨角色接力 (' + role + ')');
  if (role === 'developer' || role === 'test-dev') requireThat(!spec.readOnly, name + ': choose a writable development agent');
  else requireThat(providers.includes(spec.provider) || spec.readOnly === true, name + ': read-only profile required');
  // Session routing belongs to the runner. Never accept a persistent or
  // "latest" conversation selected in the fixed CLI arguments.
  for (const arg of spec.args || []) {
    requireThat(typeof arg === 'string' && !/^(?:resume|--(?:resume|continue|conversation|conversation-id|session|session-id|last|fork-session))(?:=|$)/i.test(arg)
      && !(spec.provider === 'claude' && ['-c', '-r'].includes(arg)), name + ': remove fixed session or resume arguments');
  }
  if (spec.resumeArgs !== undefined) {
    requireThat(Array.isArray(spec.resumeArgs) && spec.resumeArgs.every(arg => typeof arg === 'string') &&
      spec.resumeArgs.some(arg => arg.includes('{session}')), name + ': resumeArgs must include {session}');
  }
  return spec;
}

function validateAgentRoles(config) {
  const checks = config.requiredChecks || [];
  if (config.planningAgent) assertAgentRole(config, config.planningAgent, 'planner');
  if (config.profile !== 'candidate') {
    assertAgentRole(config, config.defaultAgent, 'developer');
    for (const name of config.fallbackAgents || []) assertAgentRole(config, name, 'developer');
  }
  if (checks.includes('qa')) assertAgentRole(config, config.qaAgent, 'qa');
  if (checks.includes('review')) assertAgentRole(config, config.reviewAgent, 'review');
  if (config.testDevAgent) assertAgentRole(config, config.testDevAgent, 'test-dev');
}

function supportsResume(spec) {
  if(spec.provider==='dsh')return false;
  return providers.includes(spec.provider) || !!spec.resumeArgs?.length;
}

// Check the actual stage receipt, separately from the dispatch-time policy.
// A provider may accept a development resume request and still return a fresh
// session. QA and review must never request a resume in the first place.
function validAgentReceipt(config, role, agent, row, assignments) {
  try {
    const spec = assertAgentRole(config, agent, role, assignments);
    const context = row.context;
    if (row.status !== 'PASS' || row.agent !== agent || context.role !== role ||
        !Number.isSafeInteger(context.promptBytes) || context.promptBytes <= 0 ||
        typeof context.resumed !== 'boolean' || typeof context.resumeRequested !== 'boolean') return false;
    if(spec.provider==='dsh'||context.provider==='dsh'){
      if(context.provider!=='dsh'||spec.provider!=='dsh'||context.model!=='deepseek-flash'||
        context.contextMode!==(role==='developer'?'edit':'packet')||row.sessionId||context.sessionId)return false;
    }
    if (role === 'developer') {
      if(spec.provider==='pi'||context.provider==='pi'){
        return spec.provider==='pi'&&context.provider==='pi'&&context.model===spec.model&&context.mode==='initial'&&
          context.contextMode==='edit'&&!context.resumeRequested&&!context.resumed&&!row.sessionId&&!context.sessionId;
      }
      if (context.mode === 'repair') return supportsResume(spec) && context.resumeRequested;
      return ['initial', 'handoff'].includes(context.mode) && !context.resumed && !context.resumeRequested;
    }
    if (row.check !== role || context.mode !== 'fresh' || context.resumed || context.resumeRequested ||
        row.sessionId !== undefined || context.sessionId !== undefined) return false;
    if((spec.provider==='pi'||context.provider==='pi')&&
      (spec.provider!=='pi'||context.provider!=='pi'||spec.model!==context.model||context.contextMode!=='packet'))return false;
    const log = artifactRef(row.log);
    if (role === 'qa') return log.type === 'test/qa-log' && typeof row.summary === 'string' && !!row.summary.trim() &&
      (row.cases === undefined || (Array.isArray(row.cases) && !row.cases.length));
    return log.type === 'review/log' && Array.isArray(row.findings) && row.findings.length>0 &&
      context.coverage?.complete===true &&
      row.findings.every(item => item?.severity === 'note' && typeof item.summary === 'string' && item.summary.trim()) &&
      Array.isArray(row.evidenceGaps) && !row.evidenceGaps.length;
  } catch { return false; }
}

function independentGaps(config, required, evidence, expected = {}, assignments) {
  const qa = expected.qaAgent ?? config.qaAgent;
  const reviewer = expected.reviewAgent ?? config.reviewAgent;
  return ['qa', 'review'].filter(role => {
    if (!required.includes(role)) return false;
    if (required.includes('qa') && required.includes('review') && qa === reviewer) return true;
    const rows = evidence.filter(row => row.check === role);
    return rows.length !== 1 || !validAgentReceipt(config, role, role === 'qa' ? qa : reviewer, rows[0], assignments);
  });
}

module.exports = { roles, assertAgentRole, validateAgentRoles, supportsResume, validAgentReceipt, independentGaps };
