#!/usr/bin/env node
// Offline pilot. A dedicated Git repository pins the project, checks and UITest data.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { git } = require('../git.cjs');
const { VERSION, requireThat } = require('../protocol.cjs');
const { readLibrary } = require('../page-cases.cjs');
const { Client } = require('../mcp.cjs');

async function draft(config, baseSha) {
  const suite = await readLibrary(config, baseSha);
  const test = suite.cases.find(item => item.id === 'save-mode');
  requireThat(test, '缺少 save-mode 设备验收用例');
  return {
    version: VERSION, project: config.project, platform: 'arkui', baseSha, title: 'OpenHarmony · 告警设置与重启保存',
    behaviors: [{ id: 'persist-mode', requirement: '告警模式可以切换，退出后保留用户选择。',
      flow: '打开设置 → 关闭告警 → 开启全部告警 → 重新启动应用 → 核对保存结果。',
      api: { decision: 'none' }, ui: { kind: 'modify_page', route: 'pages/Settings' }, cases: [test.id] }],
    tasks: [{ id: 'settings', title: '验证设置页和本地存储', paths: ['entry/src/main/ets/pages/Settings.ets'],
      behaviors: ['persist-mode'], dependsOn: [] }],
    cases: [{ ...test, check: 'functional', owner: 'settings', pageSource: { ...suite.source, caseId: test.id } }]
  };
}

function cli(config, action) {
  return JSON.parse(execFileSync(process.execPath, [path.resolve(__dirname, '../cli.cjs'), action, '-c', config],
    { encoding: 'utf8', windowsHide: true }));
}

async function pilot(root, port) {
  const repo = path.join(root, 'project');
  const filename = path.join(root, 'project.json');
  if (!fs.existsSync(filename)) {
    requireThat(!fs.existsSync(repo), '目标项目已存在，请在不同的空目录初始化试点。');
    const source = path.join(__dirname, 'arkui-pilot');
    fs.cpSync(source, repo, { recursive: true, filter: file =>
      !['.git', '.hvigor', '.idea', 'build', 'oh_modules', 'local.properties', '.DS_Store'].includes(path.basename(file)) });
    await git(repo, ['init', '-b', 'main']);
    await git(repo, ['add', '.']);
    await git(repo, ['commit', '-m', 'OpenHarmony API 18 settings and UITest scenarios']);
    const config = {
      project: 'openharmony-settings', platform: 'arkui', profile: 'candidate', openHarmonyPilot: true,
      port: Number(port || 4188), state: './state', repo: './project',
      requiredChecks: ['standards', 'build', 'functional'],
      arkui: { device: 'unconfigured', bundle: 'com.example.deliverypilot', ability: 'EntryAbility',
        build: ['node', 'test/build-hap.cjs', '--offline', '{output}'],
        buildReport: 'build.json', hap: 'entry/build/default/outputs/default/entry-default-unsigned.hap' },
      testIds: { files: ['entry/src/main/ets/pages/Settings.ets'] },
      caseLibrary: { path: 'test/page-cases.json' },
      checks: { standards: { mode: 'quality', kind: 'standards', command: ['node', 'test/check-source.cjs'] },
        build: { mode: 'arkui-build' }, functional: { mode: 'arkui', uiTest: true } }
    };
    fs.writeFileSync(filename, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
  }
  const config = require('../server.cjs').parseConfig(filename);
  requireThat(config.openHarmonyPilot && config.profile === 'candidate' && config.arkui?.device === 'unconfigured',
    '离线试点仅支持本机未签名构建。设备验收请使用独立项目清单。');
  requireThat(!port || Number(port) === config.port, '试点已经配置端口 ' + config.port + '，请使用现有端口。');
  const address = cli(filename, 'up');
  const client = new Client(address.mcp, address.instance);
  const saved = (await client.call('list_drafts')).drafts;
  const draftId = saved[0]?.id || (await client.call('create_draft', { draft: await client.call('example_tasks') })).draftId;
  return { ...address, config: filename, draftId, url: address.panel + '/?draft=' + draftId };
}

if (require.main === module) {
  const { values } = parseArgs({ options: { port: { type: 'string' }, stop: { type: 'boolean' } } });
  const root = path.resolve(__dirname, '../../.delivery-state/openharmony');
  if (values.stop) {
    const file = path.join(root, 'project.json');
    if (fs.existsSync(file)) cli(file, 'down');
    console.log('OpenHarmony 试点已停止，保留项目和记录。');
  } else pilot(root, values.port).then(result => {
    const desktop = require('../desktop/endpoint.cjs');
    console.log('OpenHarmony 离线试点 ' + desktop.dashboard(result.config,result.panel) + new URL(result.url).search + '\n选择「去测试当前版本」→「运行测试」。未签名 HAP 仅供验证构建，无设备时页面验收会暂停。');
    console.log('接入桌面清单后使用 MCP ' + desktop.endpoint + '\n项目清单 ' + result.config + '\n停止 npm run stop:ohos');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { draft, pilot, cli };
