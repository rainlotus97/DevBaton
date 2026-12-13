// Shared by draft validation, imported case libraries, and both UI executors.
const { isRecord, requireThat, artifactRef, hash } = require('./protocol.cjs');

const controls = ['visible', 'text', 'value'];
const web = {
  go: ['path'], reload: [], click: ['testId'], fill: ['testId', 'value'], select: ['testId', 'value'],
  text: ['testId', 'value'], value: ['testId', 'value'], visible: ['testId'],
  response: ['path', 'method', 'status', 'field', 'value', 'body']
};
const native = { click: ['testId'], text: ['testId', 'value'], visible: ['testId'], relaunch: [] };
const stable = value => typeof value === 'string' && value.trim() === value && value.length > 0 &&
  value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);

function isBlackbox(spec, platform) {
  return !spec?.installOnly && (platform === 'web' ? spec?.mode === 'web'
    : platform === 'arkui' && spec?.mode === 'arkui' && spec.uiTest === true);
}

function validate(test, actions) {
  const name = test?.id || '用例';
  const steps = test?.steps;
  requireThat(Array.isArray(steps) && steps.length && steps.length <= 150, name + ' 需要 1 到 150 步，包含页面断言');
  let asserted = false;
  for (const [index, step] of steps.entries()) {
    const expect = (condition, message) => requireThat(condition, name + ' 第 ' + (index + 1) + ' 步，' + message);
    expect(isRecord(step) && typeof step.action === 'string' && Object.hasOwn(actions, step.action), '未支持的页面操作');
    const keys = actions[step.action];
    expect(!Object.hasOwn(step, 'command') && !Object.hasOwn(step, 'script'), '用例不能指定脚本或命令');
    expect(Object.keys(step).every(key => key === 'action' || keys.includes(key)), '包含未支持的参数');
    if (keys.includes('testId')) expect(stable(step.testId), '请填写稳定的控件 ID');
    if (keys.includes('path')) expect(typeof step.path === 'string' && /^\/(?!\/)/.test(step.path) &&
      !/[\\\x00-\x1f]/.test(step.path) && step.path.length <= 2048, '请使用站内相对路径');
    if (step.action === 'response') {
      const { method = 'GET' } = step;
      expect(['GET', 'PATCH'].includes(method), '仅支持 GET 或 PATCH');
      expect(Number.isInteger(step.status) && step.status >= 100 && step.status < 600, '请填写 HTTP 状态码');
      expect(!Object.hasOwn(step, 'body') || method === 'PATCH', 'GET 不能携带请求体');
      if (Object.hasOwn(step, 'field') || Object.hasOwn(step, 'value')) {
        expect(stable(step.field) && Object.hasOwn(step, 'value') &&
          (['string', 'boolean'].includes(typeof step.value) || Number.isFinite(step.value) || step.value === null),
          '请同时设置响应字段与预期标量值');
      }
      // A read-only API assertion may supplement a verified page. A mutation
      // requires a subsequent UI observation, just like a click or a reload.
      if (method === 'PATCH') asserted = false;
      continue;
    }
    if (keys.includes('value')) expect(typeof step.value === 'string' && step.value.length <= 8192, '请填写预期或输入内容');
    if (step.action === 'text') expect(step.value.trim(), '请明确预期文字，仅检查可见性请用 visible');
    asserted = controls.includes(step.action);
  }
  requireThat(asserted, name + ' 最后一次操作后必须有真实页面断言，接口响应不能替代页面结果');
}

const validateWeb = test => validate(test, web);
const validateNative = test => validate(test, native);

function brief(value, limit = 160) {
  const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ');
  return text.length <= limit ? text : text.slice(0, limit - 1) + '…';
}

function expected(step) {
  if (step.action === 'text' || step.action === 'value') return brief(step.value);
  if (step.action === 'response') return 'HTTP ' + step.status + (step.field ? ' · ' + step.field + '=' + brief(step.value) : '');
  return ({ visible: '唯一可见', click: '可点击', select: '可选择', fill: '可输入',
    go: '页面打开', reload: '页面刷新', relaunch: '应用重启' })[step.action];
}

function validBlackboxEvidence(test, row, platform) {
  try {
    if (!['web', 'arkui'].includes(platform)) return false;
    (platform === 'web' ? validateWeb : validateNative)(test);
    const count = test.steps.filter(step => controls.includes(step.action)).length;
    const index = test.steps.findLastIndex(step => controls.includes(step.action));
    const step = test.steps[index];
    const last = row.lastAssertion;
    return row.id === test.id && row.status === 'PASS' && row.steps === test.steps.length && row.assertions === count &&
      artifactRef(row.trace).type === (platform === 'web' ? 'web/steps' : 'uitest/steps') &&
      last.step === index + 1 && last.action === step.action && last.testId === step.testId &&
      last.expected === expected(step) && last.observed === last.expected &&
      (step.action === 'visible' || step.value === last.expected || last.valueHash === hash(step.value));
  } catch { return false; }
}

// Compare the actual sequence, including intermediate assertions, without
// exposing values entered into controls or URLs with query strings.
function checkedTrace(test, row, platform, artifacts) {
  requireThat(validBlackboxEvidence(test, row, platform), '缺少用例断言');
  const rows = JSON.parse(artifacts.get(row.trace));
  requireThat(Array.isArray(rows) && rows.length === test.steps.length, '步骤记录不完整');
  for (const [index, step] of test.steps.entries()) {
    const result = rows[index];
    requireThat(result.step === index + 1 && result.status === 'PASS' && result.testId === step.testId &&
      result.action === step.action && result.expected === brief(expected(step)), '步骤与用例不一致');
    if (controls.includes(step.action)) {
      requireThat(result.observed === result.expected && (step.action === 'visible' || step.value === result.expected ||
        result.valueHash === hash(step.value)), '步骤断言不一致');
    }
    if (step.action === 'response') requireThat(result.observed === result.expected, '响应断言不一致');
  }
  return rows;
}

function routeKey(route) {
  const path = new URL(route, 'https://local.invalid').pathname;
  return hash(path.replace(/\/+$/, '') || '/');
}

// Keep the full sequence out of result JSON and agent prompts. Never copy
// request bodies or user input from fill/select steps to traces or errors.
function caseRecord(test, type, artifacts) {
  const history = [];
  let lastAssertion;
  let assertions = 0;
  function entry(detail = {}) {
    const index = history.length;
    const step = test.steps[index];
    const { observed, masked, bounds } = detail;
    return { step: index + 1, action: step.action, testId: step.testId,
      ...(detail.path && controls.includes(step.action) ? { routeKey: routeKey(detail.path) } : {}),
      expected: masked ? '[已隐藏]' : brief(expected(step)),
      observed: masked ? '[已隐藏]' : observed !== undefined ? brief(observed) : undefined, bounds };
  }
  function report(status, rows) {
    return { id: test.id, status, steps: history.length, assertions, lastAssertion,
      trace: artifacts.put(type, rows) };
  }
  return {
    record(detail) {
      const row = entry(detail);
      if (controls.includes(row.action)) {
        const value = row.action === 'visible' ? '唯一可见' : test.steps[history.length].value;
        requireThat(detail.observed === value, '页面断言与实际值不一致');
        if (value !== row.observed) row.valueHash = hash(value);
        assertions++;
        lastAssertion = { ...row };
        delete lastAssertion.bounds;
      }
      history.push({ ...row, status: 'PASS' });
    },
    pass() {
      requireThat(assertions && history.length === test.steps.length, '缺少实际页面断言');
      return report('PASS', history);
    },
    fail(error, unavailable = false) {
      const status = unavailable ? 'NOT_RUN' : 'FAIL';
      const row = entry({ observed: error.observed ?? error.message, masked: error.masked });
      const summary = unavailable ? brief(error.message, 300) : brief('第 ' + row.step + ' 步 ' + row.action +
        (row.testId ? ' · ' + row.testId : '') + '，预期「' + row.expected + '」，实际「' + row.observed + '」', 500);
      const timeout = error.name === 'TimeoutError';
      return { ...report(status, [...history, { ...row, status }]), ...row, summary,
        category: unavailable ? 'DEVICE_UNAVAILABLE' : timeout ? 'STEP_TIMEOUT' : 'ASSERTION',
        ...(timeout ? { timeout: true } : {}) };
    }
  };
}

module.exports = { validateWeb, validateNative, isBlackbox, validBlackboxEvidence, checkedTrace, routeKey, brief, caseRecord };
