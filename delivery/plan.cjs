const {deviceProfile}=require('./verify/arkui-device.cjs');
const fs = require('node:fs');
const { requireThat, revisionFor, id, SHA, isRecord } = require('./protocol.cjs');
const { validateBaseline } = require('./requirements.cjs');
const { selectTasks } = require('./scheduling.cjs');
const { commitExists, git } = require('./git.cjs');

function command(value, label) {
  requireThat(Array.isArray(value) && value.length && value.every(part => typeof part === 'string' && !part.includes('\0')) &&
    value[0].trim(), label + ': expected a nonempty command array');
}

function relativeFile(value, label) {
  requireThat(typeof value === 'string' && !/[\\:\x00]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..'), label + ': expected a relative file path');
  return value;
}

function validateArkUI(config, needsDevice) {
  const spec = config.arkui;
  requireThat(config.platform === 'arkui' && isRecord(spec), 'Configure the ArkUI project and build');
  deviceProfile(spec);
  command(spec.build, 'ArkUI build');
  relativeFile(spec.hap, 'ArkUI HAP');
  if (spec.buildReport !== undefined) {
    relativeFile(spec.buildReport, 'ArkUI build report');
    requireThat(spec.build.some(arg => arg.includes('{output}')), 'arkui.buildReport requires {output}');
  }
  requireThat(/\.hap$/i.test(spec.hap), 'arkui.hap must point to a .hap artifact');
  if (needsDevice) {
    requireThat(typeof spec.device === 'string' && /^[a-zA-Z0-9.:_-]+$/.test(spec.device) &&
      /^[a-zA-Z0-9_.]+$/.test(spec.bundle || '') && /^[a-zA-Z0-9_.]+$/.test(spec.ability || ''),
      'Incomplete ArkUI device, bundle or ability');
  }
}

async function deviceWarning(spec, signal) {
  const {name}=deviceProfile(spec);
  if (spec.device === 'unconfigured') return '尚未选择 ' + name + ' 设备。请指定 arkui.device，设备验收暂不可用。';
  let listed;
  try {
    listed = await require('./jobs.cjs').runProcess('hdc', ['list', 'targets'], { signal, timeout: 6000 });
    requireThat(listed.code === 0, listed.stderr || listed.stdout || 'hdc list targets failed');
  } catch (error) {
    if (signal?.aborted) throw error;
    return '无法通过 hdc 查询 ' + name + ' 设备，请检查工具和连接。' + error.message;
  }
  if (!listed.stdout.split(/\r?\n/).some(line => line.trim() === spec.device)) {
    return '指定的 ' + name + ' 设备 ' + spec.device + ' 未连接。连接该设备后请重新测试。';
  }
}

async function visualPins(repo, baseSha, spec, signal) {
  requireThat(repo && SHA.test(baseSha || ''), 'Visual checks require a repository and approved baseSha');
  const names = [relativeFile(spec.ir, 'ir'), relativeFile(spec.truth, 'truth')];
  requireThat(names[0] !== names[1], 'IR and truth must be distinct files');
  const listing = await git(repo, ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', baseSha, '--', ...names], signal, true);
  const files = new Map();
  for (const entry of listing.split('\0').filter(Boolean)) {
    const [mode, type, oid] = entry.slice(0, entry.indexOf('\t')).split(' ');
    if (type === 'blob' && ['100644', '100755'].includes(mode)) files.set(entry.slice(entry.indexOf('\t') + 1), oid);
  }
  for (const name of names) requireThat(files.has(name), name + ': visual baseline must be a committed regular file at baseSha');
  return { ir: files.get(spec.ir), truth: files.get(spec.truth) };
}

function validateAgent(config, name, readOnly) {
  id(name, 'agent');
  const options = config.agents?.[name];
  requireThat(isRecord(options), 'Missing agent profile ' + name);
  const builtIn = require('./model-policy.cjs').providers.includes(options.provider);
  const exe = options.command || options.provider;
  requireThat(typeof exe === 'string' && exe.trim(), 'Missing agent command ' + name);
  requireThat(!readOnly || builtIn || options.readOnly === true, name + ': read-only profile required');
  if (options.args !== undefined) requireThat(Array.isArray(options.args) && options.args.every(value => typeof value === 'string'),
    name + ': expected an array of CLI arguments');
  if (options.timeoutMs !== undefined) requireThat(Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0 &&
    options.timeoutMs <= 2147483647, name + ': invalid timeoutMs');
}

function policy(config) {
  const result = {
    concurrency: config.concurrency ?? 2, maxRepairs: config.maxRepairs ?? 2,
    serviceRetries: config.serviceRetries ?? 4, maxAttempts: config.maxAttempts ?? 60,
    maxMinutes: config.maxMinutes ?? 120
  };
  for (const [name, value] of Object.entries(result)) {
    requireThat(Number.isSafeInteger(value) && value >= (name === 'maxRepairs' ? 0 : 1), 'Invalid ' + name);
  }
  const fallback = config.fallbackAgents ?? [];
  requireThat(Array.isArray(fallback) && fallback.length === new Set(fallback).size && fallback.every(key => Object.hasOwn(config.agents || {}, key)),
    'Configure each fallback agent');
  return { ...result, fallbackAgents: fallback };
}

function validateWeb(test) {
  return require('./blackbox.cjs').validateWeb(test);
}

function projectInfo(config) {
  const profile = config.profile || (config.github || config.release?.repository ? 'delivery' : 'local');
  return { project: config.project, platform: config.platform, profile,
    target: profile === 'delivery' ? config.target : undefined,
    repository: profile === 'delivery' ? config.release?.repository ?? config.github?.repository : undefined,
    requiredChecks: config.requiredChecks || [], policy: policy(config),
    qualityChecks: (config.requiredChecks || []).filter(name => config.checks?.[name]?.mode === 'quality'),
    allowAutoDraftPR: profile === 'delivery' && config.github?.autoDraftPR === true,
    hasCaseLibrary: !!config.caseLibrary,
    defaultAgent: config.defaultAgent, reviewAgent: config.reviewAgent, qaAgent: config.qaAgent,
    agents: Object.keys(config.agents || {}), hasUI: !!config.stages?.ui };
}

function settingsFor(config) {
  return revisionFor([projectInfo(config), config.repo, config.checks, config.arkui, config.agents, config.preview,
    ...(config.verification?[config.verification]:[]), config.reviewNeeds, config.github, config.release, config.v3, config.projectRules, config.stages, config.services, config.caseLibrary]);
}

async function plan(config, saved, candidateSha, endpoint, connect, autoDraftPR = false) {
  const compiled = validateBaseline(saved);
  // Freeze the selected role settings at validation, before any asynchronous work.
  const modelRoles = require('./model-store.cjs').snapshot(config);
  const reviewPanel=require('./review-panel.cjs').snapshot(config);
  if (modelRoles) config = { ...config, modelRoles };
  const { draft, excluded } = selectTasks(saved);
  const info = projectInfo(config);
  const {applicable}=require('./applicability.cjs');
  const {verificationScope,changedFiles}=require('./verification-scope.cjs');
  const changedPaths=candidateSha&&config.repo?await changedFiles(config.repo,draft.baseSha,candidateSha):undefined;
  info.verificationScope=verificationScope({config,draft,changedPaths});
  if ((config.release?.autoMerge??config.github?.autoMerge)===true&&info.verificationScope.visual==='UNVERIFIED')
    requireThat(false,info.verificationScope.blockers[0]);
  if (draft.cases.some(c => c.contractOnly === true)) {
    requireThat(info.verificationScope.impact === 'service' && draft.platform === 'web' &&
      draft.cases.filter(c => c.check === 'functional').every(c => c.contractOnly === true),
      '纯接口验收仅适用于已核对的无界面服务端范围');
    for (const test of draft.cases.filter(c => c.contractOnly === true)) {
      const step = require('./blackbox.cjs').validateContract(test);
      const operation = draft.openapi?.paths?.[step.path]?.get?.operationId;
      const linked = draft.behaviors.filter(b => b.cases.includes(test.id));
      requireThat(operation && linked.length && linked.every(b => b.api.operations?.includes(operation)),
        test.id + ' 未绑定已批准的 OpenAPI GET 操作');
    }
  }
  const selected=applicable(config,draft,info.requiredChecks,changedPaths);
  const skipped=info.requiredChecks.filter(k=>!selected.includes(k));
  if(skipped.length)Object.assign(info,{requiredChecks:selected,notApplicable:skipped});
  const { project, platform, profile, requiredChecks: checks } = info;
  requireThat(draft.project === project && draft.platform === platform, 'Project/platform mismatch');
  requireThat(['delivery', 'local', 'candidate'].includes(profile), 'Unknown workflow profile');
  requireThat(Array.isArray(checks) && checks.length && new Set(checks).size === checks.length, 'Configure unique required checks');
  checks.forEach(key => id(key, 'check'));
  const development = profile !== 'candidate';
  if(config.v3?.workflow.componentFirst){
    const map=new Map(draft.tasks.map(t=>[t.id,t]));
    function parents(task){
      const result=new Set(task.dependsOn||[]);
      for(const dep of result) for(const p of map.get(dep)?.dependsOn||[])result.add(p);
      return result;
    }
    for(const task of draft.tasks) {
      if(task.stage==='component'){
        const checks=draft.cases.filter(c=>c.owner===task.id);
        if(config.v3.testing.visual.enabled)requireThat(checks.some(c=>config.checks[c.check]?.mode==='visual'),task.id+' 需要独立组件视觉用例');
        if(config.v3.testing.functional.enabled)requireThat(checks.some(c=>c.check==='functional'),task.id+' 需要组件交互用例');
      }
      if(task.stage==='integration' && draft.tasks.some(t=>t.stage==='component')){
        requireThat(Array.isArray(task.componentsFrom) && task.componentsFrom.length,task.id+' 请声明 componentsFrom 组件任务');
      }
      if(task.stage==='integration') for(const dep of task.componentsFrom||[]){
        requireThat(map.get(dep)?.stage==='component' && parents(task).has(dep),task.id+' 缺少组件前置依赖 '+dep);
      }
    }
  }
  require('./agents.cjs').validateAgentRoles(config);
  if (config.testIds) require('./test-ids.cjs').validateTestIds(config.testIds);
  requireThat(typeof autoDraftPR === 'boolean' && (!autoDraftPR || info.allowAutoDraftPR),
    '当前项目未启用自动 Draft PR，请核对项目配置');
  if (autoDraftPR) {
    requireThat(checks.includes('functional'), '自动创建 Draft PR 需要通过功能验收用例');
    if (platform === 'arkui') requireThat(config.checks?.functional?.mode === 'arkui' &&
      !config.checks.functional.installOnly, 'OpenHarmony 自动创建 Draft PR 需要在指定设备执行功能验收');
    if (platform === 'web') requireThat(config.checks.functional?.mode === 'web' &&
      draft.cases.some(test => test.check === 'functional' &&
        require('./blackbox.cjs').normalized(test).steps?.some(step => require('./blackbox.cjs').controls.includes(step.action))), '自动创建 Draft PR 至少需要一个真实页面断言');
  }
  if (development) {
    requireThat(!candidateSha && (checks.includes('review') || profile==='local' && config.v3?.review.enabled===false) && checks.some(key => !['qa','review'].includes(key)),
      'Development requires test gates and independent review');
    requireThat(info.agents.includes(info.defaultAgent), 'Configure a development agent');
  } else requireThat(SHA.test(candidateSha || ''), 'Candidate profile needs a full SHA');
  if (profile === 'delivery') requireThat(info.repository && info.target && (config.release?.target ?? config.github?.target) === info.target,
    'Configure a GitHub repository and matching target or choose profile local');
  if (checks.includes('review')) {
    requireThat(info.agents.includes(info.reviewAgent), 'Configure a review agent');
    requireThat(applicable(config,draft,config.reviewNeeds || [],changedPaths).every(key => key !== 'review' && checks.includes(key)), 'Missing review prerequisite');
  }
  if (checks.includes('qa')) requireThat(info.agents.includes(info.qaAgent), 'Configure a QA agent');
  if (development) {
    validateAgent(config, info.defaultAgent, false);
    for (const task of draft.tasks) if (task.agent !== undefined) {
      validateAgent(config, task.agent, false);
      require('./agents.cjs').assertAgentRole(config, task.agent, 'developer');
    }
    info.policy.fallbackAgents.forEach(agent => validateAgent(config, agent, false));
  }
  if (checks.includes('qa')) validateAgent(config, info.qaAgent, true);
  if (checks.includes('review')) validateAgent(config, info.reviewAgent, true);
  if (config.preview) {
    command(config.preview.start, 'preview.start');
    requireThat(config.preview.start.some(arg => arg.includes('{port}')), 'preview.start must include {port}');
  }
  if (checks.includes('functional')) {
    requireThat(draft.cases.some(test => test.check === 'functional'), 'No functional case approved');
    requireThat(require('./blackbox.cjs').isBlackbox(config.checks?.functional, platform),
      '功能验收需要 Web 浏览器或 ArkUI uiTest 页面用例。命令报告请使用独立检查项。');
  }
  for (const test of draft.cases) {
    const spec = Object.hasOwn(config.checks || {}, test.check) && config.checks[test.check];
    requireThat(checks.includes(test.check) && spec && !['qa','review'].includes(test.check),
      test.id + ': check is not scheduled or has no executor');
    requireThat(spec.mode !== 'quality', '质量检查不能替代功能验收用例');
    requireThat(spec.mode !== 'arkui-build', 'HAP 编译不能替代功能验收用例');
    if (spec.mode === 'arkui' && spec.uiTest === true) require('./uitest.cjs').validateNative(test);
    else if (spec.mode === 'web' && test.contractOnly !== true) validateWeb(test);
    else if (spec.mode === 'web') require('./blackbox.cjs').validateContract(test);
    else if (spec.mode === 'visual') requireThat(test.check !== 'functional', test.id + ': visual checks cannot prove a functional case');
    else if (profile === 'delivery' || spec.report) {
      requireThat(!spec.installOnly && spec.report && spec.command?.length, test.id + ': missing case report binding');
      relativeFile(spec.report, test.id + ': report');
    } else {
      requireThat(!spec.installOnly && spec.command?.length, test.id + ': missing check command');
    }
  }
  for (const behavior of draft.behaviors) {
    if (behavior.ui.kind === 'none') continue;
    const linked = draft.cases.filter(test => behavior.cases.includes(test.id));
    // A local visual-only baseline comparison remains useful for design work.
    if (profile !== 'delivery' && (!config.checks?.functional || linked.every(test => config.checks[test.check].mode === 'visual'))) continue;
    requireThat(linked.some(test => test.check === 'functional'), behavior.id + ' 需要关联至少一个页面功能用例');
  }
  await require('./page-cases.cjs').verifySources(config, draft);
  const visualBaselines = {};
  for (const check of checks.filter(key => !['qa', 'review'].includes(key))) {
    const spec = config.checks?.[check];
    requireThat(Object.hasOwn(config.checks || {}, check) && isRecord(spec), 'Missing executor for ' + check);
    requireThat([undefined, 'command', 'web', 'arkui', 'arkui-build', 'visual', 'quality'].includes(spec.mode), 'Unknown execution mode for ' + check);
    if (spec.mode === 'arkui-build') {
      requireThat(check !== 'functional' && !spec.installOnly, 'HAP 编译和设备安装、功能验收须分别配置');
      validateArkUI(config, false);
      continue;
    }
    if (spec.mode === 'arkui' || (spec.mode === 'visual' && platform === 'arkui')) validateArkUI(config, true);
    if (spec.mode === 'arkui' && spec.uiTest === true) {
      requireThat(!spec.installOnly && draft.cases.some(test => test.check === check), 'ArkUI UI Test 需要独立用例，不能只安装应用');
      continue;
    }
    if (spec.mode === 'quality') {
      requireThat(check !== 'functional', '功能检查需要独立的可执行用例');
      require('./quality.cjs').validateQuality(spec, check);
    } else if (spec.mode === 'web') {
      command(spec.start, check + '.start');
      for (const timeout of ['stepTimeoutMs','navigationTimeoutMs']) {
        if (spec[timeout] !== undefined) requireThat(Number.isSafeInteger(spec[timeout]) && spec[timeout] > 0 &&
          spec[timeout] <= 600000, check + ': invalid ' + timeout);
      }
      const url = URL.parse(spec.origin);
      requireThat(platform === 'web' && url && !url.username && !url.password && url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname) &&
        url.port && spec.start?.length && draft.cases.some(test => test.check === check), 'Invalid Web check ' + check);
    } else if (spec.mode === 'visual') {
      if (Object.hasOwn(spec,'themeBaseline')) {
        requireThat(draft.cases.filter(c=>c.check===check).length<=1,'每个视觉状态仅可关联一个用例');
        const pin=require('./verify/theme-baselines.cjs').themePin(config,spec,candidateSha,checks);
        await commitExists(config.repo,pin.sourceSha);
        if(candidateSha)await require('./verify/theme-baselines.cjs').verifyThemeHistory(config.repo,pin.sourceSha,candidateSha,config.release?.sourceSha);
        visualBaselines[check]=pin;
        continue;
      }
      if (spec.verifier) requireThat(typeof spec.verifier === 'string' && fs.statSync(spec.verifier, { throwIfNoEntry: false })?.isFile(),
        'Visual verifier is unavailable');
      else require('./verify/visual-capture.cjs').validateVisualSpec(spec, platform, draft.cases.filter(c=>c.check===check));
      if (platform === 'web') relativeFile(spec.html, 'visual.html');
      const protectedPaths = [spec.truth, spec.ir].map(file => relativeFile(file, 'visual').normalize('NFC').toLowerCase());
      for (const task of draft.tasks) for (const scope of task.paths) {
        const prefix = scope.normalize('NFC').toLowerCase();
        requireThat(!protectedPaths.some(file => file === prefix || file.startsWith(prefix + '/')),
          'Visual baselines must be outside development scope');
      }
      visualBaselines[check] = await visualPins(config.repo, draft.baseSha, spec);
      if (candidateSha) requireThat(revisionFor(visualBaselines[check]) === revisionFor(await visualPins(config.repo, candidateSha, spec)),
        'Candidate changed visual baselines');
    } else if (!(spec.mode === 'arkui' && spec.installOnly === true)) {
      command(spec.command, check);
    }
  }
  if (config.repo) {
    await commitExists(config.repo, draft.baseSha);
    if (candidateSha) await commitExists(config.repo, candidateSha);
  }
  const phases = [...(development ? ['implement'] : []), 'test', ...(checks.includes('review') ? ['review'] : []),
    ...(profile === 'delivery' ? ['publish'] : [])];
  const endpoints = Object.fromEntries(phases.map(stage => [stage, endpoint(stage)]));
  const contracts = {};
  await Promise.all(phases.map(async stage => {
    const described = await connect(endpoints[stage]).call('describe_stage');
    requireThat(described.stage === stage && described.version === draft.version && described.project === project &&
      described.platform === platform, 'Incompatible ' + stage + ' service');
    if (stage === 'test') requireThat(checks.every(key => key === 'review' || described.checks.includes(key)),
      'Test service does not advertise all required checks');
    contracts[stage] = described.contract;
  }));
  const risks=require('./verify/coverage.cjs');
  const testCoverage=risks.coverage(draft.cases,draft.behaviors);
  if(development)risks.enforce(testCoverage);
  const sourceCards=development ? await require('./source-context.cjs').prepare(config.repo,draft) : undefined;
  const settings = settingsFor(config);
  const mergeVerification = profile === 'delivery' && (config.release?.autoMerge ?? config.github?.autoMerge) === true;
  const planHash = revisionFor([compiled.revision, candidateSha, settings, endpoints, contracts,
    visualBaselines, autoDraftPR, ...(mergeVerification ? ['merge-checks/v1'] : []), ...(sourceCards?[sourceCards]:[]), ...(modelRoles ? [modelRoles] : []), ...(reviewPanel?[{reviewPanel}]:[])]);
  const coverage = draft.behaviors.map(behavior => ({
    behavior: behavior.id, tasks: draft.tasks.filter(task => task.behaviors.includes(behavior.id)).map(task => task.id),
    cases: draft.cases.filter(test => behavior.cases.includes(test.id)).map(({ id, check, owner }) => ({ id, check, owner }))
  }));
  const dispatch = require('./dispatch-info.cjs').dispatchInfo(config, development ? draft.tasks : [], checks);
  return { ...compiled, ...info, ...(mergeVerification && {mergeVerification}), dispatch, sourceCards, testCoverage, ...(modelRoles && {modelRoles}), ...(reviewPanel&&{reviewPanel}), planHash, settings, endpoints, contracts, visualBaselines, coverage, autoDraftPR, excluded };
}

module.exports = { validateAgent, validateArkUI, deviceWarning, plan, projectInfo, settingsFor, validateWeb, visualPins };
