const { caseRecord } = require('../delivery/blackbox.cjs');
const { artifacts } = require('../delivery/protocol.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function traceFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-traces-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return artifacts(root);
}

function passingCase(test, store, route = '/') {
  const recorder = caseRecord(test, 'web/steps', store);
  for (const step of test.steps) {
    const observed = step.action === 'visible' ? '唯一可见' :
      step.action === 'response' ? 'HTTP ' + step.status + (step.field ? ' · ' + step.field + '=' + step.value : '') : step.value;
    recorder.record({ observed, path: route });
  }
  return recorder.pass();
}

module.exports = { passingCase, traceFixture };
