// OpenHarmony UITest. The trusted project configuration chooses the device and app.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { requireThat } = require('./protocol.cjs');
const { runProcess } = require('./jobs.cjs');
const { journal, captureDevicePng } = require('./verify/steps.cjs');
const { caseRecord, validateNative, normalized } = require('./blackbox.cjs');

function locate(tree, id) {
  const stack = [{ node: tree }];
  let match;
  while (stack.length) {
    const { node, hidden } = stack.pop();
    const a = node?.attributes;
    // API 18 emits an empty opacity on its synthetic root. Only an explicit
    // zero hides descendants. Number('') would hide the entire real device.
    const opacity = String(a?.opacity ?? '').trim();
    const invisible = hidden || ['false', '0'].includes(String(a?.visible)) ||
      ['hidden', 'none', 'invisible', 'gone'].includes(String(a?.visibility).toLowerCase()) ||
      (opacity !== '' && Number(opacity) === 0);
    if (a && (a.id === id || a.key === id)) {
      // A hidden duplicate still makes a control ID ambiguous.
      if (match) return { reason: '发现多个同 ID 控件' };
      const bounds = /^\[(-?\d+),\s*(-?\d+)\]\[(-?\d+),\s*(-?\d+)\]$/.exec(String(a.bounds))?.slice(1).map(Number);
      if (!invisible && bounds?.every(Number.isSafeInteger) && bounds[2] > bounds[0] && bounds[3] > bounds[1] &&
          bounds[2] > 0 && bounds[3] > 0) {
        const flag = value => ['true','false'].includes(String(value)) ? String(value) === 'true' : undefined;
        const masked = flag(a.password) || /password/i.test(a.type);
        match = { bounds, masked, text: masked ? undefined : a.text, value: masked ? undefined : a.value ?? a.text,
          type: String(a.type || '').slice(0, 64), enabled: flag(a.enabled), clickable: flag(a.clickable),
          checked: flag(a.checked), selected: flag(a.selected) };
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
    requireThat(result.code === 0 && !/\[(?:Fail|Error)\]|\berror:|\bfailed\b|permission denied|not supported|unknown command|invalid argument/i.test(result.stdout + result.stderr),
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
      let tree;
      try { tree = JSON.parse(fs.readFileSync(local, 'utf8')); }
      catch { throw new Error('设备控件树解析失败'); }
      requireThat(tree && (tree.attributes || Array.isArray(tree.children)), '无效的设备控件树');
      return { ...locate(tree, testId), snapshotId: filename };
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
    if (step.action === 'back') {
      await hdc('shell','uitest','uiInput','keyEvent','Back');
      return { observed: '已返回' };
    }
    let observed, detail;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (attempt) await delay(350, undefined, { signal: context.signal });
      const found = await snapshot(step.testId);
      const { bounds, snapshotId, type, enabled, checked, selected, clickable } = found;
      if (!bounds) { observed = found.reason; detail = undefined; continue; }
      detail = { bounds, control: { unique: true, visible: true, snapshotId, type, enabled, checked, selected, clickable } };
      if (['text','value','checked','enabled','selected'].includes(step.action)) {
        if (found.masked && ['text','value'].includes(step.action)) {
          throw Object.assign(new Error('密码字段不可作为值断言'), { masked: true, assertion: true, detail });
        }
        const value = found[step.action];
        if (value != null && String(value) === step.value) return { observed: String(value), ...detail };
        observed = value ?? '控件缺少对应属性';
      } else if (step.action === 'visible') {
        return { observed: '唯一可见', ...detail };
      } else {
        if (enabled === false || (step.action === 'click' && clickable === false)) { observed = '控件不可操作'; continue; }
        const [x1, y1, x2, y2] = bounds;
        const x = String(Math.floor((Math.max(0, x1) + x2) / 2));
        const y = String(Math.floor((Math.max(0, y1) + y2) / 2));
        if (step.action === 'scroll') {
          const delta = Math.floor((y2 - Math.max(0, y1)) / 4) * (step.direction === 'up' ? -1 : 1);
          requireThat(delta, '滚动区域过小');
          await hdc('shell','uitest','uiInput','swipe',x,String(+y + delta),x,String(+y - delta),'500');
          return { observed: '已滑动', ...detail };
        }
        if (step.action === 'fill') {
          try { await hdc('shell','uitest','uiInput','inputText',x,y,step.value); }
          catch { throw new Error('输入失败，请检查设备的 inputText 支持'); }
          return { observed: '已输入', ...detail };
        }
        await hdc('shell','uitest','uiInput','click',x,y);
        return { observed: '已点击', ...detail };
      }
    }
    throw Object.assign(new Error('设备页面断言未通过'), { assertion: true, observed, detail,
      category: /未找到|同 ID|缺少对应属性/.test(observed) ? 'CONTROL_MAPPING' : 'ASSERTION' });
  }

  async function deviceLogs(trail) {
    // Keep only process-scoped HiLog timestamps, severity and domain. Never
    // persist potentially sensitive message bodies from the board.
    try {
      const pid = (await hdc('shell', 'pidof', bundle)).trim();
      if (!/^[1-9][0-9]{0,8}$/.test(pid)) throw new Error();
      // Diagnostic messages can legitimately contain "error" and "failed".
      // Check the transport separately, then retain only this PID's headers.
      const result = await execute('hdc', ['-t',target,'shell','hilog','-P',pid,'-z','40'],
        { ...context, timeout: 5000, maxCapture: 65536 });
      if (result.code !== 0) throw new Error();
      const lines = result.stdout;
      let count = 0;
      for (const line of lines.split('\n').slice(-60)) {
        const prefix = /^\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s+(\d+)\s+\d+\s+[DIWFE]\s+[A-Fa-f0-9]+(?=\/|:|\s|$)/.exec(line);
        if (prefix && prefix[1] === pid) {
          trail.log('HiLog ' + prefix[0]);
          count++;
        }
      }
      if (!count) trail.log('HiLog 无可核验的本进程记录，已保留 UITest 操作日志');
    } catch { trail.log('HiLog 不可用，已保留 UITest 操作日志'); }
  }

  for (const test of tests.map(normalized)) {
    const record = caseRecord(test, 'uitest/steps', artifacts);
    const trail = journal(test, context, artifacts,
      context.evidence !== null ? () => captureDevicePng(target, output, context, execute) : undefined);
    await trail.initial();
    let row;
    try {
      for (const [index, step] of test.steps.entries()) {
        context.signal.throwIfAborted();
        trail.begin(index);
        record.record(await trail.end(await check(step)));
      }
      row = record.pass();
    } catch (error) {
      context.signal.throwIfAborted();
      await trail.failed(error);
      row = record.fail(error, !error.assertion);
      if (!error.assertion) {
        cases.push(trail.finish(row));
        for (const other of tests.slice(cases.length)) cases.push({ id: other.id, status: 'NOT_RUN' });
        return { status: 'UNAVAILABLE', cases, summary: row.summary };
      }
    }
    if (context.evidence !== null) await deviceLogs(trail);
    cases.push(trail.finish(row));
  }
  const status = ['FAIL','NOT_RUN','BLOCK'].find(status => cases.some(row => row.status === status)) || 'PASS';
  return { status, cases };
}

module.exports = { runCases, validateNative, locate };
