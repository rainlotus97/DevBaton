const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { discover } = require('../delivery/model-catalog.cjs');
const { parseGitRemote, inspectGit, configureGitPR } = require('../delivery/git-config.cjs');
const { parseConfig } = require('../delivery/server.cjs');
const { workspaceKey } = require('../delivery/inbox.cjs');
const { git } = require('../delivery/git.cjs');

test('model-catalog discovers live Claude models and surfaces AUTH/QUOTA/NETWORK diagnostics without leaking secrets', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settingsPath = path.join(root, 'settings.json');
  const secretToken = 'sk-ant-super-secret-token-value';
  fs.writeFileSync(settingsPath, JSON.stringify({
    env: {
      ANTHROPIC_BASE_URL: 'https://relay.example.test',
      ANTHROPIC_AUTH_TOKEN: secretToken,
      ANTHROPIC_MODEL: 'claude-custom-1'
    }
  }));

  const fakeProbe = async (cmd, args) => {
    if (cmd === 'codex' && args[0] === 'login') return { code: 0, stdout: 'Logged in using ChatGPT', stderr: '' };
    if (cmd === 'codex' && args[0] === 'app-server') return { code: 0, stdout: '', stderr: '' };
    return { code: 1, stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }), stderr: '' };
  };

  // 1. HTTP 200 live /v1/models
  const live = await discover({
    probeImpl: fakeProbe,
    settingsPath,
    env: {},
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://relay.example.test/v1/models');
      assert.equal(init.headers['x-api-key'], secretToken);
      return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-4-6' }, { id: 'claude-opus-4-6' }] }), { status: 200 });
    }
  });
  assert.equal(live.codex.authSource, 'chatgpt');
  assert.equal(live.claude.loggedIn, true);
  assert.equal(live.claude.authSource, 'api');
  assert.deepEqual(live.claude.models.map(m => m.id), ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-custom-1']);
  assert.doesNotMatch(JSON.stringify(live), /super-secret/);

  // 2. HTTP 401 -> AUTH diagnostic, models=[]
  const authErr = await discover({
    probeImpl: fakeProbe,
    settingsPath,
    env: {},
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'invalid api key ' + secretToken } }), { status: 401 })
  });
  assert.equal(authErr.claude.loggedIn, false);
  assert.equal(authErr.claude.diagnostic.code, 'AUTH');
  assert.deepEqual(authErr.claude.models, []);
  assert.doesNotMatch(JSON.stringify(authErr), /super-secret/);

  // 3. HTTP 402 -> QUOTA diagnostic
  const quotaErr = await discover({
    probeImpl: fakeProbe,
    settingsPath,
    env: {},
    fetchImpl: async () => new Response('insufficient balance', { status: 402 })
  });
  assert.equal(quotaErr.claude.diagnostic.code, 'QUOTA');

  // 4. Network error -> NETWORK diagnostic
  const netErr = await discover({
    probeImpl: fakeProbe,
    settingsPath,
    env: {},
    fetchImpl: async () => { throw new Error('fetch failed'); }
  });
  assert.equal(netErr.claude.diagnostic.code, 'NETWORK');

  // 5. Unauthenticated (no token and CLI loggedIn: false)
  const emptySettings = path.join(root, 'empty.json');
  fs.writeFileSync(emptySettings, '{}');
  const unauth = await discover({
    probeImpl: fakeProbe,
    settingsPath: emptySettings,
    env: {},
    fetchImpl: async () => { throw new Error('should not fetch without token'); }
  });
  assert.equal(unauth.claude.loggedIn, false);
  assert.equal(unauth.claude.authSource, 'none');
  assert.equal(unauth.claude.diagnostic.code, 'AUTH');
  assert.deepEqual(unauth.claude.models, []);
});

test('git-config parses remotes/PR URLs, inspects local Git, and safely configures PR links', async t => {
  assert.equal(parseGitRemote('owner/repo').repository, 'owner/repo');
  assert.equal(parseGitRemote('git@github.com:org/app.git').prBaseUrl, 'https://github.com/org/app');
  const stripped = parseGitRemote('https://user:secret@github.com/org/app/pull/42');
  assert.equal(stripped.repository, 'org/app');
  assert.equal(stripped.prBaseUrl, 'https://github.com/org/app');
  assert.doesNotMatch(JSON.stringify(stripped), /secret/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cfg-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const upstream = path.join(root, 'upstream');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(upstream, { recursive: true });
  await git(upstream, ['init', '-b', 'main']);
  await git(upstream, ['remote', 'add', 'origin', 'https://github.com/demo/devbaton.git']);
  fs.writeFileSync(path.join(upstream, 'README.md'), 'hi\n');
  await git(upstream, ['add', 'README.md']);
  await git(upstream, ['commit', '-m', 'init']);

  await git(root, ['clone', upstream, repo]);
  const cfgPath = path.join(root, 'project.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    project: 'demo-proj',
    platform: 'web',
    profile: 'local',
    repo,
    state: path.join(root, 'state'),
    agents: { dev: { provider: 'codex', role: 'developer' } },
    defaultAgent: 'dev',
    requiredChecks: ['functional', 'review']
  }, null, 2));

  const config = parseConfig(cfgPath);
  const keyBefore = workspaceKey(config);
  const info = await inspectGit(config);
  assert.equal(info.repoConfigured, true);
  assert.equal(info.branch, 'main');
  assert.equal(info.repository, 'demo/devbaton');
  assert.equal(info.prBaseUrl, 'https://github.com/demo/devbaton');
  assert.match(info.compareUrlTemplate, /https:\/\/github\.com\/demo\/devbaton\/compare\/main\.\.\.main/);
  assert.equal(info.prConfigured, false);

  // Dry-run preview leaves file unchanged
  const preview = await configureGitPR(config, {
    prUrl: 'https://github.com/acme/forge/pulls',
    target: 'develop',
    profile: 'delivery',
    commitTemplate: '{type}({scope}): {description}',
    apply: false
  });
  assert.equal(preview.applied, false);
  assert.equal(config.github, undefined);

  // Reject invalid commit template
  await assert.rejects(configureGitPR(config, {
    repository: 'acme/forge',
    commitTemplate: 'bad-template',
    apply: true
  }), /提交模板/);

  // Apply writes atomically and preserves workspaceKey
  const applied = await configureGitPR(config, {
    prUrl: 'https://github.com/acme/forge/pulls',
    target: 'develop',
    profile: 'delivery',
    cherryPickTargets: ['release'],
    apply: true
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.git.prConfigured, true);
  assert.equal(applied.git.repository, 'acme/forge');
  assert.equal(applied.git.target, 'develop');
  assert.equal(workspaceKey(parseConfig(cfgPath)), keyBefore);

  // Also works with YAML config files
  const yamlPath = path.join(root, 'project.yaml');
  fs.writeFileSync(yamlPath, `project: yaml-proj\nplatform: web\nprofile: local\nrepo: ${repo}\n`);
  const yamlCfg = parseConfig(yamlPath);
  const yamlApplied = await configureGitPR(yamlCfg, { repository: 'acme/yaml-app', target: 'main', apply: true });
  assert.equal(yamlApplied.applied, true);
  assert.equal(parseConfig(yamlPath).github.repository, 'acme/yaml-app');
});

test('model-catalog discovers third-party Claude/DeepSeek origin /v1/models and custom Codex model_providers without leaking secrets', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-3p-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const claudeSettings = path.join(root, 'claude.json');
  const codexConfig = path.join(root, 'config.toml');
  const codexAuth = path.join(root, 'auth.json');
  const claudeSecret = 'sk-claude-3p-secret';
  const codexSecret = 'sk-codex-3p-secret';

  fs.writeFileSync(claudeSettings, JSON.stringify({
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.test/anthropic',
      ANTHROPIC_AUTH_TOKEN: claudeSecret
    }
  }));
  fs.writeFileSync(codexConfig, [
    'model = "custom-codex-top"',
    'model_provider = "relay"',
    '[model_providers.relay]',
    'base_url = "https://codex-relay.test/v1"',
    'env_key = "CODEX_RELAY_KEY"',
    'model = "custom-codex-provider"'
  ].join('\n'));
  fs.writeFileSync(codexAuth, '{}');

  const offlineProbe = async cmd => ({ code: 1, stdout: cmd === 'claude' ? '{}' : '', stderr: 'not logged in' });
  const requestedUrls = [];
  const result = await discover({
    probeImpl: offlineProbe,
    settingsPath: claudeSettings,
    codexConfigPath: codexConfig,
    codexAuthPath: codexAuth,
    env: {
      CODEX_RELAY_KEY: codexSecret,
      CLAUDE_CODE_SUBAGENT_MODEL: 'deepseek-v4-flash[1m]'
    },
    fetchImpl: async (url, init) => {
      requestedUrls.push(url);
      if (url === 'https://api.deepseek.test/anthropic/v1/models' || url === 'https://api.deepseek.test/anthropic/models') {
        return new Response('{"error":{"type":"not_found"}}', { status: 404 });
      }
      if (url === 'https://api.deepseek.test/v1/models') {
        assert.equal(init.headers['x-api-key'], claudeSecret);
        return new Response(JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] }), { status: 200 });
      }
      if (url === 'https://codex-relay.test/v1/models') {
        assert.equal(init.headers.Authorization, 'Bearer ' + codexSecret);
        return new Response(JSON.stringify({ data: [{ id: 'gpt-relay-1' }] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }
  });

  assert.ok(requestedUrls.includes('https://api.deepseek.test/anthropic/v1/models'));
  assert.ok(requestedUrls.includes('https://api.deepseek.test/v1/models'));
  assert.ok(requestedUrls.includes('https://codex-relay.test/v1/models'));
  assert.equal(result.claude.loggedIn, true);
  assert.equal(result.claude.endpointHost, 'api.deepseek.test');
  assert.deepEqual(result.claude.models.map(m => m.id), ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash[1m]']);
  assert.equal(result.codex.loggedIn, true);
  assert.equal(result.codex.authSource, 'api');
  assert.equal(result.codex.endpointHost, 'codex-relay.test');
  assert.deepEqual(result.codex.models.map(m => m.id), ['gpt-relay-1', 'custom-codex-top', 'custom-codex-provider']);
  assert.doesNotMatch(JSON.stringify(result), /sk-claude-3p-secret|sk-codex-3p-secret/);
});
