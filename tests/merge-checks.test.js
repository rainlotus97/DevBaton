'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { proof, evaluate } = require('../delivery/merge-checks.cjs');
const { encodePng } = require('../packages/verifier/png-diff.js');
const { installEvidence } = require('./merge-evidence-fixture.cjs');

function fixture(t, options) {
  const run = { id: 'merge-test', baseline: { baseSha: 'a'.repeat(40) }, candidateSha: 'b'.repeat(40) };
  const { checks, store, requests } = installEvidence(t, run, options);
  const config = { checks };
  const read = () => evaluate(config, run, store);
  assert.equal(read().eligible, true);
  function update(index) {
    const { result } = run.stageAttempts[index];
    result.mergeProof = proof(requests[index], result.checks);
    if (index) run.evidence = structuredClone(result.checks);
  }
  return { read, run, config, store, update };
}

for (const [reason, change] of Object.entries({
  'missing pre-development baseline': r => r.stageAttempts.shift(),
  'a repair failure presented as red': r => r.stageAttempts[0].stage = 'test',
  'base already passing': r => r.stageAttempts[0].status = 'PASS',
  'canceled measurement': r => r.stageAttempts[0].stopped = true,
  'wrong round': r => r.round++,
  'wrong plan': r => r.planHash = 'c'.repeat(64),
  'stale candidate': r => r.candidateSha = 'd'.repeat(40),
  'stale base': r => r.baseline.baseSha = 'e'.repeat(40),
  'another platform': r => r.platform = 'arkui',
  'substituted approved step': r => r.baseline.cases[0].steps[0].value = 'other',
  'missing green receipt': r => delete r.stageAttempts[1].result.mergeProof,
  'an old green followed by a failure': r => r.stageAttempts.push({ ...r.stageAttempts[1], status:'FAIL' }),
  'legacy history with PASS labels': r => { delete r.mergeVerification; r.mergeChecks = { eligible: true }; },
  'unconfigured visual check': r => r.requiredChecks.pop(),
  'one missing state': (r,c) => { c.checks.dark = { mode: 'visual' }; r.requiredChecks.push('dark'); },
  'different baseline': r => r.visualBaselines.visual.truth = 'c'.repeat(40),
  'light screenshot submitted as dark': (r,c) => c.checks.visual.theme = 'dark',
  'unverified command labeled visual': (r,c) => c.checks.visual.mode = 'command',
  'duplicate receipt': r => r.evidence.push(r.evidence[1]),
  'a waived case': r => r.evidence[0].cases[0].status = 'BLOCK'
})) test('merge refuses ' + reason, t => {
  const { run, config, read } = fixture(t);
  change(run, config);
  assert.equal(read().eligible, false);
});

test('an infrastructure failure, missing attachment or failed operation cannot supply red', t => {
  const { run, read, update } = fixture(t);
  const check = run.stageAttempts[0].result.checks[0];
  const original = check.cases[0];
  for (const overrides of [{ timeout: true }, { category: 'DEVICE_UNAVAILABLE' }, { frames: [] },
    { log: null }, { action: 'click' }, { observed:'ready' }, { step:0 }, { capture: { status: 'unavailable' } }]) {
    check.cases = [{ ...original, ...overrides }];
    update(0);
    const result = read();
    assert.equal(result.visual.status, 'PASS');
    assert.equal(result.tdd.status, 'FAIL');
    assert.equal(result.eligible, false);
  }
});

test('an attested PASS with changed pixels or a false summary fails re-comparison independently of TDD', t => {
  const { run, read, update, store } = fixture(t);
  const visual = run.stageAttempts[1].result.checks[1];
  visual.visualDiff.diffPercent = 0.5;
  update(1);
  assert.equal(read().visual.status, 'FAIL');
  visual.visualDiff.diffPercent = 0;
  const pixels = Buffer.alloc(16*16*4,255);
  for(let i=0;i<pixels.length;i+=4) pixels.fill(0,i,i+3);
  visual.images.actual = store.put('image/png', encodePng(16,16,pixels));
  visual.visualDiff.actualSha = visual.images.actual.sha256;
  update(1);
  const result = read();
  assert.equal(result.tdd.status, 'PASS');
  assert.equal(result.visual.status, 'FAIL');
  assert.equal(result.eligible, false);
});

test('external comparisons must identify the requested theme and state', t => {
  const { run, config, update, read, store } = fixture(t, {state:'open'});
  const visual = run.stageAttempts[1].result.checks[1];
  Object.assign(config.checks.visual, { verifier: 'external.cjs', state: 'open' });
  function report(metadata) {
    visual.report = store.put('visual/report', { status: 'PASS', ...metadata });
    update(1);
    return read();
  }
  for (const metadata of [{}, { state: 'open' }, { theme: 'light' },
    { state: 'open', theme: 'dark' }, { state: 'closed', theme: 'light' }]) {
    assert.equal(report(metadata).eligible, false);
  }
  const good = report({ state: 'open', theme: 'light' });
  assert.equal(good.eligible, true);
  assert.equal(good.visual.comparisons[0].theme, 'light');
});
