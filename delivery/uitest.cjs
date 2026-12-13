// OpenHarmony UITest. The trusted project configuration chooses the device and app.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { requireThat } = require('./protocol.cjs');
const { runProcess } = require('./jobs.cjs');
const { caseRecord, validateNative } = require('./blackbox.cjs');

function locate(tree, id) {
  const stack = [{ node: tree }];
  let match;
  while (stack.length) {
    const { node, hidden } = stack.pop();
    const a = node?.attributes;
    const invisible = hidden || ['false', '0'].includes(String(a?.visible)) ||
      ['hidden', 'none', 'invisible', 'gone'].includes(String(a?.visibility).toLowerCase()) || Number(a?.opacity) === 0;
    if (a && (a.id === id || a.key === id)) {
      // A hidden duplicate still makes a control ID ambiguous.
      if (match) return { reason: '发现多个同 ID 控件' };
      const bounds = /^\[(-?\d+),\s*(-?\d+)\]\[(-?\d+),\s*(-?\d+)\]$/.exec(String(a.bounds))?.slice(1).map(Number);
      if (!invisible && bounds?.every(Number.isSafeInteger) && bounds[2] > bounds[0] && bounds[3] > bounds[1] &&
          bounds[2] > 0 && bounds[3] > 0) {
        match = { text: a.text, bounds, enabled: String(a.enabled) !== 'false' && String(a.clickable) !== 'false' };
      } else match = { reason: '控件不可见或无有效边界' };
    }
    if (Array.isArray(node?.children)) for (const child of node.children) stack.push({ node: child, hidden: invisible });
  }
  return match || { reason: '未找到控件' };
}

async function runCases(target, bundle, ability, tests, context, output, artifacts, execute = runProcess) {
  requireThat(target && target !== 'unconfigured' && /^[a-zA-Z0-9.:_-]+$/.test(target) &&
    [bundle, ability].every(name => typeof name === 'string' && /^[a-zA-Z0-9_.]+$/.test(name)), '请指定设备和应用');
  requireThat(tests.length, '未指定 ArkUI 用例');
  tests.forEach(validateNative);
  const cases = [];
  async function hdc(...args) {
    const result = await execute('hdc', ['-t', target, ...args], { ...context, timeout: 15000, maxCapture: 4096 });
    requireThat(result.code === 0 && !/\[Fail\]|\berror:|\bfailed\b/i.test(result.stdout + result.stderr),
      (result.stderr || result.stdout || 'hdc 调用失败').slice(0, 300));
    return result.stdout;
  }
  async function snapshot(testId) {
    // A new pathname for every read prevents an earlier dump from satisfying a
    // later assertion if the device reports success without writing a new tree.
    const filename = 'uiforge-' + randomUUID() + '.json';
    const local = path.join(output, filename), remote = '/data/local/tmp/' + filename;
    try {
      await hdc('shell', 'uitest', 'dumpLayout', '-b', bundle, '-p', remote);
      await hdc('file', 'recv', remote, local);
      const stat = fs.lstatSync(local);
      requireThat(stat.isFile() && stat.size < 16 * 1024 * 1024, '设备控件树无效或过大');
      return locate(JSON.parse(fs.readFileSync(local, 'utf8')), testId);
    } finally {
      fs.rmSync(local, { force: true });
      await hdc('shell', 'rm', '-f', remote).catch(() => {});
    }
  }
  async function check(step) {
    if (step.action === 'relaunch') {
      for (const args of [['force-stop', bundle], ['start', '-a', ability, '-b', bundle]]) {
        requireThat(/success/i.test(await hdc('shell', 'aa', ...args)), '应用重启未得到确认');
      }
      return { observed: '应用已重启' };
    }
    let observed;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (attempt) await delay(350, undefined, { signal: context.signal });
      const found = await snapshot(step.testId);
      const bounds = found.bounds;
      if (!bounds) { observed = found.reason; continue; }
      if (step.action === 'text') {
        if (found.text === step.value) return { observed: found.text, bounds };
        observed = found.text ?? '控件无文字';
      } else if (step.action === 'click') {
        if (!found.enabled) { observed = '控件不可点击'; continue; }
        const [x1, y1, x2, y2] = bounds;
        await hdc('shell', 'uitest', 'uiInput', 'click', String(Math.floor((Math.max(0, x1) + x2) / 2)),
          String(Math.floor((Math.max(0, y1) + y2) / 2)));
        return { observed: '已点击', bounds };
      } else return { observed: '唯一可见', bounds };
    }
    throw Object.assign(new Error('设备页面断言未通过'), { assertion: true, observed });
  }
  for (const test of tests) {
    const record = caseRecord(test, 'uitest/steps', artifacts);
    try {
      for (const step of test.steps) {
        context.signal.throwIfAborted();
        record.record(await check(step));
      }
      cases.push(record.pass());
    } catch (error) {
      context.signal.throwIfAborted();
      const row = record.fail(error, !error.assertion);
      cases.push(row);
      if (!error.assertion) {
        for (const other of tests.slice(cases.length)) cases.push({ id: other.id, status: 'NOT_RUN' });
        return { status: 'UNAVAILABLE', cases, summary: row.summary };
      }
    }
  }
  return { status: cases.every(row => row.status === 'PASS') ? 'PASS' : 'FAIL', cases };
}

module.exports = { runCases, validateNative, locate };
