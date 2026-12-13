const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Capture the OS high-water mark for this particular command. Measuring the
// parent Node script would only account for launching the compiler.
function measureHvigor(run, node, args, options) {
  const darwin = process.platform === 'darwin';
  assert.ok(darwin || process.platform === 'linux', '离线构建测量需要 macOS 或 Linux 的 /usr/bin/time');
  const file = path.join(options.env.HOME, 'hvigor-time.txt');
  const format = darwin ? ['-l'] : ['-f', '%M'];
  const start = performance.now();
  run('/usr/bin/time', [...format, '-o', file, node, ...args], options);
  const durationMs = performance.now() - start;
  const raw = fs.readFileSync(file, 'utf8');
  // Darwin reports bytes. GNU time reports KiB.
  const peakRssMiB = darwin ? Number(raw.match(/(\d+)\s+maximum resident set size/)?.[1]) / 1048576
    : Number(raw.trim()) / 1024;
  assert.ok(Number.isFinite(peakRssMiB) && peakRssMiB > 0, '缺少 Hvigor 进程内存测量');
  return { durationMs, peakRssMiB };
}

module.exports = { measureHvigor };
