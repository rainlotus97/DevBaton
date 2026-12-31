'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { git } = require('./git.cjs');
const { parseGitRemote, normalizeRemoteUrl, readOriginIdentitySync } = require('./git-config.cjs');
const { requireThat, writeAtomic } = require('./protocol.cjs');

const execFileAsync = promisify(execFile);

function canonicalDir(directory) {
  requireThat(typeof directory === 'string' && path.isAbsolute(directory), '请提供本机项目的绝对目录路径');
  let resolved;
  try {
    resolved = fs.realpathSync.native(directory);
    requireThat(fs.statSync(resolved).isDirectory(), '目录不存在');
  } catch {
    throw new Error('目录不存在或不可访问，请确认项目文件夹路径');
  }
  return resolved;
}

function slugId(raw, taken = new Set()) {
  let base = String(raw || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28);
  if (!base || !/^[a-z]/.test(base)) base = 'p-' + (base || 'project');
  base = base.slice(0, 32);
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const suffix = '-' + i;
    const candidate = base.slice(0, 32 - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

async function readGitSummary(dir) {
  const isGitRepo = fs.existsSync(path.join(dir, '.git'));
  if (!isGitRepo) return { isGitRepo: false, hasHead: false, remotes: [] };
  const [branchRaw, baseSha, remoteRaw] = await Promise.all([
    git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => undefined),
    git(dir, ['rev-parse', '--verify', 'HEAD']).catch(() => undefined),
    git(dir, ['remote', '-v']).catch(() => '')
  ]);
  const remotes = [];
  const seen = new Set();
  for (const line of remoteRaw.split(/\r?\n/)) {
    const m = /^(\S+)\s+(.+?)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    try {
      remotes.push({ name: m[1], ...parseGitRemote(m[2]) });
    } catch {
      remotes.push({ name: m[1], local: fs.existsSync(m[2]) });
    }
  }
  const primary = remotes.find(r => r.name === 'origin' && r.repository) || remotes.find(r => r.repository);
  const headRef = await git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => undefined);
  const hasDev = await git(dir, ['rev-parse', '--verify', 'refs/heads/dev']).catch(() => null)
    || await git(dir, ['rev-parse', '--verify', 'refs/remotes/origin/dev']).catch(() => null);
  const branch = branchRaw && branchRaw !== 'HEAD' ? branchRaw : undefined;
  const target = hasDev ? 'dev' : (headRef?.startsWith('origin/') ? headRef.slice(7) : (branch || 'main'));
  return {
    isGitRepo: true,
    hasHead: !!baseSha,
    branch,
    baseSha,
    remotes,
    repository: primary?.repository,
    prBaseUrl: primary?.prBaseUrl,
    target
  };
}

function detectStack(dir) {
  const exists = rel => fs.existsSync(path.join(dir, rel));
  const isArkUI = exists('build-profile.json5') || exists('oh-package.json5') || exists('hvigorfile.ts');
  const platform = isArkUI ? 'arkui' : 'web';
  let pkg = null;
  if (exists('package.json')) {
    try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch {}
  }
  const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const hasRealTest = typeof scripts.test === 'string' && scripts.test.trim() && !/no test specified/i.test(scripts.test);
  const hasLocalTsc = exists('tsconfig.json') && exists('node_modules/.bin/tsc');

  let standards;
  if (typeof scripts.lint === 'string' && scripts.lint.trim()) {
    standards = { mode: 'quality', kind: 'standards', command: ['npm', 'run', 'lint'] };
  } else if (typeof scripts.typecheck === 'string' && scripts.typecheck.trim()) {
    standards = { mode: 'quality', kind: 'standards', command: ['npm', 'run', 'typecheck'] };
  } else if (hasLocalTsc) {
    standards = { mode: 'quality', kind: 'standards', command: ['npx', '--no-install', 'tsc', '--noEmit'] };
  } else if (exists('go.mod')) {
    standards = { mode: 'quality', kind: 'standards', command: ['go', 'vet', './...'] };
  } else if (exists('Cargo.toml')) {
    standards = { mode: 'quality', kind: 'standards', command: ['cargo', 'check'] };
  } else {
    // Preflight has no range. Check the baseline commit against its first
    // parent (or the empty tree for a root), then measure the full candidate diff.
    standards = { mode: 'quality', kind: 'standards',
      baselineCommand: ['git', 'show', '--check', '--format=short', '--first-parent', '-m', 'HEAD', '--'],
      command: ['git', 'diff', '--check', '{baseSha}', 'HEAD', '--'] };
  }

  let build;
  if (hasRealTest) {
    build = { command: ['npm', 'test'] };
  } else if (typeof scripts.build === 'string' && scripts.build.trim()) {
    build = { command: ['npm', 'run', 'build'] };
  } else if (exists('go.mod')) {
    build = { command: ['go', 'test', './...'] };
  } else if (exists('Cargo.toml')) {
    build = { command: ['cargo', 'test'] };
  } else if (exists('pyproject.toml') || exists('pytest.ini')) {
    build = { command: ['pytest'] };
  }

  const stacks = [
    ...(isArkUI ? ['arkui'] : []),
    ...(pkg ? ['node'] : []),
    ...(exists('tsconfig.json') ? ['typescript'] : []),
    ...(exists('go.mod') ? ['go'] : []),
    ...(exists('Cargo.toml') ? ['rust'] : []),
    ...(exists('pyproject.toml') ? ['python'] : [])
  ];

  return {
    platform,
    stacks: stacks.length ? stacks : ['git'],
    packageName: typeof pkg?.name === 'string' ? pkg.name : undefined,
    checks: { standards, ...(build && {build}) },
    requiredChecks: ['standards', ...(build ? ['build'] : []), 'review'],
    reviewNeeds: ['standards', ...(build ? ['build'] : [])]
  };
}

async function nextPort(directory, existingProjects) {
  // Separate registries can start runners concurrently on the same host.
  const { available } = require('./desktop/service.cjs');
  const start = 47870, count = 48999 - start;
  const offset = require('node:crypto').createHash('sha256').update(directory).digest().readUInt32BE() % count;
  const used = new Set(existingProjects.map(p => Number(p?.port ?? 4180)).filter(Number.isInteger));
  for (let i = 0; i < count; i++) {
    const port = start + (offset + i) % count;
    if (!used.has(port) && await available(port)) return port;
  }
  throw Error('没有可用的本地执行端口，请停止闲置的执行服务后重试。');
}

async function detectProject(directory, existingProjects = [], options = {}) {
  const dir = canonicalDir(directory);
  const takenIds = new Set(existingProjects.map(p => p?.id).filter(Boolean));
  const [gitInfo, stack] = await Promise.all([readGitSummary(dir), Promise.resolve(detectStack(dir))]);
  const rawLabel = options.label || stack.packageName || path.basename(dir);
  const label = String(rawLabel || path.basename(dir)).trim().slice(0, 80);
  const id = options.id || slugId(path.basename(dir), takenIds);
  requireThat(/^[a-zA-Z][\w-]{0,31}$/.test(id), '项目代号必须使用英文开头，最长 32 位');

  const originIdentity = readOriginIdentitySync(dir)
    || (gitInfo.repository ? normalizeRemoteUrl(gitInfo.repository) : null);

  // Identical remotes can have independent working trees and delivery state.
  const matches = existingProjects.filter(p => {
    if (!p?.repo) return false;
    try { return fs.realpathSync.native(p.repo) === dir; } catch { return false; }
  });
  requireThat(matches.length <= 1, '同一仓库对应多个工作流，请先在目录绑定中明确选择');
  const existing = matches[0];
  requireThat(existing || !takenIds.has(id), '项目代号已用于其他目录，请更换代号');

  let parsedRepo = gitInfo.repository;
  if (options.prUrl) parsedRepo = parseGitRemote(options.prUrl).repository;
  else if (options.repository) parsedRepo = parseGitRemote(options.repository).repository;
  const profile = options.profile || 'local';
  requireThat(['local', 'delivery'].includes(profile), 'profile 仅支持 local 或 delivery');
  const target = options.target || gitInfo.target || 'main';
  const port = existing?.port || await nextPort(dir, existingProjects);

  const discovery=await require('./studio/native.cjs').discoverRunners({cwd:dir,timeout:4500});
  const provider=discovery.runners.find(r=>r.engine===discovery.defaultEngine)?.provider;
  // Keep role names for later binding even when the user starts offline.
  const agent=role=>({role,...(provider?{provider}:{unassigned:true,...(role!=='developer'&&{readOnly:true})})});
  const config = {
    project: id,
    platform: stack.platform,
    workflowVersion: 3,
    profile,
    repo: dir,
    port,
    modelCenter: true,
    planningAgent: 'planner',
    defaultAgent: 'developer',
    qaAgent: 'qa',
    reviewAgent: 'reviewer',
    agents: {
      planner: agent('planner'), developer: agent('developer'),
      qa: agent('qa'), reviewer: agent('review')
    },
    requiredChecks: stack.requiredChecks,
    reviewNeeds: stack.reviewNeeds,
    checks: stack.checks,
    ...(parsedRepo ? {
      ...(profile === 'delivery' ? { target } : {}),
      github: { repository: parsedRepo, target, remote: 'origin', autoDraftPR: false }
    } : {})
  };

  return {
    directory: dir,
    discovery,
    id,
    label,
    originIdentity,
    alreadyRegistered: existing ? existing.id : undefined,
    matchedByOrigin: false,
    git: gitInfo,
    stack: { platform: stack.platform, stacks: stack.stacks },
    config
  };
}

function checkoutKey(directory){
  const dir = canonicalDir(directory);
  const root = fs.statSync(dir,{bigint:true});
  const gitDir = fs.lstatSync(path.join(dir,'.git'),{bigint:true,throwIfNoEntry:false});
  return [dir,root.dev,root.ino,gitDir?.dev,gitDir?.ino].join(':');
}

async function onboardProject(registry, args = {}) {
  if (args.setup) return require('./desktop/project-setup.cjs').projectSetup(registry,args);
  if(args.apply!==true || args.start!==true)return registerProject(registry,args);
  // A free port check is only a snapshot. Serialize across registries from
  // selection through the runner's readiness acknowledgement. Never queue
  // previews. Revalidate the checkout after waiting and before publication.
  const key = checkoutKey(args.directory);
  return require('./desktop/service.cjs').startRunnerExclusive(()=>{
    requireThat(checkoutKey(args.directory)===key,'目录已变化，请重新预览');
    return registerProject(registry,args,key);
  });
}

async function registerProject(registry, args, key) {
  const existing = typeof registry.registeredConfigs === 'function' ? registry.registeredConfigs() : [];
  const detected = await detectProject(args.directory, existing, args);
  if(args.githubOrigin && args.profile==='delivery'){
    requireThat(!detected.alreadyRegistered, '项目已接入，原交付方式已保留。请在原项目中核对发布配置。');
    requireThat(detected.git.remotes.some(r=>r.name==='origin'&&r.host==='github.com'&&r.repository===detected.config.github?.repository),
      '未检测到 github.com 的 origin。取消勾选即可使用本地交付。');
  }
  if (detected.alreadyRegistered) {
    requireThat(!args.sourceProjectId && !args.migrationDigest,'该仓库已接入，未重复迁移。请打开已有项目核对，原件仍保留。');
    const prior = registry.bindings?.match(detected.directory);
    requireThat(!prior || prior.projectId === detected.alreadyRegistered, '该目录已手动绑定到其他项目，请先在目录绑定中核对');
    return {
      applied: false,
      alreadyRegistered: true,
      projectId: detected.alreadyRegistered,
      detected
    };
  }
  const upgrade = require('./project-upgrade.cjs');
  const data = upgrade.snapshot(registry,detected,args.sourceProjectId);
  const migration = data?.preview;
  if (args.apply !== true) {
    return {
      applied: false,
      alreadyRegistered: false,
      migration,
      detected
    };
  }
  requireThat(typeof registry.registerManaged === 'function' && registry.managedDir, '当前注册表不支持托管新项目');
  requireThat(detected.git.isGitRepo && detected.git.hasHead, '请先在该目录初始化 Git 仓库并完成至少一次提交');

  const dir = path.join(registry.managedDir, detected.id);
  const configFile = path.join(dir, 'project.json');
  const stateDir = path.join(dir, 'state');
  const config = { ...detected.config, state: stateDir };
  if (migration || args.migrationDigest) {
    requireThat(migration && args.migrationDigest===migration.digest, '请先预览并确认迁移范围。资料或绑定改变后需要重新预览');
  }
  // Reserve the directory before writing. A concurrent onboarding or an
  // inactive project's original config must never be overwritten.
  fs.mkdirSync(registry.managedDir, { recursive: true, mode: 0o700 });
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('项目代号已被占用，请刷新或更换代号');
    throw error;
  }
  let registered;
  try {
    writeAtomic(configFile, JSON.stringify(config, null, 2) + '\n');
    const parsed = require('./server.cjs').parseConfig(configFile);
    if (data) {
      await upgrade.copyAssets(registry.root,parsed,data,detected.git.baseSha);
      requireThat(await git(detected.directory,['rev-parse','HEAD'])===detected.git.baseSha,'仓库提交已变化，请重新预览');
    }
    // This per-registry lock also covers registrations without startup.
    const lock = new (require('node:sqlite').DatabaseSync)(path.join(registry.managedDir,'registration.sqlite'));
    try {
      lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
      if(key)requireThat(checkoutKey(args.directory)===key,'目录已变化，请重新预览');
      const current=registry.registeredConfigs();
      requireThat(!current.some(row=>row.repo===detected.directory || row.port===parsed.port),
        '仓库或端口刚被其他会话接入，请刷新后重新预览');
      const publish=()=>registry.registerManaged({id:detected.id,label:detected.label,file:configFile});
      if (data) registered=upgrade.finish(registry,detected,parsed,data,publish);
      else {
        requireThat(!registry.bindings?.match(detected.directory),'目录绑定已变化，请重新预览');
        registered=publish();
      }
    } finally { lock.close(); }
  } catch (error) {
    if (!registry.registeredConfigs().some(row=>row.project===detected.id && row.state===stateDir))
      fs.rmSync(dir,{recursive:true,force:true});
    throw error;
  }
  let started = false;
  if (args.start === true) {
    const cli = path.resolve(__dirname, 'cli.cjs');
    try {
      await execFileAsync(process.execPath, [cli, 'up', '-c', configFile], { timeout: 20000, windowsHide:true });
    } catch {
      throw Error('项目「'+registered.label+'」已保存并绑定，但执行服务未启动。请刷新项目列表并检查端口，无需再次迁移。');
    }
    started = true;
  }
  return {
    applied: true,
    alreadyRegistered: false,
    started,
    projectId: registered.id,
    label: registered.label,
    port: config.port,
    ...(migration && { migration, previousInboxProjectId:migration.sourceId, retiredEmptyInbox:false }),
    configFile: path.basename(configFile),
    detected: { ...detected, config }
  };
}

module.exports = { detectProject, onboardProject, slugId };
