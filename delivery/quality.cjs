const fs = require('node:fs');
const path = require('node:path');
const { artifactRef, existingInside, isRecord, requireThat } = require('./protocol.cjs');

const measures = {
  standards: { label: '规范' },
  performance: { label: '耗时', metric: 'durationMs', limit: 'maxDurationMs', unit: 'ms' },
  memory: { label: '峰值 RSS', metric: 'peakRssMiB', limit: 'maxRssMiB', unit: 'MiB' }
};
const positive = value => Number.isFinite(value) && value > 0;

function validateQuality(spec, name) {
  const expect = (valid, message) => requireThat(valid, name + ': ' + message);
  expect(isRecord(spec) && spec.mode === 'quality' && typeof spec.kind === 'string' &&
    Object.hasOwn(measures, spec.kind), 'expected quality kind standards, performance or memory');
  const { limit } = measures[spec.kind];
  const validCommand = args => Array.isArray(args) && args.length &&
    args.every(arg => typeof arg === 'string' && !arg.includes('\0')) && args[0].trim();
  expect(validCommand(spec.command), 'expected a nonempty command array');
  if (spec.baselineCommand !== undefined) {
    expect(spec.kind === 'standards' && validCommand(spec.baselineCommand) &&
      spec.command.some(arg => arg.includes('{baseSha}')), 'expected a baseline command for range-based standards');
  }
  if (spec.timeoutMs !== undefined) expect(Number.isSafeInteger(spec.timeoutMs) && spec.timeoutMs > 0 &&
    spec.timeoutMs <= 2147483647, 'invalid timeoutMs');
  if (limit) expect(positive(spec[limit]), 'expected a positive ' + limit);
  if (spec.kind === 'memory' || spec.report !== undefined) {
    expect(limit && typeof spec.report === 'string' && !/[\\:\x00-\x1f]/.test(spec.report) &&
      spec.report.split('/').every(part => part && part !== '.' && part !== '..'), 'expected a relative metrics report path');
    expect(spec.command.some(arg => arg.includes('{output}')), 'report command must include {output}');
  }
  for (const key of Object.keys(spec)) {
    expect(['mode', 'kind', 'command', 'baselineCommand', 'timeoutMs', 'report', limit].includes(key), 'unexpected quality option ' + key);
  }
}

// Used at the receiving gate as well. A bare PASS cannot attest to a measurement.
function validQualityEvidence(spec, row) {
  try {
    validateQuality(spec, row?.check);
    const { metric, limit } = measures[spec.kind];
    if (row.status !== 'PASS' || row.kind !== spec.kind || row.metrics?.exitCode !== 0 ||
        !positive(row.metrics.elapsedMs) || row.source !== (spec.report ? 'report' : 'command')) return false;
    if (artifactRef(row.log).type !== 'test/log') return false;
    if (spec.report && artifactRef(row.report).type !== 'quality/report') return false;
    if (!metric) return true;
    return row.limits?.[limit] === spec[limit] && positive(row.metrics[metric]) && row.metrics[metric] <= spec[limit] &&
      (spec.report !== undefined || row.metrics.durationMs === row.metrics.elapsedMs);
  } catch { return false; }
}

function readReport(output, relative) {
  requireThat(fs.lstatSync(output).isDirectory(), 'Expected a local metrics directory');
  const filename = existingInside(output, relative);
  const meta = fs.lstatSync(filename);
  requireThat(filename === path.join(fs.realpathSync(output), relative) && meta.isFile() && meta.nlink === 1 &&
    meta.size <= 1024 * 1024, 'Expected a regular metrics file of at most 1 MiB');
  return fs.readFileSync(filename);
}

async function quality(spec, name, context, output, artifacts, execute) {
  validateQuality(spec, name);
  const { label, metric, limit, unit } = measures[spec.kind];
  const source = spec.report ? 'report' : 'command';
  const limits = limit ? { [limit]: spec[limit] } : {};
  // Never accept an old report, even when a run is retried with the same key.
  const directory = fs.mkdtempSync(path.join(output, 'sample-'));
  const started = performance.now();
  let command;
  let failure;
  try {
    const baseline = spec.baselineCommand && context.baseSha && context.baseSha === context.candidateSha;
    command = await execute(baseline ? spec.baselineCommand : spec.command, { ...context, timeout: spec.timeoutMs }, { output: directory, baseSha: context.baseSha });
  } catch (error) {
    if (context.signal.aborted) throw error;
    command = error;
    failure = error.message;
  }
  const elapsedMs = performance.now() - started;
  const exitCode = failure ? null : command.code;
  const metrics = { exitCode, elapsedMs };
  const log = artifacts.put('test/log', Buffer.from([
    name + ' · ' + spec.kind, 'exitCode=' + exitCode, 'elapsedMs=' + elapsedMs,
    failure || '', 'stdout:', command.stdout || '', 'stderr:', command.stderr || ''
  ].join('\n')));
  const details = { kind: spec.kind, source, metrics, limits, log };
  if (failure || !Number.isInteger(exitCode) || !positive(elapsedMs)) {
    const category = /timed out/i.test(failure) ? 'ENVIRONMENT_TIMEOUT' : 'EXECUTOR_UNAVAILABLE';
    return { ...details, status: 'UNAVAILABLE', category, summary: failure || '检查进程异常终止' };
  }
  let reportError;
  let reportFailed = false;
  if (spec.report) {
    try {
      const bytes = readReport(directory, spec.report);
      details.report = artifacts.put('quality/report', bytes);
      const report = JSON.parse(bytes.toString('utf8'));
      requireThat(isRecord(report) && positive(report[metric]), '需要有效的正数 ' + metric);
      requireThat(report.status === undefined || ['PASS', 'FAIL'].includes(report.status), '无法确认报告状态');
      if(isRecord(report.workload)) {
        details.workload=Object.fromEntries(['scenario','scope','runtime','platform','arch','iterations']
          .filter(k=>typeof report.workload[k]==='string' || Number.isSafeInteger(report.workload[k]))
          .map(k=>[k,typeof report.workload[k]==='string'?report.workload[k].slice(0,120):report.workload[k]]));
      }
      metrics[metric] = report[metric];
      reportFailed = report.status === 'FAIL';
    } catch (error) {
      reportError = error.code === 'ENOENT' ? '缺少本次报告 ' + spec.report : '检查报告无效，' + error.message;
    }
  } else if (metric) metrics[metric] = elapsedMs;
  if (exitCode !== 0) {
    return { ...details, status: 'FAIL', category: 'QUALITY_COMMAND_FAILED',
      summary: label + '检查命令退出码为 ' + exitCode + (reportError ? '，' + reportError : '') };
  }
  if (reportError) return { ...details, status: 'UNAVAILABLE', category: 'INVALID_QUALITY_REPORT', summary: reportError };
  if (!metric) return { ...details, status: 'PASS', summary: '规范检查通过，退出码 0' };
  const measured = metrics[metric];
  const exceeds = measured > spec[limit];
  const subject = spec.kind === 'memory' ? label : (spec.report ? '场景耗时' : '命令耗时');
  const category = exceeds ? 'BUDGET_EXCEEDED' : reportFailed ? 'QUALITY_REPORT_FAILED' : null;
  const rounded = Number(measured.toPrecision(6));
  const display = (rounded > spec[limit]) === exceeds ? rounded : measured;
  return { ...details, status: category ? 'FAIL' : 'PASS', ...(category ? { category } : {}),
    summary: (reportFailed ? '项目报告未通过，' : '') + subject + ' ' + display + ' ' + unit +
      (exceeds ? '，超出上限 ' : '，上限 ') + spec[limit] + ' ' + unit };
}

module.exports = { quality, validateQuality, validQualityEvidence };
