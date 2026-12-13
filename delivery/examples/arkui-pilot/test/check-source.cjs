const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const bundle = 'com.example.deliverypilot';
const page = 'pages/Settings';
const api = 18;

function checkModule({ name, type, mainElement, abilities, pages }) {
  assert.equal(name, 'entry');
  assert.equal(type, 'entry');
  assert.equal(mainElement, 'EntryAbility');
  assert.equal(pages, '$profile:main_pages');
  assert.ok(abilities.some(item => item.name === mainElement && item.srcEntry === './ets/entryability/EntryAbility.ets'),
    'EntryAbility 与入口源文件不匹配');
}

// The pilot deliberately uses the JSON subset of JSON5. No project dependencies are required.
function checkSource(root = process.cwd()) {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const json = file => {
    try { return JSON.parse(read(file)); }
    catch (error) { throw new Error(file + ' 需为有效 JSON，' + error.message); }
  };
  const profile = json('build-profile.json5');
  const product = profile.app.products.find(item => item.name === 'default');
  assert.equal(product?.runtimeOS, 'OpenHarmony');
  for (const key of ['compileSdkVersion', 'targetSdkVersion', 'compatibleSdkVersion']) {
    assert.equal(product[key], api, key + ' 应为 API ' + api);
  }
  assert.deepEqual(profile.app.signingConfigs ?? [], [], '离线试点不允许 signingConfigs');
  assert.ok(profile.app.products.every(item => !Object.hasOwn(item, 'signingConfig')), '离线试点不允许产品签名');
  assert.ok(profile.modules.some(item => item.name === 'entry' && item.srcPath === './entry'), '缺少 entry 模块');
  for (const file of ['oh-package.json5', 'entry/oh-package.json5', 'hvigor/hvigor-config.json5']) {
    const config = json(file);
    for (const key of ['dependencies', 'devDependencies']) {
      assert.deepEqual(config[key] ?? {}, {}, file + ' 离线试点只使用 SDK 自带依赖');
    }
  }
  assert.equal(json('AppScope/app.json5').app.bundleName, bundle);
  assert.equal(json('entry/build-profile.json5').apiType, 'stageMode');
  checkModule(json('entry/src/main/module.json5').module);
  assert.ok(json('entry/src/main/resources/base/profile/main_pages.json').src.includes(page), '未注册设置页');
  const ability = read('entry/src/main/ets/entryability/EntryAbility.ets');
  assert.match(ability, /\.loadContent\(\s*['"]pages\/Settings['"]\s*\)/, 'EntryAbility 未加载设置页');
  const settings = read('entry/src/main/ets/pages/Settings.ets');
  assert.match(settings, /@Entry\b/);
  assert.match(settings, /@Component\b/);
  assert.match(settings, /\bstruct\s+Settings\b/);
  const ids = [...settings.matchAll(/\.id\(\s*['"]([^'"]+)['"]\s*\)/g)].map(match => match[1]);
  for (const id of ['current-mode', 'mode-off', 'mode-all', 'save-state']) {
    assert.equal(ids.filter(value => value === id).length, 1, '应有唯一的控件标识 ' + id);
  }
}

if (require.main === module) {
  checkSource();
  console.log('OpenHarmony API 18 试点规范检查通过，已核对工程配置、入口、页面注册和控件标识。未进行设备测试。');
}

module.exports = { checkSource, checkModule, bundle, page, api };
