const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkSource } = require('./check-source.cjs');
const { checkHap, hap } = require('./check-hap.cjs');
const { measureHvigor } = require('./measure-hvigor.cjs');

const args = ['--mode', 'module', '-p', 'product=default', '-p', 'module=entry@default', 'assembleHap', '--no-daemon'];
const executable = name => process.platform === 'win32' ? name + '.exe' : name;

function discover(env = process.env) {
  const studio = env.DELIVERY_DEVECO_HOME || '/Applications/DevEco-Studio.app/Contents';
  const wrapper = env.DELIVERY_HVIGOR_JS || path.join(studio, 'tools/hvigor/bin/hvigorw.js');
  const tools = path.resolve(path.dirname(wrapper), path.basename(wrapper) === 'hvigor.js' ? '../..' : '..');
  const root = env.DELIVERY_OHOS_SDK || env.OHOS_BASE_SDK_HOME || path.join(os.homedir(), 'Library/OpenHarmony/Sdk');
  const sdk = path.resolve(path.basename(root) === '18' ? path.dirname(root) : root);
  const java = env.JAVA_HOME || path.join(studio, 'jbr/Contents/Home');
  const node = path.join(studio, 'tools/node/bin', executable('node'));
  return { tools, sdk, java, wrapper, node: fs.existsSync(node) ? node : process.execPath,
    devecoSdk: env.DEVECO_SDK_HOME || path.join(studio, 'sdk') };
}

function sdkProperties(dir, sdk) {
  const file = path.join(dir, 'local.properties');
  if (!fs.existsSync(file)) fs.writeFileSync(file, 'sdk.dir=' + sdk.replaceAll(path.sep, '/') + '\n', { flag: 'wx' });
}

function run(command, params, options = {}) {
  const result = spawnSync(command, params, { stdio: 'inherit', windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Hvigor 构建失败，退出状态 ' + (result.signal || result.status));
}

function buildOffline(output) {
  const { tools, sdk, java, node, devecoSdk } = discover();
  const cli = path.join(tools, 'hvigor/bin/hvigor.js');
  for (const file of [cli, path.join(tools, 'hvigor-ohos-plugin/package.json'),
    path.join(java, 'bin', executable('java')), path.join(sdk, '18/ets/oh-uni-package.json'),
    path.join(sdk, '18/toolchains/oh-uni-package.json')]) {
    assert.ok(fs.statSync(file, { throwIfNoEntry: false })?.isFile(), '缺少离线构建工具 ' + file);
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-ohos-'));
  try {
    const cwd = path.join(temp, 'pilot');
    // Only stage the pilot inputs. Never copy certificates, local.properties,
    // dependency caches, build outputs or device scripts from the checkout.
    for (const file of ['AppScope', 'entry/src/main', 'hvigor/hvigor-config.json5', 'build-profile.json5',
      'hvigorfile.ts', 'oh-package.json5', 'entry/build-profile.json5', 'entry/hvigorfile.ts', 'entry/oh-package.json5']) {
      fs.cpSync(file, path.join(cwd, file), { recursive: true, filter(source) {
        const stat = fs.lstatSync(source);
        assert.ok(stat.isDirectory() || stat.isFile(), '离线试点只接受普通文件和目录');
        return true;
      } });
    }
    checkSource(cwd);
    sdkProperties(cwd, sdk);
    // Use the installed CLI and plugins directly. The wrapper can bootstrap
    // pnpm over the network when the user cache is empty.
    const modules = path.join(temp, 'modules');
    fs.mkdirSync(path.join(modules, '@ohos'), { recursive: true });
    for (const name of ['hvigor', 'hvigor-ohos-plugin']) {
      fs.symlinkSync(path.join(tools, name), path.join(modules, '@ohos', name), 'junction');
    }
    const env = {
      HOME: temp, USERPROFILE: temp, JAVA_HOME: java, DEVECO_SDK_HOME: devecoSdk, OHOS_BASE_SDK_HOME: sdk,
      NODE_HOME: path.dirname(path.dirname(node)), NODE_PATH: [modules, path.join(tools, 'hvigor/node_modules')].join(path.delimiter),
      PATH: [path.join(java, 'bin'), path.dirname(node), process.env.PATH].join(path.delimiter),
      npm_config_offline: 'true', npm_config_audit: 'false', LANG: 'en_US.UTF-8'
    };
    for (const key of ['TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'ComSpec']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const { durationMs, peakRssMiB } = measureHvigor(run, node, [cli, ...args], { cwd, env });
    const built = path.join(cwd, hap);
    const report = { ...checkHap(built), durationMs, peakRssMiB, unsigned: true,
      workload: 'Hvigor 冷构建耗时和构建命令峰值 RSS，不含设备运行测试' };
    fs.mkdirSync(path.dirname(hap), { recursive: true });
    fs.copyFileSync(built, hap);
    if (output) {
      fs.mkdirSync(output, { recursive: true });
      fs.copyFileSync(built, path.join(output, path.basename(hap)), fs.constants.COPYFILE_EXCL);
      fs.writeFileSync(path.join(output, 'build.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    }
    console.log(JSON.stringify(report));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function buildForDevice() {
  const { wrapper, sdk } = discover();
  sdkProperties('.', sdk);
  run(process.execPath, [wrapper, ...args]);
  if (process.env.DELIVERY_PILOT_SIGN_STATE) require('./sign-pilot.cjs').sign();
}

if (require.main === module) {
  const [mode, output, extra] = process.argv.slice(2);
  if (mode === '--offline' && !extra) buildOffline(output);
  else if (mode === undefined) buildForDevice();
  else throw new Error('用法为 node test/build-hap.cjs [--offline [输出目录]]');
}

module.exports = { discover };
