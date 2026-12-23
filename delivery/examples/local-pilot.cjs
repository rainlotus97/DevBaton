#!/usr/bin/env node
// A disposable project for trying the same launcher and MCP as a business repository.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { parseArgs } = require('node:util');
const { execFileSync } = require('node:child_process');
const { git } = require('../git.cjs');
const { Client } = require('../mcp.cjs');
const { drafts } = require('./demo/draft.cjs');
const { requireThat } = require('../protocol.cjs');

async function pilot({ port = '4180', agent = 'demo', board = false, streamFixture = false, modelCenter=false, multiFile=false }) {
  requireThat(['demo', 'codex'].includes(agent), 'Choose demo or codex');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-pilot-'));
  const repo = path.join(root, 'project');
  const config = path.join(root, 'project.json');
  fs.mkdirSync(repo);
  fs.copyFileSync(path.join(__dirname, 'demo/host.cjs'), path.join(repo, 'host.cjs'));
  fs.writeFileSync(path.join(repo, 'delivery-options.json'), '{"sendRevision":false,"checkRevision":false}\n');
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-m', 'Seed alert settings pilot']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);
  const { evolved } = drafts(baseSha,{probeConflict:agent==='demo'});
  const controlled = agent === 'demo';
  if (!controlled) {
    evolved.tasks[0].paths = ['host.cjs'];
    evolved.tasks[0].title = '直接实现页面与服务端版本保护，保留测试数据初始化接口和选择器';
    const file = path.join(repo, 'host.cjs');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
      .replace('const options = require(\'./delivery-options.json\');', '')
      .replace('${options.sendRevision ? ", revision: version" : ""}', '')
      .replace(/    if \(options\.checkRevision[^]*?\n    \}\n/, ''));
    if(multiFile){
      const host=fs.readFileSync(file,'utf8');
      const page=host.match(/const page = ([^]*?<\/script>`);/)[1];
      fs.writeFileSync(path.join(repo,'page.cjs'),'module.exports = '+page+';\n');
      fs.writeFileSync(file,host.replace(page,"require('./page.cjs')"));
      evolved.tasks[0].paths.push('page.cjs');
      evolved.tasks[0].title='page.cjs 保存时携带 revision: version，host.cjs 在校验模式后、写入前拒绝过期版本并返回 409 SETTINGS_CHANGED 和当前 revision，保留初始化接口和选择器';
    }
    fs.unlinkSync(path.join(repo, 'delivery-options.json'));
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-m', 'Remove demo switches before real agent implementation']);
    evolved.baseSha = await git(repo, ['rev-parse', 'HEAD']);
  }
  const script = path.join(__dirname, 'demo/agent.cjs');
  const profile = {
    repo, project: evolved.project, platform: 'web', profile: 'local', port: Number(port),
    requiredChecks: ['build', 'functional', 'review'], defaultAgent: agent, reviewAgent: 'reviewer', testIds: { files: multiFile?['page.cjs','host.cjs']:['host.cjs'] },
    agents: controlled ? {
      demo: { command: process.execPath, args: [script, 'developer'], resumeArgs: ['--resume', '{session}'] },
      reviewer: { command: process.execPath, args: [script, 'review'], readOnly: true }
    } : { [agent]: { provider: agent, role: 'developer' }, reviewer: { provider: agent, role: 'review' } },
    checks: {
      build: { command: multiFile?['node','-e',"require('./page.cjs');require('node:child_process').execFileSync(process.execPath,['--check','host.cjs'])"]:['node', '--check', 'host.cjs'] },
      functional: { mode: 'web', origin: board?'http://127.0.0.1:0':'http://127.0.0.1:' + (Number(port) === 65535 ? 65534 : Number(port) + 1),
        start: ['node', 'host.cjs', '{port}'] }
    }
  };
  if (controlled && streamFixture) {
    profile.planningAgent='fixture';
    profile.agents.fixture={role:'planner',command:process.execPath,readOnly:true,
      args:[require.resolve('./verify-discussion.cjs'),'--fixture',root],timeoutMs:60000};
  }
  if (board) {
    requireThat(!controlled, 'Board acceptance requires a real developer CLI');
    evolved.tasks[0].execution = { mode: 'manual' };
    // Replace the simulated second writer with a second browser context.
    evolved.cases[1].steps.splice(3, 1, ...[
      {action:'reload'}, {action:'text',testId:'current',value:'当前模式：所有告警'},
      {action:'select',testId:'mode',value:'local'}, {action:'click',testId:'save'},
      {action:'text',testId:'state',value:'已保存'}, {action:'text',testId:'current',value:'当前模式：仅本地告警'}
    ].map(step => ({...step, client:'secondary'})));
    evolved.cases[1].steps.push({action:'value',testId:'mode',value:'local'});
    evolved.cases[0].steps.push({action:'value',testId:'mode',value:'all'});
    evolved.behaviors[0].risks=['persistence'];
    evolved.behaviors[1].risks=['conflict'];
    profile.planningAgent='lead';
    profile.agents.lead={provider:agent,role:'planner',args:['--skip-git-repo-check']};
    profile.requiredChecks = ['build','functional','qa','review'];
    const settings = require('../workflow-config.cjs');
    settings.manage(profile,{patch:{usage:{compactEdits:true},repair:{maxRounds:1}},
      revision:settings.manage(profile).revision,apply:true});
    profile.qaAgent = 'independent-qa';
    profile.agents[profile.qaAgent] = {provider:agent, role:'qa'};
    profile.maxRepairs = 1;
    profile.serviceRetries = 1;
    profile.maxMinutes = 12;
  }
  if(modelCenter)Object.assign(profile,{modelCenter:true,state:path.join(root,'state')});
  fs.writeFileSync(config, JSON.stringify(profile, null, 2));
  const cli = path.join(__dirname, '../cli.cjs');
  const address = JSON.parse(execFileSync(process.execPath, [cli, 'up', '-c', config], { encoding: 'utf8' }));
  try {
    const client = new Client(address.mcp, address.instance);
    const { draftId } = await client.call('create_draft', { draft: evolved });
    return { ...address, config, agent, draftId, url: address.panel + '/?draft=' + draftId };
  } catch (error) {
    execFileSync(process.execPath, [cli, 'down', '-c', config]);
    throw error;
  }
}
if (require.main === module) {
  const { values } = parseArgs({ options: { port: { type: 'string' }, agent: { type: 'string' } } });
  pilot(values).then(result => {
    console.log('执行器 ' + result.agent + (result.agent === 'demo' ? '（本地模拟）' : '（确认开工后将实际使用模型额度）'));
    console.log('开工单 ' + result.url + '\nMCP ' + result.mcp + '\n配置 ' + result.config);
    console.log('停止命令 npm run delivery -- down -c "' + result.config + '"');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { pilot };
