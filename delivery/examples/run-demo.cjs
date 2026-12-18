#!/usr/bin/env node
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { git } = require('../git.cjs');
const { body, Client, send } = require('../mcp.cjs');
const { revisionFor, writeAtomic } = require('../protocol.cjs');
const { drafts } = require('./demo/draft.cjs');

const { values } = parseArgs({ options: { workspace: { type: 'boolean' }, stop: { type: 'boolean' }, config: { type: 'string', short: 'c' }, port: { type: 'string', default: '4180' }, auto: { type: 'boolean' } } });
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('请使用 --port 指定有效的端口');
const persistent = values.workspace;
const root = persistent ? path.resolve(process.env.UI_FORGE_DEMO_DIR || path.join(__dirname, '../../.delivery-state/workbench'))
  : fs.mkdtempSync(path.join(os.tmpdir(), 'ir2-demo-'));
const configFile = path.join(root, 'project.json');
const desktop = require('../desktop/endpoint.cjs');
const environment = { ...process.env, IR2_DEMO_RELEASE_GRANT: randomUUID(), IR2_DEMO_API_TOKEN: randomUUID() };
const children = new Set();
let github;
let stopping = false;

function shutdown() {
  if (stopping) return;
  stopping = true;
  github?.close();
  github?.closeAllConnections();
  children.forEach(child => child.kill());
}
if (!persistent) {
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
process.on('exit', shutdown);

async function stage(name, listen = 0) {
  const child = spawn(process.execPath, [path.resolve(__dirname, '../server.cjs'), name, '--config', configFile, '--port', String(listen)],
    { env: environment, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  children.add(child);
  child.on('exit', () => children.delete(child));
  return new Promise((resolve, reject) => {
    let log = '';
    child.stderr.setEncoding('utf8').on('data', data => {
      log += data;
      const address = log.match(/http:\/\/127\.0\.0\.1:\d+\/mcp/);
      if (address) resolve(address[0]);
    });
    child.once('error', reject);
    child.once('exit', code => { if (!stopping) reject(new Error(`${name} 启动失败 (${code})\n${log}`)); });
  });
}

function repositoryRoot(saved) {
  if (saved) {
    const dir = path.dirname(saved.repo);
    if (saved.project !== 'alert-settings-demo' || saved.repo !== path.join(dir, 'project') ||
        (dir !== root && !(path.dirname(dir) === root && /^bootstrap-[a-zA-Z0-9]{6}$/.test(path.basename(dir))))) {
      throw new Error('无法确认演练项目目录。请检查 UI_FORGE_DEMO_DIR 和 project.json。');
    }
    return dir;
  }
  if (fs.existsSync(path.join(root, 'state'))) {
    throw new Error('已有演练记录但缺少 project.json。请恢复配置，或用 UI_FORGE_DEMO_DIR 指定新的演练目录。');
  }
  if (!['project', 'local-remote.git'].some(name => fs.existsSync(path.join(root, name)))) return root;
  // An interrupted first launch may leave a partially initialized checkout.
  // Never overwrite it or push to an existing bare repository.
  const dir = fs.mkdtempSync(path.join(root, 'bootstrap-'));
  console.warn('已保留原目录中的文件，改在新目录初始化演练仓库 ' + dir);
  return dir;
}

async function checkRemote(repo, remote) {
  const url = await git(repo, ['remote', 'get-url', '--push', '--all', 'origin']);
  if (!path.isAbsolute(url) || /[\r\n]/.test(url) || path.resolve(url) !== remote ||
      !fs.lstatSync(remote, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('演练已停止。origin 必须只指向本机演练仓库 ' + remote);
  }
  return url;
}

function demoGrant() {
  // Pending release requests must still verify after restarting the workbench.
  const file = path.join(root, '.demo-grant');
  if (!fs.existsSync(file)) {
    const tmp = file + '.' + randomUUID();
    fs.writeFileSync(tmp, randomUUID(), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  const value = fs.readFileSync(file, 'utf8');
  if (!/^[0-9a-f-]{36}$/.test(value)) throw new Error('演练授权文件异常，请恢复 ' + file);
  return value;
}

async function listenLocal(server, requested, internal) {
  if (internal && requested && requested === port) {
    throw new Error('工作台与' + internal + '共用端口 ' + port + '。请用 npm start -- --port 指定其他工作台端口。');
  }
  server.listen(requested, '127.0.0.1');
  try { await once(server, 'listening'); }
  catch (error) {
    if (error.code !== 'EADDRINUSE' || !internal) throw error;
    throw new Error(internal + '端口 ' + requested + ' 已被占用。请释放该端口后重新启动，或用 UI_FORGE_DEMO_DIR 指定新的演练目录。');
  }
  return server.address().port;
}

const encode = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
async function localPullRequests(remote, listen = 0) {
  const file = path.join(root, 'local-pull-requests.json');
  const prs = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const base = '/repos/demo/alert-settings/pulls';
  function save() { writeAtomic(file, JSON.stringify(prs, null, 2)); }
  github = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && /^\/pull\/\d+$/.test(url.pathname)) {
        const pr = prs.find(value => value.html_url.endsWith(url.pathname));
        if (!pr) return send(res, 404, { message: '本地 PR 尚未生成' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>本地演练 Draft PR</title><main style="margin:3rem auto;max-width:54rem;font:16px/1.65 system-ui;padding:1rem"><p>本地演练 · Draft PR #${pr.number}</p><h1>${encode(pr.title)}</h1><p>目标分支 ${encode(pr.base)}</p><pre style="white-space:pre-wrap">${encode(pr.body)}</pre></main>`);
      }
      if (req.headers.authorization !== `Bearer ${environment.IR2_DEMO_API_TOKEN}`) return send(res, 401, { message: 'Unauthorized' });
      if (url.pathname === base && req.method === 'GET') {
        return send(res, 200, prs.filter(pr => `demo:${pr.head.ref}` === url.searchParams.get('head') &&
          pr.base === url.searchParams.get('base')));
      }
      if (url.pathname === base && req.method === 'POST') {
        const input = await body(req);
        if (!/^codex\/run-[a-f0-9]+$/.test(input.head) || input.base !== 'main' || input.draft !== true) {
          return send(res, 400, { message: 'Invalid local release' });
        }
        if (prs.some(pr => pr.head.ref === input.head)) return send(res, 422, { message: 'Draft PR already exists' });
        const sha = await git(remote, ['rev-parse', `refs/heads/${input.head}`]);
        const number = prs.length + 1;
        const pr = { ...input, number, head: { ref: input.head, sha }, html_url: `http://127.0.0.1:${github.address().port}/pull/${number}` };
        prs.push(pr);
        save();
        return send(res, 201, pr);
      }
      if (req.method === 'PATCH' && url.pathname.startsWith(`${base}/`)) {
        const pr = prs[Number(url.pathname.slice(base.length + 1)) - 1];
        if (!pr) return send(res, 404, { message: 'Unknown local PR' });
        pr.body = (await body(req)).body;
        pr.head.sha = await git(remote, ['rev-parse', `refs/heads/${pr.head.ref}`]);
        save();
        return send(res, 200, pr);
      }
      return send(res, 404, { message: 'Not found' });
    } catch (error) { return send(res, 500, { message: error.message }); }
  });
  return 'http://127.0.0.1:' + await listenLocal(github, listen, '模拟 PR 服务');
}

async function demoPorts(saved, remote) {
  // Keep the three ports distinct, including when the OS assigns them.
  const panel = http.createServer(), browser = http.createServer();
  try {
    if (port) await listenLocal(panel, port);
    const browserPort = await listenLocal(browser, saved ? Number(new URL(saved.checks.functional.origin).port) : 0, '演练测试服务');
    const api = await localPullRequests(remote, saved ? Number(new URL(saved.github.api).port) : 0);
    return { browserPort, api };
  } finally {
    panel.close();
    browser.close();
  }
}

async function seedDraft(client, original, evolved) {
  const seed = path.join(root, 'seed.json');
  if (fs.existsSync(seed)) return;
  // The process may have stopped between creating the two revisions and
  // recording their ID. Only advance the exact, untouched demo baseline.
  const { drafts } = await client.call('list_drafts');
  let first;
  for (const entry of drafts) {
    if (entry.baseSha !== original.baseSha) continue;
    const revision = await client.call('get_draft', { draftId: entry.id, version: 1 });
    if (revisionFor(revision.draft) !== revisionFor(original)) continue;
    first = entry;
    break;
  }
  const draftId = first?.id || (await client.call('create_draft', { draft: original })).draftId;
  if (!first || first.version === 1) await client.call('update_draft', { draftId, version: 1, draft: evolved });
  writeAtomic(seed, JSON.stringify({ draftId }));
}

async function main() {
  if (persistent && values.stop) {
    const file = values.config || configFile;
    if (!values.config && !fs.existsSync(file)) return console.log('尚未启动本地演练。');
    require('node:child_process').execFileSync(process.execPath,
      [path.resolve(__dirname, '../cli.cjs'), 'down', '-c', file], { encoding: 'utf8' });
    return console.log('工作台已停止，草案和记录已保留。');
  }
  if (values.config) {
    if (!persistent || values.auto) throw new Error('业务项目请使用 npm start -- -c project.yaml');
    // Use the regular supervisor with its preflight and project identity checks.
    const output = require('node:child_process').execFileSync(process.execPath,
      [path.resolve(__dirname, '../cli.cjs'), 'up', '-c', values.config], { encoding: 'utf8' });
    const address = JSON.parse(output);
    console.log('项目 ' + address.project + ' 已在后台运行。打开工作台 ' + desktop.dashboard(values.config,address.panel));
    console.log('接入桌面清单后使用 MCP ' + desktop.endpoint + '\n停止服务 npm run delivery -- down -c "' + values.config + '"');
    return;
  }
  if (persistent && (!port || values.auto)) throw new Error('工作台需固定端口和人工验收。自动化演练请用 npm run delivery:demo -- --auto');
  // The demo has no network Git transport, including in its child stages.
  process.env.GIT_ALLOW_PROTOCOL = environment.GIT_ALLOW_PROTOCOL = 'file';
  fs.mkdirSync(root, { recursive: true });
  if (persistent) {
    const marker = path.join(root, 'state/manager.json');
    if (fs.existsSync(marker)) {
      const previous = JSON.parse(fs.readFileSync(marker, 'utf8'));
      const info = await new Client(previous.mcp, previous.instance).call('project_info').catch(() => null);
      if (info?.project === 'alert-settings-demo') return console.log('本地演练已启动。打开工作台 ' + desktop.dashboard(configFile,previous.panel) + '  停止演练用 npm stop');
    }
    require('../server.cjs').claimProcess(root);
  }
  const saved = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : null;
  const directory = repositoryRoot(saved);
  const repo = path.join(directory, 'project');
  const remote = path.join(directory, 'local-remote.git');
  const { browserPort, api } = await demoPorts(saved, remote);
  if (!saved) {
    fs.mkdirSync(repo);
    fs.copyFileSync(path.join(__dirname, 'demo', 'host.cjs'), path.join(repo, 'host.cjs'));
    fs.writeFileSync(path.join(repo, 'delivery-options.json'), '{"sendRevision":false,"checkRevision":false}\n');
    await git(repo, ['init', '-b', 'main']);
    await git(repo, ['add', '.']);
    await git(repo, ['commit', '-m', '演练基线：现有告警设置']);
    await git(root, ['init', '--bare', remote]);
    await git(repo, ['remote', 'add', 'origin', remote]);
  }
  const testRemote = await checkRemote(repo, remote);
  if (!saved) await git(repo, ['push', '--no-follow-tags', 'origin', 'HEAD:main']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);
  const agent = path.join(__dirname, 'demo', 'agent.cjs');
  const measure = path.join(__dirname, 'demo', 'measure.cjs');
  const config = {
    testIds: { files: ['host.cjs'] }, caseLibrary: { demo: true, path: 'page-cases.json' },
    project: 'alert-settings-demo', platform: 'web', profile: 'delivery', target: 'main', repo,
    state: path.join(root, 'state'), defaultAgent: 'demo-developer', qaAgent: 'demo-qa', reviewAgent: 'demo-review',
    requiredChecks: ['standards', 'performance', 'memory', 'build', 'functional', 'qa', 'review'], reviewNeeds: ['build', 'functional', 'qa'],
    agents: Object.fromEntries(['developer', 'qa', 'review'].map(role => [`demo-${role}`, {
      role, command: process.execPath, args: [agent, role], readOnly: role !== 'developer',
      ...(role === 'developer' ? { resumeArgs: ['--resume', '{session}'] } : {})
    }])),
    checks: {
      standards: { mode: 'quality', kind: 'standards', command: ['node', measure, 'standards'] },
      performance: { mode: 'quality', kind: 'performance', command: ['node', measure, 'measure', '{output}'],
        report: 'metrics.json', maxDurationMs: 3000 },
      memory: { mode: 'quality', kind: 'memory', command: ['node', measure, 'measure', '{output}'],
        report: 'metrics.json', maxRssMiB: 192 },
      build: { command: ['node', '--check', 'host.cjs'] },
      functional: { mode: 'web', origin: `http://127.0.0.1:${browserPort}`, start: ['node', 'host.cjs', '{port}'] }
    },
    publishGrantEnv: 'IR2_DEMO_RELEASE_GRANT',
    github: {
      target: 'main', repository: 'demo/alert-settings', api, testRemote, autoDraftPR: true,
      grantEnv: 'IR2_DEMO_RELEASE_GRANT', tokenEnv: 'IR2_DEMO_API_TOKEN'
    }
  };
  const { original, evolved } = drafts(baseSha,{probeConflict:true});
  if (persistent) {
    config.port = port;
    environment.IR2_DEMO_RELEASE_GRANT = demoGrant();
    Object.assign(process.env, { IR2_DEMO_API_TOKEN: environment.IR2_DEMO_API_TOKEN, IR2_DEMO_RELEASE_GRANT: environment.IR2_DEMO_RELEASE_GRANT });
    writeAtomic(configFile, JSON.stringify(config, null, 2));
    const { launch } = require('../cli.cjs');
    await launch(config, path.join(config.state, 'manager.json'));
    const panel = 'http://127.0.0.1:' + port + '/';
    const client = new Client(panel + 'mcp');
    await seedDraft(client, original, evolved);
    console.log('打开 DevBaton 工作台 ' + desktop.dashboard(configFile,panel) + '\nSVG 归档与原加工台共用。交付使用本地演练仓库，不调用模型或 GitHub。');
    console.log('按 Ctrl+C 停止。下次 npm start 会保留记录。接入自己的项目请用 npm start -- -c project.yaml');
    return;
  }
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  config.stages = Object.fromEntries(await Promise.all(['requirements', 'implement', 'test', 'review', 'publish']
    .map(async name => [name, await stage(name)])));
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  const endpoint = await stage('workflow', port);
  const panel = new URL('/', endpoint);
  const client = new Client(endpoint);
  const first = await client.call('create_draft', { draft: original });
  const second = await client.call('update_draft', { draftId: first.draftId, version: first.draftVersion, draft: evolved });
  panel.searchParams.set('draft', second.draftId);
  const summary = { panel: panel.href, mcp: endpoint, draftId: second.draftId, draftVersion: second.draftVersion, root };
  const summaryFile = path.resolve(__dirname, '../../reports/delivery-demo/latest.json');
  fs.mkdirSync(path.dirname(summaryFile), { recursive: true });
  const saveSummary = () => fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2) + '\n');
  saveSummary();
  console.log(`打开演练面板：${panel.href}\n草案：保存告警模式 → 新增版本冲突保护。\n查看上一版，然后选择「校验并预览」和「确认并执行」。\n临时工作区：${root}`);
  if (!values.auto) return;
  const preview = await client.call('validate_draft', { draft: evolved });
  const run = await client.call('approve_and_start', { draftId: second.draftId, version: second.draftVersion, approval: preview.revision, planHash: preview.planHash });
  panel.searchParams.delete('draft');
  panel.searchParams.set('run', run.id);
  summary.run = panel.href;
  saveSummary();
  console.log(`已启动演练：${summary.run}`);
  while (!stopping) {
    const status = await client.call('run_status', { runId: run.id });
    if (status.phase === 'awaiting_acceptance') {
      // Only --auto with the loopback GitHub substitute simulates a human decision.
      await client.call('accept_candidate', { runId: run.id, candidateSha: status.candidateSha,
        acceptanceKey: status.acceptance.acceptanceKey, action: 'draft_pr' });
    }
    if (status.phase === 'complete') {
      summary.pr = status.pr.url;
      summary.attempts = status.units.settings.attempts.length;
      summary.checks = status.evidence.map(({ check, status }) => ({ check, status }));
      saveSummary();
      console.log(`演练完成：${status.pr.url}，开发尝试 ${summary.attempts} 次。`);
      return;
    }
    if (status.paused) throw new Error(JSON.stringify(status.hold));
    await delay(500);
  }
}

main().catch(error => {
  console.error(error.message);
  if (error.code === 'EADDRINUSE') console.error('端口已被占用。可用 npm start -- --port 4280 切换工作台端口。');
  shutdown();
  if (persistent) process.exit(1);
  process.exitCode = 1;
});
