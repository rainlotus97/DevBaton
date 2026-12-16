#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { parseConfig, claimProcess, stageTools } = require('./server.cjs');
const { database, protectEnvironment } = require('./jobs.cjs');
const { revisionFor, requireThat, artifacts, writeAtomic, json } = require('./protocol.cjs');
const { Client, serve } = require('./mcp.cjs');
const { projectInfo, validateArkUI, deviceWarning } = require('./plan.cjs');
const { git } = require('./git.cjs');

function location(config) {
  const port = config.port ?? 4180;
  requireThat(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid workflow port');
  const panel = 'http://127.0.0.1:' + port;
  return { port, panel, mcp: panel + '/mcp', project: config.project };
}

// Use the existing stage tools in-process. Only the workflow MCP listens on a socket.
async function launch(config, marker, filename) {
  const address = location(config);
  const fingerprint = revisionFor(config);
  const info = projectInfo(config);
  protectEnvironment(config);
  require('./github-auth.cjs').prepareLocal(config);
  const clients = new Map(), cleanup = [], databases = [];
  const root = config.artifacts || path.join(config.state, 'artifacts');
  const blobs = { ...artifacts(root), root };
  function open(stage) {
    const dir = path.join(config.state, stage);
    claimProcess(dir);
    const db = database(dir, 'delivery');
    databases.push(db);
    return db;
  }
  const db = open('workflow');
  config.stages = {};
  for (const stage of ['requirements', ...(info.profile === 'candidate' ? [] : ['implement']), 'test',
    ...(info.requiredChecks.includes('review') ? ['review'] : []), ...(info.profile === 'delivery' ? ['publish'] : [])]) {
    const storage = open(stage);
    const tools = stage === 'requirements' ? require('./requirements.cjs').requirementTools(storage, blobs)
      : stageTools(stage, config, storage, blobs, path.join(config.state, stage), cleanup);
    config.stages[stage] = 'local:' + stage;
    clients.set(config.stages[stage], {
      async call(name, args = {}) {
        requireThat(Object.hasOwn(tools, name), 'Unknown local stage tool');
        return JSON.parse(json(await tools[name].call(JSON.parse(json(args)))));
      }
    });
  }
  config.stages.ui = 'local:ui';
  clients.set('local:ui', require('./components.cjs').localComponents);
  const runner = require('./runner.cjs').createRunner(db, config, blobs, clients);
  const instance = randomUUID();
  const server = serve('workflow-mcp', runner.tools, { instance, workspaceKey:require('./inbox.cjs').workspaceKey(config), port: address.port, panel: require('./panel.cjs').panel(config, runner.listenBrief, filename) });
  await once(server, 'listening');
  const stopFile = path.join(config.state, instance + '.stop');
  writeAtomic(marker, JSON.stringify({ ...address, pid: process.pid, fingerprint, instance }));
  let stopping = false, running;
  const timer = setInterval(() => {
    if (fs.existsSync(stopFile)) return void shutdown();
    if (!running) running = runner.tick().catch(console.error).finally(() => { running = null; });
  }, config.tickMs || 500);
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    server.close();
    server.closeAllConnections();
    await running;
    await Promise.all([runner.close(), ...cleanup.map(fn => fn())]);
    databases.forEach(item => item.close());
    fs.rmSync(stopFile, { force: true });
    fs.rmSync(marker, { force: true });
    process.exit(0);
  }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  if (process.send) process.send({ ...address, instance });
  else console.log(JSON.stringify(address, null, 2));
}

function executable(command) {
  if (!command) return false;
  const names = process.platform === 'win32' ? ['', '.exe', '.cmd'] : [''];
  return process.env.PATH.split(path.delimiter).some(dir => names.some(ext => {
    try { fs.accessSync(path.resolve(dir, command + ext), fs.constants.X_OK); return true; }
    catch { return false; }
  }));
}

async function doctor(config) {
  const info = projectInfo(config);
  const errors = [];
  const warnings = [];
  let baseSha;
  try {
    requireThat(config.repo && fs.statSync(config.repo).isDirectory(), 'Configure repo');
    baseSha = await git(config.repo, ['rev-parse', '--verify', 'HEAD']);
  } catch (error) { errors.push(error.message); }
  const checks = info.requiredChecks;
  if(config.modelCenter===true){
    try{config={...config,modelRoles:require('./model-store.cjs').snapshot(config)};}
    catch(error){errors.push(error.message);}
  }
  try {
    require('./agents.cjs').validateAgentRoles(config);
    if (config.testIds) require('./test-ids.cjs').validateTestIds(config.testIds);
    if (checks.includes('functional') && !require('./blackbox.cjs').isBlackbox(config.checks?.functional, config.platform)) {
      errors.push('功能验收需要配置 web 或 arkui + uiTest。其他报告可作为补充检查。');
    }
  } catch (error) { errors.push(error.message); }
  if (!checks.length) errors.push('Configure requiredChecks');
  if (info.profile !== 'candidate' && !checks.includes('review')) errors.push('Review is required');
  for (const [role,names] of Object.entries({
    planner:config.planningAgent?[config.planningAgent]:[],
    developer:info.profile==='candidate'?[]:[info.defaultAgent,...info.policy.fallbackAgents],
    qa:checks.includes('qa')?[info.qaAgent]:[],
    review:checks.includes('review')?[info.reviewAgent]:[]
  })){
    for(const name of new Set(names)){
      try{
        const agent=require('./agents.cjs').assertAgentRole(config,name,role);
        if(!executable(agent.provider==='agy-cli'?'agy':agent.command||agent.provider)){
          // A hybrid workspace must stay reachable to configure a different CLI.
          const editable=config.v3 && config.modelCenter && config.v3.workflow.execution!=='cli';
          (editable?warnings:errors).push('Unavailable agent: '+name);
        }
      }catch(error){if(!errors.includes(error.message))errors.push(error.message);}
    }
  }
  for (const key of checks.filter(key => !['review', 'qa'].includes(key))) {
    const spec = config.checks?.[key];
    if (!spec) { errors.push('Missing check: ' + key); continue; }
    if (spec.mode === 'visual' && spec.verifier && !fs.existsSync(spec.verifier || '')) errors.push('Missing visual verifier');
    if (spec.mode === 'web') {
      const { chromium } = require('playwright-core');
      const locations = spec.browserExecutable ? [spec.browserExecutable] : [chromium.executablePath(),
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ...['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].flatMap(key =>
          ['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'].map(file => path.resolve(process.env[key] || '', file)))];
      if (!locations.some(file => fs.existsSync(file)) && !executable('google-chrome') && !executable('microsoft-edge')) {
        errors.push('Set checks.' + key + '.browserExecutable');
      }
    }
  }
  const modes = checks.map(key => config.checks?.[key]?.mode);
  const needsDevice = modes.includes('arkui') || (config.platform === 'arkui' && modes.includes('visual'));
  if (needsDevice || modes.includes('arkui-build')) {
    try {
      validateArkUI(config, needsDevice);
      const warning = needsDevice && await deviceWarning(config.arkui);
      if (warning) warnings.push('设备验收不可用，工作台可离线使用。' + warning);
    } catch (error) { errors.push(error.message); }
  }
  return { ...location(config), profile: info.profile, baseSha, errors, warnings, ready: !errors.length };
}

function active(file) {
  if (!fs.existsSync(file)) return null;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  try { process.kill(data.pid, 0); return data; }
  catch (error) { if (error.code !== 'ESRCH') throw error; return null; }
}

async function main() {
  const { values, positionals: [command, arg, file] } = parseArgs({ allowPositionals: true,
    options: { config: { type: 'string', short: 'c', default: 'project.yaml' } } });
  if (!command || command === 'help') {
    return console.log('npm run delivery -- <doctor|up|serve|plan|start|status|watch|preview|accept|call|down> [runId or tool [args.json|-]] -c project.yaml');
  }
  const filename = path.resolve(values.config);
  const config = parseConfig(filename);
  const marker = path.join(config.state, 'manager.json');
  const print = data => console.log(JSON.stringify(data, null, 2));
  if (command === 'doctor') {
    const result = await doctor(config);
    if (!result.ready) process.exitCode = 1;
    return print(result);
  }
  if (command === 'serve') return launch(config, marker, filename);
  const existing = active(marker);
  if (command === 'down') {
    if (!existing) return print({ stopped: true });
    requireThat(existing.project === config.project, 'State directory belongs to another project');
    writeAtomic(path.join(config.state, existing.instance + '.stop'), 'stop');
    for (let i = 0; i < 150 && active(marker)?.instance === existing.instance; i++) await delay(100);
    requireThat(active(marker)?.instance !== existing.instance, 'Shutdown pending. Check manager.log');
    return print({ stopped: true });
  }
  if (existing) requireThat(existing.fingerprint === revisionFor(config), 'Configuration changed. Run down before up');
  const address = location(config);
  if (command === 'up' && !existing) {
    const result = await doctor(config);
    requireThat(result.ready, result.errors.join('\n'));
    for (const warning of result.warnings) console.warn('⚠ ' + warning);
    fs.mkdirSync(config.state, { recursive: true });
    const logfile = path.join(config.state, 'manager.log');
    const log = fs.openSync(logfile, 'a', 0o600);
    const child = fork(__filename, ['serve', '-c', filename], {
      windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', log, log, 'ipc'], execArgv: []
    });
    fs.closeSync(log);
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Start failed. Check ' + logfile)));
      child.once('message', data => { child.disconnect(); child.unref(); print({ ...data, warnings: result.warnings }); resolve(); });
    });
    return;
  }
  requireThat(existing && existing.project === config.project, 'Start this project with up before using the CLI');
  const client = new Client(address.mcp, existing.instance);
  if (command === 'up') {
    const project = await client.call('project_info');
    requireThat(project.project === config.project, 'Unexpected workflow service');
    return print({ ...address, instance: existing.instance });
  }
  const dashboard = require('./desktop/endpoint.cjs').dashboard(filename,address.panel);
  if (['plan', 'start', 'preview', 'accept'].includes(command)) {
    return require('./terminal.cjs').interactive(client, command, arg, file, dashboard);
  }
  if (command === 'call') {
    const args = file ? JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8')) : {};
    return print(await client.call(arg, args));
  }
  requireThat(['watch','status'].includes(command), 'Unknown command. Use help');
  let last;
  const seen = new Set();
  do {
    const { runs } = await client.call('list_runs');
    const rows = runs.filter(run => !arg || run.id === arg);
    requireThat(!arg || rows.length, 'Unknown run');
    const value = rows.map(row => ({ ...row, url: dashboard + '?run=' + row.id }));
    if (json(value) !== last) print(value);
    last = json(value);
    if (command !== 'watch') break;
    const ready = run => run.paused || run.waiting?.manual?.length || ['complete', 'awaiting_acceptance'].includes(run.phase);
    if (rows.some(run => ready(run) && (arg || seen.has(run.id) || run.phase !== 'complete'))) {
      if (process.stdout.isTTY) process.stdout.write('\x07');
      break;
    }
    rows.forEach(run => { if (!ready(run)) seen.add(run.id); });
    await delay(1000);
  } while (true);
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exit(1); });
module.exports = { doctor, launch };
