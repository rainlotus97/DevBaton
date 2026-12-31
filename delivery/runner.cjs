const mergeChecks = require('./merge-checks.cjs');
const manual = require('./manual-acceptance.cjs');
const { randomUUID } = require('node:crypto');
const gates = require('./gates.cjs');
const { VERSION, artifactRef, id, requireThat, verifyGate, acceptanceKey, json, hash } = require('./protocol.cjs');
const { Client, tool, object, string, record, integer } = require('./mcp.cjs');
const { grantFor } = require('./publish.cjs');
const { plan, projectInfo, settingsFor, validateAgent } = require('./plan.cjs');
const { assertAgentRole, supportsResume, independentGaps, validAgentReceipt } = require('./agents.cjs');
const { scopedAPI, feedback, promptHistory, summarizeTokens, runBrief } = require('./context.cjs');
const { classifyRunStatus, waitingForCandidate } = require('./status.cjs');
const { isBlackbox, checkedTrace, routeKey } = require('./blackbox.cjs');
const { bindPool, rescheduleGroup, selectTasks, executionFor, eligible, runnable, holdForSchedule, syncBudget } = require('./scheduling.cjs');
const { validQualityEvidence } = require('./quality.cjs');
const { previews } = require('./preview.cjs');
const { git } = require('./git.cjs');
const { estimateTokenCost } = require('./runners/cost.cjs');
const { buildRunDigest } = require('./runners/digest.cjs');

function mergeConsent(config,plan,baseSha,consent) {
  if(consent===undefined)return;
  const {policyFor,isProtectedBranch}=require('./release-policy.cjs');
  const policy=policyFor(config),settings={...config.github,...config.release};
  const {repository,target,planHash}=plan;
  requireThat(plan.profile==='delivery'&&config.profile==='delivery'&&plan.mergeVerification===true&&
    consent===planHash&&/^[a-f0-9]{64}$/.test(consent)&&/^[a-f0-9]{40}$/.test(baseSha)&&
    repository&&repository===settings.repository&&target&&target===settings.target&&(!config.target||config.target===target)&&
    policy.autoMerge&&policy.provider==='github'&&policy.prMode==='ready_pr'&&
    !isProtectedBranch(target)&&!isProtectedBranch(target,policy.protectedBranches),'此计划或发布目标不允许自动合入');
  return {repository,target,planHash,baseSha,autoMerge:true,at:new Date().toISOString(),
    ...(config.release?.reviewPolicy==='independent-agent'&&{reviewPolicy:'independent-agent'})};
}

// Re-read the run before every irreversible operation and before writing its receipt.
// A stale poll must not undo a revocation, a repair or a manual reconciliation.
async function advancePublished(id,{load,save,matches,merge}) {
  const run=load(id);
  if(run.phase!=='complete'||!run.decision?.policyMerge||!run.mergeAuthorization||run.paused||
    !run.pr?.number||run.mergeResult&&run.mergeResult.status!=='waiting'||
    (run.nextMergePoll||0)>Date.now()||!matches(run))return;
  const before=json(run);
  const current=()=>matches(run)&&json(load(id))===before;
  let result;
  try {result=await merge(run,current)}
  catch(error){
    result={status:'waiting',code:error.verdict?.code||'CHECK_UNAVAILABLE'};
  }
  if(!current())return;
  run.mergeResult=result;
  if(result.status==='waiting')run.nextMergePoll=Date.now()+30000;
  else delete run.nextMergePoll;
  if(['return-to-developer','base-changed'].includes(result.status)){
    run.paused=true;
    run.hold={stage:'merge',status:'BLOCKED',message:'发布目标或可合入状态已变化，请重新核对基线与任务归属'};
  }
  save(run,'POLICY_MERGE',{number:run.pr.number,...result});
}

function createRunner(db, config, artifacts, clients = new Map()) {
  db.exec(`CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL,
      at TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL);`);
  const preview = previews(config);
  function endpoint(alias) {
    const target = config.stages?.[alias];
    const url = (Object.hasOwn(config.services || {}, target) && config.services[target]) || target;
    requireThat(typeof url === 'string', `Stage ${alias} has no endpoint`);
    return url;
  }
  function connect(url) {
    if (!clients.has(url)) clients.set(url, new Client(url));
    return clients.get(url);
  }
  const service = alias => connect(endpoint(alias));
  function load(runId) {
    const row = db.prepare('SELECT data FROM runs WHERE id=?').get(id(runId, 'run ID'));
    requireThat(row, 'Unknown run');
    return JSON.parse(row.data);
  }
  function save(run, kind, data = {}) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO runs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(run.id, json(run));
      if (kind) db.prepare('INSERT INTO events(run,at,kind,data) VALUES(?,?,?,?)')
        .run(run.id, new Date().toISOString(), kind, json(data));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function runTimestamps(runId) {
    return db.prepare('SELECT min(at) AS createdAt, max(at) AS updatedAt FROM events WHERE run=?').get(runId) || {};
  }
  function display(run) {
    const ts = runTimestamps(run.id);
    const { baseline, manualPrevious, ...state } = run;
    const mergeEnabled = run.profile === 'delivery' && (config.release?.autoMerge ?? config.github?.autoMerge) === true;
    if (run.mergeVerification || mergeEnabled) {
      const pendingPR = run.phase === 'complete' && run.pr?.number && !['merged','already-merged'].includes(run.mergeResult?.status);
      // Published evidence can disappear after acceptance. Never offer the
      // action on the strength of an earlier summary alone.
      if (pendingPR || !state.mergeChecks || state.mergeChecks.round !== run.round || state.mergeChecks.candidateSha !== run.candidateSha ||
          state.mergeChecks.revision !== run.revision || state.mergeChecks.baseSha !== baseline.baseSha) {
        state.mergeChecks = mergeChecks.evaluate(config, run, artifacts);
      }
    }
    state.deviceEvidence=mergeChecks.deviceEvidence(config,run,state.mergeChecks);
    if(state.mergeChecks&&state.deviceEvidence){
      state.mergeChecks={...state.mergeChecks,device:state.deviceEvidence,
        eligible:state.mergeChecks.eligible===true&&state.deviceEvidence.status==='PASS'};
    }
    if (manual.eligible(config,run)) state.canTakeover=true;
    if (run.manual) state.manual={...run.manual,previewAvailable:preview.available};
    state.jobs = Object.fromEntries(Object.entries(state.jobs).map(([key, job]) => [key, {
      jobId: job.request.jobKey, stage: job.stage, unit: job.unit, state: job.state,
      tools: job.tools, error: job.error, retries: job.errors, nextPoll: job.nextPoll, blocked: job.blocked
    }]));
    const history = promptHistory(run);
    const tokenSummary = summarizeTokens(history,run.workflowSnapshot?.usage);
    const costSummary = estimateTokenCost(tokenSummary, run.agent || config.defaultAgent);
    const digest = buildRunDigest({ ...run, tokenSummary, updatedAt: ts.updatedAt || run.updatedAt }, config);
    const gitHandoff = run.candidateSha && config.repo ? {
      candidateSha: run.candidateSha,
      candidateRef: run.candidateRef,
      baseSha: run.baseline?.baseSha,
      repository: config.github?.repository || config.release?.repository,
      target: config.github?.target || config.release?.target || config.target
    } : undefined;
    return { ...state, deliveryStatus: classifyRunStatus(run), ...(waitingForCandidate(run) && {waitingForCandidate:true}),
      ...(ts.createdAt && { createdAt: ts.createdAt }), ...(ts.updatedAt && { updatedAt: ts.updatedAt }),
      ...(run.pr?.status === 'PASS' && run.phase === 'complete' && !run.paused && mergeEnabled && state.mergeChecks?.eligible &&
        !require('./release-policy.cjs').isProtectedBranch(run.target,config.release?.protectedBranches ?? config.github?.protectedBranches) &&
        !['merged','already-merged'].includes(run.mergeResult?.status) && run.pr.candidateSha === run.candidateSha &&
        gates.mergeAllowed(run) && run.settings === settingsFor(config) &&
      { mergeBase:baseline.baseSha }), ...(gitHandoff && { gitHandoff }), canRetest: canRetest(run), acceptance: run.phase === 'awaiting_acceptance' ? packet(run) : undefined,
      ...(run.hold?.stage==='review'&&run.hold.result?.status==='REVIEW'&&{
        evidenceReview:(( {keys,...state} )=>state)(require('./review-evidence.cjs').proofState(run))}),
      ...(run.reviewSupplements?.length && {supplementRevision:require('./protocol.cjs').revisionFor(run.reviewSupplements)}),
      title: baseline.title, tasks: baseline.tasks, promptHistory: history, tokenSummary, costSummary, digest,
      planBehaviors: (baseline.behaviors || []).map(({id,requirement,flow,cases})=>({id,requirement,flow,cases})),
      caseExpectations: baseline.cases.map(({ id, expected, check, owner, steps }) => ({ id, expected, check, owner, ...(run.manual && steps?.[0]?.action==='go' && {path:steps[0].path}) })),
      events: db.prepare(
      'SELECT seq,at,kind,data FROM events WHERE run=? ORDER BY seq DESC LIMIT 100').all(run.id).reverse()
      .map(event => ({ ...event, data: JSON.parse(event.data) })) };
  }
  function common(run) {
    return { version: VERSION, runId: run.id, project: run.project, platform: run.platform, revision: run.revision,
      baseSha: run.baseline.baseSha, ...(run.candidateSha ? { candidateSha: run.candidateSha } : {}) };
  }
  function bindRole(run, name, role) {
    validateAgent(config, name, role !== 'developer');
    assertAgentRole(config, name, role, run.agentRoles);
    (run.agentRoles ||= {})[name] = role;
  }
  function bindJob(run, stage, unit, request) {
    if (stage === 'implement' && unit) bindRole(run, request.agent || config.defaultAgent, 'developer');
    else if (stage === 'test' && request.includeQA) bindRole(run, request.qaAgent || config.qaAgent, 'qa');
    else if (stage === 'review') bindRole(run, request.agent || config.reviewAgent, 'review');
  }
  // A cursor belongs to one development task or one read-only role. Never
  // rewrite the approved model snapshot or another job already in flight.
  function modelDispatch(run, stage, unit, args) {
    const role = unit ? 'developer' : stage === 'test' && args.includeQA ? 'qa' : stage === 'review' ? 'review' : null;
    const primary = run.modelRoles?.[role];
    const alias = role === 'developer' ? config.defaultAgent : role === 'qa' ? config.qaAgent : config.reviewAgent;
    const name = role === 'qa' ? args.qaAgent : args.agent;
    const spec = config.agents?.[name];
    if (!primary || name !== alias ||
      (!require('./model-policy.cjs').providers.includes(spec?.provider) && primary.binding !== 'cli')) return;
    const cursor = unit ? run.units[unit] : ((run.roleCursors ||= {})[role] ??= {});
    const index = cursor.modelIndex || 0;
    const active = index ? primary.fallbacks[index-1] : primary;
    const choice = {provider:active.provider, model:active.model, effort:active.effort};
    const policy = index ? {...run.modelRoles,[role]:{...choice,binding:'cli'}} : run.modelRoles;
    return {role, choice, index, cursor, policy, next:primary.fallbacks?.[index]};
  }
  function queue(run, stage, unit, args) {
    // Resolve defaults before persisting the job. A separate stage must use
    // the same named profile after reconnect or manual reassignment.
    if (stage === 'implement' && unit) args.agent ??= config.defaultAgent;
    if (stage === 'test' && args.includeQA) args.qaAgent ??= config.qaAgent;
    if (stage === 'review') {
      args.agent ??= config.reviewAgent;
      if (run.requiredChecks.includes('qa')) args.qaAgent = run.qaAgent ?? config.qaAgent;
    }
    bindJob(run, stage, unit, args);
    const selection = modelDispatch(run, stage, unit, args);
    const key = randomUUID();
    run.jobs[key] = { stage, unit, state: 'QUEUED', request: {
      ...common(run), ...args, ...(run.modelRoles && {modelRoles:selection?.policy || run.modelRoles}), jobKey: key, serviceContract: run.contracts?.[stage]
    } };
    if(stage==='review'&&run.reviewPanel)require('./review-panel.cjs').issue(config,run.reviewPanel,run.jobs[key].request);
    return key;
  }
  function expectedChecks(run) {
    return run.requiredChecks.filter(check => !['review', 'qa'].includes(check));
  }
  // Desktop work has no background agent. Queue only the frozen machine
  // checks, using the normal test service and the original case IDs.
  function startLocalChecks(run) {
    const checks = expectedChecks(run);
    requireThat(checks.length && run.endpoints.test && !Object.keys(run.jobs).length, '没有可运行的自动检查或已有任务正在执行');
    run.phase = 'test';
    run.paused = false;
    run.hold = null;
    run.evidence = [];
    run.deadline = Date.now() + run.policy.maxMinutes * 60000;
    run.manual.checkStatus = 'RUNNING';
    run.manual.gaps = [];
    queue(run, 'test', null, {checks, includeQA:false, cases: run.baseline.cases});
  }
  function localGaps(run) {
    // This is local machine verification only. It does not attest to agent
    // QA, a comparison with the old base, independent review or publication.
    const checks = expectedChecks(run);
    const gaps = evidenceGaps({...run, requiredChecks:checks}, checks);
    for (const check of checks) {
      if (!run.evidence.some(e=>e.check === check && e.status === 'PASS')) gaps.push(check);
    }
    return [...new Set(gaps)];
  }
  function dependencyCommits(run, task) {
    const deps = new Set();
    function add(key) {
      if (deps.has(key)) return;
      deps.add(key);
      run.baseline.tasks.find(item => item.id === key).dependsOn?.forEach(add);
    }
    task.dependsOn?.forEach(add);
    return run.order.filter(key => deps.has(key)).map(key => run.units[key])
      .filter(unit => unit.commit && unit.inputSha !== unit.commit).map(unit => unit.commit);
  }
  const {inbox,INBOX,workspaceKey}=require('./inbox.cjs');
  const local=inbox(db,config,artifacts);
  async function importComponent(bundleId, itemId) {
    // Browsing the inbox uses metadata only. Importing a specific design
    // (including an IR lookup) is the first point that needs a snapshot.
    if (bundleId === INBOX) return local.get(itemId);
    const tool = service('ui');
    const result = await tool.call('export_component_snapshot', { bundleId, itemId });
    const refs = [result.ref, result.manifest.files.svg, result.manifest.files.ir, result.manifest.files.summary, result.manifest.files.blueprint,
      result.manifest.files.baseline, result.manifest.files.handoff, ...Object.values(result.manifest.files.code),
      ...result.manifest.files.assets.map(asset => asset.ref), ...result.manifest.checks.map(check => check.report)].filter(Boolean);
    for (const ref of refs) {
      const parts = [];
      let offset = 0;
      do {
        const data = await tool.call('read_component_artifact', { sha256: ref.sha256, offset });
        requireThat(data.offset === offset && data.size <= 64 * 1024 * 1024 &&
          (data.nextOffset === null || (Number.isInteger(data.nextOffset) && data.nextOffset > offset)), 'Invalid component artifact chunk');
        parts.push(Buffer.from(data.base64, 'base64'));
        offset = data.nextOffset;
      } while (offset !== null);
      const bytes = Buffer.concat(parts);
      requireThat(hash(bytes) === ref.sha256, 'Exported component failed checksum');
      artifacts.put(ref.type, bytes);
    }
    const rootId = JSON.parse(artifacts.get(result.manifest.files.ir)).root?.id;
    requireThat(typeof rootId === 'string' && rootId.trim(), 'Component root has no IR node ID');
    return { ...result, rootId };
  }
  function verifyComponents(baseline) {
    const componentChecks = [];
    const components = new Map((baseline.components || []).map(component => {
      const manifest = JSON.parse(artifacts.get(component.ref));
      requireThat(manifest.checks.some(check => check.check === 'component-schema' && check.status === 'PASS'),
        `Component ${component.id} did not pass IR schema validation`);
      componentChecks.push({ instance: component.id, name: manifest.name, ref: component.ref, checks: manifest.checks });
      const tree = JSON.parse(artifacts.get(manifest.files.ir)).root;
      const ids = new Set();
      function walk(node) {
        if (!node) return;
        ids.add(node.id);
        node.children?.forEach(walk);
      }
      walk(tree);
      return [component.id, ids];
    }));
    for (const behavior of baseline.behaviors) {
      for (const binding of behavior.ui.bindings || []) {
        requireThat(components.get(binding.instance)?.has(binding.node), `${behavior.id}: missing IR node ${binding.node}`);
      }
    }
    return componentChecks;
  }

  async function runArtifact(runId, ref, offset) {
    artifactRef(ref);
    const run = load(runId);
    const permitted = json([run.evidence, run.preflightEvidence, run.units, run.hold, run.componentChecks, run.stageAttempts, run.reviewSupplements]).includes(`"sha256":"${ref.sha256}"`);
    requireThat(permitted, 'Artifact is not referenced by this run');
    const data = await evidenceBytes(ref, new Set(Object.values(run.endpoints)));
    requireThat(data && offset >= 0 && offset <= data.length, 'Evidence artifact or offset is unavailable');
    const end = Math.min(data.length, offset + 49152);
    return { ref, offset, size: data.length, nextOffset: end < data.length ? end : null,
      base64: data.subarray(offset, end).toString('base64') };
  }

  async function evidenceBytes(ref, endpoints) {
    let data;
    try { data = artifacts.get(ref); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      for (const url of endpoints) {
        const peer = connect(url);
        const first = await peer.call('read_artifact', { ref }).catch(() => null);
        if (!first) continue;
        const buffers = [];
        let packet = first;
        let cursor = 0;
        do {
          const chunk = Buffer.from(packet.base64, 'base64');
          const end = cursor + chunk.length;
          requireThat(packet.offset === cursor && packet.size === first.size && packet.size <= 64 * 1024 * 1024 &&
            (packet.nextOffset === null ? end === packet.size : end < packet.size && end > cursor && packet.nextOffset === end),
            'Invalid evidence chunk');
          buffers.push(chunk);
          cursor = packet.nextOffset;
          if (cursor !== null) packet = await peer.call('read_artifact', { ref, offset: cursor });
        } while (cursor !== null);
        data = Buffer.concat(buffers);
        requireThat(hash(data) === ref.sha256, 'Evidence artifact checksum mismatch');
        artifacts.put(ref.type, data);
        break;
      }
    }
    return data;
  }

  async function validate({ draft, candidateSha, autoDraftPR, pool }) {
    const compiled = await plan(config, draft, candidateSha, endpoint, connect, autoDraftPR);
    verifyComponents(selectTasks(draft).draft);
    return bindPool(compiled, draft, pool);
  }

  async function start({ draftId, version, approval, candidateSha, planHash, autoDraftPR, autoMerge, pool }) {
    requireThat(config.v3?.workflow.execution!=='desktop'||candidateSha,'桌面执行模式不派发后台开发');
    requireThat(autoDraftPR === undefined || (autoDraftPR && autoDraftPR === planHash),
      '自动 Draft PR 必须单独确认本次计划和发布目标');
    const { baseline, revision: saved } = await service('requirements').call('freeze_draft', { draftId, version, approval });
    require('./document-policy.cjs').verify(db,config,baseline,draftId);
    const compiled = bindPool(await plan(config, baseline, candidateSha, endpoint, connect, autoDraftPR !== undefined), baseline, pool);
    requireThat(compiled.revision === approval && saved === compiled.revision, 'Requirements service returned a different baseline');
    requireThat(planHash && planHash === compiled.planHash, 'Execution plan changed, validate and approve it again');
    requireThat(!compiled.dispatch.some(row => row.offline), '桌面接管离线，未派发。请在「Agent 与模型」绑定 CLI 后重新校验，或连接桌面执行器。');
    requireThat(autoMerge===undefined||autoDraftPR===undefined,'不能同时授权两种发布模式');
    const grant=mergeConsent(config,compiled,baseline.baseSha,autoMerge);
    return createRun({ draftId, version, baseline, compiled, candidateSha, grant });
  }

  async function testDraft({ draftId, version, baseSha, taskId }) {
    requireThat(config.repo, 'Testing HEAD requires a configured project repository');
    let { draft, draftVersion } = await service('requirements').call('get_draft', { draftId });
    requireThat(draftVersion === version, 'Draft changed, reload the saved version');
    require('./document-policy.cjs').verify(db,config,draft,draftId);
    if (taskId) draft = require('./planning.cjs').taskTest(draft, taskId);
    // This command never invokes AI, implementation or publication. Keep the draft's
    // own baseline for visual comparisons, even if HEAD has advanced since editing.
    const testConfig = { ...config, profile: 'candidate', requiredChecks: expectedChecks(projectInfo(config)) };
    if (taskId) testConfig.requiredChecks = testConfig.requiredChecks.filter(name =>
      name === 'functional' || !['visual','web','arkui'].includes(config.checks[name]?.mode));
    const compiled = await plan(testConfig, draft, baseSha, endpoint, connect);
    const head = await git(config.repo, ['rev-parse', '--verify', 'HEAD']);
    requireThat(head === baseSha, 'Project HEAD changed, reload before testing');
    const latest = await service('requirements').call('get_draft', { draftId });
    requireThat(latest.draftVersion === version, 'Draft changed, reload the saved version');
    return createRun({ draftId, version, baseline: draft, compiled, candidateSha: head, testOnly: true });
  }

  // Diagnostic runs have a frozen baseline, but never create a requirements
  // draft, approval, agent assignment or release decision.
  async function runAssets(rows, baseSha, version, assertFresh) {
    const baseline = {
      version: VERSION, project: config.project, platform: config.platform, baseSha,
      title: '项目用例 · ' + rows[0].id + (rows.length > 1 ? ' 等 ' + rows.length + ' 项' : ''),
      tasks: [{ id:'regression', title:'独立功能回归', behaviors:['verify'], paths:['tests'], dependsOn:[] }],
      behaviors: [{ id:'verify', requirement:'复核所选项目用例', flow:'执行固定步骤，记录实际结果',
        // A reusable flow can cross pages. Only approved stories bind a delivery route.
        api:{decision:'none'}, ui:{kind:'component'}, cases:rows.map(row=>row.id) }],
      cases: rows.map(row=>({...row,owner:'regression',check:'functional'}))
    };
    const testConfig = { ...config, profile:'candidate', requiredChecks:['functional'] };
    const compiled = await plan(testConfig, baseline, baseSha, endpoint, connect);
    requireThat(await git(config.repo,['rev-parse','--verify','HEAD']) === baseSha, '提交已变化，请刷新后重新核对');
    assertFresh();
    return createRun({draftId:null, version, baseline, compiled, candidateSha:baseSha, testOnly:true});
  }

  function createRun({ draftId, version, baseline, compiled, candidateSha, grant, testOnly = false }) {
    const { order, revision, profile, endpoints, contracts, requiredChecks, target, policy, repository, planHash } = compiled;
    baseline = selectTasks(baseline).draft;
    const componentChecks = verifyComponents(baseline);
    const qualityChecks = compiled.qualityChecks || [];
    const preflight = qualityChecks.length > 0 && (!candidateSha || requiredChecks.includes('review'));
    const settings = testOnly ? settingsFor(config) : compiled.settings;
    const identity = [draftId, version, planHash];
    if (testOnly) identity.push('test_draft', settings);
    let runId = 'run-' + hash(json(identity)).slice(0, 24);
    const existing = db.prepare('SELECT data FROM runs WHERE id=?');
    for (let old = existing.get(runId); old; old = existing.get(runId)) {
      const saved = JSON.parse(old.data);
      // A closed diagnostic is immutable. A new explicit test request starts
      // a successor. Concurrent requests still converge on the same live run.
      if (testOnly && saved.testOnly && saved.phase === 'complete' && saved.decision?.action === 'closed') {
        runId = 'run-' + hash(json([identity,'after',runId])).slice(0, 24);
        continue;
      }
      if (testOnly && canRetest(saved)) return retest({ runId, candidateSha });
      if (testOnly && saved.paused) throw Error(saved.hold?.message || '上次测试仍处于暂停状态，请先处理该记录');
      return display(saved);
    }
    const run = {
      id: runId, draftId, draftVersion: version, testOnly, revision, project: baseline.project, platform: baseline.platform,
      baseline, order, profile, endpoints, contracts, requiredChecks, target, repository,
      sourceCards:compiled.sourceCards,testCoverage:compiled.testCoverage,
      ...(compiled.notApplicable && {notApplicable:compiled.notApplicable}),
      ...(compiled.pool && { pool:compiled.pool }),
      ...(compiled.modelRoles && { modelRoles:compiled.modelRoles,modelModes:require('./model-store.cjs').initialRoles(config).modes }),
      ...(compiled.reviewPanel&&{reviewPanel:compiled.reviewPanel}),
      ...(compiled.mergeVerification && {mergeVerification:true}),
      ...(grant&&{mergeAuthorization:grant}),
      planHash, settings, policy, ...(config.v3 && {workflowSnapshot: structuredClone(config.v3)}), coverage: compiled.coverage, visualBaselines: compiled.visualBaselines, round: 1, decisions: [], attempts: 0, deadline: Date.now() + policy.maxMinutes * 60000,
      componentChecks, phase: preflight ? 'preflight' : candidateSha ? 'test' : 'develop', paused: false, candidateSha,
      qualityChecks, preflightEvidence: [], excluded: compiled.excluded, autoDraftPR: compiled.autoDraftPR,
      units: Object.fromEntries(order.map(key => [key, { state: 'READY', repairs: 0, attempts: [],
        agent: candidateSha ? undefined : baseline.tasks.find(task => task.id === key).agent,
        execution: compiled.pool ? (compiled.pool.released.includes(key) ? compiled.pool.execution : { mode:'manual' })
          : baseline.tasks.find(task => task.id === key).execution || { mode: 'auto' } }])), jobs: {}, evidence: []
    };
    if (run.autoDraftPR) run.prAuthorization = { at: new Date().toISOString(), planHash, repository, target };
    holdForSchedule(run);
    save(run, testOnly ? 'HEAD_TEST_REQUESTED' : 'APPROVED', { draftId, version, revision, planHash, candidateSha,
      excluded: compiled.excluded, prAuthorization: run.prAuthorization });
    return display(run);
  }

  function failStage(run, job, result) {
    const failedCases = (result.checks || []).flatMap(check => (check.cases || [])
      .filter(test => test.status === 'FAIL').map(test => ({ ...test, summary: test.summary || check.summary })));
    run.hold = { stage: job.stage, status: result.status, code: result.code || result.status,
      message: result.message || result.summary || failedCases[0]?.summary, result };
    const plan = require('./repair-policy.cjs').routeFailures(run,job.stage,result);
    if (plan?.groups && [...plan.groups.values()].some(g=>g.cases.some(c=>c.ownerRole==='test-dev'))) {
      run.paused=true;
      Object.assign(run.hold,{code:'TEST_SCRIPT',ownerRole:'test-dev',signatures:plan.signatures,
        message:'请核对测试脚本和控件映射，保留当前候选及获批预期。'});
      return;
    }
    if (!plan?.groups) {
      run.paused = true;
      if (plan) Object.assign(run.hold,plan);
      return;
    }
    const {groups,reused,needed,signatures} = plan;
    const batch = {round:run.round, candidateSha:run.candidateSha, stage:job.stage,
      units:[...groups.keys()],reused,needed,signatures};
    (run.repairBatches ||= []).push(batch);
    for (const [owner, failure] of groups) {
      run.units[owner].repairs++;
      repair(run, owner, failure);
    }
    run.round = batch.round + 1;
    for (const id of reused) {
      // Keep rebase set: a later defect on this task must start on the updated inputs.
      run.units[id].state = 'PASS';
    }
  }

  function repair(run, owner, failure) {
    const unit = run.units[owner];
    unit.failure = failure;
    unit.repairContext = failure;
    unit.infrastructureRetries = 0;
    run.round++;
    run.testInfrastructureRetries = 0;
    unit.state = 'READY';
    for (const key of run.order) {
      const task = run.baseline.tasks.find(item => item.id === key);
      if ((task.dependsOn || []).some(dep => run.units[dep].state === 'READY')) {
        run.units[key].state = 'READY';
        run.units[key].rebase = true;
      }
    }
    delete run.reviewSupplements;delete run.reviewedFacts;delete run.previousReviewNotes;delete run.lastSupplementRevision;
    run.candidateSha = undefined;
    run.candidateRef = undefined;
    run.evidence = [];
    run.hold = null;
    run.phase = 'develop';
  }

  function baselineGaps(run) {
    const rows = run.preflightEvidence || [];
    const checks = run.qualityChecks || [];
    const gaps = verifyGate({ ...common(run), candidateSha: run.baseline.baseSha }, rows, checks);
    for (const key of checks) {
      const matches = rows.filter(row => row.check === key);
      if (!gaps.includes(key) && (matches.length !== 1 || !validQualityEvidence(config.checks[key], matches[0]))) gaps.push(key);
    }
    return gaps;
  }
  function evidenceGaps(run, checks, componentOnly=false, localHistory) {
    const gaps = verifyGate(common(run), run.evidence, checks);
    for (const role of independentGaps({...config,modelRoles:run.modelRoles}, checks, run.evidence, run, run.agentRoles, localHistory)) {
      if (!gaps.includes(role)) gaps.push(role);
    }
    if (!componentOnly && run.requiredChecks.includes('review')) gaps.push(...baselineGaps(run));
    for (const check of checks) {
      const matches = run.evidence.filter(item => item.check === check);
      if (!gaps.includes(check) && (matches.length !== 1 || (run.qualityChecks?.includes(check) &&
        !validQualityEvidence(config.checks[check], matches[0])))) gaps.push(check);
      const spec=config.checks?.[check];
      if(config.v3 && spec?.mode==='visual' && matches[0]?.status==='PASS'){
        const result=matches[0];
        try {
          const refs=[result.images?.actual,result.images?.truth,...(!spec.verifier?[result.images?.diff,result.snapshot]:[result.report])];
          for(const ref of refs)requireThat(artifacts.get(artifactRef(ref)).length,'空工件');
          requireThat(result.images.truth.sha256===result.baseline?.truth?.sha256,'基准图不符');
        }catch{gaps.push(check);}
      }
      if (matches[0]?.status==='BLOCK') {
        const approved=run.baseline.cases.filter(test=>test.check===check);
        if (!(check==='functional'||['visual','builtin-visual'].includes(config.checks?.[check]?.mode)) ||
          matches[0].cases?.length!==approved.length) gaps.push(check);
      }
      if (check === 'functional' && !gaps.includes(check)) {
        const approved = run.baseline.cases.filter(test => test.check === check);
        if (!isBlackbox(config.checks?.functional, run.platform) || !approved.length ||
          matches[0].cases?.length !== approved.length) gaps.push(check);
      }
    }
    const visited = new Map();
    for (const test of run.baseline.cases) {
      const rows = run.evidence.filter(check => check.check === test.check)
        .flatMap(check => check.cases || []).filter(row => row.id === test.id);
      if (rows.length===1 && gates.verifiedBlock(rows[0],run.candidateSha,artifacts)) continue;
      if (rows.length !== 1 || rows[0].status !== 'PASS') gaps.push(test.id);
      else if (test.check === 'functional') {
        try {
          if(config.v3)requireThat(rows[0].capture,'缺少本轮留证');
          const trace = checkedTrace(test, rows[0], run.platform, artifacts, run.candidateSha);
          visited.set(test.id, new Set(trace.map(step => step.routeKey).filter(Boolean)));
        } catch { gaps.push(test.id); }
      }
    }
    if (run.platform === 'web' && checks.includes('functional')) {
      for (const behavior of run.baseline.behaviors) {
        const route = behavior.ui?.route;
        if (behavior.ui.kind === 'none' || !route?.startsWith('/') || /[:*{}]/.test(route)) continue;
        const covered = behavior.cases.filter(id => visited.has(id));
        if (covered.length && !covered.some(id => visited.get(id).has(routeKey(route)))) {
          gaps.push(behavior.id + ' 未在指定页面完成断言');
        }
      }
    }
    return gaps;
  }

  function packet(run) {
    const rows = run.evidence.flatMap(check => check.cases || []);
    const gitHandoff = run.candidateSha && config.repo ? {
      candidateSha: run.candidateSha,
      candidateRef: run.candidateRef,
      baseSha: run.baseline?.baseSha,
      repository: config.github?.repository,
      target: config.github?.target || config.target
    } : undefined;
    return {
      runId: run.id, revision: run.revision, planHash: run.planHash, candidateSha: run.candidateSha,
      baseSha: run.baseline.baseSha, candidateRef: run.candidateRef,
      ...(gitHandoff && { gitHandoff }),
      changedFiles: [...new Set(Object.values(run.units).flatMap(unit => unit.attempts.at(-1)?.result.files || []))],
      requirementVersion: run.draftVersion, notApplicable:run.notApplicable,
      releasePreview: run.profile === 'delivery' && !run.legacyLocalOnly ? require('./release-policy.cjs').previewRelease(config,run) : undefined,
      acceptanceKey: acceptanceKey(run), round: run.round, target: run.target, repository: run.repository,
      blocks:gates.blocks(run),prMode:config.release?.prMode||config.github?.prMode||'draft_pr',
      actions: !run.sessionMode && !run.legacyLocalOnly && run.profile === 'delivery' && (!gates.blocks(run).length || config.v3?.testing.block.allowReviewRequest!==false) ? ['local', 'draft_pr'] : ['local'],
      behaviors: run.baseline.behaviors.map(({ id, requirement, flow, cases }) => ({ id, requirement, flow, cases })),
      cases: run.baseline.cases.map(({ id, expected, owner, check }) => ({
        id, expected, owner, check, status: rows.find(item => item.id === id)?.status || 'NOT_RUN'
      })),
      checks: run.evidence.map(({ check, status, summary, images, hap, findings }) => ({ check, status, summary, images, hap, findings })),
      previewAvailable: preview.available, previousFailures: (run.stageAttempts || []).filter(item => item.stage!=='tdd-red' && item.status !== 'PASS').length
    };
  }

  function verifyCandidate(run, args) {
    requireThat(run.phase === 'awaiting_acceptance' && !Object.keys(run.jobs).length, 'Candidate is not awaiting acceptance');
    requireThat(run.settings === settingsFor(config), 'Project settings changed, revalidate the plan');
    requireThat(run.candidateSha === args.candidateSha && args.acceptanceKey === acceptanceKey(run), 'Stale candidate or evidence');
  }

  function verifyDecision(run, args, local=false) {
    verifyCandidate(run, args);
    const history=local && run.legacyLocalOnly ? {run,artifacts} : undefined;
    const gaps=evidenceGaps(run, run.requiredChecks, false, history);
    const names={review:'独立评审',qa:'质量核验',functional:'功能测试',visual:'视觉验证'};
    requireThat(!gaps.length,'验收证据未通过核对（'+[...new Set(gaps.map(k=>names[k]||k))].join('、')+'），请重新检查当前提交。');
  }

  function canRetest(run) {
    if(run.sessionMode)return false;
    const waived=run.phase==='complete' && run.decision?.waiveBlocks && gates.blocks(run).length;
    if (!run.candidateSha || (!waived && (run.decision || run.pr)) || run.hold?.code === 'QUOTA' || Object.keys(run.jobs).length ||
      !run.policy || run.settings !== settingsFor(config)) return false;
    if (run.phase === 'awaiting_acceptance') return true;
    if (run.phase === 'complete') return !!waived || run.profile === 'candidate';
    return run.paused && ['test', 'review'].includes(run.phase) && run.hold?.stage === run.phase;
  }

  function retest(args) {
    const run = load(args.runId);
    requireThat(canRetest(run), 'No idle reviewed or failed candidate to retest');
    requireThat(run.candidateSha === args.candidateSha, 'Stale candidate');
    // Retesting repairs missing evidence. Still require the exact current
    // candidate, settings, decision key and an idle run.
    if (run.phase === 'awaiting_acceptance') verifyCandidate(run, args);
    else requireThat(args.acceptanceKey === undefined, 'Stale acceptance key');
    // Persist the transition before starting any asynchronous work so concurrent
    // clicks cannot issue a second retest or accept the superseded evidence.
    // A user-triggered machine-only run is a new bounded execution. Keep
    // cumulative attempts for the audit trail and account per execution.
    if (run.testOnly && run.profile === 'candidate' && !run.requiredChecks.some(c => ['qa','review'].includes(c))) {
      run.deadline = Date.now() + run.policy.maxMinutes * 60000;
      run.testAttemptStart = run.attempts;
      delete run.budgetPausedAt;
    } else if (run.remainingMs !== undefined) run.deadline = Date.now() + run.remainingMs;
    delete run.remainingMs;
    run.round++;
    if(run.decision?.waiveBlocks){
      (run.waiverHistory ||= []).push({decision:run.decision,pr:run.pr,evidence:run.evidence});
      delete run.decision;
      delete run.pr;
      run.autoDraftPR=false;
    }
    run.retesting = true;
    delete run.reviewSupplements;delete run.reviewedFacts;delete run.previousReviewNotes;delete run.lastSupplementRevision;
    run.phase = 'test';
    run.testInfrastructureRetries = 0;
    run.evidence = [];
    run.hold = null;
    run.paused = false;
    syncBudget(run);
    save(run, 'RETEST_REQUESTED', { round: run.round, candidateSha: run.candidateSha });
    void preview.stop(run.id);
    return display(run);
  }

  function decide(args, changes) {
    const run = load(args.runId);
    const { action, caseId, feedback, acceptanceKey: key, candidateSha } = args;
    if (!changes && run.decision && run.decision.acceptanceKey === key && run.decision.action === action && run.candidateSha === candidateSha) {
      return display(run);
    }
    verifyDecision(run, args, !changes && action==='local');
    if(!changes&&mergeChecks.deviceRequirements(config,run).length){
      const checks=mergeChecks.evaluate(config,run,artifacts);
      requireThat(checks.device?.status==='PASS','当前执行环境未满足设备要求，请重新验证候选');
    }
    const blocked=gates.blocks(run);
    if(!changes && blocked.length)requireThat(args.waiveBlocks===true,'存在环境阻塞项，须由终验人明确豁免');
    const decision = { at: new Date().toISOString(), planHash: run.planHash, candidateSha, acceptanceKey: key,
      repository: run.repository, target: run.target, round: run.round,
      ...(run.prHistory?.length && {repairRound:run.round}),
      ...(!changes && blocked.length && {waiveBlocks:true,blocked}),
      action: changes ? 'changes' : action, caseId, feedback };
    run.decisions.push(decision);
    if (changes) {
      const test = run.baseline.cases.find(item => item.id === caseId);
      requireThat(test && feedback?.trim(), 'Specify an approved case and describe the observed problem');
      repair(run, test.owner, { status: 'FAIL', source: 'human', cases: [{ id: caseId, summary: feedback }] });
    } else {
      requireThat(packet(run).actions.includes(action), 'Action not available for this profile');
      run.decision = decision;
      run.phase = action === 'local' ? 'complete' : 'publish';
    }
    run.deadline = Date.now() + run.remainingMs;
    save(run, changes ? 'CHANGES_REQUESTED' : 'ACCEPTED', decision);
    void preview.stop(run.id);
    return display(run);
  }

  function quotaHold(run, agent, stage, units) {
    run.paused = true;
    run.hold = { code: 'QUOTA', status: 'UNAVAILABLE', agent, stage, units,
      message: agent + ' 额度不足，已停止新派发。请等待额度恢复或更换执行器，再手动继续。' };
    syncBudget(run);
  }

  function handleQuota(run, job, result) {
    const agent = job.unit ? job.request.agent || config.defaultAgent
      : job.stage === 'review' ? job.request.agent || config.reviewAgent : job.request.qaAgent || config.qaAgent;
    run.quotaAgents = [...new Set([...(run.quotaAgents || []), agent])];
    if (!job.unit) {
      if (job.stage === 'test') run.evidence = result.checks || [];
      return quotaHold(run, agent, job.stage, [job.stage === 'review' ? 'review' : 'qa']);
    }
    // A parallel job may still be QUEUED when the first request reports a
    // limit. Withdraw unsent work only. Already dispatched jobs retain their
    // original key and are polled until they settle.
    for (const [key, pending] of Object.entries(run.jobs)) {
      if (pending.state !== 'QUEUED' || !pending.unit || (pending.request.agent || config.defaultAgent) !== agent) continue;
      delete run.jobs[key];
      run.units[pending.unit].state = 'READY';
    }
    const next = run.policy.fallbackAgents.find(name => !run.quotaAgents.includes(name));
    const unit = run.units[job.unit];
    if (next) {
      unit.agent = next;
      unit.state = 'READY';
      return;
    }
    for (const task of run.baseline.tasks) {
      const peer = run.units[task.id];
      if (!eligible(run, task) || !runnable(peer) || (peer.agent || config.defaultAgent) !== agent) continue;
      peer.state = 'HELD';
      peer.failure = { status: 'UNAVAILABLE', code: 'QUOTA', agent };
    }
    const held = run.order.filter(key => run.units[key].state === 'HELD' && run.units[key].failure?.code === 'QUOTA');
    quotaHold(run, agent, job.stage, held);
  }

  function finish(run, key, snapshot, pickPreview) {
    const job = run.jobs[key];
    const result = snapshot.result || { status: 'UNAVAILABLE', code: snapshot.state };
    const wasStopped = job.state === 'STOPPING' || snapshot.state === 'CANCELED';
    delete run.jobs[key];
    const selection = modelDispatch(run,job.stage,job.unit,job.request);
    const reason = result.failure?.code || result.code;
    const unavailable = !wasStopped && result.status === 'UNAVAILABLE' &&
      require('./model-policy.cjs').modelUnavailable(reason);
    const advanceModel = shouldAdvanceModel(selection, unavailable);
    if (selection && !wasStopped) {
      const {choice,role,index,cursor}=selection;
      const invoked = job.unit || (job.stage==='review' && (result.context || result.check?.context)) || result.checks?.some(row=>row.check==='qa') || result.failure;
      if(invoked) (run.modelAttempts ||= []).push({role, unit:job.unit, round:run.round,
        index, ...choice, reason, status:result.status, next:advanceModel ? selection.next : undefined});
      delete cursor.modelRetry;
      if (advanceModel) cursor.modelIndex = index + 1;
    }
    if (!job.unit) {
      (run.stageAttempts ||= []).push({
        jobId: key, round: run.round, stage: job.request.operation || job.stage, candidateSha: job.request.candidateSha,
        status: result.status, result, ...(wasStopped && {stopped:true})
      });
    }
    if (job.unit) {
      const unit = run.units[job.unit];
      const requestedAgent = job.request.agent ?? config.defaultAgent;
      const canResume = job.request.previous?.agent === requestedAgent && !job.request.rebase;
      if (result.status === 'PASS' && (!validAgentReceipt({...config, modelRoles:job.request.modelRoles}, 'developer', requestedAgent, result, run.agentRoles) ||
          (!canResume && result.context.resumeRequested))) {
        Object.assign(result, { status: 'NOT_RUN', code: 'INVALID_AGENT_RECEIPT',
          message: '开发回执与派发的执行器、角色或会话要求不符' });
      }
      unit.attempts.push({ jobId: key, result });
      // The worker's private checkpoint owns the session, never a handoff or
      // a tool response. An agent switch only needs the previous profile name.
      delete result.sessionId;
      if (job.state !== 'QUEUED') unit.previous = { agent: requestedAgent };
      unit.state = !wasStopped && result.status === 'PASS' ? 'PASS' : 'HELD';
      unit.failure = unit.state === 'HELD' ? result : undefined;
      if (advanceModel) {
        unit.state = 'READY';
        unit.infrastructureRetries = 0;
      } else if (!wasStopped && result.code === 'QUOTA' && !selection) handleQuota(run, job, result);
      if (!wasStopped && !(selection && unavailable) && unit.state === 'HELD' && result.status === 'UNAVAILABLE' && result.failure?.retryable !== false && result.code !== 'QUOTA' &&
        (unit.infrastructureRetries || 0) < 1) {
        unit.infrastructureRetries = (unit.infrastructureRetries || 0) + 1;
        unit.state = 'READY';
      }
      if (unit.state === 'PASS') {
        const task=run.baseline.tasks.find(t=>t.id===job.unit);
        if(run.workflowSnapshot?.workflow.componentFirst && task.stage==='component'){
          const cases=run.baseline.cases.filter(c=>c.owner===task.id);
          const checks=[...new Set(cases.map(c=>c.check))];
          if(checks.length){
            unit.state='VERIFYING';
            queue(run,'test',null,{componentTask:task.id,candidateSha:result.candidateSha,includeQA:false,cases,checks});
          }
        }
        delete unit.repairContext;
        unit.commit = result.candidateSha;
        unit.inputSha = result.inputSha;
        unit.rebase = false;
      }
    } else if (job.request.operation === 'tdd-red') {
      // This is a measurement on the approved base, never a candidate failure
      // or a reason to dispatch repairs. An invalid red blocks merge only.
      run.mergeChecks = mergeChecks.evaluate(config, run, artifacts);
    } else if (job.stage === 'test' && run.sessionMode && run.manual?.localOnly) {
      run.evidence = result.checks || [];
      run.manual.gaps = localGaps(run);
      run.manual.checkStatus = !wasStopped && result.status === 'PASS' && !run.manual.gaps.length
        ? 'PASS' : result.status === 'PASS' ? 'INVALID' : result.status || 'NOT_RUN';
      run.manual.checkMessage = result.message || '';
      run.phase = 'manual';
      run.paused = true;
      run.manual.key = randomUUID();
    } else if (advanceModel) {
      if (job.stage==='test') run.evidence=result.checks || [];
    } else if (selection && unavailable && result.code!=='QUOTA') {
      failStage(run,job,result);
    } else if (!wasStopped && result.code === 'QUOTA' && ['test', 'review'].includes(job.stage)) {
      handleQuota(run, job, result);
    } else if (wasStopped) {
      run.paused = true;
      run.hold = { stage: job.stage, status: 'CANCELED' };
    } else if (job.stage === 'implement') {
      if (result.status === 'PASS') {
        run.candidateSha = result.candidateSha;
        run.candidateRef = result.candidateRef;
        run.phase = 'test';
      } else failStage(run, job, result);
    } else if (job.stage==='test' && job.request.componentTask) {
      const {componentTask,candidateSha,checks,cases}=job.request;
      const unit=run.units[componentTask];
      const scoped={...run,candidateSha,evidence:result.checks||[],requiredChecks:checks,
        baseline:{...run.baseline,cases,behaviors:run.baseline.behaviors.filter(b=>b.cases.some(id=>cases.some(c=>c.id===id)))}};
      const gaps=evidenceGaps(scoped,checks,true);
      const accepted=unit.commit===candidateSha && !gaps.length && (result.status==='PASS'||
        (result.status==='BLOCK' && gates.blocks(scoped).length>0));
      unit.componentCheck={candidateSha,status:accepted?result.status:result.status==='PASS'?'INVALID':result.status,
        checks:scoped.evidence,gaps};
      unit.state=accepted?'PASS':'HELD';
      if(!accepted)unit.failure={code:'COMPONENT_CHECK',status:unit.componentCheck.status,
        failure:{code:'COMPONENT_CHECK',message:'组件验收未通过，请检查 '+componentTask+' 的用例与证据'}};
    } else if (job.stage === 'test' && run.phase === 'preflight') {
      run.preflightEvidence = result.checks || [];
      const missing = baselineGaps(run);
      if (result.status === 'PASS' && !missing.length) {
        run.phase = run.profile === 'candidate' || run.retesting && run.candidateSha ? 'test' : 'develop';
        run.hold = null;
        holdForSchedule(run);
      } else {
        run.paused = true;
        run.hold = { stage: 'preflight', code: 'BASELINE_FAILED', status: result.status === 'PASS' ? 'NOT_RUN' : result.status,
          message: '基线质量未通过，尚未派发开发任务。请核对检查环境或修复基线后重新规划。', missing, result };
      }
    } else if (job.stage === 'test') {
      run.evidence = result.checks || [];
      if (run.mergeVerification) run.mergeChecks = mergeChecks.evaluate(config, run, artifacts);
      const missing = evidenceGaps(run, run.requiredChecks.filter(check => check !== 'review'));
      if ((result.status==='PASS' || (result.status==='BLOCK' && gates.blocks(run).length)) && !missing.length) {
        run.phase = run.requiredChecks.includes('review') ? 'review' : run.profile==='candidate' ? 'complete' : 'awaiting_acceptance';
        if (run.phase !== 'review') {
          run.remainingMs = Math.max(0, run.deadline - Date.now());
          run.retesting = false;
          run.paused = false;
        }
      } else if (!(run.testOnly && run.draftId === null) &&
        !run.evidence.some(check => check.cases?.some(row => row.category==='HEALTH_SCREEN' ||
          (row.control?.unique && ['text','value','checked','enabled','selected'].includes(row.action) && row.status==='FAIL'))) &&
        (result.status === 'UNAVAILABLE' || run.evidence.some(check => check.cases?.some(row => row.timeout))) &&
        result.failure?.retryable !== false && result.code !== 'DEVICE_UNAVAILABLE' && (run.testInfrastructureRetries || 0) < (config.v3?.repair.environmentRetries ?? 1)) {
        run.testInfrastructureRetries = (run.testInfrastructureRetries || 0) + 1;
      }
      else failStage(run, job, result.status === 'PASS' ? { ...result, status: 'NOT_RUN', missing,
        message: '测试证据校验未通过，请核对 ' + missing.join('、') } : { ...result, missing });
    } else if (job.stage === 'review') {
      run.evidence = run.evidence.filter(check => check.check !== 'review');
      if (result.check) run.evidence.push(result.check);
      const missing = evidenceGaps(run, run.requiredChecks);
      if (result.status === 'PASS' && !missing.length) {
        if (pickPreview) {
          const gate = require('./release-policy.cjs').pickGate(run, pickPreview, config.defaultAgent);
          run.stageAttempts.at(-1).picks = pickPreview.picks;
          if (gate) {
            if (gate.owner) {
              (run.pickRepairs ||= []).push({candidateSha:run.candidateSha, ...gate});
              run.units[gate.owner].repairs++;
              if (run.prAuthorization) (run.prAuthorizationHistory ||= []).push(run.prAuthorization);
              delete run.prAuthorization;
              run.autoDraftPR = false;
              repair(run, gate.owner, gate);
            } else {
              run.paused = true;
              run.hold = {stage:'review',status:'BLOCKED', ...gate};
              syncBudget(run);
            }
            return save(run, gate.code, {key, owner:gate.owner, message:gate.message});
          }
        }
        run.retesting = false;
        run.hold = null;
        if (run.mergeAuthorization) {
          try{
            const policy=require('./publish.cjs').automaticDecision(config,run,artifacts);
            requireThat(policy&&settingsFor(config)===run.settings,'发布授权已失效');
            run.decision=policy;
            run.decisions.push(policy);
            run.phase='publish';
          }catch(error){
            run.paused=true;
            run.hold={stage:'review',status:'BLOCKED',message:error.message};
          }
        } else if (run.autoDraftPR && !gates.blocks(run).length) {
          const consent = run.prAuthorization;
          requireThat(run.profile === 'delivery' && config.github?.autoDraftPR === true && consent?.planHash === run.planHash &&
            consent.repository === run.repository && consent.target === run.target, '自动 Draft PR 缺少开工授权');
          run.decision = { at: new Date().toISOString(), planHash: run.planHash, candidateSha: run.candidateSha,
            acceptanceKey: acceptanceKey(run), repository: run.repository, target: run.target, round: run.round,
            action: 'draft_pr', automatic: true, authorization: consent };
          run.decisions.push(run.decision);
          run.phase = 'publish';
          // Keep an operator pause in force even if the review finished while paused.
        } else {
          run.phase = run.profile === 'candidate' ? 'complete' : 'awaiting_acceptance';
          run.remainingMs = Math.max(0, run.deadline - Date.now());
          run.paused = false;
        }
      } else failStage(run, job, result.status === 'PASS' ? { ...result, status: 'NOT_RUN', missing,
        message: '评审回执不完整或与本轮派发不符，需复核 ' + missing.join(', ') } : result);
    } else if (job.stage === 'publish') {
      if (result.status === 'PASS' && result.candidateSha === run.candidateSha) {
        run.pr = result;
        run.phase = 'complete';
      } else failStage(run, job, result);
    }
    if (run.paused) syncBudget(run);
    const batch = run.repairBatches?.at(-1);
    const routed = !job.unit && batch && batch.stage === job.stage && batch?.round === run.stageAttempts.at(-1)?.round;
    save(run, 'ATTEMPT_FINISHED', { key, stage: job.stage, unit: job.unit, status: result.status, code: result.code,
      ...(routed && {repair:{units:batch.units,reused:batch.reused,needed:batch.needed}}) });
  }

  async function progress(id) {
    const initial = load(id);
    if (['complete', 'manual', 'awaiting_acceptance'].includes(initial.phase)) return;
    const localCheck = initial.phase==='test' && initial.sessionMode && initial.manual?.localOnly &&
      Object.values(initial.jobs).every(job=>job.stage==='test' && job.request.includeQA===false);
    const matches = localCheck ? manual.settingsMatch(config,initial) : initial.settings===settingsFor(config);
    if (!initial.policy || !matches ||
      (initial.phase==='publish'&&initial.decision?.policyMerge&&(!initial.mergeAuthorization||
        json(initial.decision.authorization)!==json(initial.mergeAuthorization)))||
      (initial.phase === 'publish' && (initial.decision?.action !== 'draft_pr' || initial.decision.acceptanceKey !== acceptanceKey(initial)))) {
      if (initial.hold?.code !== 'PLAN_CHANGED') {
        initial.paused = true;
        initial.hold = { code: 'PLAN_CHANGED', message: '项目配置或审批已变化，请恢复原配置或重新校验并开工' };
        save(initial, 'PLAN_CHANGED');
      }
      return;
    }
    if (initial.waiting && (!initial.waiting.nextAt || Date.parse(initial.waiting.nextAt) > Date.now())) return;
    if (initial.waiting && initial.phase === 'preflight' && initial.pool) {
      if (holdForSchedule(initial)) return;
      save(initial, 'POOL_READY');
    }
    for (const key of Object.keys(initial.jobs)) {
      const run = load(id);
      const job = run.jobs[key];
      if (!job) continue;
      const remote = connect(run.endpoints[job.stage]);
      if (job.blocked || job.nextPoll > Date.now() || (run.paused && ['QUEUED', 'STARTING'].includes(job.state))) continue;
      if (['QUEUED', 'STARTING'].includes(job.state)) bindJob(run, job.stage, job.unit, job.request);
      try {
        if (job.state === 'QUEUED') {
          if (run.attempts - (run.testOnly ? run.testAttemptStart || 0 : 0) >= run.policy.maxAttempts || Date.now() >= run.deadline) {
            run.paused = true;
            run.hold = { code: 'BUDGET', message: '运行预算已用完，请明确追加预算或重新规划' };
            save(run, 'BUDGET_EXHAUSTED');
            continue;
          }
          run.attempts++;
          job.state = 'STARTING';
          save(run, 'DISPATCH', { key, stage: job.stage, unit: job.unit });
        }
        let outcome;
        if (job.state === 'STOPPING') {
          outcome = await remote.call('cancel', { jobId: key });
        } else {
          outcome = await remote.call(job.state === 'RUNNING' ? 'status' : 'start',
            job.state === 'RUNNING' ? { jobId: key } : { request: job.request });
        }
        // Pin the small step traces before accepting a remote result. Re-read
        // them locally at review, acceptance and publication to detect loss.
        if (job.stage === 'test' && outcome.state === 'FINISHED' && (['PASS','BLOCK'].includes(outcome.result?.status) ||
            (job.request.operation === 'tdd-red' && outcome.result?.status === 'FAIL'))) {
          for(const check of outcome.result.checks||[]){
            if(config.checks?.[check.check]?.mode==='visual'){
              for(const ref of [check.report,check.snapshot,check.structure,check.baseline?.ir,check.baseline?.truth,...Object.values(check.images||{})].filter(Boolean)){
                try{await evidenceBytes(artifactRef(ref),[run.endpoints.test]);}catch{/* fail closed in evidenceGaps */}
              }
            }
          }
          for (const row of (outcome.result.checks||[]).flatMap(c=>c.cases||[])) {
            for (const ref of [row.trace,row.log,row.blockProof,...(Array.isArray(row.frames)?row.frames:[])].filter(Boolean)) {
              try { await evidenceBytes(artifactRef(ref), [run.endpoints.test]); }
              catch { /* evidenceGaps enforces presence and digest. */ }
            }
          }
        }
        let pickPreview;
        if (job.stage === 'review' && outcome.state === 'FINISHED' && outcome.result?.status === 'PASS' &&
            run.profile === 'delivery' && !run.legacyLocalOnly && (config.github?.cherryPick?.targets?.length || config.release?.cherryPick?.targets?.length || config.release?.autoMerge === true || config.github?.autoMerge === true)) {
          pickPreview = await require('./release-policy.cjs').inspectRelease(config, run)
            .catch(() => ({error:'目标分支预检失败，请核对本地引用'}));
        }
        const latest = load(id);
        const current = latest.jobs[key];
        if (!current) continue;
        if (['FINISHED', 'INTERRUPTED', 'CANCELED'].includes(outcome.state)) finish(latest, key, outcome, pickPreview);
        else if (current.errors || (current.state !== 'STOPPING' && current.state !== 'RUNNING') ||
            (Array.isArray(outcome.tools) && json(current.tools || [])!==json(outcome.tools))) {
          if(Array.isArray(outcome.tools)) current.tools=outcome.tools.slice(0,24);
          delete current.errors;
          delete current.error;
          delete current.nextPoll;
          if (current.state !== 'STOPPING') current.state = 'RUNNING';
          save(latest);
        }
      } catch (error) {
        const latest = load(id);
        const current = latest.jobs[key];
        if (!current) continue;
        if (current.state === 'STOPPING' && /Unknown job/.test(error.message)) {
          finish(latest, key, { state: 'CANCELED', result: { status: 'CANCELED' } });
        } else {
          current.errors = (current.errors || 0) + 1;
          current.nextPoll = Date.now() + Math.min(30000, 500 * 2 ** current.errors);
          if (current.errors >= latest.policy.serviceRetries) {
            current.blocked = true;
            latest.paused = true;
            latest.hold = { code: 'SERVICE_UNAVAILABLE', stage: current.stage, jobId: key, message: error.message };
          }
          current.error = error.message;
          save(latest, 'SERVICE_UNAVAILABLE', { key, error: error.message });
        }
      }
    }
    const run = load(id);
    if (run.paused || run.sessionMode || ['complete', 'awaiting_acceptance'].includes(run.phase)) return;
    if (run.phase === 'develop') {
      if (holdForSchedule(run)) return save(run, 'WAITING_FOR_TASKS', run.waiting);
      if (run.mergeVerification && run.round === 1 && run.requiredChecks.includes('functional') &&
          !run.stageAttempts?.some(attempt => attempt.stage === 'tdd-red') &&
          run.order.every(id => !run.units[id].attempts.length)) {
        if (Object.keys(run.jobs).length) return;
        queue(run, 'test', null, { operation: 'tdd-red', candidateSha: run.baseline.baseSha,
          checks: ['functional'], includeQA: false, cases: run.baseline.cases.filter(c => c.check === 'functional'),
          mergeVerification: { stage: 'red', planHash: run.planHash, round: run.round } });
        return save(run, 'TDD_RED_QUEUED', { baseSha: run.baseline.baseSha });
      }
      for (const key of run.order) {
        const unit = run.units[key];
        const task = run.baseline.tasks.find(item => item.id === key);
        if (!eligible(run, task) || !runnable(unit)) continue;
        if (Object.keys(run.jobs).length >= run.policy.concurrency) break;
        const agent = unit.agent || config.defaultAgent;
        if (run.quotaAgents?.includes(agent)) {
          const next = run.policy.fallbackAgents.find(name => !run.quotaAgents.includes(name));
          if (!next) {
            unit.state = 'HELD';
            unit.failure = { status: 'UNAVAILABLE', code: 'QUOTA', agent };
            quotaHold(run, agent, 'implement', [key]);
            return save(run, 'QUOTA', run.hold);
          }
          unit.agent = next;
        }
        unit.state = 'RUNNING';
        const behaviors = run.baseline.behaviors.filter(item => task.behaviors.includes(item.id));
        const instances = new Set(behaviors.flatMap(item => (item.ui.bindings || []).map(binding => binding.instance)));
        queue(run, 'implement', key, {
          task: unit.execution ? { ...task, execution: unit.execution } : task,
          sourceContext: run.sourceCards?.[key],
          dependencies: dependencyCommits(run, task), agent: unit.agent,
          previous: unit.previous && { agent: unit.previous.agent }, failure: feedback(unit.repairContext || unit.failure), rebase: unit.rebase,
          ...(unit.rebase && unit.commit && unit.inputSha && {contribution:{commit:unit.commit,inputSha:unit.inputSha}}),
          behaviors,
          cases: run.baseline.cases.filter(item => item.owner === key), openapi: scopedAPI(run.baseline.openapi, behaviors),
          components: (run.baseline.components || []).filter(component => instances.has(component.id)).map(component => ({
            ...component, manifest: JSON.parse(artifacts.get(component.ref)),
            source: config.stages?.ui ? endpoint('ui') : undefined
          }))
        });
        save(run, 'UNIT_QUEUED', { unit: key });
      }
      if (Object.keys(run.jobs).length) return;
      const held = run.order.filter(key => run.units[key].state === 'HELD');
      if (held.length) {
        run.paused = true;
        const failure = run.units[held[0]].failure?.failure;
        run.hold = { code: 'UNIT_HELD', units: held, reason:failure?.code,
          message: failure?.message || '请为暂停的任务选择接力执行器或重试' };
        syncBudget(run);
        return save(run, 'UNIT_HELD', run.hold);
      }
      requireThat(Object.values(run.units).every(unit => unit.state === 'PASS'), 'No runnable tasks');
      run.phase = 'integrate';
    }
    if (Object.keys(run.jobs).length) return;
    const readOnlyAgent = run.phase === 'review' ? run.reviewAgent || config.reviewAgent
      : run.phase === 'test' && run.requiredChecks.includes('qa') ? run.qaAgent || config.qaAgent : undefined;
    if (readOnlyAgent && run.quotaAgents?.includes(readOnlyAgent)) {
      quotaHold(run, readOnlyAgent, run.phase, [run.phase === 'review' ? 'review' : 'qa']);
      return save(run, 'QUOTA', run.hold);
    }
    if (run.phase === 'preflight') {
      queue(run, 'test', null, { operation: 'preflight', candidateSha: run.baseline.baseSha,
        checks: run.qualityChecks, includeQA: false, cases: [] });
    } else if (run.phase === 'integrate') {
      queue(run, 'implement', null, { operation: 'integrate',
        commits: run.order.map(key => run.units[key]).filter(unit => unit.commit !== unit.inputSha).map(unit => unit.commit) });
    } else if (run.phase === 'test') {
      queue(run, 'test', null, { checks: expectedChecks(run), includeQA: run.requiredChecks.includes('qa'),
        ...(run.mergeVerification && { mergeVerification: { stage: 'green', planHash: run.planHash, round: run.round } }),
        qaAgent: run.qaAgent, cases: run.baseline.cases });
    } else if (run.phase === 'review') {
      queue(run, 'review', null, { requiredChecks: run.requiredChecks.filter(check => check !== 'review'),
        evidence: run.evidence, baselineEvidence: run.preflightEvidence, behaviors: run.baseline.behaviors, cases: run.baseline.cases,
        ...(run.notApplicable?.length&&{tasks:run.baseline.tasks.map(({paths})=>({paths})),components:run.baseline.components}),
        deliveryHistory:{runId:run.id,round:run.round,attempts:run.modelAttempts,
          ...require('./review.cjs').reviewHistory(db,run,config,artifacts),
          verifiedSteps:require('./review-evidence.cjs').verifiedSteps(run,artifacts),
          ...(run.reviewSupplements?.length && {supplements:run.reviewSupplements.filter(r=>r.sha===run.candidateSha),
            previousNotes:run.previousReviewNotes}),
          observations:db.prepare("SELECT seq,at,data FROM events WHERE run=? AND kind='OBSERVED' ORDER BY seq DESC LIMIT 12").all(run.id)
            .reverse().map(({seq,at,data})=>({seq,at,...JSON.parse(data)})),
          stages:run.stageAttempts.map(s=>({stage:s.stage,round:s.round,status:s.status,candidate:s.candidateSha})),
          units:run.order.map(id=>({id,attempts:run.units[id].attempts.map(a=>({commit:a.result?.candidateSha,
            resumed:a.result?.context?.resumed,role:a.result?.context?.role,status:a.result?.status}))}))},
        agent: run.reviewAgent });
    } else if (run.phase === 'publish') {
      const missing = evidenceGaps(run, run.requiredChecks);
      const secret = require('./github-auth.cjs').signingKey(config,'workflow');
      if (missing.length || !secret) {
        run.paused = true;
        run.hold = { stage: 'publish', status: 'NOT_RUN', missing, message: !secret ? 'Release signing secret is unavailable' : undefined };
        return save(run, 'PUBLISH_BLOCKED', run.hold);
      }
      const request = { ...common(run), target: run.target, cases: run.baseline.cases.filter(test => test.check === 'functional'),
        ...((run.notApplicable?.length||run.decision?.policyMerge) && {scope:{behaviors:run.baseline.behaviors,
          cases:run.baseline.cases,components:run.baseline.components,tasks:run.baseline.tasks.map(({paths})=>({paths}))}}),
        reviewAgent: run.reviewAgent ?? config.reviewAgent,
        ...(run.requiredChecks.includes('qa') ? { qaAgent: run.qaAgent ?? config.qaAgent } : {}),
        evidence: run.evidence, baselineEvidence: run.preflightEvidence, decision: run.decision, round: run.round,
        ...(run.reviewPanel&&{reviewPanelId:require('./protocol.cjs').revisionFor(run.reviewPanel)}),
        serviceContract: run.contracts.publish, title: run.baseline.title };
      queue(run, 'publish', null, { ...request, grant: grantFor(secret, request) });
    }
    save(run, 'STAGE_QUEUED', { phase: run.phase });
  }

  let ticking = false;
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      for (const row of db.prepare("SELECT id FROM runs WHERE json_extract(data,'$.phase') <> 'complete'").all()) {
        try { await progress(row.id); }
        catch (error) {
          const run = load(row.id);
          run.paused = true;
          run.hold = { status: 'UNAVAILABLE', message: error.message };
          save(run, 'WORKFLOW_ERROR', run.hold);
        }
      }
      const pending=db.prepare(`SELECT id FROM runs WHERE json_extract(data,'$.phase')='complete'
        AND json_extract(data,'$.decision.policyMerge')=1 AND json_extract(data,'$.mergeAuthorization.autoMerge')=1
        AND COALESCE(json_extract(data,'$.mergeResult.status'),'waiting')='waiting'`).all();
      for(const {id} of pending)await advancePublished(id,{load,save,matches:r=>r.settings===settingsFor(config),
        merge:(run,guard)=>require('./publish.cjs').autoMergeAfterPublish(config,run,artifacts,AbortSignal.timeout(25000),guard)});
    } finally { ticking = false; }
  };
  const toolRunId = object({ runId: string }, ['runId']);
  const draftProps = { draftId: string, version: integer };
  const decisionProps = { runId: string, candidateSha: string, acceptanceKey: string };
  const decisionFields = Object.keys(decisionProps);
  function agentChoices(role) {
    return Object.keys(config.agents || {}).filter(name => {
      try {
        validateAgent(config, name, role !== 'developer');
        assertAgentRole(config, name, role);
      }
      catch { return false; }
      return true;
    });
  }
  async function handleMergePR(args) {
    const run = load(args.runId);
    requireThat(run.settings === settingsFor(config), 'Project settings changed, revalidate the plan');
    const policy = require('./release-policy.cjs').policyFor(config);
    const publishMod = require('./publish.cjs');
    const receipt = policy.provider === 'github'
      ? await publishMod.mergeGitHub(config, run, args, undefined, artifacts)
      : await publishMod.mergePullRequest(config, run, args, undefined, artifacts);
    const latest = load(args.runId);
    requireThat(latest.phase === 'complete' && latest.candidateSha === args.sha &&
      latest.decision?.acceptanceKey === args.acceptanceKey, 'Candidate changed');
    const beforeReceipt = json(latest);
    if (['return-to-developer', 'base-changed'].includes(receipt.status)) {
      let owner;
      let reason;
      let confirmed = receipt.status === 'base-changed';
      try {
        requireThat(receipt.status !== 'base-changed', '目标分支已变化');
        const settings = { ...(config.github || {}), ...(config.release || {}) };
        if (policy.provider === 'github') {
          const token = process.env[settings.tokenEnv || 'DELIVERY_GITHUB_TOKEN'];
          requireThat(token, '缺少 GitHub 凭据');
          const response = await fetch((settings.api || 'https://api.github.com') + '/repos/' + args.repository + '/pulls/' + args.number, {
            redirect: 'error', signal: AbortSignal.timeout(20000),
            headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' }
          });
          requireThat(response.ok, '无法重新核对 PR');
          const pr = await response.json();
          confirmed = true;
          requireThat(pr.number === args.number && pr.state === 'open' && pr.merged !== true && pr.mergeable === false &&
            pr.head?.sha === args.sha && pr.head?.ref === latest.pr.branch && pr.head?.repo?.full_name === args.repository &&
            pr.base?.ref === args.target && pr.base?.repo?.full_name === args.repository && pr.base?.sha === args.baseSha,
            'PR 或目标分支已变化');
        } else {
          const forge = require('./forges.cjs').createForgeClient(policy.provider, settings, latest.pr.branch, latest, AbortSignal.timeout(20000));
          const st = await forge.getState(args.number);
          confirmed = true;
          requireThat(st.open && !st.merged && st.conflict && st.headSha === args.sha && st.baseRef === args.target, 'PR 或目标分支已变化');
        }
        const files = (await git(config.repo, ['diff', '--name-only', '-z', args.baseSha, args.sha, '--'], undefined, true)).split('\0').filter(Boolean);
        requireThat(files.length, '候选没有可归属的变更');
        const owners = new Set();
        for (const file of files) {
          const matches = latest.baseline.tasks.filter(task => task.paths.some(scope => file === scope || file.startsWith(scope + '/')));
          requireThat(matches.length === 1, '变更归属不明确');
          owners.add(matches[0].id);
        }
        requireThat(owners.size === 1, '冲突涉及多个任务');
        owner = [...owners][0];
        const unit = latest.units[owner];
        requireThat(unit?.state === 'PASS' && unit.previous?.agent && (unit.agent || config.defaultAgent) === unit.previous.agent &&
          unit.commit && unit.inputSha && unit.commit !== unit.inputSha, '无法确认原开发者');
      } catch (error) {
        if (!confirmed) throw new Error('PR 状态暂时无法核对，原授权与分支已保留，请重试');
        reason = error.message;
      }
      const current = load(args.runId);
      requireThat(current.phase === 'complete' && current.candidateSha === args.sha &&
        current.decision?.acceptanceKey === args.acceptanceKey && json(current) === beforeReceipt, 'Candidate changed');
      (latest.prHistory ||= []).push(latest.pr);
      if (latest.prAuthorization) (latest.prAuthorizationHistory ||= []).push(latest.prAuthorization);
      delete latest.pr;
      delete latest.decision;
      delete latest.prAuthorization;
      latest.autoDraftPR = false;
      if (owner && !reason) {
        latest.deadline = Date.now() + Math.max(0, latest.remainingMs || 0);
        latest.paused = false;
        latest.retesting = false;
        repair(latest, owner, { status: 'FAIL', source: 'merge', code: 'MERGE_CONFLICT',
          message: '已发布的 PR 存在合并冲突，请在原任务工作区修复并重新验证。' });
      } else {
        latest.paused = true;
        latest.hold = { stage: 'merge', status: 'BLOCKED', code: 'MERGE_CONFLICT_TAKEOVER',
          message: reason || '无法安全确定冲突归属，请人工接管' };
      }
    }
    latest.mergeResult = receipt;
    save(latest, 'GITHUB_MERGE', { number: args.number, ...receipt });
    return receipt;
  }

  const planning = require('./planning.cjs').planningTools(db, config, artifacts, { importComponent, service, verifyComponents, inbox:local });
  const workbench = require('./workbench.cjs');
  const ask = workbench.assistant(config,db);
  const questions=new Map();
  const isQuestion=id=>/^ask-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
  const replies=require('./brief-stream.cjs').briefStream(()=>({version:1}));
  async function question(args){
    const briefId=args.streamId;
    if(!briefId)return ask(args,board());
    requireThat(isQuestion(briefId)&&!questions.has(briefId),'请重新发起提问');
    const controller=new AbortController();
    questions.set(briefId,controller);
    const item={briefId,version:1};
    try{
      const answer=await ask(args,board(),{signal:controller.signal,onEvent:replies.start(item)});
      return {...answer,tools:replies.summary(item)};
    } finally {
      questions.delete(briefId);
      replies.changed({briefId,version:2});
    }
  }
  function board() {
    const settings=settingsFor(config);
    const rows=db.prepare("SELECT data FROM runs WHERE json_extract(data,'$.project')=? AND json_extract(data,'$.phase') IN ('develop','preflight') ORDER BY rowid DESC").all(config.project);
    return rows.flatMap(row=>workbench.cards(JSON.parse(row.data),settings,config));
  }
  const tools = {
    ...planning.tools, ...local.tools,
    project_memory: tool('Read or explicitly replace the local project note and suggestion permission.',
      object({version:string,note:{type:'string'},dispatch:{type:'boolean'}}),
      args=>require('./project-memory.cjs').memory(db,config,args?.version!==undefined?args:undefined)),
    desktop_receipt: tool('Record one idempotent desktop usage event, without transcript or tool output.',
      object({host:string,role:string,receipt:string,usage:require('./usage.cjs').desktopSchema},['host','role','receipt','usage']),
      args=>require('./project-usage.cjs').desktopReceipt(db,config,args)),
    project_usage: tool('Project token counters by local day, role and model.',object(),()=>require('./project-usage.cjs').projectUsage(db,config)),
    task_board: tool('List approved tasks or explicitly release one ready manual task group.',
      require('./core/contract.cjs').boardSchema,
      args=>{
        require('./core/contract.cjs').boardRequest(args);
        if(args.action==='list')return {cards:board()};
        if(args.action==='confirm')require('./project-memory.cjs').verify(db,config,args);
        else requireThat(args.action==='start','未知看板操作');
        const run=load(args.runId);
        const units=workbench.release(run,settingsFor(config),args,config);
        save(run,'TASK_SCHEDULED',{unitId:args.unitId,units,mode:'auto',source:args.action==='confirm'?'assistant-confirmed':'board'});
        return {queued:true,units};
      }),
    assistant_query: tool('Ask the configured read-only planner once. Requires an explicit user request.',
      object({question:string,confirmed:{type:'boolean'},streamId:string,history:{type:'array',items:{type:'string'},maxItems:6}},['question','confirmed']),question),
    stop_assistant: tool('Stop only the matching local assistant request.',object({streamId:string},['streamId']),({streamId})=>{
      const request=questions.get(streamId);
      request?.abort();
      return {stopped:!!request};
    }),
    project_info: tool('Inspect project, HEAD, check modes, agent profiles, budget and destination.', object({identityOnly:{type:'boolean'}}), async ({identityOnly}={}) => {
      const info = projectInfo(config);
      if(identityOnly)return {project:info.project,platform:info.platform,profile:info.profile,workspaceKey:workspaceKey(config)};
      const testChecks = expectedChecks(info);
      const checkModes = Object.fromEntries(testChecks.map(name => [name, config.checks?.[name]?.mode || 'command']));
      const nativeCaseChecks = testChecks.filter(name => checkModes[name] === 'arkui' && config.checks[name].uiTest === true);
      const caseChecks = testChecks.filter(name => {
        const spec = config.checks?.[name];
        return spec && !['quality','arkui-build'].includes(spec.mode) && (nativeCaseChecks.includes(name) || spec.mode === 'web' || spec.mode === 'visual' || (!spec.installOnly && spec.report && spec.command));
      });
      const gitInfo=config.repo?await require('./git-config.cjs').inspectGit(config):undefined;
      return { ...info, workflowVersion:config.v3?3:2,
        execution:config.v3?.workflow.execution||'hybrid',supportsSession:!!tools.start_session_run,
        testChecks, checkModes, caseChecks, nativeCaseChecks,
        hasExampleTasks: !!tools.example_tasks, isOpenHarmonyPilot: config.openHarmonyPilot === true,
        arkuiDevice: config.arkui?.device === 'unconfigured' ? '' : config.arkui?.device,
        hasTestIds: !!config.testIds, hasPlanning: true, piLeadModel:require('./model-store.cjs').piLead(config)?.model, plannerAgent:config.planningAgent||info.modelRoles?.planner?.provider, workspaceKey:workspaceKey(config),
        resumeAgents: agentChoices('developer').filter(name => supportsResume(config.agents[name])),
        developmentAgents: agentChoices('developer'), qaAgents: agentChoices('qa'), reviewAgents: agentChoices('review'),
        git:gitInfo, baseSha:gitInfo?.baseSha };
    }),
    github_device_auth: tool('Interactive GitHub browser consent for this local project. No token is returned.',
      object({action:{...string,enum:['status','begin','poll','forget']}},['action']),
      ({action})=>require('./github-auth.cjs').deviceFlow(config,action)),
    configure_git_pr: tool('Inspect or update local Git / PR/MR link configuration across GitHub, GitLab, Gitea, Gerrit, or Gitee. Omit apply or set apply:false to preview first.',
      object({
        provider: { ...string, enum: ['github', 'gitlab', 'gitea', 'gerrit', 'gitee'] },
        prUrl: string, repository: string, target: string, remote: string,
        api: string, tokenEnv: string,
        profile: { ...string, enum: ['local', 'delivery'] },
        autoDraftPR: { type: 'boolean' },
        prMode: { ...string, enum: ['draft_pr', 'ready_pr', 'local_branch', 'push'] },
        mergeMethod: { ...string, enum: ['merge', 'squash', 'rebase'] },
        branchTemplate: string,
        autoMerge: { type: 'boolean' },
        protectedBranches: { type: 'array', items: string },
        cherryPickTargets: { type: 'array', items: string },
        commitTemplate: string,
        commitTypes: { type: 'array', items: string },
        defaultType: string,
        defaultScope: string,
        singleCommitStrategy: { ...string, enum: ['amend', 'squash'] },
        apply: { type: 'boolean' }
      }),
      args => require('./git-config.cjs').configureGitPR(config, args)),
    list_drafts: tool('List saved draft IDs and current versions.', object(), async () => {
      const result = await service('requirements').call('list_drafts');
      const needsBackfill = (result.drafts || []).some(d => !d.createdAt);
      if (!needsBackfill) return result;
      const runTs = new Map(db.prepare(
        "SELECT json_extract(r.data,'$.draftId') AS draftId, min(e.at) AS createdAt, max(e.at) AS updatedAt FROM runs r JOIN events e ON e.run=r.id WHERE json_extract(r.data,'$.draftId') IS NOT NULL GROUP BY draftId"
      ).all().map(row => [row.draftId, row]));
      return {
        ...result,
        drafts: result.drafts.map(d => {
          if (d.createdAt) return d;
          const ts = runTs.get(d.id);
          return ts ? { ...d, createdAt: ts.createdAt, updatedAt: d.updatedAt || ts.updatedAt } : d;
        })
      };
    }),
    test_assets: tool('Inspect or manage project-scoped declarative UI tests. Run selected IDs on pinned HEAD without agents.',
      object({action:{type:'string',enum:['summary','read','inspect','list','save','undo_import','remove','run']},offset:integer,
        revision:integer,suite:record,ids:{type:'array',items:string},replace:{type:'boolean'},baseSha:string},[]),
      args => require('./verify/assets.cjs').manage(db, config, args, runAssets)),
    test_draft: tool('Test the saved draft against the displayed project HEAD. Machine checks only, no agents or publishing.',
      object({ ...draftProps, baseSha: string, taskId: string }, ['draftId', 'version', 'baseSha']), testDraft),
    retest_candidate: tool('Re-run candidate checks and configured review, invalidate previous acceptance. Supply acceptanceKey if awaiting acceptance.',
      object(decisionProps, ['runId', 'candidateSha']), retest),
    get_page_cases: tool('Read Web or OpenHarmony UI cases from the configured Git baseline or fixed GitHub commit.',
      object({ baseSha: string }, ['baseSha']), ({ baseSha }) => require('./page-cases.cjs').readLibrary(config, baseSha)),
    get_test_ids: tool('Read component test IDs at a fixed Git baseline.',
      object({ baseSha: string }, ['baseSha']), ({ baseSha }) => require('./test-ids.cjs').getTestIds(config, baseSha)),
    list_components: tool('List DevBaton bundles and component IDs without rendering designs.', object(), async () => ({
      bundles: [...local.bundles(), ...(config.stages?.ui ? (await service('ui').call('app_list_bundles')).bundles : [])]
    })),
    github_merge: tool('Check and merge a published GitHub PR only with separate explicit human approval.',
      object({ runId:string, repository:string, target:string, number:integer, sha:string, baseSha:string,
        acceptanceKey:string, confirm:{type:'boolean'} }, ['runId','repository','target','number','sha','baseSha','acceptanceKey','confirm']),
      args => handleMergePR(args)),
    merge_pr: tool('Check and merge a published PR/MR (GitHub, GitLab, Gitea, or Gerrit) on an allowed non-protected branch with explicit approval.',
      object({ runId:string, repository:string, target:string, number:integer, sha:string, baseSha:string,
        acceptanceKey:string, confirm:{type:'boolean'} }, ['runId','repository','target','number','sha','baseSha','acceptanceKey','confirm']),
      args => handleMergePR(args)),
    release_preview: tool('Preview GitHub/Forge publication without writing.',
      object({runId:string,candidateSha:string,subject:string},['runId','candidateSha']), async ({runId,candidateSha,subject})=>{
        const run=load(runId);
        requireThat(run.phase==='awaiting_acceptance' && run.profile==='delivery' && run.candidateSha===candidateSha,'Stale candidate');
        const release=require('./release-policy.cjs');
        const preview=await release.inspectRelease(config,run);
        if(typeof subject==='string')preview.subjectValid=release.validSubject(subject, config.release?.commit || config.github?.commit);
        return preview;
      }),
    acceptance_packet: tool('Get acceptance cases, evidence and decision key for the reviewed candidate.', toolRunId, ({ runId }) => {
      const run = load(runId);
      requireThat(run.phase === 'awaiting_acceptance', 'Not awaiting acceptance');
      return packet(run);
    }),
    ...manual.tools({config,load,save,preview,display,startLocalChecks,localGaps}),
    ...require('./session-run.cjs').tools({config,db,load,save,display,service,plan,endpoint,connect,verifyComponents}),
    start_preview: tool('Run the exact reviewed Web candidate locally.', object(decisionProps, decisionFields), async args => {
      const run = load(args.runId);
      const verify = run.phase==='manual' ? r=>manual.verify(config,r,args) : r=>verifyDecision(r,args,true);
      verify(run);
      const result = await preview.start(run);
      verify(load(args.runId));
      return result;
    }),
    stop_preview: tool('Stop the local Web preview.', toolRunId, async ({ runId }) => {
      await preview.stop(runId);
      return { stopped: true };
    }),
    accept_candidate: tool('Only after explicit human acceptance. local retains the commit. draft_pr pushes and creates a Draft PR.',
      object({ ...decisionProps, waiveBlocks:{type:"boolean"}, action: string }, [...decisionFields, 'action']), args => decide(args, false)),
    request_changes: tool('Return a reviewed case to its task with human feedback and rerun dependent tasks and checks.',
      object({ ...decisionProps, caseId: string, feedback: string }, [...decisionFields, 'caseId', 'feedback']), args => decide(args, true)),
    create_draft: tool('Create a requirements draft via the configured independent service.', object({ draft: record }, ['draft']),
      args => service('requirements').call('create_draft', args)),
    get_draft: tool('Read a requirements draft.', object(draftProps, ['draftId']), args => service('requirements').call('get_draft', args)),
    update_draft: tool('Edit the selected draft version.', object({ ...draftProps, draft: record }, ['draftId', 'version', 'draft']),
      args => service('requirements').call('update_draft', args)),
    validate_draft: tool('Preflight and fingerprint the complete execution plan before approval.',
      object({ draft: record, pool: record, candidateSha: string, autoDraftPR: { type: 'boolean' } }, ['draft']), validate),
    import_component: tool('Export and pin a DevBaton component and its content hashes.', object({ bundleId: string, itemId: string }, ['bundleId', 'itemId']),
      ({ bundleId, itemId }) => importComponent(bundleId, itemId)),
    approve_and_start: tool('Start exactly the human-approved draft revision.', object({ ...draftProps, approval: string, pool: record, planHash: string, candidateSha: string, autoDraftPR: string, autoMerge:string },
      ['draftId', 'version', 'approval', 'planHash']), start),
    revoke_merge: tool('Withdraw unattended publication permission for this run and plan.',
      object({runId:string,planHash:string},['runId','planHash']),({runId,planHash})=>{
        const run=load(runId);
        requireThat(run.planHash===planHash&&run.mergeAuthorization&&!['merged','already-merged'].includes(run.mergeResult?.status),
          '没有对应的自动合入授权');
        delete run.mergeAuthorization;
        if(run.phase==='publish'){
          run.paused=true;
          run.hold={stage:'publish',status:'BLOCKED',message:'自动发布授权已撤销'};
        }
        save(run,'MERGE_PERMISSION_REVOKED',{planHash});
        return display(run);
      }),
    list_runs: tool('List resumable delivery runs.', object(), () => {
      const decisions=require('./studio/board-decisions.cjs').decisionsFor(config);
      const timestamps = new Map(db.prepare('SELECT run, min(at) AS createdAt, max(at) AS updatedAt FROM events GROUP BY run')
        .all().map(row => [row.run, row]));
      return { runs: db.prepare('SELECT data FROM runs ORDER BY rowid DESC').all().map(row => {
        const run = JSON.parse(row.data);
        const ts = timestamps.get(run.id);
        const tokenTotal = summarizeTokens(promptHistory(run)).total;
        return { id: run.id, ...(run.manual?.localOnly && {localCheckStatus:run.manual.checkStatus}), sessionMode:!!run.sessionMode, title: run.baseline.title, platform: run.platform, phase: run.phase, deliveryStatus: classifyRunStatus(run), ...(waitingForCandidate(run) && {waitingForCandidate:true}), paused: run.paused, ...(run.decision?.manual && {manualAccepted:true}), ...(run.decision?.action === 'closed' && { closed: true }),
          ...(ts?.createdAt && { createdAt: ts.createdAt }), ...(ts?.updatedAt && { updatedAt: ts.updatedAt }),
          ...(run.mergeVerification && run.pr?.number && {pr:{number:run.pr.number}, mergeResult:run.mergeResult,
            buildDecisions:decisions(run),
            mergePending:!['merged','already-merged'].includes(run.mergeResult?.status),
            dualPassed:run.mergeChecks?.eligible === true && run.mergeChecks?.candidateSha===run.candidateSha && run.mergeChecks?.round===run.round}),
          ...(Object.values(run.jobs).some(j=>j.request?.operation==='tdd-red') && {testingBase:true}),
          modelCalls:tokenTotal.attempts,
          ...(tokenTotal.hasUsage && { tokens: { input: tokenTotal.input, output: tokenTotal.output, cacheRead: tokenTotal.cacheRead, total: tokenTotal.total } }),
          candidateSha: run.candidateSha, candidateRef: run.candidateRef, draftId: run.draftId, round: run.round,
          ...(require('./review-evidence.cjs').eligible(run) && run.settings===settingsFor(config) && {canSupplement:true}),
          profile: run.profile, testOnly: run.testOnly, draftVersion: run.draftVersion, canRetest: canRetest(run), waiting: run.waiting,
          active: Object.values(run.jobs).map(job => job.unit || job.stage), reason: run.hold?.code, message: run.hold?.message, attempts: run.attempts };
      }) };
    }),
    pending_work: tool('List due, scheduled, paused, awaiting-acceptance runs and unstarted pending drafts for relay or scheduled agent execution.', object(), async () => {
      const nowMs = Date.now();
      const rows = db.prepare('SELECT data FROM runs ORDER BY rowid DESC').all().map(row => JSON.parse(row.data));
      const draftsData = config.stages?.requirements
        ? await service('requirements').call('list_drafts').catch(() => ({ drafts: [] }))
        : { drafts: [] };
      const allDrafts = draftsData?.drafts || [];
      const due = [], scheduled = [], active = [], awaitingCandidate = [], awaitingAcceptance = [], paused = [];
      for (const run of rows) {
        if (run.phase === 'complete') continue;
        const deliveryStatus = classifyRunStatus(run);
        const entry = {
          id: run.id, title: run.baseline?.title || run.id, draftId: run.draftId, draftVersion: run.draftVersion,
          phase: run.phase, deliveryStatus, paused: run.paused, reason: run.hold?.code, waiting: run.waiting
        };
        if (waitingForCandidate(run)) awaitingCandidate.push(entry);
        else if (deliveryStatus === 'AWAITING_ACCEPTANCE') awaitingAcceptance.push(entry);
        else if (deliveryStatus === 'SCHEDULED') {
          const nextAtMs = run.waiting?.nextAt ? Date.parse(run.waiting.nextAt) : NaN;
          if (Number.isFinite(nextAtMs) && nextAtMs <= nowMs) due.push(entry);
          else scheduled.push(entry);
        } else if (deliveryStatus === 'PAUSED') paused.push(entry);
        else {
          active.push(entry);
          if (run.phase === 'develop' && Object.values(run.units || {}).some(u => u.state === 'READY')) due.push(entry);
        }
      }
      const pendingDrafts = allDrafts.filter(d =>
        !rows.some(r => r.draftId === d.id && !r.testOnly && (r.phase !== 'complete' || r.draftVersion === d.version)));
      return { project: config.project, now: new Date(nowMs).toISOString(), due, scheduled, active, awaitingCandidate, awaitingAcceptance, paused, pendingDrafts };
    }),
    review_evidence: tool('Attach a verified same-commit test run to a case, or explicitly request one review of new evidence.',
      object({action:{type:'string',enum:['attach','review']},runId:string,caseId:string,sourceId:string,
        candidateSha:string,revision:string,confirmed:{type:'boolean'}},['action','runId','candidateSha']),
      args=>require('./review-evidence.cjs').manage({config,load,save,gaps:evidenceGaps,store:artifacts,syncBudget,settingsFor},args)),
    observe_run: tool('Record an explicit local observer checkpoint for independent delivery verification.', toolRunId, ({runId})=>{
      const run=load(runId);
      const point={id:randomUUID(),round:run.round,phase:run.phase,attempts:run.attempts,candidate:run.candidateSha};
      save(run,'OBSERVED',point);
      return point;
    }),
    run_brief: tool('Check progress, next action, first failed case per check and prompt bytes. Up to 20 tasks and 16 checks. No logs.', object({runId:string,details:{type:'boolean'}},['runId']),
      ({ runId,details }) => runBrief(load(runId),details)),
    workflow_settings: tool('Inspect, preview or save project workflow configuration and review rules.',
      object({apply:{type:'boolean'}, revision:string, yaml:string, rules:string, patch:record},[]),
      args=>require('./workflow-config.cjs').manage(config,args)),
    run_delta: tool('Fetch changed run details since an event sequence.',
      object({runId:string,afterSeq:integer},['runId']),({runId,afterSeq})=>{
        const {seq}=db.prepare('SELECT max(seq) AS seq FROM events WHERE run=?').get(id(runId));
        return seq!=null && seq===afterSeq ? {unchanged:true,seq} : {seq,run:display(load(runId))};
      }),
    run_status: tool('Read the full task graph, attempts, evidence and recent events. Prefer run_brief for progress.', toolRunId, ({ runId }) => display(load(runId))),
    run_digest: tool('Read a compact zero-polling digest of status, blockers, tasks/checks progress, and estimated token cost.', toolRunId,
      ({ runId }) => buildRunDigest(load(runId), config)),
    read_run_artifact: tool('Read a verified artifact referenced by this run, including artifacts stored by independent stages.',
      object({ runId: string, ref: record, offset: integer }, ['runId', 'ref']), ({ runId, ref, offset = 0 }) => runArtifact(runId, ref, offset)),
    schedule_task: tool('Release or defer an unstarted task. Scheduled times must include a timezone. A paused run stays paused.',
      object({ runId: string, unitId: string, mode: { ...string, enum: ['auto', 'manual', 'scheduled'] }, notBefore: string },
        ['runId', 'unitId', 'mode']),
      ({ runId, unitId, mode, notBefore }) => {
        const run = load(runId);
        requireThat(run.phase === 'develop' && run.settings === settingsFor(config), 'No active development schedule');
        const execution = executionFor({ mode, notBefore }, unitId);
        const units = rescheduleGroup(run, id(unitId, 'unit ID'), execution);
        holdForSchedule(run);
        save(run, 'TASK_SCHEDULED', { unitId, units, ...execution });
        return display(run);
      }),
    pause_run: tool('Pause new dispatches; running jobs may finish.', toolRunId, ({ runId }) => {
      const run = load(runId);
      requireThat(!['complete', 'manual', 'awaiting_acceptance'].includes(run.phase), 'No active dispatch');
      run.paused = true; syncBudget(run); save(run, 'PAUSED'); return display(run);
    }),
    verify_local_repair: tool('Preview a local correction (linear commits allowed for local-only desktop handoffs). Supply the verified plan hash to repeat all gates. On DESKTOP_OFFLINE only, restoreChecks can recover the previous correction’s QA/review roles.',
      object({runId:string,previous:string,candidate:string,approval:string,proofs:{type:'array',maxItems:12,items:object({caseId:string,sourceId:string},['caseId','sourceId'])},restoreChecks:{type:'boolean'}},['runId','previous','candidate']),
      async ({runId,previous,candidate,approval,proofs=[],restoreChecks=false})=>{
        const run=load(runId);
        const fix=await require('./local-repair.cjs').localRepair(config,run,previous,candidate,restoreChecks);
        const receipts=require('./review-evidence.cjs').candidateReceipts(config,run,candidate,proofs);
        if(proofs.length)fix.planHash=require('./protocol.cjs').revisionFor([fix.planHash,proofs]);
        if(!approval)return fix;
        requireThat(approval===fix.planHash,'Correction changed since validation');
        const ref='refs/delivery/'+runId+'/'+candidate;
        await git(config.repo,['update-ref',ref,candidate]);
        requireThat(json(load(runId))===json(run),'Stale repair');
        (run.corrections ||= []).push({previous, candidate, files:fix.files,previousPlanHash:run.planHash,
          restoreChecks,previousRoles:run.modelRoles, previousChecks:run.preflightEvidence,planHash:approval,at:new Date().toISOString()});
        run.planHash=approval;
        run.modelRoles=fix.modelRoles;
        run.roleCursors={};
        run.candidateSha=candidate;
        delete run.reviewSupplements;delete run.reviewedFacts;delete run.previousReviewNotes;delete run.lastSupplementRevision;
        Object.assign(run,receipts);
        run.candidateRef=ref;
        const needsPreflight = run.qualityChecks.length && baselineGaps(run).length !== 0;
        run.retesting=true;
        run.round++;
        if (needsPreflight) run.preflightEvidence=[];
        run.evidence=[];
        run.hold=null;
        run.phase=needsPreflight?'preflight':'test';
        run.paused=false;
        run.testInfrastructureRetries=0;
        syncBudget(run);
        save(run,'LOCAL_REPAIR',{previous,candidate,planHash:approval});
        return display(run);
      }),
    repair_review: tool('Repair blocking findings of this failed local review within the approved budget.',
      object({runId:string,candidateSha:string,notes:record,outstanding:{type:"array",items:record}},['runId','candidateSha']), ({runId,candidateSha,notes={},outstanding=[]})=>{
        const run=load(runId);
        requireThat(run.settings===settingsFor(config),'Project settings changed');
        const groups=require('./review-repairs.cjs').repairGroups(run,candidateSha,outstanding);
        for(const [owner,note] of Object.entries(notes)){
          requireThat(groups.has(owner) && typeof note==='string' && note.length<=600,'Invalid review repair note');
          groups.get(owner).push({severity:'blocking',summary:note});
        }
        run.retesting=false;
        const round=run.round;
        for(const [owner,findings] of groups){
          run.units[owner].repairs++;
          repair(run,owner,{status:'FAIL',source:'review',findings});
        }
        for(const id of groups.reused||[]){
          run.units[id].state='PASS';
        }
        run.round=round+1;
        run.paused=false;
        save(run,'REVIEW_REPAIR',{candidateSha,units:[...groups.keys()],reused:groups.reused||[],outstanding});
        return display(run);
      }),
    resume_run: tool('Resume the run with its current stage and approved revision.', toolRunId, ({ runId }) => {
      const run = load(runId);
      requireThat(run.phase!=='manual' && run.paused && !['BUDGET','REPAIR_BUDGET'].includes(run.hold?.code), 'Not paused or additional budget needed');
      // Older desktop handoffs ran remote branch checks even though their
      // frozen packet only permits local acceptance. Revalidate every original
      // gate and the exact review receipt without issuing another model job.
      if(run.legacyLocalOnly===true && run.hold?.code==='PICK_TAKEOVER'){
        const last=run.stageAttempts.at(-1);
        const review=run.evidence.find(e=>e.check==='review');
        requireThat(run.phase==='review' && run.hold.stage==='review' && run.profile==='delivery' &&
          !run.workflowSnapshot && !run.sessionMode && !run.testOnly && !run.autoDraftPR &&
          !run.prAuthorization && !run.decision && !run.pr && !Object.keys(run.jobs).length &&
          run.requiredChecks.includes('review') && run.settings===settingsFor(config) &&
          last?.stage==='review' && last.round===run.round && last.candidateSha===run.candidateSha &&
          last.status==='PASS' && last.result?.status==='PASS' && review?.status==='PASS' &&
          json(last.result.check)===json(review) && !evidenceGaps(run,run.requiredChecks).length,
          '本地交付的提交或独立评审回执不完整，请核对证据');
        run.paused=false;
        run.hold=null;
        syncBudget(run);
        run.remainingMs=Math.max(0,run.deadline-Date.now());
        run.phase='awaiting_acceptance';
        save(run,'LOCAL_ACCEPTANCE_READY',{candidate:run.candidateSha,review:last.jobId});
        return display(run);
      }
      requireThat(!['REPEATED_DEFECT','QA_DISAGREEMENT','REPAIR_UNASSIGNED','REPAIR_LIMIT','TEST_TIMEOUT','PICK_TAKEOVER'].includes(run.hold?.code),
        '请核对阻塞原因，明确选择复测或修复，不能直接重复派发');
      // A manual pause suppresses the scheduler's UNIT_HELD summary. Resume the
      // actual stopped units too, without touching running or reassigned tasks.
      if (run.hold?.code === 'QUOTA') {
        // Only retry an exhausted profile when it remains the user's explicit
        // choice. Reassigning one unit must not unmute that profile globally.
        if (run.phase === 'develop') {
          const remaining = run.hold.units.filter(key => run.units[key].state === 'HELD');
          requireThat(!remaining.length || remaining.length === run.hold.units.length,
            '请为其余额度受限任务确认执行器后再继续：' + remaining.join(', '));
        }
        const retry = run.phase === 'develop' ? run.hold.units.map(key => run.units[key].agent || config.defaultAgent)
          : [run.phase === 'test' ? run.qaAgent || config.qaAgent : run.reviewAgent || config.reviewAgent];
        run.quotaAgents = run.quotaAgents.filter(agent => !retry.includes(agent));
      }
      if (run.phase === 'develop' && (!run.hold || ['QUOTA', 'UNIT_HELD'].includes(run.hold.code))) {
        for (const [key,unit] of Object.entries(run.units)) if (unit.state === 'HELD') {
          if(unit.failure?.code==='COMPONENT_CHECK'){
            const cases=run.baseline.cases.filter(c=>c.owner===key);
            queue(run,'test',null,{componentTask:key,candidateSha:unit.commit,includeQA:false,cases,checks:[...new Set(cases.map(c=>c.check))]});
            unit.state='VERIFYING';
          }else unit.state='READY';
        }
      }
      for (const job of Object.values(run.jobs)) if (job.blocked) {
        job.blocked = false; job.errors = 0; job.nextPoll = 0;
      }
      run.paused = false; run.hold = null;
      holdForSchedule(run);
      save(run, 'RESUMED'); return display(run);
    }),
    extend_budget: tool('Add approved minutes and dispatches after a budget hold.',
      object({ runId: string, minutes: integer, attempts: integer }, ['runId', 'minutes', 'attempts']), ({ runId, minutes, attempts }) => {
        const run = load(runId);
        const failedGate = run.profile === 'local' && run.paused && !Object.keys(run.jobs).length &&
          run.attempts >= run.policy.maxAttempts && ['review','test'].includes(run.phase) && run.hold?.stage === run.phase;
        const reserved = run.paused && run.hold?.code === 'REPAIR_BUDGET' && !Object.keys(run.jobs).length;
        requireThat((run.hold?.code === 'BUDGET' || failedGate || reserved) && minutes > 0 && attempts > 0, 'Budget hold and positive limits required');
        if (reserved) requireThat(run.settings===settingsFor(config) && attempts + run.policy.maxAttempts - run.attempts >= run.hold.needed,
          '请核对项目配置及完整复验所需预算');
        delete run.budgetPausedAt;
        run.deadline = Math.max(Date.now(), run.deadline) + minutes * 60000;
        run.policy.maxAttempts += attempts;
        if (reserved) {
          run.paused = false;
          failStage(run,{stage:run.hold.stage},run.hold.result);
          if (run.paused) syncBudget(run);
        } else if (!failedGate) {
          run.paused = false;
          run.hold = null;
        } else syncBudget(run);
        save(run, 'BUDGET_EXTENDED', { minutes, attempts });
        return display(run);
      }),
    stop_attempt: tool('Stop a selected job and preserve its checkpoint.', object({ runId: string, jobId: string }, ['runId', 'jobId']), ({ runId, jobId }) => {
      const run = load(runId);
      const job = run.jobs[id(jobId, 'job ID')];
      requireThat(job, 'Unknown active job');
      if (job.state === 'QUEUED') finish(run, jobId, { state: 'CANCELED', result: { status: 'CANCELED' } });
      else { job.state = 'STOPPING'; job.blocked = false; job.nextPoll = 0; save(run, 'STOP_REQUESTED', { jobId }); }
      return display(run);
    }),
    close_run: tool('Close and archive a paused/superseded run with provenance and zero further dispatches.',
      object({
        runId: string,
        reason: { ...string, enum: ['superseded', 'abandoned', 'config_changed', 'cancelled'] },
        note: string,
        supersededBy: string,
        confirmed: { type: 'boolean' }
      }, ['runId', 'reason', 'note', 'confirmed']),
      args => {
        const run = load(args.runId);
        requireThat(args.confirmed === true, '请明确确认终止并归档该运行');
        requireThat(typeof args.note === 'string' && args.note.trim().length > 0 && args.note.length <= 1000, '请填写终止原因说明');
        requireThat(!['complete', 'manual', 'awaiting_acceptance'].includes(run.phase), '该运行已进入验收或已结束');
        requireThat(run.paused && Object.values(run.jobs).every(j => j.state === 'QUEUED'), '请先暂停并等待在途任务停止后再终止归档');
        let supersededBy;
        if (args.supersededBy !== undefined) {
          supersededBy = id(args.supersededBy, 'supersededBy');
          requireThat(supersededBy !== run.id, '替代运行不能指向自身');
          load(supersededBy);
        }
        const decision = {
          action: 'closed',
          reason: args.reason,
          note: args.note.trim(),
          ...(supersededBy ? { supersededBy } : {}),
          at: new Date().toISOString(),
          previousPhase: run.phase,
          ...(run.hold ? { previousHold: { code: run.hold.code, stage: run.hold.stage, message: run.hold.message } } : {}),
          ...(run.candidateSha ? { candidateSha: run.candidateSha } : {}),
          round: run.round,
          planHash: run.planHash
        };
        run.decision = decision;
        run.decisions.push(decision);
        run.jobs = {};
        run.hold = null;
        run.waiting = null;
        run.phase = 'complete';
        run.paused = false;
        delete run.budgetPausedAt;
        void preview.stop(run.id);
        save(run, 'RUN_CLOSED', { reason: decision.reason, ...(supersededBy ? { supersededBy } : {}), previousPhase: decision.previousPhase });
        return display(run);
      }),
    reassign: tool('Change a held development, QA or review agent. Call resume_run separately when ready.',
      object({ runId: string, unitId: string, agent: string }, ['runId', 'unitId', 'agent']), ({ runId, unitId, agent }) => {
        const run = load(runId);
        id(agent, 'agent profile');
        requireThat(Object.hasOwn(config.agents || {}, agent), 'Unknown agent profile');
        requireThat(run.settings === settingsFor(config), 'Project settings changed, revalidate the plan');
        if ((unitId === 'review' && run.phase === 'review') ||
          (unitId === 'qa' && run.phase === 'test' && run.requiredChecks.includes('qa'))) {
          requireThat(run.paused && !Object.keys(run.jobs).length, 'Wait for the current check to stop before reassigning');
          bindRole(run, agent, unitId);
          if(run.roleCursors) delete run.roleCursors[unitId];
          if (unitId === 'qa') run.qaAgent = agent;
          else run.reviewAgent = agent;
        } else {
          const unit = run.units[id(unitId, 'unit ID')];
          requireThat(run.phase === 'develop' && unit?.state === 'HELD', 'Wait for the current attempt to stop before reassigning');
          requireThat(agentChoices('developer').includes(agent), 'Choose a development agent');
          bindRole(run, agent, 'developer');
          delete unit.modelIndex;
          delete unit.modelRetry;
          unit.agent = agent; unit.state = 'READY';
        }
        run.paused = true;
        syncBudget(run);
        save(run, 'REASSIGNED', { unitId, agent }); return display(run);
      })
  };
  if (config.openHarmonyPilot === true && config.platform === 'arkui' && config.profile === 'candidate') {
    tools.example_tasks = tool('Create a plan for testing the OpenHarmony settings example.', object(), async () =>
      require('./examples/openharmony.cjs').draft(config, await git(config.repo, ['rev-parse', 'HEAD'])));
  }
  if (config.caseLibrary?.demo === true && config.project === 'alert-settings-demo' && config.github?.testRemote) {
    tools.example_tasks = tool('Build an editable local scheduling example. Does not dispatch work.', object(), async () =>
      require('./examples/demo/draft.cjs').exampleTasks(await git(config.repo, ['rev-parse', 'HEAD'])));
  }
  return { tools, tick, listenBrief:(id,res)=>(isQuestion(id)?replies.listen:planning.listen)(id,res), close() {
    for(const request of questions.values())request.abort();
    replies.close();
    planning.close(); return preview.close(); } };
}

function shouldAdvanceModel(selection, unavailable) {
  return !!(selection?.next && unavailable);
}

module.exports = { createRunner, shouldAdvanceModel, mergeConsent, advancePublished };
