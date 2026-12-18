'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { normalizePlanningProfile } = require('../delivery/specs/profile.cjs');
const { validateBaseline } = require('../delivery/requirements.cjs');
const { estimateTokenCost } = require('../delivery/runners/cost.cjs');
const { buildRunDigest } = require('../delivery/runners/digest.cjs');
const { SUPPORTED_FORGES, detectProvider } = require('../delivery/forges.cjs');
const { policyFor, formatBranchName } = require('../delivery/release-policy.cjs');
const { publicationBranch } = require('../delivery/publish.cjs');
const { PLATFORMS, VERSION } = require('../delivery/protocol.cjs');
const { getPlatformAdapter, listPlatforms } = require('../delivery/platforms/registry.cjs');
const { encodePng, decodePng, generateDiffPng } = require('../packages/verifier/png-diff.js');
const { runBuiltinVisualGate } = require('../delivery/verify/visual-gate.cjs');
const { roles, validateAgentRoles } = require('../delivery/agents.cjs');
const { isAllowedTestPath, validateTestDevWriteScope, classifyTestFailure } = require('../delivery/verify/test-dev.cjs');
const { routeFailures } = require('../delivery/repair-policy.cjs');

test('Phase 3.1: normalizePlanningProfile defaults and overrides', () => {
  const def = normalizePlanningProfile({});
  assert.equal(def.storyDepth, 'standard');
  assert.equal(def.autoCases, true);
  assert.deepEqual(def.defaultCasePriorities, ['L0', 'L1']);

  const compact = normalizePlanningProfile({ planning: { storyDepth: 'compact', autoCases: false, defaultCasePriorities: ['L0'] } });
  assert.equal(compact.includeArchitecture, false);
  assert.equal(compact.includeCodeDesign, false);
  assert.equal(compact.autoCases, false);
  assert.deepEqual(compact.defaultCasePriorities, ['L0']);
});

test('Phase 3.1: validateBaseline allows Story fields and serial DAG path sharing while blocking parallel overlap', () => {
  const baseSha = 'a'.repeat(40);
  const serialDraft = {
    version: VERSION,
    project: 'demo',
    platform: 'web',
    title: 'Serial DAG path test',
    baseSha,
    behaviors: [
      {
        id: 'B01',
        requirement: 'User can save settings',
        flow: 'Click save -> request -> show toast',
        architecture: 'Client state -> REST PUT',
        codeDesign: 'settings.ts + settingsStore.ts',
        flows: ['Normal: 200 OK', 'Exception: 500 toast'],
        edgeCases: 'Offline retry',
        cases: ['C01'],
        api: { decision: 'none', operations: [], enums: [] },
        ui: { kind: 'modify_page', route: '/settings', bindings: [] },
      },
    ],
    tasks: [
      { id: 'T01', title: 'Base settings UI', behaviors: ['B01'], paths: ['src/settings'], dependsOn: [] },
      { id: 'T02', title: 'Polish settings validation', behaviors: ['B01'], paths: ['src/settings'], dependsOn: ['T01'] },
    ],
    cases: [
      { id: 'C01', check: 'functional', owner: 'T01', expected: 'Settings saved toast visible', priority: 'L0', category: 'functional', verifyMode: 'auto_func' },
    ],
  };

  const res = validateBaseline(serialDraft);
  assert.deepEqual(res.order, ['T01', 'T02']);

  const parallelDraft = structuredClone(serialDraft);
  parallelDraft.tasks[1].dependsOn = [];
  assert.throws(() => validateBaseline(parallelDraft), /overlapping write ownership/);
});

test('Phase 3.2: estimateTokenCost & buildRunDigest summarize tokens, USD, and blockers', () => {
  const cost = estimateTokenCost({ input: 500000, output: 100000, cached: 100000 }, 'claude-sonnet-4');
  assert.equal(cost.total, 600000);
  assert.ok(cost.estimatedUsd > 2);

  const digest = buildRunDigest({
    id: 'run_123',
    phase: 'test',
    round: 2,
    baseline: { tasks: [{ id: 'T01' }, { id: 'T02' }] },
    units: { T01: { state: 'PASS' }, T02: { state: 'RUNNING' } },
    checks: [{ check: 'functional', status: 'FAIL', summary: 'Button disabled' }],
    tokenSummary: { input: 1000, output: 500, total: 1500 },
  }, { defaultAgent: 'gpt-5' });
  assert.equal(digest.tasksDone, 1);
  assert.equal(digest.tasksTotal, 2);
  assert.equal(digest.checksTotal, 1);
  assert.equal(digest.blockers[0], 'functional: Button disabled');
  assert.match(digest.headline, /tasks 1\/2/);
});

test('Phase 3.3: Gitee forge, configurable prMode/mergeMethod, and branchTemplate', () => {
  assert.ok(SUPPORTED_FORGES.includes('gitee'));
  assert.equal(detectProvider('https://gitee.com/team/app.git'), 'gitee');

  const policy = policyFor({
    target: 'dev',
    release: {
      provider: 'gitee',
      target: 'dev',
      prMode: 'ready_pr',
      mergeMethod: 'squash',
      branchTemplate: 'feat/{target}/{runId}',
      autoMerge: true,
    },
  });
  assert.equal(policy.provider, 'gitee');
  assert.equal(policy.prMode, 'ready_pr');
  assert.equal(policy.mergeMethod, 'squash');
  assert.equal(formatBranchName({ template: policy.branchTemplate, runId: 'r1', target: 'dev' }), 'feat/dev/r1');
  assert.equal(publicationBranch('r1', undefined), 'codex/r1');
  assert.equal(publicationBranch('r1', { round: 2, repairRound: 2 }, { release: { branchTemplate: 'fix/{runId}' } }), 'fix/r1-repair-2');
});

test('Phase 4.1: multi-platform adapters and expanded PLATFORMS list', () => {
  for (const name of ['web', 'arkui', 'android', 'ios', 'qt', 'generic']) {
    assert.ok(PLATFORMS.includes(name));
  }
  const web = getPlatformAdapter('web');
  const arkui = getPlatformAdapter('arkui');
  const backend = getPlatformAdapter('generic');
  assert.equal(web.uiDriver, 'playwright');
  assert.equal(arkui.supportsUiVisual, true);
  assert.equal(backend.supportsUiVisual, false);
  assert.ok(listPlatforms().length >= 6);
});

test('Phase 4.2: PNG encode/diff heatmap & runBuiltinVisualGate', () => {
  const w = 16;
  const h = 16;
  const solidBlue = new Uint8ClampedArray(w * h * 4);
  const changedRed = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    solidBlue[i * 4] = 10; solidBlue[i * 4 + 1] = 20; solidBlue[i * 4 + 2] = 200; solidBlue[i * 4 + 3] = 255;
    changedRed[i * 4] = i < 16 ? 250 : 10;
    changedRed[i * 4 + 1] = i < 16 ? 10 : 20;
    changedRed[i * 4 + 2] = i < 16 ? 10 : 200;
    changedRed[i * 4 + 3] = 255;
  }
  const truthBuf = encodePng(w, h, solidBlue);
  const decoded = decodePng(truthBuf);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);

  const sameGate = runBuiltinVisualGate({ truthPng: truthBuf, actualPng: truthBuf, maxDiffPercent: 1 });
  assert.equal(sameGate.status, 'PASS');
  assert.equal(sameGate.metrics.diffPercent, 0);

  const diffBuf = encodePng(w, h, changedRed);
  const heatmap = generateDiffPng(truthBuf, diffBuf, { pixelThreshold: 0.05 });
  assert.ok(heatmap.diffPixelCount === 16);
  assert.ok(Buffer.isBuffer(heatmap.diffPngBuffer));

  const failGate = runBuiltinVisualGate({ truthPng: truthBuf, actualPng: diffBuf, maxDiffPercent: 2 });
  assert.equal(failGate.status, 'FAIL');
  assert.ok(failGate.visualDiff.diffDataUrl.startsWith('data:image/png;base64,'));
});

test('Phase 4.3: test-dev role isolation, write scope, and failure triage', () => {
  assert.ok(roles.includes('test-dev'));
  validateAgentRoles({
    defaultAgent: 'codex-dev',
    testDevAgent: 'codex-test-dev',
    qaAgent: 'codex-qa',
    reviewAgent: 'codex-review',
    requiredChecks: ['qa', 'review'],
    agents: {
      'codex-dev': { readOnly: false },
      'codex-test-dev': { readOnly: false },
      'codex-qa': { readOnly: true },
      'codex-review': { readOnly: true },
    },
  });

  assert.equal(isAllowedTestPath('tests/login.spec.ts'), true);
  assert.equal(isAllowedTestPath('src/App.tsx'), false);
  const scope = validateTestDevWriteScope(['tests/a.test.js', 'src/index.ts']);
  assert.equal(scope.ok, false);
  assert.deepEqual(scope.rejected, ['src/index.ts']);

  assert.equal(classifyTestFailure({ summary: 'Error: strict mode violation: locator resolved to 2 elements' }).kind, 'test_script');
  assert.equal(classifyTestFailure({ summary: 'Expected text Save, got Cancel' }).kind, 'app_bug');
  assert.equal(classifyTestFailure({ summary: 'connect ECONNREFUSED 127.0.0.1:4000' }).kind, 'environment');

  const routed = routeFailures({
    units: { T01: { agent: 'codex-dev', state: 'PASS', previous: { agent: 'codex-dev' }, repairs: 0 } },
    order: ['T01'],
    requiredChecks: ['functional'],
    attempts: 1,
    deadline: Date.now() + 60_000,
    policy: { maxRepairs: 3, maxAttempts: 10 },
    baseline: {
      tasks: [{ id: 'T01', dependsOn: [] }],
      cases: [{ id: 'C01', owner: 'T01', check: 'functional' }],
    },
  }, 'test', {
    status: 'FAIL',
    checks: [{
      check: 'functional',
      status: 'FAIL',
      cases: [{ id: 'C01', status: 'FAIL', summary: 'SyntaxError: Unexpected token' }],
    }],
  });
  const t01Failure = routed.groups.get('T01');
  assert.ok(t01Failure);
  assert.equal(t01Failure.cases[0].failureKind, 'test_script');
  assert.equal(t01Failure.cases[0].ownerRole, 'test-dev');
});
