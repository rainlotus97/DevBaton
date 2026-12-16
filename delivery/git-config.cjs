'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { git } = require('./git.cjs');
const { requireThat, writeAtomic } = require('./protocol.cjs');
const { detectProvider } = require('./forges.cjs');

function parseGitRemote(input) {
  requireThat(typeof input === 'string' && input.trim(), '请提供仓库地址、owner/repo 或 PR 链接');
  const raw = input.trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(raw)) {
    const clean = raw.replace(/\.git$/i, '');
    requireThat(!clean.split('/').some(part => ['.', '..'].includes(part)), '仓库格式无效');
    return {
      repository: clean,
      provider: 'github',
      host: 'github.com',
      prBaseUrl: 'https://github.com/' + clean,
      sanitizedUrl: 'https://github.com/' + clean + '.git'
    };
  }
  const sshScp = /^(?:[^@\s]+@)?([\w.-]+):([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(raw);
  if (sshScp) {
    const [, host, repository] = sshScp;
    requireThat(!repository.split('/').some(part => ['.', '..'].includes(part)), '仓库格式无效');
    return {
      repository,
      provider: detectProvider(host),
      host,
      prBaseUrl: host === 'github.com' ? 'https://github.com/' + repository : 'https://' + host + '/' + repository,
      sanitizedUrl: 'git@' + host + ':' + repository + '.git'
    };
  }
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error('无法解析 Git/PR 链接: ' + raw); }
  requireThat(['http:', 'https:', 'ssh:'].includes(parsed.protocol) && parsed.hostname, '仅支持 http(s)/ssh Git 或 PR 链接');
  const parts = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  requireThat(parts.length >= 2 && /^[\w.-]+$/.test(parts[0]) && /^[\w.-]+$/.test(parts[1]), '链接中缺少有效的 owner/repo');
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  requireThat(!['.', '..'].includes(owner) && !['.', '..'].includes(repo), '仓库格式无效');
  const repository = owner + '/' + repo;
  const origin = (parsed.protocol === 'ssh:' ? 'https://' : parsed.protocol + '//') + parsed.host;
  return {
    repository,
    provider: detectProvider(parsed.hostname),
    host: parsed.hostname,
    prBaseUrl: origin + '/' + repository,
    sanitizedUrl: origin + '/' + repository + '.git'
  };
}

async function readRemotes(repoDir, signal) {
  const out = await git(repoDir, ['remote', '-v'], signal).catch(() => '');
  const byName = new Map();
  for (const line of out.split(/\r?\n/)) {
    const match = /^(\S+)\s+(.+?)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!match) continue;
    const [, name, target] = match;
    if (byName.has(name)) continue;
    let info;
    try {
      const parsed = parseGitRemote(target);
      info = { name, ...parsed };
    } catch {
      const isLocal = fs.existsSync(target);
      info = { name, localPath: isLocal ? target : undefined };
    }
    byName.set(name, info);
  }
  return [...byName.values()];
}

async function inspectGit(config, signal) {
  if (!config.repo) return { repoConfigured: false };
  const remote = config.github?.remote || 'origin';
  const [branchRaw, baseSha, remotes, headRef] = await Promise.all([
    git(config.repo, ['rev-parse', '--abbrev-ref', 'HEAD'], signal).catch(() => undefined),
    git(config.repo, ['rev-parse', '--verify', 'HEAD'], signal).catch(() => undefined),
    readRemotes(config.repo, signal),
    git(config.repo, ['symbolic-ref', '--short', 'refs/remotes/' + remote + '/HEAD'], signal).catch(() => undefined)
  ]);
  const branch = branchRaw && branchRaw !== 'HEAD' ? branchRaw : undefined;
  const activeRemote = remotes.find(r => r.name === remote) || remotes[0];
  let upstreamRemote;
  if (activeRemote?.localPath && fs.existsSync(activeRemote.localPath)) {
    const upstreamRemotes = await readRemotes(activeRemote.localPath, signal);
    upstreamRemote = upstreamRemotes.find(r => r.repository);
  }
  const repository = config.github?.repository || activeRemote?.repository || upstreamRemote?.repository;
  const prBaseUrl = repository
    ? (activeRemote?.repository === repository ? activeRemote.prBaseUrl
      : upstreamRemote?.repository === repository ? upstreamRemote.prBaseUrl
      : 'https://github.com/' + repository)
    : undefined;
  const remoteBranch = headRef?.startsWith(remote + '/') ? headRef.slice(remote.length + 1) : undefined;
  const target = config.github?.target || config.target || remoteBranch || branch || 'main';
  const compareUrlTemplate = prBaseUrl && target
    ? prBaseUrl + '/compare/' + encodeURIComponent(target) + '...' + encodeURIComponent(branch || '<branch>')
    : undefined;
  return {
    repoConfigured: true,
    branch,
    baseSha,
    remote,
    remotes: remotes.map(({ name, repository: repoName, prBaseUrl: url, sanitizedUrl, localPath }) => ({
      name,
      ...(repoName ? { repository: repoName, prBaseUrl: url, url: sanitizedUrl } : {}),
      ...(localPath ? { local: true } : {})
    })),
    ...(upstreamRemote ? { upstreamRepository: upstreamRemote.repository, upstreamPrBaseUrl: upstreamRemote.prBaseUrl } : {}),
    ...(upstreamRemote?.host === 'github.com' && upstreamRemote.repository === repository &&
      /^(?:git@github\.com:|ssh:\/\/github\.com\/)/.test(upstreamRemote.sanitizedUrl)
      ? { preferredPushProtocol: 'ssh' } : {}),
    repository,
    provider: config.release?.provider || config.github?.provider || activeRemote?.provider || upstreamRemote?.provider || 'github',
    target,
    protectedBranches: config.release?.protectedBranches || config.github?.protectedBranches || ['main', 'master'],
    prBaseUrl,
    compareUrlTemplate,
    prConfigured: !!(config.github?.repository && config.github?.target),
    profile: config.profile || (config.github ? 'delivery' : 'local'),
    autoDraftPR: config.github?.autoDraftPR === true,
    prMode: config.release?.prMode || config.github?.prMode || 'draft_pr',
    mergeMethod: config.release?.mergeMethod || config.github?.mergeMethod || 'merge',
    branchTemplate: config.release?.branchTemplate || config.github?.branchTemplate || 'codex/{runId}',
    autoMerge: config.release?.autoMerge === true || config.github?.autoMerge === true,
    commit: config.release?.commit || config.github?.commit,
    cherryPick: config.release?.cherryPick?.targets || config.github?.cherryPick?.targets || []
  };
}

async function configureGitPR(config, args = {}) {
  requireThat(config.repo, '请先配置项目仓库 repo 后再设置 Git/PR 链接');
  const inspected = await inspectGit(config);
  const parsed = args.prUrl ? parseGitRemote(args.prUrl)
    : args.repository ? parseGitRemote(args.repository)
    : undefined;
  const repository = parsed?.repository || inspected.repository;
  requireThat(repository && /^[\w.-]+\/[\w.-]+$/.test(repository),
    '请提供 GitHub 仓库 (owner/repo) 或 PR 链接，或先在本地仓库配置 git remote');
  const target = args.target || config.github?.target || config.target || inspected.target || 'main';
  requireThat(typeof target === 'string' && /^[\w][\w./-]*$/.test(target), '目标分支名无效');
  const remote = args.remote || config.github?.remote || 'origin';
  requireThat(typeof remote === 'string' && /^[\w.-]+$/.test(remote), 'remote 名称无效');
  const profile = args.profile ?? config.profile ?? (config.github ? 'delivery' : 'local');
  requireThat(['local', 'delivery'].includes(profile), 'profile 仅支持 local 或 delivery');
  const autoDraftPR = args.autoDraftPR ?? (config.github?.autoDraftPR === true);

  const provider = args.provider || parsed?.provider || config.release?.provider || config.github?.provider || inspected.provider || 'github';
  requireThat(['github', 'gitlab', 'gitea', 'gerrit', 'gitee'].includes(provider), '不支持的 Git 平台: ' + provider);
  const prMode = args.prMode ?? config.release?.prMode ?? config.github?.prMode ?? 'draft_pr';
  requireThat(['draft_pr', 'ready_pr', 'local_branch', 'push'].includes(prMode), 'prMode 仅支持 draft_pr、ready_pr、push 或 local_branch');
  const mergeMethod = args.mergeMethod ?? config.release?.mergeMethod ?? config.github?.mergeMethod ?? 'merge';
  requireThat(['merge', 'squash', 'rebase'].includes(mergeMethod), 'mergeMethod 仅支持 merge、squash 或 rebase');
  const branchTemplate = args.branchTemplate !== undefined
    ? args.branchTemplate
    : (config.release?.branchTemplate ?? config.github?.branchTemplate);
  if (branchTemplate !== undefined) {
    requireThat(typeof branchTemplate === 'string' && branchTemplate.trim() && !branchTemplate.startsWith('-'),
      'branchTemplate 必须为有效分支模板字符串');
  }
  const github = {
    ...(config.github || {}),
    provider,
    repository,
    target,
    remote,
    autoDraftPR: autoDraftPR === true,
    prMode,
    mergeMethod,
    ...(branchTemplate !== undefined ? { branchTemplate: branchTemplate.trim() } : {}),
    ...(args.api !== undefined ? { api: args.api } : {}),
    ...(args.tokenEnv !== undefined ? { tokenEnv: args.tokenEnv } : {}),
    ...(args.autoMerge !== undefined ? { autoMerge: args.autoMerge === true } : {}),
    ...(args.protectedBranches !== undefined ? { protectedBranches: args.protectedBranches } : {})
  };
  if (args.cherryPickTargets !== undefined) {
    if (args.cherryPickTargets.length) github.cherryPick = { targets: args.cherryPickTargets };
    else delete github.cherryPick;
  }
  if (args.commitTemplate !== undefined || args.commitTypes !== undefined || args.defaultType !== undefined || args.defaultScope !== undefined || args.singleCommitStrategy !== undefined) {
    github.commit = {
      ...(github.commit || {}),
      ...(args.commitTemplate !== undefined ? { template: args.commitTemplate } : {}),
      ...(args.commitTypes !== undefined ? { types: args.commitTypes } : {}),
      ...(args.defaultType !== undefined ? { defaultType: args.defaultType } : {}),
      ...(args.defaultScope !== undefined ? { defaultScope: args.defaultScope } : {}),
      ...(args.singleCommitStrategy !== undefined ? { singleCommitStrategy: args.singleCommitStrategy } : {})
    };
  }
  const release = { ...(config.release || {}), ...github, provider };
  require('./release-policy.cjs').policyFor({ ...config, target, github, release });

  const configFile = config.configFile;
  const preview = { profile, target, provider, github, release };
  if (args.apply !== true) {
    return {
      applied: false,
      ...(configFile ? { configFile: path.basename(configFile) } : {}),
      preview,
      git: inspected
    };
  }
  requireThat(configFile && fs.existsSync(configFile), '当前项目配置文件路径不可写，请通过配置文件启动工作流服务');
  const raw = fs.readFileSync(configFile, 'utf8');
  const isYaml = /\.ya?ml$/i.test(configFile);
  const data = isYaml ? require('yaml').parse(raw) : JSON.parse(raw);
  data.github = github;
  data.release = release;
  data.profile = profile;
  if (profile === 'delivery' || args.target !== undefined) data.target = target;
  writeAtomic(configFile, isYaml ? require('yaml').stringify(data) : JSON.stringify(data, null, 2) + '\n');

  config.github = github;
  config.release = release;
  config.profile = profile;
  if (profile === 'delivery' || args.target !== undefined) config.target = target;
  return {
    applied: true,
    configFile: path.basename(configFile),
    preview,
    git: await inspectGit(config)
  };
}

function normalizeRemoteUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // owner/repo shorthand
  if (/^[\w.-]+\/[\w.-]+$/.test(trimmed)) {
    return ('github.com/' + trimmed.replace(/\.git$/i, '')).toLowerCase();
  }
  if (/^(https?|ssh|git):\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      if (!host) return null;
      const defaultPorts = { 'http:': '80', 'https:': '443', 'ssh:': '22', 'git:': '9418' };
      const port = parsed.port && parsed.port !== defaultPorts[parsed.protocol] ? `:${parsed.port}` : '';
      const repoPath = decodeURIComponent(parsed.pathname).replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').toLowerCase();
      return repoPath ? `${host}${port}/${repoPath}` : null;
    } catch { return null; }
  }
  // SCP-style SSH: [user@]host:path[.git] (avoid Windows drive letters like C:\...)
  const scp = /^(?:[^@\s]+@)?([a-zA-Z0-9.-]{2,}):([^\\/].*)$/.exec(trimmed);
  if (scp && !/^[a-zA-Z]:/.test(trimmed)) {
    const host = scp[1].toLowerCase();
    const repoPath = scp[2].replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').toLowerCase();
    return repoPath ? `${host}/${repoPath}` : null;
  }
  // file:// URL or local filesystem path (e.g. bare repo in tests or LAN mount)
  let local = trimmed;
  if (/^file:\/\//i.test(local)) {
    try { local = require('node:url').fileURLToPath(local); } catch { return null; }
  }
  try {
    const resolved = fs.existsSync(local) ? fs.realpathSync.native(local) : path.resolve(local);
    const normalized = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
    return 'local:' + (process.platform === 'win32' ? normalized.toLowerCase() : normalized);
  } catch {
    return null;
  }
}

function findGitDirSync(startDir) {
  let at = path.resolve(startDir);
  for (;;) {
    const dotGit = path.join(at, '.git');
    const stat = fs.lstatSync(dotGit, { throwIfNoEntry: false });
    if (stat) {
      let gitDir = dotGit;
      if (stat.isFile()) {
        const text = fs.readFileSync(dotGit, 'utf8');
        const m = /^gitdir:\s*(.+)$/im.exec(text);
        if (!m) return null;
        gitDir = path.resolve(at, m[1].trim());
      }
      let commonDir = gitDir;
      const commonFile = path.join(gitDir, 'commondir');
      if (fs.existsSync(commonFile)) {
        const rel = fs.readFileSync(commonFile, 'utf8').trim();
        if (rel) commonDir = path.resolve(gitDir, rel);
      }
      return { root: at, gitDir, commonDir };
    }
    const parent = path.dirname(at);
    if (parent === at) return null;
    at = parent;
  }
}

function readOriginUrlSync(dir, remoteName = 'origin') {
  const info = findGitDirSync(dir);
  if (!info) return null;
  const cfgPath = path.join(info.commonDir, 'config');
  if (!fs.existsSync(cfgPath)) return null;
  const lines = fs.readFileSync(cfgPath, 'utf8').split(/\r?\n/);
  let inRemote = false;
  const targetHeader = `[remote "${remoteName}"]`;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[')) {
      inRemote = trimmed === targetHeader;
      continue;
    }
    if (inRemote) {
      const m = /^url\s*=\s*(.+)$/i.exec(trimmed);
      if (m) return m[1].trim();
    }
  }
  return null;
}

function readOriginIdentitySync(dir, remoteName = 'origin') {
  const url = readOriginUrlSync(dir, remoteName);
  return url ? normalizeRemoteUrl(url) : null;
}

module.exports = {
  parseGitRemote,
  inspectGit,
  configureGitPR,
  normalizeRemoteUrl,
  findGitDirSync,
  readOriginUrlSync,
  readOriginIdentitySync
};
