'use strict';

const { createHash } = require('node:crypto');
const { VERSION, SHA, HASH, requireThat, artifactRef, hash, json, revisionFor } = require('./protocol.cjs');
const { verificationScope, verifyDevice } = require('./verification-scope.cjs');
const { checkedTrace, isBlackbox } = require('./blackbox.cjs');
const { runBuiltinVisualGate } = require('./verify/visual-gate.cjs');

// Bind a tester receipt to the exact dispatch. QA and review are separately
// authorized by the normal delivery gates. A generic PASS has no such receipt.
function proof(req, checks) {
  const scope = ['merge-checks/v1', req.runId, req.jobKey, req.revision, req.platform,
    req.baseSha, req.candidateSha, req.mergeVerification, req.cases];
  return Object.fromEntries(checks.filter(c => c.check !== 'qa').map(c => [c.check, revisionFor([scope, c])]));
}

function receipt(run, attempt, name, red = false) {
  const candidateSha = red ? run.baseline.baseSha : run.candidateSha;
  const round = red ? 1 : run.round;
  const rows = attempt?.result?.checks?.filter(c => c.check === name);
  const row = rows?.[0];
  requireThat(rows?.length === 1 && attempt.jobId && attempt.round === round && !attempt.stopped &&
    attempt.candidateSha === candidateSha && row.version === VERSION && row.platform === run.platform &&
    row.revision === run.revision && row.candidateSha === candidateSha, '检查回执与当前提交不符');
  const req = { runId: run.id, jobKey: attempt.jobId, revision: run.revision, platform: run.platform, candidateSha,
    baseSha: run.baseline.baseSha, mergeVerification: { planHash: run.planHash, stage: red ? 'red' : 'green', round },
    cases: red ? run.baseline.cases.filter(c => c.check === 'functional') : run.baseline.cases };
  requireThat(attempt.result.mergeProof?.[name] === proof(req, [row])[name], '缺少本次计划的测试回执');
  if (!red) {
    const current = run.evidence.filter(c => c.check === name);
    requireThat(current.length === 1 && revisionFor(current[0]) === revisionFor(row), '候选证据已变化');
  }
  return row;
}

function functional(run, attempt, store, red) {
  const cases = run.baseline.cases.filter(c => c.check === 'functional');
  const row = receipt(run, attempt, 'functional', red);
  requireThat(cases.length && row.cases?.length === cases.length, '功能用例覆盖不完整');
  const failed = [];
  for (const test of cases) {
    const matches = row.cases.filter(c => c.id === test.id);
    const item = matches[0];
    const contract = test.contractOnly === true;
    requireThat(matches.length === 1 && item.capture?.status === (contract ? 'contract' : 'captured'), '功能用例缺少对应证据');
    const failure = red && item.status === 'FAIL';
    checkedTrace(test, item, run.platform, store, row.candidateSha, failure);
    if (failure) failed.push(test.id);
  }
  requireThat(row.status === (failed.length ? 'FAIL' : 'PASS'), '功能结论与断言不一致');
  return failed;
}

function read(store, ref, type) {
  requireThat(artifactRef(ref).type === type, '证据类型不符');
  return store.get(ref);
}

// Re-run the configured comparison without modifying the evidence store.
const digestStore = { put(type, data) {
  return { version: VERSION, type, sha256: Buffer.isBuffer(data) ? hash(data) : revisionFor(data) };
} };

function visual(run, attempt, store, name, spec, config) {
  const row = receipt(run, attempt, name);
  const cases = run.baseline.cases.filter(c => c.check === name);
  // Recompute a reported failure too. Only an independently reproduced
  // mismatch against pinned bytes may go straight to the developer.
  const reportedFailure = !spec.verifier && row.status === 'FAIL' && cases.length === 1;
  requireThat((row.status === 'PASS' || reportedFailure) && !row.notApplicable && cases.length <= 1 &&
    (row.cases || []).length === cases.length && cases.every(c => row.cases[0].id === c.id && row.cases[0].status === row.status),
    '视觉检查未全部通过');
  if(Object.hasOwn(spec,'themeBaseline')){
    const {themePin,themeComparison}=require('./verify/theme-baselines.cjs');
    const pin=themePin(config,spec,run.candidateSha,run.requiredChecks);
    requireThat(config.project===run.project&&json(pin)===json(run.visualBaselines[name])&&
      json(pin)===json(row.baseline),'双主题基准与计划不符');
    const sibling=attempt.result.checks.find(other=>other.check!==name&&other.baseline?.digest===pin.digest);
    requireThat(sibling?.images?.actual&&sibling.images.actual.sha256!==row.images.actual.sha256,'双主题实测截图缺失或重复');
    const truth=read(store,pin.truth,'image/png'),actual=read(store,row.images.actual,'image/png');
    read(store,row.images.diff,'image/png');
    const snapshot=JSON.parse(read(store,row.snapshot,'visual/snapshot'));
    const result=themeComparison(pin,truth,actual,snapshot,cases,digestStore);
    requireThat(json(result.images)===json(row.images)&&json(result.visualDiff)===json(row.visualDiff)&&
      json(result.metrics)===json(row.metrics)&&result.status===row.status,'主题差异重算不符');
    if(result.status==='FAIL')throw Object.assign(new Error('视觉差异超出阈值'),{reproduced:reportedFailure});
    requireThat(result.status==='PASS','主题检查未通过');
    return {check:name,theme:pin.theme,baseline:pin.id,digest:pin.digest,sourceSha:pin.sourceSha,
      diffPercent:result.metrics.diffPercent,maxDiffPercent:result.metrics.maxDiffPercent};
  }
  const ir = read(store, row.baseline.ir, 'ir2/document');
  const truthPng = read(store, row.baseline.truth, 'image/png');
  for (const [key, bytes] of Object.entries({ ir, truth: truthPng })) {
    const pin = run.visualBaselines[name][key];
    const actual = createHash(pin.length === 64 ? 'sha256' : 'sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    requireThat(pin === actual, '视觉基准与审批版本不符');
  }
  requireThat(artifactRef(row.images.truth).sha256 === row.baseline.truth.sha256, '基准截图不匹配');
  const actualPng = read(store, row.images.actual, 'image/png');
  const external = !!spec.verifier;
  let snapshot, theme;
  if (external) {
    const report = JSON.parse(read(store, row.report, 'visual/report'));
    requireThat(report.status === 'PASS' && !report.cases?.some(c => c.status !== 'PASS'), '外部视觉检查未通过');
    theme = report.theme;
    requireThat((spec.theme === undefined || theme === spec.theme) &&
      (spec.state === undefined || (report.stateName ?? report.state) === spec.state), '外部截图状态或外观不符');
  } else {
    snapshot = JSON.parse(read(store, row.snapshot, 'visual/snapshot'));
    requireThat(snapshot.platform === run.platform && snapshot.stateName === (spec.state ?? 'default') &&
      ((run.platform !== 'web' && spec.theme === undefined) || snapshot.theme === (spec.theme ?? 'light')), '截图状态或外观不符');
    theme = snapshot.theme;
    read(store, row.structure, 'visual/structure');
    read(store, row.images.diff, 'image/png');
  }
  const result = runBuiltinVisualGate({ ...spec, truthPng, actualPng, irJson: external ? undefined : JSON.parse(ir),
    snapshot, cases, artifacts: digestStore, outputDir: undefined });
  if (!reportedFailure) requireThat(result.status === 'PASS', '视觉差异超出阈值');
  if (!external && row.original) {
    read(store, row.original, 'image/png');
    result.images.original = row.original;
  }
  if (!external) requireThat(json(result.visualDiff) === json(row.visualDiff) && json(result.images) === json(row.images) &&
    json(result.structure) === json(row.structure), '视觉差异与实测结果不符');
  if (reportedFailure) {
    requireThat(result.status === 'FAIL' && result.metrics.diffPercent > result.metrics.maxDiffPercent,
      '视觉失败未复现');
    throw Object.assign(new Error('视觉差异超出阈值'), { reproduced: true });
  }
  return { check: name, theme, diffPercent: result.metrics.diffPercent,
    maxDiffPercent: result.metrics.maxDiffPercent };
}

// Only a replayed functional trace establishes the runtime. API requests,
// screenshots and labels supplied by a device profile cannot establish it.
function deviceRequirements(config,run){
  return [...new Set([config?.checks?.functional?.requiredDevice,config?.requiredDevice,
    run.deviceEvidence?.required].filter(value=>value!==undefined))];
}

function deviceEvidence(config,run,checks=run.mergeChecks,store){
  const requirements=deviceRequirements(config,run);
  const rows=run.evidence?.filter(e=>e.check==='functional')||[];
  const row=rows[0];
  let actual,receiptId;
  if(rows.length===1&&row.status==='PASS'&&checks?.tdd?.status==='PASS'&&
      checks.candidateSha===run.candidateSha&&checks.round===run.round&&checks.revision===run.revision&&
      row.candidateSha===run.candidateSha&&row.revision===run.revision&&row.platform===run.platform){
    const source=revisionFor([run.id,run.planHash,run.round,row]);
    const traces=Array.isArray(row.cases)?row.cases.filter(c=>c?.trace?.type!=='api/steps'):[];
    // The runner supplies the store only after functional() revalidated the
    // job, merge proof, case assertions, step captures and artifact bytes.
    if((store||checks.device?.receiptId===source)&&traces?.length&&
      traces.every(c=>c?.capture?.candidateSha===run.candidateSha&&c.status==='PASS')){
      if(run.platform==='web'&&traces.every(c=>c.trace?.type==='web/steps')){
        actual=requirements.some(v=>v==='native'||v==='physical')?'emulation':'browser';
      }else if(run.platform==='arkui'&&traces.every(c=>c.trace?.type==='uitest/steps')&&
          row.device&&row.device===config?.arkui?.device&&row.system===(config.arkui.system||'openharmony')){
        // HDC can target both virtual and physical devices. The installed
        // HAP and UI traces prove native execution, never physical hardware.
        try{
          if(!store||read(store,row.hap,'application/vnd.openharmony.hap').length)actual='native';
        }catch{}
      }
      if(actual)receiptId=source;
    }
  }
  if(!requirements.length&&!actual)return;
  const required=requirements.find(v=>v==='physical')||requirements.find(v=>v==='native')||requirements[0]||actual;
  const verified=verifyDevice({required,actual});
  if(requirements.some(value=>verifyDevice({required:value,actual}).status!=='PASS'))
    verified.status='UNVERIFIED';
  return {...verified,...(receiptId&&{receiptId})};
}

function evaluate(config, run, store) {
  const { round, revision, candidateSha } = run;
  const baseSha = run.baseline?.baseSha;
  const stages = run.stageAttempts || [];
  const red = stages.find(a => a.stage === 'tdd-red');
  const green = stages.findLast(a => a.stage === 'test' && a.round === round && a.candidateSha === candidateSha);
  const result = { round, revision, candidateSha, baseSha, eligible: false };
  const pending = { status: 'PENDING', reason: '等待本轮候选验证' };
  const missing = { status: 'NOT_RUN', reason: '当前计划未启用双验收' };
  const fail = reason => ({ status: 'FAIL', reason });
  if (run.mergeVerification !== true || !HASH.test(run.planHash) || !SHA.test(baseSha)) {
    return { ...result, tdd: missing, visual: missing };
  }
  const required = run.requiredChecks || [];
  const visuals = required.filter(name => config.checks?.[name]?.mode === 'visual');
  const tddCheck = () => {
    if (!required.includes('functional') || !isBlackbox(config.checks?.functional, run.platform))
      return fail('缺少可执行的功能用例');
    if (!red) return { status: 'PENDING', reason: '等待开发前基线测试' };
    if (red.status === 'PASS') return fail('基线已通过，未复现失败');
    if (red.status !== 'FAIL' || red.result?.status !== 'FAIL' || stages.indexOf(red) !== stages.findIndex(a => a.stage !== 'preflight'))
      return fail('开发前未取得有效红灯');
    let redIds;
    try { redIds = functional(run, red, store, true); }
    catch { return fail('基线断言、截图或步骤记录无效'); }
    if (!redIds.length) return fail('没有可复核的失败断言');
    if (!green) return { ...pending, redIds };
    try { functional(run, green, store, false); }
    catch { return { ...fail('候选用例未全绿或证据不完整'), redIds }; }
    return { status: 'PASS', redIds, cases: run.baseline.cases.filter(c => c.check === 'functional').length };
  };
  result.tdd = tddCheck();
  const changedPaths = green?.result?.checks?.find(row => row.check === 'functional')?.changedPaths;
  const scope = verificationScope({ draft:run.baseline, platform:run.platform, config:{...config, requiredChecks:required},
    changedPaths:green ? changedPaths ?? [] : undefined });
  result.scope=scope;
  if (green && scope.probes.length) {
    try {
      for (const probe of scope.probes) {
        const row=receipt(run,green,probe.check);
        requireThat(row.status==='PASS'&&row.exitCode===0&&
          row.cases?.filter(c=>c.id===probe.id).length===1&&row.cases.find(c=>c.id===probe.id).status==='PASS',
          '缺少实测证据：'+probe.need);
        read(store,row.log,'test/log');
      }
      result.probes={status:'PASS',cases:scope.probes.length};
    } catch(error) { result.probes=fail(error.message); }
  }
  if (scope.impact !== 'service' && run.baseline.cases.some(test => test.contractOnly === true))
    result.tdd = fail('纯接口证据不能代替页面断言');
  const measured = Array.isArray(changedPaths) && changedPaths.length > 0;
  if (scope.contract === 'REQUIRED') {
    result.contract = !scope.contractCases.length ? fail('缺少接口契约的实际响应断言')
      : !green ? pending : result.tdd.status === 'PASS' ? {status:'PASS', cases:scope.contractCases.length}
      : fail('接口契约未通过复验');
  }
  if (scope.visual === 'NOT_APPLICABLE' && measured && result.tdd.status === 'PASS') {
    result.visual = {status:'NOT_APPLICABLE', reason:scope.reason};
  } else if (scope.impact === 'unknown') result.visual = fail(scope.reason);
  else if (scope.visual === 'NOT_APPLICABLE') result.visual = pending;
  else if (scope.blockers.some(reason => reason.includes('视觉'))) {
    result.visual = fail(scope.blockers.find(reason => reason.includes('视觉')));
  } else if (!green) result.visual = pending;
  else {
    const comparisons = [];
    for (const name of visuals) {
      const spec = config.checks[name];
      try { comparisons.push(visual(run, green, store, name, spec, config)); }
      catch (error) {
        const theme = run.platform !== 'web' ? '' : spec.theme === 'dark' ? '深色' : '浅色';
        const failed = green.result?.checks?.find(row => row.check === name);
        const exceeded = error.message === '视觉差异超出阈值' ||
          (failed?.status === 'FAIL' && failed.metrics?.diffPercent > failed.metrics?.maxDiffPercent);
        result.visual = { ...fail(theme + (exceeded ? '差异超限' : '视觉差异未通过或证据不完整')),
          ...(error.reproduced && { reproduced:true }), check:name, owner:run.baseline.cases.find(c => c.check === name)?.owner };
        break;
      }
    }
    result.visual ??= { status:'PASS', comparisons };
  }
  if (green && !measured) result.tdd = fail('缺少候选提交的完整改动清单');
  const device=deviceEvidence(config,run,result,store);
  if(device)result.device=device;
  result.eligible = (!device||device.status==='PASS') && !scope.blockers.length && (!result.probes||result.probes.status==='PASS') && result.tdd.status === 'PASS' &&
    ['PASS','NOT_APPLICABLE'].includes(result.visual.status) && (!result.contract || result.contract.status === 'PASS') &&
    SHA.test(candidateSha) && candidateSha !== baseSha && green?.status === 'PASS' && green.result?.status === 'PASS';
  return result;
}

module.exports = { proof, evaluate, deviceEvidence, deviceRequirements };
