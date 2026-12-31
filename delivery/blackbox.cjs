// Shared by draft validation, imported case libraries, and both UI executors.
const { isRecord, requireThat, artifactRef, hash, revisionFor, SHA, HASH } = require('./protocol.cjs');

const controls = ['visible', 'text', 'value', 'checked', 'enabled', 'selected'];
const common = {
  click: ['testId'], fill: ['testId','value'], scroll: ['testId','direction'], back: [], relaunch: [],
  ...Object.fromEntries(controls.map(action => [action, action === 'visible' ? ['testId'] : ['testId', 'value']]))
};
const aliases = { assertVisible:'visible', assertText:'text', assertValue:'value', assertChecked:'checked',
  assertEnabled:'enabled', assertSelected:'selected' };

// Normalize copies only. The signed plan and revision must retain the original vocabulary.
function normalizeStep(input) {
  if (!isRecord(input)) return input;
  const step = { ...input };
  if (typeof step.action === 'string' && Object.hasOwn(aliases, step.action)) step.action = aliases[step.action];
  if (step.action === 'open') step.action = 'path' in step ? 'go' : 'click';
  if ('target' in step && !('testId' in step)) {
    step.testId = step.target;
    delete step.target;
  }
  if ('expected' in step && !('value' in step) && controls.includes(step.action)) {
    step.value = step.expected;
    delete step.expected;
  }
  if (['checked','enabled','selected'].includes(step.action) && typeof step.value === 'boolean') step.value = String(step.value);
  return step;
}
function normalized(test) { return { ...test, steps: test.steps.map(normalizeStep) }; }
const web = {
  ...common, go: ['path'], reload: [], select: ['testId', 'value'],
  response: ['path', 'method', 'status', 'field', 'value', 'body']
};
const native = common;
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
  const pending = new Set();
  let asserted = false;
  for (const [index, raw] of steps.entries()) {
    const step = normalizeStep(raw);
    const expect = (condition, message) => requireThat(condition, name + ' 第 ' + (index + 1) + ' 步，' + message);
    expect(isRecord(step) && typeof step.action === 'string' && Object.hasOwn(actions, step.action), '未支持的页面操作');
    const keys = actions[step.action];
    expect(!Object.hasOwn(step, 'command') && !Object.hasOwn(step, 'script'), '用例不能指定脚本或命令');
    expect(Object.keys(step).every(key => key === 'action' || key === 'client' || keys.includes(key)), '包含未支持的参数');
    const client = step.client ?? 'main';
    if ('client' in step) {
      expect(actions === web && typeof step.client === 'string' && /^(main|secondary)$/.test(step.client), '客户端仅支持 Web main 或 secondary');
    }
    if (step.action === 'scroll') expect(['up','down'].includes(step.direction), '请指定滚动方向 up 或 down');
    if (['checked','enabled','selected'].includes(step.action)) expect(['true','false'].includes(step.value), '预期必须是布尔值');
    if (step.action === 'fill' && actions === native) expect(typeof step.value === 'string' && /^[a-zA-Z0-9_一-鿿][a-zA-Z0-9._@一-鿿-]{0,255}$/u.test(step.value), '设备输入含不支持的字符');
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
      if (method === 'PATCH') pending.add(client);
      continue;
    }
    if (keys.includes('value')) expect(typeof step.value === 'string' && step.value.length <= 8192, '请填写预期或输入内容');
    if (step.action === 'text') expect(step.value.trim(), '请明确预期文字，仅检查可见性请用 visible');
    if (controls.includes(step.action)) { pending.delete(client); asserted = true; }
    else pending.add(client);
  }
  requireThat(asserted && !pending.size, name + ' 最后一次操作后必须有真实页面断言，接口响应不能替代页面结果');
}

const validateWeb = test => validate(test, web);
const validateNative = test => validate(test, native);

function brief(value, limit = 160) {
  const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ');
  return text.length <= limit ? text : text.slice(0, limit - 1) + '…';
}

function expected(step) {
  if (controls.includes(step.action) && step.action !== 'visible') return brief(step.value);
  if (step.action === 'response') return 'HTTP ' + step.status + (step.field ? ' · ' + step.field + '=' + brief(step.value) : '');
  return ({ visible: '唯一可见', click: '可点击', select: '可选择', fill: '可输入',
    scroll: step.direction === 'up' ? '向上滚动' : '向下滚动', back: '返回上一页', go: '页面打开', reload: '页面刷新', relaunch: '应用重启' })[step.action];
}

// A contract is deliberately separate from validateWeb. It has no screen,
// accepts one read-only operation per case and never proves a control action.
function validateContract(test) {
  const step = test?.steps?.[0];
  requireThat(test?.contractOnly === true && test.check === 'functional' && Array.isArray(test.steps) &&
    test.steps.length === 1 && step?.action === 'response' && (step.method === undefined || step.method === 'GET') &&
    Object.keys(step).every(k => ['action','method','path','status','field','value'].includes(k)) &&
    stable(step.path) && /^\/(?!\/)/.test(step.path) && !/[\\?#%]/.test(step.path) &&
    new URL(step.path,'http://localhost').pathname === step.path &&
    Number.isInteger(step.status) && step.status >= 200 && step.status < 300 &&
    stable(step.field) && (step.value === null || ['string','boolean'].includes(typeof step.value) ||
      Number.isFinite(step.value)), '纯接口用例须指定单个本地 GET、成功状态码和响应字段值');
  return step;
}

function contractLog(assertion) {
  const {id, candidateSha, requestHash, httpStatus, bodyHash, observed, at} = assertion;
  return {id, candidateSha, requestHash, httpStatus, bodyHash, observed, at};
}

function validContract(test,row,platform,red=false) {
  const step = validateContract(test);
  const a = row.lastAssertion;
  const status = red ? 'FAIL' : 'PASS';
  return platform === 'web' && row.id === test.id && row.status === status &&
    row.capture?.status === 'contract' && !row.frames && row.steps === 1 && row.assertions === 1 &&
    (!red || (row.category === 'ASSERTION' && !row.timeout && row.step === 1)) &&
    a.id === test.id && a.step === 1 && a.status === status && a.action === 'response' && a.method === 'GET' &&
    a.httpStatus === step.status && a.requestHash === revisionFor(step) && a.expected === revisionFor(step.value) &&
    HASH.test(a.bodyHash) && HASH.test(a.observed) && (a.observed !== a.expected) === red &&
    SHA.test(a.candidateSha) && a.candidateSha === row.capture.candidateSha && Number.isFinite(Date.parse(a.at)) &&
    Number.isFinite(a.durationMs) && a.durationMs >= 0 &&
    artifactRef(row.trace).type === 'api/steps' && row.trace.sha256 === revisionFor([a]) &&
    artifactRef(row.log).type === 'test/log' && row.log.sha256 === revisionFor(contractLog(a));
}

function validBlackboxEvidence(test, row, platform) {
  try {
    if (test.contractOnly === true) return validContract(test,row,platform);
    if (!['web', 'arkui'].includes(platform)) return false;
    (platform === 'web' ? validateWeb : validateNative)(test);
    test = normalized(test);
    const count = test.steps.filter(step => controls.includes(step.action)).length;
    const index = test.steps.findLastIndex(step => controls.includes(step.action));
    const step = test.steps[index];
    const last = row.lastAssertion;
    return row.id === test.id && row.status === 'PASS' && row.steps === test.steps.length && row.assertions === count &&
      artifactRef(row.trace).type === (platform === 'web' ? 'web/steps' : 'uitest/steps') &&
      last.step === index + 1 && last.client === step.client && last.action === step.action && last.testId === step.testId &&
      last.expected === expected(step) && last.observed === last.expected &&
      (step.action === 'visible' || step.value === last.expected || last.valueHash === hash(step.value));
  } catch { return false; }
}

// Compare the actual sequence, including intermediate assertions, without
// exposing values entered into controls or URLs with query strings.
function checkedTrace(test, row, platform, artifacts, candidateSha, red = false) {
  if (test.contractOnly === true) {
    requireThat(validContract(test,row,platform,red) && (!candidateSha || row.capture.candidateSha === candidateSha),
      '接口契约回执与用例或候选版本不符');
    const rows = JSON.parse(artifacts.get(row.trace));
    requireThat(revisionFor(rows) === row.trace.sha256 && hash(artifacts.get(row.log)) === row.log.sha256,
      '接口契约留证不完整');
    return rows;
  }
  if (red) {
    requireThat(row.id === test.id && row.status === 'FAIL' && row.category === 'ASSERTION' && !row.timeout &&
      row.capture?.status === 'captured' && Number.isInteger(row.step) && row.step > 0 && row.step <= test.steps.length &&
      row.steps === row.step - 1 && artifactRef(row.trace).type === (platform === 'web' ? 'web/steps' : 'uitest/steps'),
      '基线没有可复核的失败断言');
  } else requireThat(validBlackboxEvidence(test, row, platform), '缺少用例断言');
  test = normalized(test);
  const rows = JSON.parse(artifacts.get(row.trace));
  requireThat(Array.isArray(rows) && rows.length === (red ? row.step : test.steps.length), '步骤记录不完整');
  const snapshots = new Set();
  if (row.capture) {
    requireThat(!candidateSha || row.capture.candidateSha === candidateSha, '步骤证据版本不匹配');
    requireThat(artifactRef(row.log).type === 'test/log' && artifacts.get(row.log).length, '缺少操作日志');
    requireThat(Array.isArray(row.frames) && row.frames.length <= rows.length + 1 &&
      row.frames.every(ref => artifactRef(ref).type === 'image/png' &&
        artifacts.get(ref).subarray(0, 8).toString('hex') === '89504e470d0a1a0a'), '缺少截图');
    requireThat((row.capture.status === 'captured' && row.capture.initial === 0 && row.frames.length) ||
      (platform === 'arkui' && row.capture.status === 'unavailable' && row.capture.reason &&
       row.capture.code === 'SCREENSHOT_UNAVAILABLE'), '截图证据无效');
  }
  for (const [index, step] of test.steps.slice(0, rows.length).entries()) {
    const result = rows[index];
    const failure = red && index === rows.length - 1;
    requireThat(result.step === index + 1 && result.status === (failure ? 'FAIL' : 'PASS') && result.testId === step.testId &&
      result.client === step.client && result.action === step.action && result.expected === brief(expected(step)), '步骤与用例不一致');
    if (row.capture) {
      requireThat(Number.isFinite(result.durationMs) && result.durationMs >= 0 && result.at, '步骤时间无效');
      if (result.frame != null) requireThat(Number.isInteger(result.frame) && row.frames[result.frame], '截图引用无效');
      if (step.testId) {
        const { control, bounds } = result;
        requireThat(control?.unique === true && control.visible === true &&
          bounds?.length === 4 && bounds.every(Number.isFinite) && bounds[2] > bounds[0] && bounds[3] > bounds[1],
          '缺少唯一可见控件的实际快照');
        if (platform === 'arkui') {
          requireThat(stable(control.snapshotId) && !snapshots.has(control.snapshotId), '设备控件快照重复或缺失');
          snapshots.add(control.snapshotId);
        }
        if (['checked','enabled','selected'].includes(step.action))
          requireThat(String(control[step.action]) === result.observed, '控件属性与断言不一致');
      }
      if (row.capture.status === 'captured' && (controls.includes(step.action) || index === rows.length - 1))
        requireThat(result.frame != null, '关键步骤缺少截图');
    }
    if (failure) {
      const mismatch = controls.includes(step.action) && step.action !== 'visible';
      // Redirects, permission failures, throttling and service errors do not
      // establish a failing product assertion. A field mismatch must refer to
      // the exact field observed by the approved response step.
      const response = step.action === 'response' && typeof result.observed === 'string' &&
        ((/^HTTP 2\d{2}$/.test(result.observed) && result.observed !== 'HTTP ' + step.status) ||
          (step.status >= 200 && step.status < 300 && step.field &&
            result.observed.startsWith('HTTP ' + step.status + ' · ' + step.field + '=')));
      requireThat((mismatch || response) && result.observed != null && result.observed !== '[已隐藏]' &&
        result.expected !== result.observed && row.observed === result.observed && row.expected === result.expected &&
        row.frame === result.frame && row.action === result.action && row.testId === result.testId, '基线未记录实际值差异');
      continue;
    }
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
  test = normalized(test);
  const history = [];
  let lastAssertion;
  let assertions = 0;
  function entry(detail = {}) {
    const index = history.length;
    const step = test.steps[index];
    const { observed, masked, bounds } = detail;
    return { step: index + 1, action: step.action, testId: step.testId, client: step.client,
      at: detail.at, durationMs: detail.durationMs, frame: detail.frame, control: detail.control,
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
        if(row.control?.publicDescription)lastAssertion.publicDescription=row.control.publicDescription;
        for (const key of ['bounds','frame','control','durationMs','at']) delete lastAssertion[key];
      }
      history.push({ ...row, status: 'PASS' });
    },
    pass() {
      requireThat(assertions && history.length === test.steps.length, '缺少实际页面断言');
      return report('PASS', history);
    },
    fail(error, unavailable = false) {
      const status = unavailable ? 'NOT_RUN' : 'FAIL';
      const row = entry({ ...error.detail, observed: error.observed ?? error.message, masked: error.masked });
      const summary = unavailable ? brief(error.message, 300) : brief('第 ' + row.step + ' 步 ' + row.action +
        (row.testId ? ' · ' + row.testId : '') + '，预期「' + row.expected + '」，实际「' + row.observed + '」', 500);
      const timeout = error.name === 'TimeoutError';
      return { ...report(status, [...history, { ...row, status }]), ...row, summary,
        category: error.category || (unavailable ? 'DEVICE_UNAVAILABLE' : timeout ? 'STEP_TIMEOUT' : 'ASSERTION'),
        ...(timeout ? { timeout: true } : {}) };
    }
  };
}

module.exports = { validateContract, contractLog, controls, normalized, validateWeb, validateNative, isBlackbox, validBlackboxEvidence, checkedTrace, routeKey, brief, caseRecord };
