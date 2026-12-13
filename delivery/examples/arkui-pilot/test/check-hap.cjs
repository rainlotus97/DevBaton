const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { checkModule, bundle, page, api } = require('./check-source.cjs');

const hap = 'entry/build/default/outputs/default/entry-default-unsigned.hap';

function checkHap(filename) {
  const absolute = path.resolve(filename);
  const bytes = fs.readFileSync(absolute);
  function unzip(option, member) {
    const result = spawnSync('unzip', [option, absolute, ...(member ? [member] : [])],
      { timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'HAP 文件不完整或缺少 ' + (member || 'ZIP 数据') + ' ' + result.stderr.toString());
    return result.stdout;
  }
  unzip('-tq');
  const json = member => JSON.parse(unzip('-p', member).toString('utf8'));
  const manifest = json('module.json');
  const { app } = manifest;
  assert.equal(app.bundleName, bundle);
  assert.equal(app.compileSdkType, 'OpenHarmony');
  assert.equal(app.targetAPIVersion, api);
  assert.equal(app.minAPIVersion, api);
  checkModule(manifest.module);
  assert.equal(json('pack.info').summary.app.bundleName, bundle);
  assert.ok(json('resources/base/profile/main_pages.json').src.includes(page), 'HAP 中未注册设置页');
  assert.ok(unzip('-p', 'resources.index').length > 0, '缺少编译后的资源索引');
  const abc = unzip('-p', 'ets/modules.abc');
  assert.ok(abc.length > 20 && abc.subarray(0, 8).equals(Buffer.from('PANDA\0\0\0')) &&
    abc.readUInt32LE(16) === abc.length, 'ArkTS 字节码头或长度异常');
  return { hap, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    bundle, api, runtimeOS: app.compileSdkType, compileSdkVersion: app.compileSdkVersion,
    ability: manifest.module.mainElement, page, bytecodeBytes: abc.length };
}

if (require.main === module) console.log(JSON.stringify(checkHap(process.argv[2] || hap)));
module.exports = { checkHap, hap };
