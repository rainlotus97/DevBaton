'use strict';

const { execFile } = require('node:child_process');
const { realpath } = require('node:fs/promises');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const providers = new Map([
  ['github.com', 'github'], ['ssh.github.com', 'github'],
  ['gitlab.com', 'gitlab'], ['altssh.gitlab.com', 'gitlab'],
  ['gitee.com', 'gitee'], ['ssh.gitee.com', 'gitee'],
]);

function endpoint(value) {
  let host;
  if (/^(?:https?|ssh|git\+ssh):\/\//i.test(value)) {
    try { host = new URL(value).hostname; } catch { return ''; }
  } else {
    host = /^(?:[^@\s/:]+@)?([^@\s/:]+):(?!\/\/).+$/u.exec(value)?.[1];
  }
  host = host?.toLowerCase() ?? '';
  return /^[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)*$/u.test(host)
    ? host : '';
}

async function repositoryProfile(directory) {
  const profile = {
    git: false, head: '', branch: '', remote: '', host: '', provider: '',
    identity: false, ambiguous: false,
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  const git = async (...args) => {
    try {
      const { stdout } = await exec('git', args, {
        cwd: directory, env, timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024,
      });
      return stdout.replace(/\r?\n$/u, '');
    } catch {
      return null;
    }
  };

  if (typeof directory !== 'string' || !directory) return profile;
  const layout = await git('rev-parse', '--is-inside-work-tree', '--is-bare-repository', '--show-prefix');
  if (layout !== 'true\nfalse\n') {
    if (layout !== 'false\ntrue\n') return profile;
    const gitDir = await git('rev-parse', '--absolute-git-dir');
    try {
      if (!gitDir || await realpath(directory) !== await realpath(gitDir)) return profile;
    } catch {
      return profile;
    }
  }

  profile.git = true;
  const config = key => git('config', '--get', key);
  const [head, branchRef, remotes, name, email] = await Promise.all([
    git('rev-parse', '--verify', '--quiet', 'HEAD^{commit}'),
    git('symbolic-ref', '--quiet', 'HEAD'),
    git('remote'), config('user.name'), config('user.email'),
  ]);
  const branch = branchRef?.startsWith('refs/heads/') ? branchRef.slice('refs/heads/'.length) : '';
  profile.head = head ?? '';
  profile.branch = branch;
  profile.identity = Boolean(name?.trim() && email?.trim());

  const names = remotes ? remotes.split('\n').filter(name => /^[^:\s\x00-\x1f\x7f]+$/u.test(name)) : [];
  if (!names.length) return profile;
  const [upstream, branchPush, defaultPush] = await Promise.all([
    branch && config(`branch.${branch}.remote`),
    branch && config(`branch.${branch}.pushRemote`),
    config('remote.pushDefault'),
  ]);
  const fetchRemote = names.includes(upstream) ? upstream : '';
  const pushRemote = branchPush || defaultPush;
  const fallback = names.includes('origin') ? 'origin' : names.length === 1 ? names[0] : '';
  profile.remote = fetchRemote || (names.includes(pushRemote) ? pushRemote : '') || fallback;
  if (!profile.remote) {
    profile.ambiguous = true;
    return profile;
  }

  const [fetchUrls, pushUrls] = await Promise.all([
    git('remote', 'get-url', '--all', '--', profile.remote),
    git('remote', 'get-url', '--push', '--all', '--', pushRemote || profile.remote),
  ]);
  const targets = rows => (rows || '').split('\n').map(raw => {
    const host=endpoint(raw);
    if(!host) return {host:'',repo:''};
    const repo=(raw.includes('://')?new URL(raw).pathname:raw.slice(raw.indexOf(':')+1)).replace(/^\/+|\.git$|\/$/g,'');
    return {host,repo:repo.split('/').every(x=>/^[a-z0-9_~.-]+$/i.test(x)&&x!=='.'&&x!=='..')?repo:''};
  });
  profile.fetch = targets(fetchUrls);
  profile.push = targets(pushUrls);
  profile.upstream = fetchRemote;
  profile.pushRemote = pushRemote || profile.remote;
  profile.mismatch = !profile.fetch[0].repo || profile.fetch.length!==1 || profile.push.length!==1 ||
    JSON.stringify(profile.fetch)!==JSON.stringify(profile.push);
  const hosts = new Set([fetchUrls, pushUrls].flatMap(urls => (urls ?? '').split('\n').map(endpoint)));
  if (hosts.size === 1) profile.host = hosts.values().next().value;
  const matches = new Set([...hosts].map(host => providers.get(host) ?? ''));
  if (matches.size === 1) profile.provider = matches.values().next().value;
  profile.ambiguous = profile.mismatch || !profile.provider || Boolean(pushRemote && pushRemote !== profile.remote);
  return profile;
}

module.exports = { repositoryProfile };
