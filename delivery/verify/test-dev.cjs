'use strict';

const ALLOWED_TEST_PATTERNS = [
  /^tests?\//i,
  /^e2e\//i,
  /^__tests__\//i,
  /\.test\.[jt]sx?$/i,
  /\.spec\.[jt]sx?$/i,
  /\.e2e\.[jt]sx?$/i,
];

function normalizePosix(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function isAllowedTestPath(relPath) {
  const clean = normalizePosix(relPath);
  if (!clean || clean.startsWith('/') || clean.split('/').some((p) => !p || p === '.' || p === '..')) {
    return false;
  }
  return ALLOWED_TEST_PATTERNS.some((re) => re.test(clean));
}

function validateTestDevWriteScope(changedFiles = []) {
  const rejected = [];
  const accepted = [];
  for (const file of changedFiles) {
    if (isAllowedTestPath(file)) accepted.push(normalizePosix(file));
    else rejected.push(normalizePosix(file));
  }
  return {
    ok: rejected.length === 0,
    accepted,
    rejected,
    summary: rejected.length
      ? `test-dev write scope violation: ${rejected.join(', ')}`
      : `All ${accepted.length} files within test scope`,
  };
}

const TEST_SCRIPT_SIGNALS = [
  /SyntaxError:/i,
  /Cannot find module/i,
  /ERR_MODULE_NOT_FOUND/i,
  /strict mode violation/i,
  /resolved to \d+ elements/i,
  /Invalid selector/i,
  /Test file .* failed to load/i,
];

const ENV_SIGNALS = [
  /ECONNREFUSED/i,
  /ERR_CONNECTION_REFUSED/i,
  /ETIMEDOUT/i,
  /ENOTFOUND/i,
  /DEVICE_UNAVAILABLE/i,
];

function classifyTestFailure(failure = {}) {
  if (failure.failureKind && ['test_script', 'app_bug', 'environment', 'baseline', 'locator', 'flaky'].includes(failure.failureKind)) {
    return { kind: failure.failureKind, reason: failure.summary || 'explicit' };
  }
  if (failure.category === 'HEALTH_SCREEN') {
    return {kind:'screen',reason:'持续黑白屏且目标被遮挡，请先检查截图、遮罩与渲染环境。'};
  }
  if (failure.control?.unique && ['text','value','checked','enabled','selected'].includes(failure.action)
      && failure.observed != null && failure.expected !== failure.observed) {
    return {kind:'assertion_dispute',reason:'已定位唯一控件，实际值与预期不符。请核对获批用例、测试数据和应用状态后再派发。'};
  }
  const blob = [failure.summary, failure.observed, failure.message, failure.error]
    .filter((v) => typeof v === 'string' && v)
    .join('\n');

  if (failure.timeout && !failure.expected) {
    return { kind: 'environment', reason: 'timeout without assertion mismatch' };
  }
  if (ENV_SIGNALS.some((re) => re.test(blob))) {
    return { kind: 'environment', reason: 'environment connectivity or device issue' };
  }
  if (TEST_SCRIPT_SIGNALS.some((re) => re.test(blob))) {
    return { kind: 'test_script', reason: 'test script syntax, import, or selector defect' };
  }
  if (/未找到|不可见|同 ID|not found|multiple matches|locator|选择器|找不到/i.test(blob))
    return {kind:'locator',reason:'请核对页面、控件树和定位映射'};
  if (/baseline|pixel|DPR|font|像素|尺寸|字体|基准|截图/i.test(blob))
    return {kind:'baseline',reason:'请核对尺寸、字体、主题、状态及设计基准'};
  if (/flaky|偶发|不稳定/i.test(blob))return {kind:'flaky',reason:'同一候选结果不稳定'};
  if ((failure.expected!==undefined && failure.observed!==undefined && failure.expected!==failure.observed) ||
      /expected .+(?:got|received)|断言不符|业务断言失败/i.test(blob))
    return { kind:'app_bug', reason:'application behavior or assertion mismatch' };
  return {kind:'unknown',reason:'缺少确定性断言，请核对证据'};
}

module.exports = {
  isAllowedTestPath,
  validateTestDevWriteScope,
  classifyTestFailure,
};
