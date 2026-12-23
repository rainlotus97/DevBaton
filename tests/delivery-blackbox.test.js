const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { once } = require('node:events');
const { webCases } = require('../delivery/testing.cjs');
const { artifacts, hash } = require('../delivery/protocol.cjs');
const { caseRecord, isBlackbox, validBlackboxEvidence, checkedTrace, routeKey, validateWeb, validateNative } = require('../delivery/blackbox.cjs');

const visible = { action: 'visible', testId: 'status' };
const click = { action: 'click', testId: 'save' };
const text = { action: 'text', testId: 'status', value: 'Saved' };
const get = { action: 'response', path: '/status', status: 200, field: 'mode', value: 'on' };
const patch = { ...get, method: 'PATCH', body: { mode: 'on' } };
const sample = (...steps) => ({ id: 'demo', steps });

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blackbox-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  return { root, blobs: artifacts(path.join(root, 'blobs')) };
}

test('only UI executors with a post-action assertion can prove a functional case', () => {
  assert.equal(isBlackbox({ mode: 'web' }, 'web'), true);
  assert.equal(isBlackbox({ mode: 'arkui', uiTest: true }, 'arkui'), true);
  for (const spec of [{ mode: 'quality' }, { mode: 'arkui-build' }, { mode: 'arkui', uiTest: true, installOnly: true },
    { mode: 'visual' }, { mode: 'command', report: 'green.json' }, { mode: 'arkui', report: 'green.json' }]) {
    for (const platform of ['web', 'arkui']) assert.equal(isBlackbox(spec, platform), false);
  }
  for (const steps of [[get], [text, click], [text, patch], [visible, { action: 'reload' }, get],
    [text, { action: 'go', path: '/different' }], [visible, { action: 'fill', testId: 'name', value: 'abc' }, get],
    [{ ...text, value: '' }], [{ ...text, testId: ' ' }], [{ ...text, testId: 'x\ny' }], [{ ...text, selector: '.other' }],
    [{ ...get, path: '/\\example.com' }, text], [{ ...get, value: undefined }, text], Array(151).fill(visible)]) {
    assert.throws(() => validateWeb(sample(...steps)), /demo/);
  }
  assert.throws(() => validateNative(sample(text, { action: 'relaunch' })), /断言/);
  assert.throws(() => validateNative(sample(text, click)), /断言/);
  assert.throws(() => validateNative(sample({ action: 'visible', testId: ' .css' })), /ID/);
  validateWeb(sample(patch, click, text, get));
  validateNative(sample({ action: 'relaunch' }, text));
});

test('black-box gate binds actual UI results to case IDs, counts, last assertion and platform-specific traces', t => {
  const { blobs } = fixture(t);
  const approved = sample(visible, click, text, get);
  const record = caseRecord(approved, 'web/steps', blobs);
  record.record({ observed: '唯一可见' });
  record.record({ observed: '已点击' });
  record.record({ observed: 'Saved' });
  record.record({ observed: 'HTTP 200 · mode=on' });
  const row = record.pass();
  assert.equal(validBlackboxEvidence(approved, row, 'web'), true);
  const trace = checkedTrace(approved, row, 'web', blobs);
  trace[0].testId = 'wrong';
  assert.throws(() => checkedTrace(approved, { ...row, trace: blobs.put('web/steps', trace) }, 'web', blobs), /步骤/);
  assert.throws(() => checkedTrace(approved, { ...row, trace: { ...row.trace, sha256: '0'.repeat(64) } }, 'web', blobs), /ENOENT/);
  const last = row.lastAssertion;
  assert.equal(last.step, 3);
  for (const change of [
    { steps: 3 }, { assertions: 1 }, { status: 'FAIL' }, { id: 'reused' }, { trace: null },
    { trace: { ...row.trace, type: 'uitest/steps' } }, { trace: { ...row.trace, sha256: 'invalid' } },
    { lastAssertion: {} }, ...[{ observed: 'Wrong' }, { expected: 'Wrong' }, { testId: 'other' },
      { action: 'visible' }, { step: 1 }].map(change => ({ lastAssertion: { ...last, ...change } }))
  ]) assert.equal(validBlackboxEvidence(approved, { ...row, ...change }, 'web'), false);
  const value = 'a'.repeat(200) + '\nimportant tail';
  const native = sample({ ...text, value });
  const proof = caseRecord(native, 'uitest/steps', blobs);
  proof.record({ observed: value });
  const result = proof.pass();
  assert.equal(result.lastAssertion.valueHash, hash(value));
  assert.equal(validBlackboxEvidence(native, result, 'arkui'), true);
  assert.equal(validBlackboxEvidence(sample({ ...text, value: value + 'x' }), result, 'arkui'), false);
});

test('real browser rejects invisible and ambiguous matches and returns compact after-action proof', { timeout: 180000 }, async t => {
  const { root, blobs } = fixture(t);
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const html = `<!doctype html><body>
    <input data-testid="name"><button data-testid="save" onclick="document.querySelector('p').innerText='Saved'">Save</button>
    <p data-testid="status">Ready</p>
    <div style="display:none"><span data-testid="gone">Saved</span></div>
    <span data-testid="duplicate">Saved</span><span data-testid="duplicate" hidden>Saved</span>
    <input data-testid="ghost" value="on" style="opacity:0">
    <input data-testid="password" value="example-sensitive" type="password">
  </body>`;
  fs.writeFileSync(path.join(root, 'host.cjs'), `
    require('node:http').createServer((req, res) => {
      if (req.url === '/status') { res.setHeader('Content-Type','application/json'); res.end('{"mode":"on"}'); }
      else { res.setHeader('Content-Type','text/html'); res.end(${JSON.stringify(html)}); }
    }).listen(Number(process.argv[2]), '127.0.0.1');
  `);
  const cases = [
    [patch, visible, { action: 'fill', testId: 'name', value: 'Example' },
      { action: 'value', testId: 'name', value: 'Example' }, click, text, get],
    [{ ...text, testId: 'gone' }], [{ ...text, testId: 'duplicate' }],
    [{ action: 'value', testId: 'ghost', value: 'on' }], [text],
    [{ action: 'value', testId: 'password', value: 'example-sensitive' }]
  ].map((steps, index) => ({ id: 'case' + index, steps }));
  const result = await webCases({ origin: 'http://127.0.0.1:' + port,
    start: ['node', 'host.cjs', '{port}'], stepTimeoutMs: 2000 }, cases,
    { cwd: root, signal: AbortSignal.timeout(165000) }, blobs);
  assert.equal(result.status, 'FAIL');
  const [pass, hidden, duplicate, ghost, mismatch, password] = result.cases;
  assert.equal(validBlackboxEvidence(cases[0], pass, 'web'), true, JSON.stringify(pass));
  assert.equal(checkedTrace(cases[0], pass, 'web', blobs)[5].routeKey, routeKey('/'));
  assert.equal(pass.steps, 7);
  assert.equal(pass.assertions, 3);
  assert.equal(pass.lastAssertion.step, 6);
  assert.equal(pass.lastAssertion.observed, 'Saved');
  const sequence = JSON.parse(blobs.get(pass.trace));
  assert.equal(sequence.length, 7);
  assert.equal(sequence[0].body, undefined);
  assert.equal(sequence[2].value, undefined);
  assert.equal(pass.screenshot, undefined);
  assert.equal(result.cases.filter(row => row.screenshot).length, 2);
  assert.ok(blobs.get(hidden.screenshot).length <= 1024 * 1024);
  assert.match(hidden.observed, /不可见/);
  assert.match(duplicate.observed, /同 ID/);
  assert.match(ghost.observed, /不可见/);
  assert.equal(mismatch.category, 'STEP_TIMEOUT');
  assert.equal(mismatch.observed, 'Ready');
  assert.equal(mismatch.expected, 'Saved');
  assert.equal(mismatch.step, 1);
  assert.equal(password.status, 'FAIL');
  assert.ok(!JSON.stringify(password).includes('example-sensitive'));
  assert.ok(!blobs.get(password.trace).toString().includes('example-sensitive'));
});

test('screen health confirms persistent obstruction without retrying inputs or flagging dark themes and transitions', {timeout:90000},async t=>{
  const {root,blobs}=fixture(t);
  const socket=net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  fs.writeFileSync(path.join(root,'host.cjs'),`
    require('node:http').createServer((req,res)=>{
      const color=req.url==='/white'?'white':'black';
      res.setHeader('Content-Type','text/html');
      res.end('<body style="background:black;color:white"><p data-testid="status">Saved</p>'+
        (req.url==='/dark'?'':'<aside style="position:fixed;inset:0;background:'+color+'"></aside>')+
        (req.url==='/transition'?'<script>setTimeout(()=>document.querySelector("aside").remove(),220)</script>':''));
    }).listen(+process.argv[2],'127.0.0.1');
  `);
  const cases=['black','white','dark','transition'].map(id=>({id,expected:'Saved',steps:[{action:'go',path:'/'+id},text]}));
  const result=await webCases({origin:'http://127.0.0.1:'+port,start:['node','host.cjs','{port}']},cases,
    {cwd:root,signal:AbortSignal.timeout(80000),evidence:{}},blobs);
  assert.deepEqual(result.cases.map(row=>row.status),['FAIL','FAIL','PASS','PASS']);
  for(const row of result.cases.slice(0,2)) {
    assert.equal(row.category,'HEALTH_SCREEN');
    assert.match(blobs.get(row.log).toString(),/3\/3 status/);
    assert.equal(JSON.parse(blobs.get(row.trace)).at(-1).status,'FAIL');
    assert.ok(blobs.get(row.frames[row.frame]).length);
  }
});
