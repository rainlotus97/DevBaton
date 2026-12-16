// Local CLI and read-only endpoint discovery only. No prompts, credentials, or raw tokens cross to the web client.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const spawn = require('cross-spawn');
const { createInterface } = require('node:readline');
const { classifyModelError } = require('./model-policy.cjs');

const opts = { cwd: os.homedir(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] };

function validModel(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]{0,127}$/.test(id);
}

function modelEndpointCandidates(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(clean); } catch { return []; }
  const p = parsed.pathname.replace(/\/+$/, '');
  const list = /\/v1(?:beta)?$/i.test(p)
    ? [clean + '/models', parsed.origin + '/v1/models', parsed.origin + '/models']
    : [clean + '/v1/models', clean + '/models', parsed.origin + '/v1/models', parsed.origin + '/models'];
  return [...new Set(list)];
}

async function fetchModelList(baseUrl, headers, fetchImpl) {
  const urls = modelEndpointCandidates(baseUrl);
  if (!urls.length) return { ok: false, status: 0, text: 'invalid base url' };
  let host;
  try { host = new URL(baseUrl).host; } catch { host = undefined; }
  for (const url of urls) {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers
    });
    const text = await res.text();
    if (res.ok) {
      let ids = [];
      try {
        const body = JSON.parse(text);
        const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
        ids = rows.map(row => typeof row === 'string' ? row : (row?.id || row?.name)).filter(validModel);
      } catch { /* ignore malformed list */ }
      return { ok: true, ids, endpointHost: host };
    }
    if (res.status === 404 || res.status === 405) continue;
    return { ok: false, status: res.status, text, endpointHost: host };
  }
  return { ok: false, status: 404, endpointUnsupported: true, endpointHost: host };
}

function probe(command, args, onLine, timeout = 6500) {
  return new Promise(resolve => {
    const child = spawn(command, args, opts);
    let done = false, bytes = 0, outText = '', errText = '';
    const timer = setTimeout(() => finish(undefined), timeout);
    function finish(code) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin?.end();
      if (child.exitCode === null) child.kill(code === undefined ? 'SIGKILL' : 'SIGTERM');
      resolve({ code, stdout: outText, stderr: errText });
    }
    child.once('error', err => { errText = err.message; finish(undefined); });
    child.once('close', code => finish(code));
    child.stdin?.on('error', () => finish(undefined));
    child.stderr?.on('data', chunk => {
      if (errText.length < 16384) errText += chunk.toString('utf8').slice(0, 16384 - errText.length);
    });
    child.stdout?.on('data', data => {
      if (outText.length < 16384) outText += data.toString('utf8').slice(0, 16384 - outText.length);
      if ((bytes += data.length) > 1048576) finish(undefined);
    });
    if (!child.stdout || !child.stdin) return finish(undefined);
    const send = (method, params, id) => {
      if (!done) child.stdin.write(JSON.stringify({ method, params, id }) + '\n');
    };
    createInterface({ input: child.stdout }).on('line', line => {
      if (!done) onLine?.(line, send, finish);
    });
    if (command === 'codex' && args[0] === 'app-server') {
      send('initialize', { clientInfo: { name: 'devbaton', version: '1.0' } }, 1);
    } else child.stdin.end();
  });
}

function parseClaudeEnv(env = process.env, settingsPath) {
  let settings = {};
  let sEnv = {};
  const paths = settingsPath
    ? [settingsPath]
    : [path.join(os.homedir(), '.claude', 'settings.json'), path.join(os.homedir(), '.claude', 'settings.local.json')];
  for (const file of paths) {
    try {
      if (file && fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
        settings = { ...settings, ...parsed };
        if (parsed.env && typeof parsed.env === 'object') sEnv = { ...sEnv, ...parsed.env };
      }
    } catch { /* ignore unreadable user settings */ }
  }
  const baseUrl = String(env.ANTHROPIC_BASE_URL || sEnv.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').trim().replace(/\/+$/, '');
  const token = String(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || sEnv.ANTHROPIC_API_KEY || sEnv.ANTHROPIC_AUTH_TOKEN || '').trim();
  const configuredModels = [...new Set([
    env.ANTHROPIC_MODEL, env.ANTHROPIC_DEFAULT_OPUS_MODEL, env.ANTHROPIC_DEFAULT_SONNET_MODEL, env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    env.ANTHROPIC_SMALL_FAST_MODEL, env.CLAUDE_CODE_SUBAGENT_MODEL,
    settings.model, sEnv.ANTHROPIC_MODEL, sEnv.ANTHROPIC_DEFAULT_OPUS_MODEL, sEnv.ANTHROPIC_DEFAULT_SONNET_MODEL, sEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    sEnv.ANTHROPIC_SMALL_FAST_MODEL, sEnv.CLAUDE_CODE_SUBAGENT_MODEL
  ].filter(validModel))];
  return { baseUrl, token, configuredModels };
}

function parseCodexConfig(env = process.env, codexConfigPath = path.join(os.homedir(), '.codex', 'config.toml'), codexAuthPath = path.join(os.homedir(), '.codex', 'auth.json')) {
  let topModel, activeProvider;
  const providers = {};
  if (codexConfigPath) {
    try {
      if (fs.existsSync(codexConfigPath)) {
        const text = fs.readFileSync(codexConfigPath, 'utf8');
        let section = '';
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.replace(/\s+#.*$/, '').trim();
          if (!line || line.startsWith('#')) continue;
          const secMatch = /^\[([^\]]+)\]$/.exec(line);
          if (secMatch) { section = secMatch[1].trim(); continue; }
          const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
          if (!kv) continue;
          const key = kv[1], rawVal = kv[2].trim();
          const str = /^["'](.*)["']$/.exec(rawVal)?.[1];
          if (str === undefined) continue;
          if (!section) {
            if (key === 'model') topModel = str;
            if (key === 'model_provider') activeProvider = str;
          } else {
            const mp = /^model_providers\.["']?([A-Za-z0-9_.-]+)["']?$/.exec(section);
            if (mp) {
              (providers[mp[1]] ||= {})[key] = str;
            }
          }
        }
      }
    } catch { /* ignore unreadable config */ }
  }
  let authKey = '';
  if (codexAuthPath) {
    try {
      if (fs.existsSync(codexAuthPath)) {
        const auth = JSON.parse(fs.readFileSync(codexAuthPath, 'utf8'));
        if (typeof auth?.OPENAI_API_KEY === 'string') authKey = auth.OPENAI_API_KEY.trim();
      }
    } catch { /* ignore unreadable auth */ }
  }
  const activeSpec = activeProvider ? providers[activeProvider] : undefined;
  const rawBase = String(activeSpec?.base_url || env.OPENAI_BASE_URL || env.CODEX_BASE_URL || '').trim().replace(/\/+$/, '');
  const baseUrl = rawBase || (authKey || env.OPENAI_API_KEY ? 'https://api.openai.com/v1' : '');
  const envKeyName = activeSpec?.env_key;
  const apiKey = String((envKeyName && env[envKeyName]) || activeSpec?.experimental_bearer_token || activeSpec?.bearer_token || env.OPENAI_API_KEY || authKey || '').trim();
  const configuredModels = [...new Set([topModel, activeSpec?.model, env.CODEX_MODEL].filter(validModel))];
  return { baseUrl, apiKey, configuredModels, providerName: activeProvider };
}

async function discoverClaude({ env, settingsPath, fetchImpl, claudeAuth }) {
  const { baseUrl, token, configuredModels } = parseClaudeEnv(env, settingsPath);
  const isCustomHost = !/^https:\/\/api\.anthropic\.com(?:\/|$)/i.test(baseUrl);
  if (token) {
    try {
      const res = await fetchModelList(baseUrl, {
        'x-api-key': token,
        Authorization: 'Bearer ' + token,
        'anthropic-version': '2023-06-01'
      }, fetchImpl);
      const customMeta = isCustomHost && res.endpointHost ? { endpointHost: res.endpointHost } : {};
      if (res.ok) {
        const merged = [...new Set([...res.ids, ...configuredModels])].map(id => ({ id }));
        return { models: merged, loggedIn: true, authSource: 'api', source: 'live', ...customMeta };
      }
      if (res.endpointUnsupported) {
        return {
          models: configuredModels.map(id => ({ id })),
          loggedIn: true,
          authSource: 'api',
          source: 'settings',
          ...customMeta,
          diagnostic: { code: 'ENDPOINT_UNSUPPORTED', message: '当前接口未提供 /v1/models，已从环境配置读取模型。' }
        };
      }
      const classified = classifyModelError({ status: res.status, message: res.text });
      return {
        models: [],
        loggedIn: classified.code === 'AUTH' ? false : true,
        authSource: 'api',
        ...customMeta,
        diagnostic: { code: classified.code, message: classified.message }
      };
    } catch (error) {
      const classified = classifyModelError(error);
      const code = classified.code === 'AGENT_EXIT' ? 'NETWORK' : classified.code;
      const message = code === 'NETWORK' ? '无法连接 Claude 接口，请检查网络或代理配置。' : classified.message;
      return {
        models: [],
        loggedIn: true,
        authSource: 'api',
        diagnostic: { code, message }
      };
    }
  }
  if (claudeAuth?.loggedIn === true) {
    const ids = [...new Set([...configuredModels, 'opus', 'sonnet', 'haiku'])];
    return {
      models: ids.map(id => ({ id })),
      aliases: true,
      loggedIn: true,
      authSource: claudeAuth.authMethod || 'oauth',
      source: 'cli'
    };
  }
  return {
    models: [],
    loggedIn: false,
    authSource: 'none',
    diagnostic: { code: 'AUTH', message: 'Claude 未登录且未检测到 API 凭据，请执行 claude auth login 或检查 ~/.claude/settings.json。' }
  };
}

async function discoverAgy(run = probe) {
  try {
    const result = await run('agy',['models'],undefined,25000);
    if (result.code !== 0) return { models:[], diagnostic:classifyModelError(result.stderr) };
    const ids = new Set(result.stdout.split(/\r?\n/).filter(s=>s.includes('\t'))
      .map(s=>s.split('\t')[0].trim()).filter(validModel));
    return {models:[...ids].map(id=>({id}))};
  } catch { return { models:[] }; }
}

async function discover(deps = {}) {
  const probeImpl = deps.probeImpl || probe;
  const fetchImpl = deps.fetchImpl || fetch;
  const env = deps.env || process.env;
  const settingsPath = deps.settingsPath;
  const codexCfgPath = deps.codexConfigPath !== undefined
    ? deps.codexConfigPath
    : (deps.probeImpl ? null : path.join(os.homedir(), '.codex', 'config.toml'));
  const codexAuthPath = deps.codexAuthPath !== undefined
    ? deps.codexAuthPath
    : (deps.probeImpl ? null : path.join(os.homedir(), '.codex', 'auth.json'));
  const models = new Map();
  let rpcError;

  const [codexApp, codexLogin, claudeProbe, agy] = await Promise.all([
    probeImpl('codex', ['app-server'], (line, send, finish) => {
      let data;
      try { data = JSON.parse(line); } catch { return; }
      if (data?.id === 1 && !data.error) {
        send('initialized');
        send('model/list', {}, 2);
      } else if (data?.id === 2 && Array.isArray(data.result?.data)) {
        for (const row of data.result.data) {
          if (!row || row.hidden || !validModel(row.model)) continue;
          const strengths = Array.isArray(row.supportedReasoningEfforts) ? row.supportedReasoningEfforts : [];
          models.set(row.model, {
            id: row.model,
            efforts: strengths.map(x => x?.reasoningEffort)
              .filter(x => ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(x))
          });
        }
        if (data.result.nextCursor && models.size < 200) send('model/list', { cursor: data.result.nextCursor }, 2);
        else finish(0);
      } else if (data?.error && data.id) {
        rpcError = data.error;
        finish(1);
      }
    }),
    probeImpl('codex', ['login', 'status']),
    probeImpl('claude', ['auth', 'status', '--json']),
    discoverAgy(probeImpl)
  ]);

  let claudeAuth;
  try { claudeAuth = JSON.parse(claudeProbe.stdout || '{}'); } catch { claudeAuth = null; }
  const claude = await discoverClaude({ env, settingsPath, fetchImpl, claudeAuth });

  const loginText = `${codexLogin.stdout || ''}\n${codexLogin.stderr || ''}`;
  let codexLoggedIn = codexLogin.code === 0 ? true : codexLogin.code === 1 ? false : null;
  let codexAuthSource = codexLoggedIn === true
    ? (/chatgpt/i.test(loginText) ? 'chatgpt' : /api.?key/i.test(loginText) ? 'api_key' : null)
    : null;
  let codexDiagnostic;
  let codexEndpointHost;

  const codexCfg = parseCodexConfig(env, codexCfgPath, codexAuthPath);
  const isCustomCodex = !!(codexCfg.baseUrl && !/^https:\/\/api\.openai\.com(?:\/|$)/i.test(codexCfg.baseUrl));
  if (codexCfg.baseUrl && codexCfg.apiKey && (isCustomCodex || codexLoggedIn !== true)) {
    try {
      const apiRes = await fetchModelList(codexCfg.baseUrl, { Authorization: 'Bearer ' + codexCfg.apiKey }, fetchImpl);
      if (isCustomCodex && apiRes.endpointHost) codexEndpointHost = apiRes.endpointHost;
      if (apiRes.ok) {
        codexLoggedIn = true;
        codexAuthSource = 'api';
        for (const id of [...apiRes.ids, ...codexCfg.configuredModels]) {
          if (!models.has(id)) models.set(id, { id });
        }
      } else if (apiRes.endpointUnsupported) {
        codexLoggedIn = true;
        codexAuthSource = 'api';
        for (const id of codexCfg.configuredModels) {
          if (!models.has(id)) models.set(id, { id });
        }
      } else if (codexLoggedIn !== true) {
        const classified = classifyModelError({ status: apiRes.status, message: apiRes.text });
        codexLoggedIn = classified.code === 'AUTH' ? false : true;
        codexAuthSource = 'api';
        codexDiagnostic = { code: classified.code, message: classified.message };
      }
    } catch (error) {
      if (codexLoggedIn !== true) {
        const classified = classifyModelError(error);
        const code = classified.code === 'AGENT_EXIT' ? 'NETWORK' : classified.code;
        codexLoggedIn = true;
        codexAuthSource = 'api';
        codexDiagnostic = { code, message: classified.message };
      }
    }
  } else {
    for (const id of codexCfg.configuredModels) {
      if (!models.has(id)) models.set(id, { id });
    }
  }

  if (!codexDiagnostic && (codexApp.code !== 0 || rpcError) && !models.size) {
    const classified = classifyModelError(rpcError || codexApp.stderr || codexApp.stdout || 'codex app-server failed');
    codexDiagnostic = { code: classified.code, message: classified.message };
  } else if (!codexDiagnostic && codexLoggedIn === false) {
    codexDiagnostic = { code: 'AUTH', message: 'Codex 未登录，请先执行 codex login 或检查 ~/.codex/config.toml。' };
  }

  return {
    codex: {
      models: [...models.values()],
      loggedIn: codexLoggedIn,
      ...(codexAuthSource ? { authSource: codexAuthSource } : {}),
      ...(codexEndpointHost ? { endpointHost: codexEndpointHost } : {}),
      ...(codexDiagnostic ? { diagnostic: codexDiagnostic } : {})
    },
    claude, 'agy-cli':agy
  };
}

let pending;
function catalog() {
  return pending ??= discover().finally(() => { pending = undefined; });
}

module.exports = { catalog, discoverAgy, discover, parseClaudeEnv, parseCodexConfig, modelEndpointCandidates };
