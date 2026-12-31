'use strict';

const { execFileSync } = require('node:child_process');
const SUPPORTED_FORGES = ['github', 'gitlab', 'gitea', 'gerrit', 'gitee'];

function resolveForgeToken(provider, tokenEnv) {
  const key = tokenEnv || {
    github: 'DELIVERY_GITHUB_TOKEN',
    gitlab: 'DELIVERY_GITLAB_TOKEN',
    gitea: 'DELIVERY_GITEA_TOKEN',
    gerrit: 'DELIVERY_GERRIT_TOKEN',
    gitee: 'DELIVERY_GITEE_TOKEN'
  }[provider];
  if (process.env[key]) return process.env[key];
  if (provider === 'github' && !tokenEnv) {
    try {
      const out = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', windowsHide:true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (out) return out;
    } catch {}
  }
  return '';
}

function check(condition, code, message, status = 'NOT_RUN') {
  if (!condition) throw Object.assign(new Error(message), { verdict: { code, message, status } });
}

function detectProvider(hostOrUrl = '') {
  const s = String(hostOrUrl).toLowerCase();
  if (!s) return 'github';
  if (s.includes('gitlab')) return 'gitlab';
  if (s.includes('gitea') || s.includes('forgejo')) return 'gitea';
  if (s.includes('gitee')) return 'gitee';
  if (s.includes('gerrit')) return 'gerrit';
  return 'github';
}

function parseJsonResponse(provider, text) {
  const clean = provider === 'gerrit' ? text.replace(/^\)\]\}'\r?\n/, '') : text;
  return clean ? JSON.parse(clean) : {};
}

function createForgeClient(provider, settings, branch, request, signal) {
  check(SUPPORTED_FORGES.includes(provider), 'UNSUPPORTED_FORGE', '不支持的代码托管平台：' + provider);
  const repository = settings.repository || request.repository;
  const target = settings.target || request.target;
  const tokenEnv = settings.tokenEnv || {
    github: 'DELIVERY_GITHUB_TOKEN',
    gitlab: 'DELIVERY_GITLAB_TOKEN',
    gitea: 'DELIVERY_GITEA_TOKEN',
    gerrit: 'DELIVERY_GERRIT_TOKEN',
    gitee: 'DELIVERY_GITEE_TOKEN'
  }[provider];
  const token = resolveForgeToken(provider, settings.tokenEnv);
  check(token, provider.toUpperCase() + '_TOKEN_MISSING', '缺少 ' + provider + ' 发布凭据（' + tokenEnv + '）');

  const baseApi = (settings.api || {
    github: 'https://api.github.com',
    gitlab: 'https://gitlab.com',
    gitea: 'https://gitea.com',
    gerrit: '',
    gitee: 'https://gitee.com'
  }[provider]).replace(/\/+$/, '');
  check(baseApi, provider.toUpperCase() + '_API_MISSING', '请配置 ' + provider + ' 接口地址 api');

  const authHeader = provider === 'gitlab' ? { 'PRIVATE-TOKEN': token }
    : provider === 'gitea' ? { Authorization: 'token ' + token }
    : provider === 'gitee' ? { Authorization: 'Bearer ' + token }
    : provider === 'gerrit' ? { Authorization: /^(?:Basic|Bearer) /.test(token) ? token : 'Bearer ' + token }
    : { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' };

  async function call(route, init = {}) {
    const response = await fetch(baseApi + route, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: { ...authHeader, 'Content-Type': 'application/json', ...(init.headers || {}) }
    });
    const text = await response.text();
    check(response.ok, provider.toUpperCase() + '_HTTP_' + response.status,
      provider + ' 返回 HTTP ' + response.status,
      response.status === 422 || response.status === 409 ? 'REVIEW' : 'UNAVAILABLE');
    return parseJsonResponse(provider, text);
  }

  if (provider === 'github') {
    const owner = repository.split('/')[0];
    const query = new URLSearchParams({ state: 'all', head: owner + ':' + branch, base: target });
    const prMode = settings.prMode || 'draft_pr';
    const mergeMethod = ['merge', 'squash', 'rebase'].includes(settings.mergeMethod) ? settings.mergeMethod : 'merge';
    return {
      provider,
      call,
      async lookup() {
        const list = await call('/repos/' + repository + '/pulls?' + query);
        check(Array.isArray(list) && list.length <= 1, 'PR_AMBIGUOUS', '请核对与此分支关联的 PR', 'REVIEW');
        return list[0];
      },
      async create(body) {
        return call('/repos/' + repository + '/pulls', {
          method: 'POST',
          body: JSON.stringify({ title: request.title || 'Delivery ' + request.runId, head: branch, base: target, body, draft: prMode !== 'ready_pr' })
        });
      },
      async getState(number) {
        const item = await call('/repos/' + repository + '/pulls/' + number);
        return {
          number: item.number,
          merged: item.merged === true,
          open: item.state === 'open',
          draft: item.draft === true,
          conflict: item.mergeable === false,
          mergeable: item.mergeable === true && item.mergeable_state === 'clean',
          headSha: item.head?.sha,
          headRef: item.head?.ref,
          baseRef: item.base?.ref,
          baseSha: item.base?.sha,
          raw: item
        };
      },
      async merge(number, sha) {
        const result = await call('/repos/' + repository + '/pulls/' + number + '/merge', {
          method: 'PUT',
          body: JSON.stringify({ sha, merge_method: mergeMethod })
        });
        return { merged: result.merged === true, sha: result.sha };
      }
    };
  }

  if (provider === 'gitlab') {
    const project = encodeURIComponent(repository);
    const base = '/api/v4/projects/' + project + '/merge_requests';
    const prMode = settings.prMode || 'draft_pr';
    const mergeMethod = settings.mergeMethod || 'merge';
    const normalize = mr => mr && {
      ...mr,
      number: mr.iid,
      html_url: mr.web_url,
      draft: !!(mr.draft || mr.work_in_progress || /^Draft:/i.test(mr.title || '')),
      head: { sha: mr.sha, ref: mr.source_branch },
      base: { ref: mr.target_branch, sha: mr.diff_refs?.base_sha }
    };
    return {
      provider,
      call,
      async lookup() {
        const query = new URLSearchParams({ state: 'all', source_branch: branch, target_branch: target });
        const list = await call(base + '?' + query);
        check(Array.isArray(list) && list.length <= 1, 'PR_AMBIGUOUS', '请核对与此分支关联的 Merge Request', 'REVIEW');
        return normalize(list[0]);
      },
      async create(body) {
        const title = request.title || 'Delivery ' + request.runId;
        const mrTitle = prMode === 'ready_pr' ? title : 'Draft: ' + title;
        const mr = await call(base, {
          method: 'POST',
          body: JSON.stringify({ source_branch: branch, target_branch: target, title: mrTitle, description: body })
        });
        return normalize(mr);
      },
      async getState(number) {
        const mr = await call(base + '/' + number);
        const norm = normalize(mr);
        const conflict = mr.has_conflicts === true || mr.merge_status === 'cannot_be_merged';
        return {
          number: mr.iid,
          merged: mr.state === 'merged',
          open: mr.state === 'opened',
          draft: norm.draft,
          conflict,
          mergeable: !conflict && (mr.merge_status === 'can_be_merged' || mr.detailed_merge_status === 'mergeable'),
          headSha: mr.sha,
          headRef: mr.source_branch,
          baseRef: mr.target_branch,
          baseSha: mr.diff_refs?.base_sha,
          raw: mr
        };
      },
      async merge(number, sha) {
        const result = await call(base + '/' + number + '/merge', {
          method: 'PUT',
          body: JSON.stringify({ sha, ...(mergeMethod === 'squash' ? { squash: true } : {}) })
        });
        return { merged: result.state === 'merged' || result.merged === true, sha: result.merge_commit_sha || sha };
      }
    };
  }

  if (provider === 'gitea') {
    const base = '/api/v1/repos/' + repository + '/pulls';
    const prMode = settings.prMode || 'draft_pr';
    const mergeMethod = settings.mergeMethod || 'merge';
    return {
      provider,
      call,
      async lookup() {
        const list = await call(base + '?state=all');
        const matches = (Array.isArray(list) ? list : []).filter(pr => pr.head?.ref === branch && pr.base?.ref === target);
        check(matches.length <= 1, 'PR_AMBIGUOUS', '请核对与此分支关联的 PR', 'REVIEW');
        return matches[0];
      },
      async create(body) {
        const title = request.title || 'Delivery ' + request.runId;
        const prTitle = prMode === 'ready_pr' ? title : 'WIP: ' + title;
        return call(base, {
          method: 'POST',
          body: JSON.stringify({ head: branch, base: target, title: prTitle, body })
        });
      },
      async getState(number) {
        const pr = await call(base + '/' + number);
        return {
          number: pr.number,
          merged: pr.merged === true,
          open: pr.state === 'open',
          draft: pr.draft === true || /^WIP:/i.test(pr.title || ''),
          conflict: pr.mergeable === false,
          mergeable: pr.mergeable === true,
          headSha: pr.head?.sha,
          headRef: pr.head?.ref,
          baseRef: pr.base?.ref,
          baseSha: pr.base?.sha,
          raw: pr
        };
      },
      async merge(number, sha) {
        const doMethod = mergeMethod === 'squash' ? 'squash' : mergeMethod === 'rebase' ? 'rebase' : 'merge';
        await call(base + '/' + number + '/merge', {
          method: 'POST',
          body: JSON.stringify({ Do: doMethod, head_commit_id: sha })
        });
        const pr=await call(base+'/'+number);
        const confirmed=pr?.number===number&&pr.merged===true&&pr.head?.sha===sha&&pr.head?.ref===branch&&
          pr.base?.ref===target&&[pr.head,pr.base].every(s=>s.repo?.full_name===repository)&&
          /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(pr.merge_commit_sha)&&!/^0+$/.test(pr.merge_commit_sha);
        return confirmed?{merged:true,sha:pr.merge_commit_sha}:{merged:false};
      }
    };
  }

  if (provider === 'gitee') {
    const base = '/api/v5/repos/' + repository + '/pulls';
    const prMode = settings.prMode || 'draft_pr';
    const mergeMethod = settings.mergeMethod || 'merge';
    return {
      provider,
      call,
      async lookup() {
        const query = new URLSearchParams({ state: 'all', head: branch, base: target });
        const list = await call(base + '?' + query);
        const matches = Array.isArray(list) ? list : [];
        check(matches.length <= 1, 'PR_AMBIGUOUS', '请核对与此分支关联的 Gitee PR', 'REVIEW');
        return matches[0];
      },
      async create(body) {
        const title = request.title || 'Delivery ' + request.runId;
        const prTitle = prMode === 'ready_pr' ? title : '[WIP] ' + title;
        return call(base, {
          method: 'POST',
          body: JSON.stringify({
            head: branch,
            base: target,
            title: prTitle,
            body,
            draft: prMode !== 'ready_pr'
          })
        });
      },
      async getState(number) {
        const pr = await call(base + '/' + number);
        return {
          number: pr.number,
          merged: pr.state === 'merged' || pr.merged === true,
          open: pr.state === 'open',
          draft: pr.draft === true || /^\[?WIP\]?:/i.test(pr.title || ''),
          conflict: pr.mergeable === false,
          mergeable: pr.mergeable === true,
          headSha: pr.head?.sha,
          headRef: pr.head?.ref,
          baseRef: pr.base?.ref,
          baseSha: pr.base?.sha,
          raw: pr
        };
      },
      async merge(number, sha) {
        const method = mergeMethod === 'squash' ? 'squash' : mergeMethod === 'rebase' ? 'rebase' : 'merge';
        const result = await call(base + '/' + number + '/merge', {
          method: 'PUT',
          body: JSON.stringify({ merge_method: method, sha })
        });
        return { merged: result?.merged !== false && result?.state !== 'open', sha: result?.sha || sha };
      }
    };
  }

  // gerrit
  return {
    provider,
    call,
    pushRefspec: () => 'HEAD:refs/for/' + target,
    async lookup() {
      const list = await call('/a/changes/?q=' + encodeURIComponent('commit:' + request.candidateSha));
      const item = Array.isArray(list) ? list[0] : undefined;
      return item && {
        number: item._number,
        id: item.id,
        html_url: baseApi + '/c/' + repository + '/+/' + item._number,
        draft: !!item.work_in_progress,
        head: { sha: request.candidateSha, ref: branch },
        base: { ref: item.branch }
      };
    },
    async create() {
      return this.lookup();
    },
    async getState(number) {
      const item = await call('/a/changes/' + number + '?o=CURRENT_REVISION');
      return {
        number: item._number,
        merged: item.status === 'MERGED',
        open: item.status === 'NEW',
        draft: !!item.work_in_progress,
        conflict: item.mergeable === false,
        mergeable: item.submittable === true && item.mergeable !== false,
        headSha: item.current_revision,
        headRef: branch,
        baseRef: item.branch,
        raw: item
      };
    },
    async merge(number, sha) {
      const result = await call('/a/changes/' + number + '/submit', { method: 'POST', body: '{}' });
      return { merged: result.status === 'MERGED', sha: result.current_revision || sha };
    }
  };
}

module.exports = { SUPPORTED_FORGES, detectProvider, createForgeClient, resolveForgeToken };
