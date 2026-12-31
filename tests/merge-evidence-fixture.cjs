'use strict';

const { createHash } = require('node:crypto');
const { evidence, revisionFor } = require('../delivery/protocol.cjs');
const { caseRecord } = require('../delivery/blackbox.cjs');
const { runBuiltinVisualGate } = require('../delivery/verify/visual-gate.cjs');
const { proof } = require('../delivery/merge-checks.cjs');
const { encodePng } = require('../packages/verifier/png-diff.js');
const { traceFixture } = require('./delivery-trace-fixture.cjs');

function installEvidence(t, run) {
  const store = traceFixture(t);
  const { baseSha } = run.baseline;
  const test = { id: 'button', check: 'functional', owner:'T01', expected: 'ready',
    steps: [{ action: 'text', testId: 'submit', value: 'ready' }] };
  run.baseline.cases = [test, { id: 'layout', check: 'visual', owner: 'T01', expected: 'same' }];
  const spec = { mode: 'visual', theme: 'light', maxDiffPercent: 1 };
  const checks = { visual: spec, functional: { mode: 'web' } };
  const bounds = { x: 0, y: 0, width: 16, height: 16 };
  const irJson = { root: { id: 'button', type: 'Box', layout: { boundingBox: bounds } } };
  const snapshot = { platform: 'web', theme: 'light', stateName: 'default',
    nodes: { button: { id: 'button', bounds, visible: true } } };
  const truthPng = encodePng(16, 16, Buffer.alloc(16 * 16 * 4, 255));
  const baseline = { ir: store.put('ir2/document', irJson), truth: store.put('image/png', truthPng) };
  const pin = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  Object.assign(run, { mergeVerification: true, requiredChecks: Object.keys(checks), platform: 'web',
    revision: revisionFor(run.baseline), planHash: revisionFor([run.id, checks]), round: 1,
    visualBaselines: { visual: { ir: pin(store.get(baseline.ir)), truth: pin(truthPng) } } });
  const requests = [];
  run.stageAttempts = [true, false].map(red => {
    const candidateSha = red ? baseSha : run.candidateSha;
    const req = { candidateSha, baseSha, jobKey: red ? 'red' : 'green', runId: run.id, revision: run.revision,
      platform: run.platform, cases: red ? [test] : run.baseline.cases,
      mergeVerification: { planHash: run.planHash, round: 1, stage: red ? 'red' : 'green' } };
    requests.push(req);
    const record = caseRecord(test, 'web/steps', store);
    const detail = { control: { unique: true, visible: true }, bounds: [0,0,16,16], frame: 0,
      durationMs: 5, at: new Date().toISOString() };
    if (!red) record.record({ ...detail, observed: 'ready' });
    const item = red ? record.fail({ detail, observed: 'pending' }) : record.pass();
    Object.assign(item, { capture: { candidateSha, initial: 0, status: 'captured' },
      frames: [baseline.truth], log: store.put('test/log', Buffer.from('submit')) });
    const rows = [evidence(req, 'functional', item.status, { cases: [item] })];
    if (!red) {
      const result = runBuiltinVisualGate({ ...spec, irJson, snapshot, truthPng, actualPng: truthPng,
        artifacts: store, cases: [run.baseline.cases[1]] });
      rows.push(evidence(req, 'visual', result.status, { ...result, baseline }));
      run.evidence = structuredClone(rows);
    }
    return { jobId: req.jobKey, round: 1, stage: red ? 'tdd-red' : 'test', candidateSha, status: item.status,
      result: { status: item.status, checks: rows, mergeProof: proof(req, rows) } };
  });
  return { checks, store, requests };
}

module.exports = { installEvidence };
