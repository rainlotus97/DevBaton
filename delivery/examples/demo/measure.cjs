// Trusted demo probe. Its working directory is the clean Git checkout under test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Script } = require('node:vm');

function checkProject(iteration) {
  // Compile without executing the server or opening a listening socket.
  new Script(fs.readFileSync('host.cjs', 'utf8'), { filename: 'host.cjs#' + iteration });
  const options = JSON.parse(fs.readFileSync('delivery-options.json', 'utf8'));
  assert.ok(options && typeof options === 'object' && !Array.isArray(options), 'delivery-options.json 需要配置对象');
  for (const key of ['sendRevision', 'checkRevision']) {
    assert.equal(typeof options[key], 'boolean', key + ' 必须是布尔值');
  }
  for (const key of Object.keys(options)) {
    assert.ok(['sendRevision', 'checkRevision', 'deliveryNote'].includes(key), '未知配置项 ' + key);
  }
  if (Object.hasOwn(options, 'deliveryNote')) {
    assert.ok(typeof options.deliveryNote === 'string' && options.deliveryNote.trim(), 'deliveryNote 需要非空文本');
  }
}

const [mode, output] = process.argv.slice(2);
if (mode === 'standards') {
  checkProject(1);
  console.log('host.cjs 语法及 delivery-options.json 配置约定检查通过');
} else if (mode === 'measure' && output) {
  const iterations = 100;
  const start = performance.now();
  for (let n = 1; n <= iterations; n++) checkProject(n);
  const durationMs = performance.now() - start;
  const peakRssMiB = process.resourceUsage().maxRSS / 1024;
  assert.ok(durationMs > 0 && peakRssMiB > 0, '无法取得耗时或峰值 RSS');
  const report = {
    workload: '循环读取并编译 host.cjs，读取、解析并校验 delivery-options.json',
    iterations, durationMs, peakRssMiB, node: process.version, platform: process.platform, arch: process.arch
  };
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'metrics.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report));
} else {
  throw new Error('用法为 node measure.cjs standards 或 node measure.cjs measure <输出目录>');
}
