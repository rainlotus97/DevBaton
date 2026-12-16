'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { requireThat, hash } = require('../protocol.cjs');
const { decodePng } = require('../../packages/verifier/png-diff.js');
const { controls } = require('../blackbox.cjs');
const jobs = require('../jobs.cjs');

// Only the device's own screenCap diagnostic can establish lack of permission.
// Transfer failures, stale files and corrupt image data are collection failures.
async function captureDevicePng(target, output, context, execute = jobs.runProcess) {
  requireThat(target && /^[a-zA-Z0-9.:_-]+$/.test(target), '未指定截图设备');
  const name = 'devbaton-' + randomUUID() + '.png';
  const local = path.join(output, name);
  const remote = '/data/local/tmp/' + name;
  async function hdc(...args) {
    return execute('hdc', ['-t', target, ...args], { ...context, timeout: 15000, maxCapture: 4096 });
  }
  try {
    const capture = await hdc('shell', 'uitest', 'screenCap', '-p', remote);
    const message = [capture.stdout, capture.stderr].join(' ').trim();
    if (/permission denied|no permission|permission (?:is )?(?:not granted|required)|screen\s*cap(?:ture)? (?:is )?(?:disabled|unsupported|not supported)|无截图权限|禁止截屏/i.test(message)) {
      throw Object.assign(new Error(message.slice(0, 240)), { code: 'SCREENSHOT_UNAVAILABLE' });
    }
    requireThat(capture.code === 0 && !/\[fail\]|error:|\bfailed\b/i.test(message), 'screenCap 未成功');
    const transfer = await hdc('file', 'recv', remote, local);
    const stat = fs.lstatSync(local, { throwIfNoEntry: false });
    requireThat(transfer.code === 0 && stat?.isFile() && stat.size < 32 * 1024 * 1024, '截图文件接收失败');
    const bytes = fs.readFileSync(local);
    decodePng(bytes);
    return bytes;
  } finally {
    fs.rmSync(local, { force: true });
    await hdc('shell', 'rm', '-f', remote).catch(() => {});
  }
}

function blockCase(artifacts, candidateSha, caseId, category, reason) {
  return { id: caseId, status: 'BLOCK', category, summary: reason,
    blockProof: artifacts.put('test/block', { caseId, candidateSha, reason, category }) };
}

// Store only sanitized operation events, never raw DOM dumps, form input,
// network payloads, or device log lines from other processes.
function journal(test, context, artifacts, screenshot) {
  const frames = [], logs = [];
  const capture = { status: 'captured', candidateSha: context.candidateSha };
  const policy = context.evidence || {};
  const all = policy.screenshots === 'all';
  let start, at, index;
  function log(message, essential = false) {
    if (essential || logs.length < 1000) logs.push(new Date().toISOString() + ' ' + message);
  }
  async function frame() {
    if (!screenshot || capture.status !== 'captured') return;
    try {
      const bytes = await screenshot();
      requireThat(bytes?.length && bytes.length <= 32 * 1024 * 1024, '截图过大或为空');
      const digest = hash(bytes);
      let n = frames.findIndex(ref => ref.sha256 === digest);
      if (n < 0) n = frames.push(artifacts.put('image/png', bytes)) - 1;
      return n;
    } catch (error) {
      context.signal.throwIfAborted();
      if (error.code === 'SCREENSHOT_UNAVAILABLE') {
        Object.assign(capture, { status: 'unavailable', reason: error.message, code: error.code });
      } else {
        Object.assign(capture, { status: 'error', reason: '截图采集或校验失败', code: 'CAPTURE_ERROR' });
      }
      log(capture.code + ' ' + capture.reason);
    }
  }
  async function end(detail = {}, failed = false, inspect) {
    const step = test.steps[index];
    const next = test.steps[index + 1];
    const durationMs = Math.round(performance.now() - start);
    // Observe short-lived feedback before waiting for an image transfer.
    const immediateAssertion = next && controls.includes(next.action) && next.client === step.client;
    const checkpoint = failed || all || !next || controls.includes(step.action) ||
      ['go','reload','relaunch','back'].includes(step.action) || !immediateAssertion;
    const captured = checkpoint ? await frame() : undefined;
    if (inspect && captured != null) {
      await inspect(artifacts.get(frames[captured]), screenshot, log);
    }
    log([index + 1, step.client || 'main', step.action, step.testId || '', failed ? 'FAIL' : 'OK', durationMs + 'ms'].join(' '), true);
    return { ...detail, durationMs, at, frame: captured };
  }
  return {
    log,
    async initial() { capture.initial = await frame(); },
    begin(n) { index = n; start = performance.now(); at = new Date().toISOString(); },
    end,
    async failed(error) { error.detail = await end(error.detail, true); },
    finish(row) {
      const warnings = require('./assets.cjs').audit(test).warnings;
      if (warnings.length) row.scriptWarnings = warnings;
      if (screenshot) {
        Object.assign(row, { capture, frames });
        if (capture.status === 'error' && row.status === 'PASS') {
          Object.assign(row, { status: 'NOT_RUN', summary: capture.reason, category: capture.code });
        }
        if (capture.status === 'unavailable' && row.status === 'PASS') {
          if (policy.screenshotUnavailable === 'block') {
            Object.assign(row, blockCase(artifacts, context.candidateSha, row.id, capture.code, capture.reason));
          } else row.summary = '无截图 · 已核验控件断言和操作日志 · ' + capture.reason;
        }
      }
      row.log = artifacts.put('test/log', Buffer.from(logs.join('\n')));
      return row;
    }
  };
}

module.exports = { captureDevicePng, blockCase, journal };
