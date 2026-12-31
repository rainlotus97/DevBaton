const gates = require('./gates.cjs');
const { createHmac, timingSafeEqual } = require('node:crypto');
const path = require('node:path');
const { id, HASH, SHA, acceptanceKey, executionRequest, json, verifyGate } = require('./protocol.cjs');
const { policyFor, subjects, mergeDecision, isProtectedBranch } = require('./release-policy.cjs');
const { createForgeClient, resolveForgeToken } = require('./forges.cjs');
const { validQualityEvidence } = require('./quality.cjs');
const { independentGaps } = require('./agents.cjs');
const { git, commitExists } = require('./git.cjs');

function grantFor(secret, request) {
  const claims = {
    project: request.project, runId: request.runId, revision: request.revision, platform: request.platform,
    ...(request.scope && {scope:request.scope}),
    ...(request.reviewPanelId!==undefined&&{reviewPanelId:request.reviewPanelId}),
    target: request.target, candidateSha: request.candidateSha, cases: request.cases, evidence: request.evidence, baselineEvidence: request.baselineEvidence,
    baseSha: request.baseSha, decision: request.decision, round: request.round,
    qaAgent: request.qaAgent, reviewAgent: request.reviewAgent,
    serviceContract: request.serviceContract, title: request.title
  };
  return createHmac('sha256', secret).update(json(claims)).digest('hex');
}

function check(condition, code, message, status = 'NOT_RUN') {
  if (!condition) throw Object.assign(new Error(message), { verdict: { code, message, status } });
}

function requiredFor(config, scope, evidence) {
  const changedPaths = evidence?.find(row => row.check === 'functional')?.changedPaths;
  return require('./applicability.cjs').applicable(config, scope, config.requiredChecks, changedPaths ?? []);
}

// A ready PR needs its own pre-approved, plan-bound policy. A request for a
// draft or a one-off manual merge never establishes this permission.
function authorized(config, authorization, {repository, target, planHash, baseSha}, at) {
  const reviewPolicy=config.release?.reviewPolicy==='independent-agent'?'independent-agent':undefined;
  if (authorization?.autoMerge !== true || authorization.reviewPolicy!==reviewPolicy || !HASH.test(planHash) || !SHA.test(baseSha) ||
    authorization.planHash !== planHash || authorization.baseSha !== baseSha ||
    authorization.target !== target || authorization.repository !== repository ||
    !(Date.parse(authorization.at) <= Date.parse(at)) || Date.parse(at) > Date.now()) return false;
  const settings = {...config.github,...config.release};
  try {
    const policy = policyFor(config);
    return config.profile === 'delivery' && policy.autoMerge && policy.provider === 'github' &&
      policy.prMode === 'ready_pr' && !isProtectedBranch(target) && !isProtectedBranch(target,policy.protectedBranches) &&
      settings.target === target && (!config.target || config.target === target) && settings.repository === repository;
  } catch { return false; }
}

function authorize(config, request) {
  const { decision, runId, candidateSha, target, round, evidence } = request;
  const settings = { ...(config.github || {}), ...(config.release || {}) };
  const { repository } = settings;
  check(request.project === config.project && request.platform === config.platform && target === settings.target &&
    (!config.target || target === config.target) && (!config.profile || config.profile === 'delivery') &&
    typeof repository === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repository) && !repository.split('/').some(part => ['.', '..'].includes(part)),
    'INVALID_DESTINATION', '请核对项目、平台、仓库及目标分支');
  const required = requiredFor(config, request.scope, request.evidence);
  check(Array.isArray(required) && required.includes('review') && required.some(key => !['review', 'qa'].includes(key)),
    'MISSING_POLICY', '发布需要配置测试和独立评审');
  const secret = require('./github-auth.cjs').signingKey(config,'publish');
  check(secret && HASH.test(request.grant) && timingSafeEqual(Buffer.from(grantFor(secret, request)), Buffer.from(request.grant)),
    'INVALID_GRANT', '发布授权缺失或与当前请求不匹配');
  check(decision?.action === 'draft_pr' && decision.candidateSha === candidateSha &&
    Number.isFinite(Date.parse(decision.at)) && decision.repository === repository && decision.target === target && HASH.test(decision.planHash) &&
    Number.isSafeInteger(round) && round >= 1 && round === decision.round && SHA.test(request.baseSha) &&
    decision.acceptanceKey === acceptanceKey({ id: runId, planHash: decision.planHash, candidateSha, evidence, round }),
    'ACCEPTANCE_REQUIRED', '需要对当前候选、证据和发布目标明确确认创建 Draft PR');
  if (decision.policyMerge) {
    check(decision.automatic === true && request.scope && required.includes('functional') && required.includes('qa') &&
      authorized(config, decision.authorization, {...decision, baseSha:request.baseSha}, decision.at),
      'AUTO_PR_NOT_AUTHORIZED','本轮没有有效的自动提审与合入授权');
  } else if (decision.automatic) {
    const consent = decision.authorization;
    check(settings.autoDraftPR === true && consent?.planHash === decision.planHash &&
      consent.repository === repository && consent.target === target && Number.isFinite(Date.parse(consent.at)) &&
      Date.parse(consent.at) <= Date.parse(decision.at) && required.includes('functional'),
      'AUTO_PR_NOT_AUTHORIZED', '项目与本轮计划都需要明确允许自动创建草稿 PR');
  }
  const rows = Array.isArray(evidence) ? evidence : [];
  const missing = verifyGate(request, rows, required);
  const blocked=gates.blocks(request);
  if (blocked.length) check(!decision.automatic && decision.waiveBlocks===true &&
    json(blocked)===json(decision.blocked) && config.v3?.testing.block.allowReviewRequest!==false,
    'WAIVER_REQUIRED','阻塞项须逐项绑定终验豁免');
  for (const role of independentGaps(config, required, rows, request)) {
    if (!missing.includes(role)) missing.push(role);
  }
  for (const name of required) {
    const matches = rows.filter(row => row.check === name);
    const spec = config.checks?.[name];
    if (spec?.mode === 'quality') {
      const before = (request.baselineEvidence || []).filter(row => row.check === name);
      check(before.length === 1 && !verifyGate({ ...request, candidateSha: request.baseSha }, before, [name]).length &&
        validQualityEvidence(spec, before[0]) && validQualityEvidence(spec, matches[0]),
        'QUALITY_EVIDENCE_REQUIRED', '缺少可复核的基线或候选质量证据 ' + name);
    }
    const cases = matches[0]?.cases || [];
    if (name === 'functional') {
      const { validBlackboxEvidence, isBlackbox } = require('./blackbox.cjs');
      const approved = request.cases || [];
      const complete = isBlackbox(spec, request.platform) && approved.length && approved.length === cases.length &&
        new Set(approved.map(row => row.id)).size === approved.length && approved.every(test =>
          test.check === 'functional' && (gates.verifiedBlock(cases.find(row=>row.id===test.id),candidateSha) || validBlackboxEvidence(test, cases.find(row => row.id === test.id), request.platform)));
      if (!complete && !missing.includes(name)) missing.push(name);
    }
    if (matches.length !== 1 || (name === 'functional' && !cases.length) ||
      cases.some(row => row.status !== 'PASS' && !gates.verifiedBlock(row,candidateSha)) || new Set(cases.map(row => row.id)).size !== cases.length) {
      if (!missing.includes(name)) missing.push(name);
    }
  }
  return missing;
}

function description(request, required) {
  const { runId, revision, baseSha, candidateSha, platform, round, evidence, decision } = request;
  const rows = required.map(name => {
    const entry = evidence.find(row => row.check === name);
    const cases = entry.cases || [];
    const report = entry.report || entry.hap || entry.log;
    return '| ' + id(name) + ' | ' + entry.status + ' | ' + (cases.length || '—') + ' | ' +
      (HASH.test(report?.sha256) ? report.sha256.slice(0, 12) : '—') + ' |';
  });
  return [
    '## 交付验收', '',
    '第 ' + round + ' 轮候选' + (decision.policyMerge ? '已通过自动检查，等待仓库审批与 CI' : decision.automatic ? '已通过自动检查，待人工复核' : '已通过人工验收') + '，目标平台为 ' + platform + '。', '',
    '| 必验项 | 结果 | 用例数 | 本地工件摘要 |', '| --- | --- | ---: | --- |', ...rows, '',
    ...gates.blocks(request).map(row=>'- 终验豁免，补测前禁止合入 · '+id(row.id)+' · '+row.category+' · '+row.blockProof.sha256.slice(0,12)),
    '### 复核记录', '', '- 运行 ' + runId, '- 基线 ' + baseSha, '- 候选 ' + candidateSha,
    ...(decision.automatic ? [(decision.policyMerge ? '- 开工时授权自动提审与合入 ' : '- 开工时授权自动创建草稿 PR ') + decision.authorization.at] : []),
    (decision.automatic ? '- 自动检查通过时间 ' : '- 验收时间 ') + new Date(decision.at).toISOString(), '- 需求 ' + revision, '- 计划 ' + decision.planHash, '- 验收 ' + decision.acceptanceKey
  ].join('\n');
}

function github(settings, branch, request, signal, config) {
  const api = settings.api || 'https://api.github.com';
  const token = require('./github-auth.cjs').credential(config,settings) || resolveForgeToken('github', settings.tokenEnv);
  check(token, 'GITHUB_TOKEN_MISSING', '缺少 GitHub 发布凭据');
  const requestApi = async (route, init = {}) => {
    const response = await fetch(api + route, {
      ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' }
    });
    check(response.ok, 'GITHUB_HTTP_' + response.status, 'GitHub 返回 HTTP ' + response.status,
      response.status === 422 ? 'REVIEW' : 'UNAVAILABLE');
    return response.json();
  };
  const call=(route,init)=>requestApi('/repos/'+settings.repository+route,init);
  const head = settings.repository.split('/')[0] + ':' + branch;
  const query = new URLSearchParams({ state: 'all', head, base: request.target });
  async function lookup() {
    const list = await call('/pulls?' + query);
    check(Array.isArray(list) && list.length <= 1, 'PR_AMBIGUOUS', '请核对与此分支关联的 PR', 'REVIEW');
    return list[0];
  }
  async function create(body) {
    const prMode = settings.prMode || 'draft_pr';
    try {
      return await call('/pulls', { method: 'POST', body: JSON.stringify({
        title: request.title || 'Delivery ' + request.runId, head: branch, base: request.target, body, draft: prMode !== 'ready_pr'
      }) });
    } catch (error) {
      // A dropped response does not imply a failed creation. Never POST twice here.
      signal.throwIfAborted();
      const saved = await lookup().catch(() => null);
      if (!saved) throw error;
      return saved;
    }
  }
  return { lookup, create, call, account:()=>requestApi('/user') };
}

// Strictly read the published object, including both repository identities.
// No fallback to branch lookup or PR creation after a lost merge response.
async function readPublished(config,run,signal){
  const settings={...config.github,...config.release};
  const provider=settings.provider||'github';
  const {number,branch}=run.pr||{};
  check(Number.isSafeInteger(number)&&number>0&&settings.repository===run.repository&&settings.target===run.target&&
    branch===publicationBranch(run.id,run.decision,config),'PR_CHANGED','发布记录与目标不符');
  if(provider==='github')return github(settings,branch,run,signal,config).call('/pulls/'+number);
  check(provider==='gitea','UNSUPPORTED_FORGE','当前平台不可同步');
  return (await createForgeClient(provider,settings,branch,run,signal).getState(number)).raw;
}

function verifyDraft(pr, request, branch, prMode = 'draft_pr') {
  const { repository } = request.decision;
  const base = typeof pr?.base === 'string' ? pr.base : pr?.base?.ref;
  const draftOk = prMode === 'ready_pr' ? (typeof pr?.draft === 'boolean' || pr?.draft === undefined) : pr?.draft === true;
  check(draftOk && (!pr.state || pr.state === 'open') && pr.head?.sha === request.candidateSha &&
    (!pr.head.ref || pr.head.ref === branch) && base === request.target &&
    (!pr.base.sha || pr.base.sha === request.baseSha) && Number.isInteger(pr.number) && pr.html_url &&
    [pr.head.repo, pr.base.repo].every(repo => !repo || repo.full_name?.toLowerCase() === repository.toLowerCase()),
    'PR_CHANGED', '检测到 PR 已关闭、退出草稿或引用发生变化，已保留远端内容', 'REVIEW');
}

function publicationBranch(runId, decision, config) {
  const round = decision?.repairRound;
  const isRepair = round !== undefined;
  if (isRepair) {
    check(Number.isSafeInteger(round) && round > 1 && round === decision.round, 'INVALID_ROUND', '修复轮次与授权不符');
  }
  const template = decision?.branchTemplate || config?.release?.branchTemplate || config?.github?.branchTemplate;
  if (template) {
    const { formatBranchName } = require('./release-policy.cjs');
    return formatBranchName({ template, runId, round: round || 1, target: decision?.target || config?.target, isRepair });
  }
  return isRepair ? 'codex/' + runId + '-repair-' + round : 'codex/' + runId;
}

function gitHubPublisher(config) {
  const pending = new Map();
  async function publish(raw, { signal, checkpoint }) {
    signal.throwIfAborted();
    const request = executionRequest(raw, true);
    const branch = publicationBranch(request.runId, request.decision, config);
    const { baseSha, candidateSha, target } = request;
    const runGit = (...args) => git(config.repo, args, signal);
    let stage = 'PREFLIGHT';
    try {
      const missing = authorize(config, request);
      if (missing.length) return { status: 'NOT_RUN', code: 'MISSING_EVIDENCE', missing, message: '请重新验证 ' + missing.join(', ') };
      const settings = { ...(config.github || {}), ...(config.release || {}) };
      let policy;
      try { policy = policyFor(config); }
      catch (error) { check(false, 'INVALID_POLICY', error.message, 'REVIEW'); }
      const body = description(request, requiredFor(config, request.scope, request.evidence));
      check(branch !== target && target && !target.startsWith('-'), 'INVALID_TARGET', '发布分支不能等于目标分支');
      await runGit('check-ref-format', 'refs/heads/' + target);
      await commitExists(config.repo, candidateSha, signal);
      const [baseTree, candidateTree, ancestor] = await Promise.all([
        runGit('rev-parse', baseSha + '^{tree}'), runGit('rev-parse', candidateSha + '^{tree}'),
        runGit('merge-base', baseSha, candidateSha)
      ]);
      check(ancestor === baseSha && candidateTree !== baseTree, 'INVALID_CANDIDATE', '候选必须基于获批基线且包含实际改动', 'REVIEW');
      if (request.decision.policyMerge) {
        const paths = await require('./verification-scope.cjs').changedFiles(config.repo, baseSha, candidateSha, signal);
        const tested = request.evidence.find(row => row.check === 'functional').changedPaths;
        check(paths.length && json(paths) === json(tested), 'SCOPE_CHANGED', '候选改动超出本轮验证范围');
      }
      const invalid = await subjects(config.repo, baseSha, candidateSha, policy.commit, signal);
      check(!invalid.length, 'INVALID_SUBJECT', '提交格式不符合规则 · ' + invalid.join(', '), 'REVIEW');
      if (policy.prMode === 'local_branch') {
        const local=await runGit('for-each-ref','--format=%(objectname)','refs/heads/'+branch);
        check(!local || local===candidateSha,'BRANCH_CHANGED','本地分支已有其他提交');
        if(!local) await runGit('branch', branch, candidateSha);
        return { status: 'PASS', candidateSha, branch, localOnly: true };
      }
      const url = await runGit('remote', 'get-url', '--push', '--all', settings.remote || 'origin');
      const loopback = /^http:\/\/127\.0\.0\.1:\d+$/.test(settings.api);
      if (policy.provider === 'github') {
        let enterpriseAllowed = false;
        if (settings.api && settings.api !== 'https://api.github.com' && /^https:\/\/[^/]+/.test(settings.api)) {
          try {
            const apiHost = new URL(settings.api).hostname.toLowerCase();
            enterpriseAllowed = url.toLowerCase().includes(apiHost) && url.includes(settings.repository);
          } catch {}
        }
        check(loopback ? path.isAbsolute(url) && url === settings.testRemote
          : enterpriseAllowed || ((!settings.api || settings.api === 'https://api.github.com') && require('./github-auth.cjs').matchesPushUrl(url,settings.repository)),
          'REMOTE_MISMATCH', '请核对唯一的 Git 推送地址及 GitHub 仓库');
      } else {
        check(loopback ? path.isAbsolute(url) && url === settings.testRemote
          : url.includes(settings.repository),
          'REMOTE_MISMATCH', '请核对唯一的 Git 推送地址及目标仓库');
      }
      const headRef = 'refs/heads/' + branch;
      const baseRef = 'refs/heads/' + target;
      async function inspect() {
        stage = 'REMOTE_LOOKUP';
        const refs = new Map((await runGit('ls-remote', '--refs', url, baseRef, headRef))
          .split(/\r?\n/).map(line => line.split('\t').reverse()));
        check(refs.get(baseRef) === baseSha, 'BASE_CHANGED', '目标分支已变化，请基于最新提交重新规划和验证', 'REVIEW');
        const sha = refs.get(headRef);
        check(!sha || sha === candidateSha, 'BRANCH_CHANGED', '远端已有其他提交，已停止推送并保留原分支', 'REVIEW');
        return sha;
      }
      const note=(stage,number)=>checkpoint?.(stage,{url,branch,candidateSha,number});
      await note('inspecting');
      const existing = await inspect();
      if(existing)await note('pushed');
      if(policy.prMode==='push'){
        if(!existing)await runGit('push','--no-follow-tags','--force-with-lease='+headRef+':',url,candidateSha+':'+headRef);
        check(await inspect()===candidateSha,'BRANCH_CHANGED','未找到已推送分支');
        return {status:'PASS',candidateSha,branch,pushed:true};
      }
      const hub = policy.provider === 'github'
        ? github(settings, branch, request, signal, config)
        : createForgeClient(policy.provider, settings, branch, request, signal);
      stage = 'PR_LOOKUP';
      let pr = await hub.lookup();
      if (pr) check(existing || typeof hub.pushRefspec === 'function', 'BRANCH_DELETED', 'PR 的发布分支已删除，请人工核对', 'REVIEW');
      else {
        if (typeof hub.pushRefspec === 'function') {
          stage = 'PUSH';
          await runGit('push', '--no-follow-tags', url, candidateSha + ':' + hub.pushRefspec().replace(/^HEAD:/, ''));
        } else {
          if (!existing) {
            stage = 'PUSH';
            await note('pushing');
            // An empty lease allows creating a ref only. Never replace an observed remote SHA.
            await runGit('push', '--no-follow-tags', '--force-with-lease=' + headRef + ':', url, candidateSha + ':' + headRef);
          }
          check(await inspect() === candidateSha, 'BRANCH_DELETED', '推送后未找到候选分支', 'REVIEW');
          await note('pushed');
        }
        stage = 'PR_CREATE';
        await note('creating');
        pr = await hub.create(body);
      }
      // Preserve edits to a pre-existing PR, including reviewer notes in its body.
      verifyDraft(pr, request, branch, policy.prMode);
      await note('published',pr.number);
      return { status: 'PASS', candidateSha, url: pr.html_url, number: pr.number, branch };
    } catch (error) {
      signal.throwIfAborted();
      return { branch, ...(error.verdict || { status: 'UNAVAILABLE', code: stage + '_FAILED',
        message: '发布阶段 ' + stage + ' 未完成，请核对远端状态后重试' }) };
    }
  }

  // Different job IDs can represent the same run after a reconnect. Serialize by
  // publication branch so a second job reconciles the first one's PR before acting.
  return async (raw, context) => {
    const key = id(raw?.runId, 'run ID');
    const previous = pending.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => publish(raw, context));
    pending.set(key, next);
    try { return await next; }
    finally { if (pending.get(key) === next) pending.delete(key); }
  };
}

// This endpoint is deliberately separate from draft creation. Every call is bound to
// the published branch, unchanged destination and a scoped authorization.
const merging = new Set();
function requireMergeChecks(config, run, artifacts) {
  const result = require('./merge-checks.cjs').evaluate(config, run, artifacts);
  const complete = (run.requiredChecks || []).every(name => {
    const rows = run.evidence.filter(c=>c.check===name);
    return rows.length===1 && rows[0].status==='PASS' && !verifyGate(run,rows,[name]).length;
  });
  check(result.eligible && complete, 'MERGE_CHECKS_REQUIRED',
    '自动合入须同时通过视觉差异与 TDD 验收 · ' + (result.tdd.reason || result.contract?.reason || result.visual.reason || '请重新验证本次提交'));
}

function policyEvidence(config, run, artifacts) {
  const required = requiredFor(config, run.baseline, run.evidence);
  check(required?.includes('functional') && required.includes('qa') && required.includes('review') &&
    required.every(name => run.requiredChecks.includes(name)) &&
    !independentGaps(config,required,run.evidence,run,run.agentRoles).length &&
    ['qa','review'].every(role => artifacts.get(run.evidence.find(row => row.check === role).log).length),
    'INDEPENDENT_CHECKS_REQUIRED','需要独立的 QA、评审与完整的项目检查');
  check(gates.mergeAllowed(run), 'BLOCK_PENDING','阻塞项和豁免不允许自动合入');
  requireMergeChecks(config,run,artifacts);
}

function automaticDecision(config, run, artifacts) {
  const at = new Date().toISOString();
  if (run.profile !== 'delivery' || run.testOnly || run.paused || run.project !== config.project ||
    run.platform !== config.platform || !authorized(config,run.mergeAuthorization,
      {...run,baseSha:run.baseline?.baseSha},at)) return null;
  policyEvidence(config,run,artifacts);
  return { at, planHash:run.planHash, candidateSha:run.candidateSha, acceptanceKey:acceptanceKey(run),
    repository:run.repository, target:run.target, round:run.round, action:'draft_pr', automatic:true, policyMerge:true,
    ...(run.prHistory?.length && {repairRound:run.round}), authorization:structuredClone(run.mergeAuthorization) };
}

function validPolicyDecision(config, run) {
  const d = run.decision;
  return d?.automatic === true && d.policyMerge === true && d.action === 'draft_pr' &&
    run.profile === 'delivery' && run.phase === 'complete' && !run.testOnly && !run.paused &&
    run.project === config.project && run.platform === config.platform &&
    run.round === d.round && run.planHash === d.planHash && run.candidateSha === d.candidateSha &&
    run.target === d.target && run.repository === d.repository && run.pr?.number &&
    authorized(config,run.mergeAuthorization,{...d,baseSha:run.baseline.baseSha},d.at) &&
    json(d.authorization) === json(run.mergeAuthorization) && d.acceptanceKey === acceptanceKey(run);
}

// Only the automatic path may consider independent review. Manual approvals
// and inputs from the desktop/MCP API cannot set this capability.
const automaticReview=Symbol('automatic review');
function independentReview(config,run) {
  if(config.release?.reviewPolicy!=='independent-agent'||run.mergeAuthorization?.reviewPolicy!=='independent-agent'||
    !validPolicyDecision(config,run)||run.hold||!run.mergeVerification)return false;
  const audit=require('./studio/independent-review.cjs').auditEvidence(run);
  if(!audit.independent||!audit.eligible||run.mergeChecks.round!==run.round||
    run.mergeChecks.revision!==run.revision||run.mergeChecks.baseSha!==run.baseline.baseSha)return false;
  const attempts=run.stageAttempts||[];
  const test=attempts.findLast(a=>a.stage==='test'),review=attempts.findLast(a=>a.stage==='review');
  if(![test,review].every(a=>a?.jobId&&!a.stopped&&a.status==='PASS'&&a.result?.status==='PASS'&&
      a.candidateSha===run.candidateSha&&a.round===run.round)||test.jobId===review.jobId||
    attempts.indexOf(test)>=attempts.indexOf(review)||!Array.isArray(test.result.checks)||
    json([...test.result.checks,review.result.check])!==json(run.evidence))return false;
  const qa=run.evidence.find(row=>row.check==='qa'),reviewer=review.result.check;
  return qa.log.sha256!==reviewer.log.sha256&&[qa,reviewer].every(row=>
    config.agents[row.agent]?.readOnly!==false&&run.agentRoles[row.agent]===row.check);
}

async function ownerBranch(call,account,item,repository,target,baseSha) {
  const name=encodeURIComponent(target);
  const [actor,repo,branch,rules]=await Promise.all([
    account(),call(''),call('/branches/'+name),call('/rules/branches/'+name)
  ]);
  const owner=repository.split('/')[0].toLowerCase();
  return repo?.full_name===repository&&Number.isSafeInteger(actor?.id)&&actor.id>0&&
    [actor,repo.owner,item.user].every(person=>person?.type==='User'&&person.id===actor.id&&
      person.login?.toLowerCase()===owner)&&branch?.name===target&&branch.protected===false&&
    branch.commit?.sha===baseSha&&Array.isArray(rules)&&rules.length===0;
}

function ownerChecks(reviews,runs,statuses,sha){
  return Array.isArray(reviews)&&reviews.length<100&&reviews.every(r=>r?.state&&r.state!=='CHANGES_REQUESTED')&&
    Array.isArray(runs?.check_runs)&&runs.total_count===runs.check_runs.length&&
    runs.check_runs.every(r=>r.head_sha===sha&&r.status==='completed'&&r.conclusion==='success')&&
    statuses?.sha===sha&&Array.isArray(statuses.statuses)&&statuses.total_count===statuses.statuses.length&&
    (!statuses.total_count||statuses.state==='success'&&statuses.statuses.every(s=>s.state==='success'))&&
    (runs.total_count>0||statuses.total_count>0);
}

// The runner can additionally supply a synchronous, live settings/run guard.
// Call again after all asynchronous GitHub reads and immediately before PUT.
async function autoMergeAfterPublish(config, run, artifacts, signal, current = () => true) {
  const guard = () => validPolicyDecision(config,run) && current() === true;
  if (!guard()) return {status:'authorization-required',code:'MERGE_AUTHORIZATION_REQUIRED'};
  if (['merged','already-merged'].includes(run.mergeResult?.status)) {
    const {sha} = run.mergeResult;
    return {status:'already-merged', ...(SHA.test(sha) && {sha})};
  }
  policyEvidence(config,run,artifacts);
  const approval = {confirm:true, runId:run.id, number:run.pr.number, acceptanceKey:run.decision.acceptanceKey,
    target:run.target, repository:run.repository, sha:run.candidateSha, baseSha:run.baseline.baseSha, guard,[automaticReview]:true};
  try {
    return await mergeGitHub(config,run,approval,signal,artifacts);
  } catch (error) {
    const code = error.verdict?.code;
    if (['PR_CHANGED','MERGE_IN_PROGRESS'].includes(code)) {
      const {observedHead}=error.verdict;
      return {status:'waiting',code,...(observedHead && {observedHead})};
    }
    throw error;
  }
}

async function mergeGitHub(config, run, approval, signal = AbortSignal.timeout(25000), artifacts) {
  check(gates.mergeAllowed(run),'BLOCK_PENDING','补测通过前不能合入');
  const settings = {...config.github,...config.release};
  const { candidateSha, repository, target, pr, decision } = run;
  const policy = policyFor(config);
  const branch = publicationBranch(run.id, decision, config);
  check(policy.autoMerge && config.profile === 'delivery' && run.profile === 'delivery' &&
    run.phase === 'complete' && !run.paused && !run.testOnly && decision?.action === 'draft_pr' &&
    pr?.status === 'PASS' && pr.candidateSha === candidateSha && pr.branch === branch && pr.number > 0 &&
    Number.isSafeInteger(pr.number) && decision.acceptanceKey === acceptanceKey(run) &&
    decision.target === target && decision.repository === repository && decision.candidateSha === candidateSha &&
    settings.repository === repository && settings.target === target && /^[\w.-]+\/[\w.-]+$/.test(repository) &&
    !repository.split('/').some(part => ['.', '..'].includes(part)) &&
    (!settings.api || settings.api === 'https://api.github.com' ||
      (/^http:\/\/127\.0\.0\.1:\d+$/.test(settings.api) && path.isAbsolute(settings.testRemote || ''))) &&
    approval?.confirm === true && approval.runId === run.id && approval.number === pr.number &&
    approval.acceptanceKey === decision.acceptanceKey && approval.target === target &&
    approval.repository === repository && approval.sha === candidateSha && approval.baseSha === run.baseline.baseSha,
    'MERGE_AUTHORIZATION_REQUIRED','合并需单独确认当前已发布的 PR、候选与目标分支');
  check(!isProtectedBranch(target, policy.protectedBranches), 'PROTECTED_BRANCH', '受保护分支 ' + target + ' 禁止自动合并');
  requireMergeChecks(config, run, artifacts);
  const key = [repository,pr.number].join('#');
  check(!merging.has(key),'MERGE_IN_PROGRESS','正在核对该 PR，请勿重复操作');
  merging.add(key);
  try {
    const { call, account } = github(settings, branch, run, signal, config);
    const route = '/pulls/' + pr.number;
    async function current() {
      const item = await call(route);
      check(item?.number === pr.number && item.head?.ref === branch &&
        item.base?.ref === target && item.head.repo?.full_name === repository && item.base.repo?.full_name === repository &&
        typeof item.head.sha === 'string' && SHA.test(item.head.sha) && !/^0+$/.test(item.head.sha),
        'PR_CHANGED','PR 已变化，请重新核对');
      if (item.head.sha !== candidateSha) {
        const message='PR 头已变化，请重新核对';
        throw Object.assign(Error(message),{verdict:{code:'PR_CHANGED',message,status:'REVIEW',observedHead:item.head.sha}});
      }
      return item;
    }
    function state(item) {
      if (item.merged === true) {
        const sha = item.merge_commit_sha;
        return {status:'already-merged', ...(typeof sha === 'string' && SHA.test(sha) && !/^0+$/.test(sha) && {sha})};
      }
      if (item.state !== 'open' || item.draft !== false) return {status:'waiting'};
      if (item.mergeable === false) return {status:'return-to-developer'};
      if (item.base.sha !== approval.baseSha) return {status:'base-changed'};
      if (item.mergeable !== true || item.mergeable_state !== 'clean') return {status:'waiting'};
    }
    const first = await current();
    const hold = state(first);
    // A blocked ready PR can still expose why it is waiting. Reading the
    // supporting records cannot override the host's mergeability verdict.
    if (hold && !(approval.guard && hold.status==='waiting' && first.state==='open' &&
      first.draft===false && first.mergeable_state==='blocked')) return hold;
    const commits = '/commits/' + candidateSha;
    const signals=()=>Promise.all([
      call(route + '/reviews?per_page=100'),
      call(commits + '/check-runs?per_page=100'),
      call(commits + '/status?per_page=100')
    ]);
    const [reviews,runs,statuses]=await signals();
    // Truncated data cannot establish that all approvals and checks still apply.
    const latest = new Map();
    if (!Array.isArray(reviews) || reviews.length >= 100) return {status:'waiting'};
    for (const review of reviews) {
      if (!review.user?.id || !['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state)) continue;
      latest.set(review.user.id,review);
    }
    const approved = !!first.user?.id && [...latest.values()].some(row => row.state === 'APPROVED' && row.commit_id === candidateSha &&
      row.user.id !== first.user?.id) && ![...latest.values()].some(row => row.state === 'CHANGES_REQUESTED');
    // In a personal repository CI can still be registering when the first
    // job succeeds. Require every pinned GitHub Actions job on this head.
    const expected=settings.requiredStatusChecks;
    const present=results=>expected===undefined || (Array.isArray(expected)&&expected.length>0&&
      new Set(expected).size===expected.length&&Array.isArray(results?.check_runs)&&
      expected.every(name=>typeof name==='string'&&name.trim()&&results.check_runs.filter(
        r=>r.name===name&&r.app?.slug==='github-actions'&&r.head_sha===candidateSha).length===1));
    const pass = present(runs) && Array.isArray(runs.check_runs) && runs.total_count === runs.check_runs.length &&
      runs.check_runs.every(row => row.head_sha === candidateSha && row.conclusion === 'success' && row.status === 'completed') &&
      statuses.sha === candidateSha && (statuses.total_count === 0 || statuses.state === 'success') &&
      (runs.total_count > 0 || statuses.total_count > 0);
    let byAgent=false;
    if (approval.guard) {
      if (!approval.guard()) return {status:'authorization-required',code:'MERGE_AUTHORIZATION_REQUIRED'};
      if(!approved&&approval[automaticReview]&&!hold&&independentReview(config,run)&&
        !reviews.some(row=>row.state==='CHANGES_REQUESTED')){
        byAgent=await ownerBranch(call,account,first,repository,target,approval.baseSha);
      }
      if (!approved&&!byAgent) return {status:'waiting',code:'REVIEW_REQUIRED'};
      if (!pass||(byAgent&&!ownerChecks(reviews,runs,statuses,candidateSha))) {
        const failed=(statuses.sha===candidateSha && statuses.total_count>0 && ['failure','error'].includes(statuses.state)) ||
          (Array.isArray(runs.check_runs) && runs.check_runs.some(row=>row.head_sha===candidateSha &&
            row.status==='completed' && ['failure','timed_out','cancelled','action_required','startup_failure'].includes(row.conclusion)));
        return {status:'waiting',code:failed?'CI_FAILED':'CI_PENDING'};
      }
      if (hold) return hold;
    }
    const status = mergeDecision(policy,{sha:candidateSha, repository,target,number:pr.number,
      draft:false,open:true,approved:approved||byAgent,checks:pass?'PASS':'BLOCKED',mergeable:true},approval);
    if (status !== 'ready') return {status};
    if(byAgent){
      const [owner,latest]=await Promise.all([ownerBranch(call,account,first,repository,target,approval.baseSha),signals()]);
      if(!owner||!present(latest[1])||!ownerChecks(...latest,candidateSha))return {status:'waiting',code:'REVIEW_REQUIRED'};
    }
    const final=await current();
    const changed=state(final);
    if (changed) return changed;
    if(byAgent&&(final.user?.id!==first.user.id||final.user.login!==first.user.login||final.user.type!=='User'||
        !independentReview(config,run)))return {status:'waiting',code:'REVIEW_REQUIRED'};
    if (approval.guard) {
      if (!approval.guard()) return {status:'authorization-required',code:'MERGE_AUTHORIZATION_REQUIRED'};
      policyEvidence(config,run,artifacts);
    } else requireMergeChecks(config, run, artifacts);
    try {
      const mergeMethod = ['merge', 'squash', 'rebase'].includes(settings.mergeMethod) ? settings.mergeMethod : 'merge';
      const result = await call(route + '/merge',{method:'PUT',body:JSON.stringify({sha:candidateSha,merge_method:mergeMethod})});
      if (result.merged === true && SHA.test(result.sha)) return {status:'merged',sha:result.sha,...(byAgent&&{reviewSource:'independent-agent'})};
    } catch (error) {
      if (signal.aborted) throw error;
      const reconciled = state(await current());
      if (reconciled?.status !== 'already-merged') throw error;
      return reconciled;
    }
    return {status:'waiting'};
  } finally { merging.delete(key); }
}

async function mergePullRequest(config, run, approval, signal = AbortSignal.timeout(25000), artifacts) {
  check(gates.mergeAllowed(run),'BLOCK_PENDING','补测通过前不能合入');
  const policy = policyFor(config);
  if (policy.provider === 'github') return mergeGitHub(config, run, approval, signal, artifacts);
  const settings = { ...(config.github || {}), ...(config.release || {}) };
  const { candidateSha, repository, target, pr, decision } = run;
  const branch = publicationBranch(run.id, decision, config);
  check(!isProtectedBranch(target, policy.protectedBranches),
    'PROTECTED_BRANCH', '受保护分支 ' + target + ' 禁止自动合并');
  check(policy.autoMerge && config.profile === 'delivery' && run.profile === 'delivery' &&
    run.phase === 'complete' && !run.paused && !run.testOnly && decision?.action === 'draft_pr' &&
    pr?.status === 'PASS' && pr.candidateSha === candidateSha && pr.branch === branch && pr.number > 0 &&
    Number.isSafeInteger(pr.number) && decision.acceptanceKey === acceptanceKey(run) &&
    decision.target === target && decision.repository === repository && decision.candidateSha === candidateSha &&
    settings.repository === repository && settings.target === target && approval?.baseSha === run.baseline.baseSha &&
    approval?.confirm === true && approval.runId === run.id && approval.number === pr.number &&
    approval.acceptanceKey === decision.acceptanceKey && approval.target === target &&
    approval.repository === repository && approval.sha === candidateSha,
    'MERGE_AUTHORIZATION_REQUIRED', '合并需单独确认当前已发布的 PR/MR、候选与目标分支');
  requireMergeChecks(config, run, artifacts);
  const forge = createForgeClient(policy.provider, settings, branch, run, signal);
  const state = await forge.getState(pr.number);
  if (policy.provider==='gitea') {
    check(state.headSha===candidateSha&&state.headRef===branch&&state.baseRef===target&&
      [state.raw?.head,state.raw?.base].every(side=>side?.repo?.full_name===repository),
      'PR_CHANGED','远端候选、分支或仓库已变化');
    const sha=state.raw?.merge_commit_sha;
    if(state.merged)return SHA.test(sha)&&!/^0+$/.test(sha)
      ?{status:'already-merged',sha}:{status:'waiting',code:'MERGE_SHA_MISSING'};
    // An instance-specific mergeability flag cannot prove required approvals
    // and checks. Allow publication and readback, never infer a gate PASS.
    return {status:'waiting',code:'PROVIDER_REVIEW_REQUIRED'};
  }
  if (state.merged) return { status: 'already-merged' };
  if (!state.open || state.draft) return { status: 'waiting' };
  check(state.headSha === candidateSha && state.headRef === branch && state.baseRef === target,
    'PR_CHANGED', '远端候选或分支已变化');
  if (state.baseSha !== approval.baseSha) return { status: 'base-changed' };
  if (state.conflict) return { status: 'return-to-developer' };
  if (!state.mergeable) return { status: 'waiting' };
  requireMergeChecks(config, run, artifacts);
  const res = await forge.merge(pr.number, candidateSha);
  return res.merged ? { status: 'merged', sha: res.sha } : { status: 'waiting' };
}

module.exports = { readPublished, automaticDecision, autoMergeAfterPublish, publicationBranch, grantFor, gitHubPublisher, mergeGitHub, mergePullRequest };
