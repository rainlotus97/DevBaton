'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { git } = require('./git.cjs');
const { requireThat, SHA } = require('./protocol.cjs');

const { SUPPORTED_FORGES } = require('./forges.cjs');

const DEFAULT_PROTECTED_BRANCHES = ['main', 'master'];

function isProtectedBranch(target, protectedBranches = DEFAULT_PROTECTED_BRANCHES) {
  if (!target || typeof target !== 'string') return false;
  return protectedBranches.some(pattern => {
    if (pattern.endsWith('/*')) return target.startsWith(pattern.slice(0, -1));
    return target === pattern;
  });
}

// Publication adapters remain opt-in. A plan for another provider cannot silently fall back to GitHub.
function policyFor(config) {
  const settings = { ...(config.github || {}), ...(config.release || {}) };
  const provider = config.release?.provider ?? config.github?.provider ?? 'github';
  requireThat(SUPPORTED_FORGES.includes(provider),
    '不支持的代码托管平台：' + provider + '（仅支持 ' + SUPPORTED_FORGES.join(' / ') + '）');
  const protectedBranches = settings.protectedBranches ?? (config.release ? DEFAULT_PROTECTED_BRANCHES : undefined);
  if (protectedBranches !== undefined) {
    requireThat(Array.isArray(protectedBranches) && protectedBranches.every(b => typeof b === 'string' && b.trim()),
      '受保护分支配置无效');
  }
  const targetBranch = settings.target ?? config.target;
  requireThat(settings.autoMerge === undefined || typeof settings.autoMerge === 'boolean', '自动合并配置无效');
  if (settings.autoMerge === true && targetBranch && protectedBranches) {
    requireThat(!isProtectedBranch(targetBranch, protectedBranches),
      '自动合并仅允许用于非主干分支（如 dev），受保护分支 ' + targetBranch + ' 禁止自动合并');
  }
  const targets = settings.cherryPick?.targets ?? [];
  requireThat(Array.isArray(targets) && targets.length <= 20 && targets.every(target =>
    typeof target === 'string' && /^[\w][\w./-]*$/.test(target) && target !== targetBranch) &&
    new Set(targets).size === targets.length, 'Cherry-pick 目标分支无效、重复或包含主目标');
  const commit = settings.commit;
  if (commit !== undefined) {
    requireThat(commit && typeof commit === 'object' && !Array.isArray(commit), '提交规范配置无效');
    requireThat(['{type}({scope}): {description}', '{type}: {description}'].includes(commit.template ?? '{type}({scope}): {description}'),
      '不支持的提交模板');
    requireThat(commit.types === undefined || (Array.isArray(commit.types) && commit.types.length &&
      commit.types.every(type => typeof type === 'string' && /^[a-z][a-z0-9-]*$/.test(type))), '提交类型配置无效');
    requireThat(commit.defaultType === undefined || /^[a-z][a-z0-9-]*$/.test(commit.defaultType), '默认提交类型无效');
    requireThat(commit.defaultScope === undefined || /^[\w./-]+$/.test(commit.defaultScope), '默认提交域无效');
    requireThat(commit.singleCommitStrategy === undefined || ['amend', 'squash'].includes(commit.singleCommitStrategy),
      '单提交策略仅支持 amend 或 squash');
  }
  const prMode = settings.prMode || 'draft_pr';
  requireThat(['draft_pr', 'ready_pr', 'local_branch', 'push'].includes(prMode), 'PR 模式仅支持 draft_pr、ready_pr、push 或 local_branch');
  if(['push','local_branch'].includes(prMode))requireThat(!settings.autoMerge&&!settings.autoDraftPR,'仅创建分支时不能自动提审或合入');
  if(prMode==='ready_pr')requireThat(!settings.autoDraftPR,'自动草稿仅适用于 draft_pr');
  const mergeMethod = settings.mergeMethod || 'merge';
  requireThat(['merge', 'squash', 'rebase'].includes(mergeMethod), '合并方式仅支持 merge、squash 或 rebase');
  const branchTemplate = settings.branchTemplate;
  if (branchTemplate !== undefined) {
    requireThat(typeof branchTemplate === 'string' && branchTemplate.trim() && !branchTemplate.startsWith('-') && !/\s/.test(branchTemplate),
      '分支模板无效');
  }
  return {
    provider,
    protectedBranches,
    targets,
    commit,
    autoMerge: settings.autoMerge === true,
    prMode,
    mergeMethod,
    ...(branchTemplate !== undefined ? { branchTemplate: branchTemplate.trim() } : {})
  };
}

function formatBranchName({ template, runId, round, target, isRepair = false }) {
  const suffix = isRepair && round ? `-repair-${round}` : '';
  if (!template) return `codex/${runId}${suffix}`;
  const cleanTarget = String(target || 'main').replace(/[^\w./-]+/g, '-');
  const cleanRun = String(runId || 'run').replace(/[^\w.-]+/g, '-');
  let rendered = String(template)
    .replaceAll('{runId}', cleanRun)
    .replaceAll('{round}', String(round || 1))
    .replaceAll('{target}', cleanTarget)
    .replaceAll('{suffix}', suffix);
  if (isRepair && round && !template.includes('{suffix}') && !template.includes('{round}')) {
    rendered += suffix;
  }
  return rendered.replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
}

function validSubject(subject, commit) {
  if (!commit) return true;
  const match = (commit.template === '{type}: {description}' ?
    /^([a-z][a-z0-9-]*): \S.*$/ : /^([a-z][a-z0-9-]*)\([\w./-]+\): \S.*$/).exec(subject);
  return !!match && (!commit.types || commit.types.includes(match[1]));
}

function formatCommitSubject(task, commit) {
  const title = (task?.title || 'update').replace(/\s+/g, ' ').trim();
  if (!commit) return title;
  if (validSubject(title, commit)) return title;
  const allowed = commit.types?.length ? commit.types : null;
  let type = task?.commitType && /^[a-z][a-z0-9-]*$/.test(task.commitType)
    ? task.commitType
    : /\b(?:fix|bug|hotfix)\b|修复|故障|冲突/i.test(title)
      ? 'fix'
      : (commit.defaultType || 'feat');
  if (allowed && !allowed.includes(type)) type = allowed[0];
  const rawScope = task?.scope || commit.defaultScope || path.basename((task?.paths?.[0] || 'core').replace(/\/+$/, '')) || 'core';
  const scope = rawScope.replace(/[^\w./-]+/g, '-').replace(/^-+|-+$/g, '') || 'core';
  const desc = title.replace(/^(?:[a-z][a-z0-9-]*(?:\([\w./-]+\))?:\s*)/i, '').trim() || 'apply changes';
  const template = commit.template || '{type}({scope}): {description}';
  return template.replace('{type}', type).replace('{scope}', scope).replace('{description}', desc);
}

function previewRelease(config, run) {
  try {
    const policy = policyFor(config);
    const isRepair = !!(run.prHistory?.length);
    return {
      ...policy,
      repository: run.repository,
      target: run.target,
      source: formatBranchName({
        template: policy.branchTemplate,
        runId: run.id,
        round: run.round,
        target: run.target,
        isRepair,
      }),
      base: run.baseline?.baseSha,
      candidate: run.candidateSha,
    };
  } catch (error) {
    return { error: error.message };
  }
}

async function subjects(repo, base, sha, commit, signal) {
  if (!commit) return [];
  const rows = await git(repo, ['log', '--format=%H %s', base + '..' + sha], signal);
  return rows.split('\n').filter(row => !validSubject(row.slice(41), commit)).map(row => row.slice(0, 12));
}

async function mergeTreeCheck(scratch, base, headSha, candidate, signal) {
  let paths;
  const output = await git(scratch, ['merge-tree', '--write-tree', '--name-only', '-z', '--merge-base=' + base, headSha, candidate], signal, true)
    .catch(error => {
      const raw = error.message.replace(/^git merge-tree: /, '');
      const [tree, ...files] = raw.split('\0\0')[0].split('\0');
      if (SHA.test(tree) && files.length && raw.includes('\0\0')) paths = files;
      return '';
    });
  const tree = output.split('\0')[0];
  let status = 'unknown';
  if (paths) status = 'conflict';
  else if (tree && SHA.test(tree)) status = tree === await git(scratch, ['rev-parse', headSha + '^{tree}'], signal) ? 'unchanged' : 'clean';
  return { status, ...(paths && { paths }) };
}

// Use local tracking refs only. A missing ref is unknown, never a successful preflight.
// Merge simulation writes temporary objects to a disposable store, not the user's index.
async function inspectRelease(config, run, signal) {
  const settings = { ...(config.github || {}), ...(config.release || {}) };
  const { repo } = config;
  const result = previewRelease(config, run);
  if (result.error) return result;
  const { candidate, base, target, targets, commit } = result;
  requireThat(SHA.test(base) && SHA.test(candidate) && target === (settings.target ?? config.target) &&
    run.repository === settings.repository, '请重新核对候选和发布目标');
  const remote = settings.remote || 'origin';
  const tracking = branch => 'refs/remotes/' + remote + '/' + branch;
  async function tip(branch) {
    const ref = tracking(branch);
    await git(repo, ['check-ref-format', ref], signal);
    return git(repo, ['rev-parse', '--verify', ref + '^{commit}'], signal).catch(() => null);
  }
  const head = await tip(target);
  const invalid = await subjects(repo, base, candidate, commit, signal);
  const ancestor = await git(repo, ['merge-base', base, candidate], signal).catch(() => null);
  const changed = await git(repo, ['diff', '--name-only', '-z', base, candidate, '--'], signal, true);
  const files = changed.split('\0').filter(Boolean);
  const needsTargetMerge = !!(head && head !== base && ancestor === base);
  const preview = { ...result, invalid, files, head, picks: [],
    blocked: !!invalid.length || !files.length || ancestor !== base || !head || head !== base };
  if (!targets.length && !needsTargetMerge) return preview;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-pick-'));
  try {
    await git(scratch, ['init', '--bare', '--quiet'], signal);
    const objects = await git(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], signal);
    requireThat(!/[\r\n]/.test(objects), 'Git 对象目录不支持换行符');
    fs.writeFileSync(path.join(scratch, 'objects/info/alternates'), objects + '\n');
    if (needsTargetMerge) {
      const check = await mergeTreeCheck(scratch, base, head, candidate, signal);
      preview.targetMerge = { branch: target, sha: head, ...check };
    }
    for (const branch of targets) {
      const sha = await tip(branch);
      const check = sha ? await mergeTreeCheck(scratch, base, sha, candidate, signal) : { status: 'unknown' };
      preview.picks.push({ branch, sha, ...check });
    }
    return preview;
  } finally { fs.rmSync(scratch, { force: true, recursive: true }); }
}

// Route only an unambiguous conflict on a pinned target. A repeated conflict
// on the same tip needs a human decision, not another identical model call.
function pickGate(run, preview, defaultAgent) {
  const conflicts = [
    ...(preview.targetMerge?.status === 'conflict' ? [preview.targetMerge] : []),
    ...(preview.picks?.filter(p => p.status === 'conflict') || [])
  ];
  const stop = message => ({code:'PICK_TAKEOVER',message});
  if (preview.error || (preview.blocked && !preview.targetMerge) || preview.picks?.some(p => p.status === 'unknown'))
    return stop(preview.error || '请核对提交规范、基线和本地目标分支');
  if (preview.blocked && preview.targetMerge?.status !== 'conflict')
    return stop(preview.error || '请核对提交规范、基线和本地目标分支');
  if (!conflicts.length) return null;
  const owners = new Set();
  for (const pick of conflicts) {
    if (!pick.paths?.length || run.pickRepairs?.some(r => r.targets.some(t => t.branch === pick.branch && t.sha === pick.sha)))
      return stop('冲突仍存在或无法确认文件，请人工处理');
    for (const file of pick.paths) {
      const tasks = run.baseline.tasks.filter(t => t.paths.some(p => file === p || file.startsWith(p + '/')));
      if (tasks.length !== 1) return stop('无法确认冲突文件的任务归属');
      owners.add(tasks[0].id);
    }
  }
  const [owner] = owners;
  const unit = run.units[owner];
  if (owners.size !== 1 || run.retesting || run.paused || unit?.state !== 'PASS' ||
      !unit.previous?.agent || unit.previous.agent !== (unit.agent || defaultAgent) ||
      unit.repairs >= run.policy.maxRepairs) return stop('需确认原开发任务与返修额度');
  const affected = new Set([owner]);
  for (const id of run.order)
    if (run.baseline.tasks.find(t => t.id === id).dependsOn?.some(d => affected.has(d))) affected.add(id);
  if (run.attempts + affected.size + 3 > run.policy.maxAttempts) return stop('返修及复验额度不足');
  const isTargetConflict = preview.targetMerge?.status === 'conflict';
  return {owner, targets:conflicts, code: isTargetConflict ? 'TARGET_CONFLICT' : 'PICK_CONFLICT', source:'merge', status:'FAIL',
    message: (isTargetConflict
      ? '目标分支已有新提交且与当前改动冲突，请在原任务范围内解决冲突（单提交覆盖/amend）并重新走完测试与评审：'
      : '请在原任务范围内修复以下 cherry-pick 冲突，保留目标分支已有行为，不修改目标引用。') +
      conflicts.map(p => p.branch + '@' + p.sha + ' ' + p.paths.join(', ')).join('；')};
}

// Draft approval does not authorize a merge. The caller must supply a distinct branch-specific authorization.
function mergeDecision(policy, pr, approval) {
  if (pr.merged) return 'already-merged';
  if (!policy.autoMerge || !approval || approval.sha !== pr.sha || !SHA.test(pr.sha) ||
    approval.repository !== pr.repository || approval.target !== pr.target || !approval.repository || !approval.target ||
    approval.number !== pr.number || !Number.isInteger(pr.number)) return 'manual';
  if (Array.isArray(policy.protectedBranches) && isProtectedBranch(pr.target, policy.protectedBranches)) return 'manual';
  if (pr.conflict) return 'return-to-developer';
  if (pr.draft !== false || pr.open !== true || pr.checks !== 'PASS' || pr.approved !== true || pr.mergeable !== true) return 'waiting';
  return 'ready';
}

module.exports = {
  pickGate, policyFor, validSubject, formatCommitSubject, isProtectedBranch,
  formatBranchName, previewRelease, inspectRelease, subjects, mergeDecision
};
