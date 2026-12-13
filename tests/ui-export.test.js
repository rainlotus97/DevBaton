'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { exportUI } = require('../delivery/export-ui.cjs');
const { parseCases } = require('../delivery/page-cases.cjs');

const sample = require('../delivery/examples/ui-cases.json');
const web = require('../delivery/examples/demo/page-cases.json');
const native = require('../delivery/examples/arkui-pilot/test/page-cases.json');
const click = { action: 'click', testId: 'save' };
const visible = { action: 'visible', testId: 'save' };
const row = (steps, id = 'sample') => ({ id, expected: 'saved', steps });

test('one portable suite exports deterministic native code and actual page-case libraries without a workspace', () => {
  const original = JSON.stringify(sample);
  for (const target of ['web', 'arkui', 'ios', 'android']) {
    const result = exportUI({ target, cases: sample.cases });
    assert.deepEqual(result, exportUI({ target, cases: sample.cases }));
    if (target === 'ios' || target === 'android') {
      assert.equal(result.filename, 'DevBatonUITests.' + (target === 'ios' ? 'swift' : 'kt'));
      assert.match(result.source, /save-mode #1 visible.*\n.*save-mode #2 click.*\n.*save-mode #3 text/);
      assert.match(result.source, /"save_state".*"Saved"/);
    } else {
      assert.equal(result.mime, 'application/json');
      assert.deepEqual(parseCases(Buffer.from(result.source), target), sample.cases);
    }
  }
  assert.equal(JSON.stringify(sample), original);
});

test('native adapters enforce unique ID, check bounds, and assert exact text after relaunch', () => {
  const ios = exportUI({ target: 'ios', cases: native.cases }).source;
  assert.match(ios, /identifier == %@/);
  assert.match(ios, /matches\.count != 1/);
  assert.match(ios, /isHittable/);
  assert.match(ios, /intersects\(view\.frame\)/);
  assert.match(ios, /view\.label != expected/);
  assert.match(ios, /app\.terminate\(\)\s+app\.launch\(\)\s+try observe\(app, "save-mode #8 text"/);
  const android = exportUI({ target: 'android', cases: native.cases }).source;
  assert.match(android, /By\.pkg\(pkg\)\.res\(names\)/);
  assert.match(android, /Pattern\.quote\(id\)/);
  assert.match(android, /matches\.singleOrNull\(\)/);
  assert.match(android, /view\.visibleBounds\.isEmpty/);
  assert.match(android, /view\.text != expected/);
  assert.match(android, /FLAG_ACTIVITY_CLEAR_TASK/);
  assert.match(android, /launch\(\)\s+observe\("save-mode #8 text"/);
});

test('case identifiers, text, dollar interpolation, backslashes and line breaks stay data', () => {
  const steps = [{ action: 'text', testId: 'price"$x', value: '中文 🚢 \n" ${price} \\(swift)\u2028\u0000' }];
  for (const target of ['ios', 'android']) {
    const {source} = exportUI({target, cases:[row(steps,'mode-a'), row(steps,'mode.a')]});
    assert.match(source, /test_1_mode_a/);
    assert.match(source, /test_2_mode_a/);
    assert.ok(source.includes('中文 🚢 '));
    assert.ok(!source.includes('\u2028'));
    const literal = source.split('\n').find(line => line.includes('mode-a #1'));
    if (target === 'ios') {
      assert.ok(literal.includes('price\\"$x'));
      assert.ok(literal.includes('\\u{a}\\" ${price} \\\\(swift)\\u{2028}\\u{0}'));
    } else {
      assert.ok(literal.includes('price\\"\\$x'));
      assert.ok(literal.includes('\\u000a\\" \\${price} \\\\(swift)\\u2028\\u0000'));
    }
  }
});

test('unsupported actions cannot be dropped or silently changed to another platform', () => {
  assert.deepEqual(parseCases(Buffer.from(exportUI({ target: 'web', cases: web.cases }).source)), web.cases);
  for (const target of ['arkui', 'ios', 'android']) {
    assert.throws(() => exportUI({ target, cases: web.cases }), /save-and-reopen step 2/);
  }
  assert.throws(() => exportUI({ target: 'web', cases: native.cases }), /未支持/);
  assert.throws(() => exportUI({ cases: sample.cases }), /target/);
  assert.throws(() => exportUI({ target: 'other', cases: sample.cases }), /target/);
  assert.throws(() => exportUI({ target: 'ios', cases: [] }), /nonempty/);
  for (const target of ['ios', 'android', 'web', 'arkui']) {
    for (const cases of [
      [row([visible, click])], [row([{...visible, script:'no'}])], [row([visible],'}')],
      [row([visible]), row([visible])], [row([{...visible, testId:' '}])],
      [row([{action:'text', testId:'x', value:'\ud800'}])],
      [{ ...row([visible]), expected: ' ' }],
      [{ ...row([visible]), expected: 'A'.repeat(512 * 1024) }]
    ]) assert.throws(() => exportUI({ target, cases }));
  }
});

test('CLI streams JSON from stdin, accepts legacy libraries explicitly and never overwrites an existing file', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-export-'));
  t.after(() => fs.rmSync(tmp, {recursive:true, force:true}));
  const cli = (...args) => spawnSync(process.execPath, [require.resolve('../delivery/export-ui.cjs'),...args],
    { cwd:tmp, encoding:'utf8', input:JSON.stringify(sample) });
  const result = cli('--target','ios','--input','-');
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,exportUI({ target:'ios', cases:sample.cases }).source);
  const dest = path.join(tmp,'generated.kt');
  const args = ['--target','android','--input',require.resolve('../delivery/examples/arkui-pilot/test/page-cases.json'),'--out',dest];
  assert.equal(cli(...args).status,0);
  assert.notEqual(cli('--target','ios','--input','-','--out',dest).status,0);
  assert.equal(fs.readFileSync(dest,'utf8'),exportUI({ target:'android', cases:native.cases }).source);
  assert.notEqual(cli('--input','-').status,0);
});
