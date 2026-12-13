const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../delivery/panel/panel.js'), 'utf8');
function functionSource(name, next) {
  return source.slice(source.indexOf('function ' + name + '('), source.indexOf('function ' + next + '(', source.indexOf('function ' + name + '(')));
}
function element(tag, text) {
  return { tag, textContent: text, dataset: {}, children: [], open: false,
    append(...items) { this.children.push(...items); } };
}
const context = vm.createContext({ node: element });
vm.runInContext(functionSource('redactEvidence', 'artifactButton') + functionSource('traceId', 'publicationPreview'), context);

test('evidence disclosures start closed and expose stable keyboard-native summaries', () => {
  const box = context.fold('展开证据', 'evidence.toggle');
  assert.equal(box.tag, 'details');
  assert.equal(box.open, false);
  assert.equal(box.children[0].tag, 'summary');
  assert.equal(box.children[0].dataset.testid, 'evidence.toggle');
});

test('evidence details redact credentials in structured and free text', () => {
  const box = context.disclosure('记录', { token: 'abc', nested: { password: 'xyz' }, message: 'Bearer abc123' });
  const text = box.children[1].textContent;
  assert.doesNotMatch(text, /abc123|"abc"|xyz/);
  assert.match(text, /已脱敏/);
  assert.doesNotMatch(context.redactEvidence('token=abc password:xyz'), /abc|xyz/);
  assert.equal(context.redactEvidence(undefined), '暂无证据');
});

test('opening a multi-chunk check log redacts the decoded artifact', async () => {
  const log = 'build started\nAuthorization: Bearer secret123\ntoken=private456\nbuild finished';
  const bytes = Buffer.from(log);
  const split = 39;
  const target = element('div');
  target.isConnected = true;
  target.querySelectorAll = () => [];
  target.querySelector = selector => target.children.find(child => child.className === selector.slice(1));
  const domNode = (tag, text, className) => {
    const item = element(tag, text);
    item.className = className;
    item.isConnected = true;
    item.classList = { add() {} };
    return item;
  };
  const offsets = [];
  const artifactContext = vm.createContext({
    node: domNode, button: (_title, action) => ({ action }), current: 'run-1',
    call: async (_method, { offset }) => {
      offsets.push(offset);
      return offset === 0
        ? { base64: bytes.subarray(0, split).toString('base64'), nextOffset: split }
        : { base64: bytes.subarray(split).toString('base64'), nextOffset: null };
    },
    atob: value => Buffer.from(value, 'base64').toString('binary'), Uint8Array, Blob
  });
  vm.runInContext(functionSource('redactEvidence', 'reassignment'), artifactContext);
  await artifactContext.artifactButton('检查日志', { sha256: 'abc', type: 'text/plain' }, target).action();
  const displayed = target.children[0].children[0].children.find(child => child.tag === 'pre').textContent;
  assert.deepEqual(offsets, [0, split]);
  assert.match(displayed, /build started/);
  assert.match(displayed, /build finished/);
  assert.doesNotMatch(displayed, /secret123|private456/);
  assert.match(displayed, /已脱敏/);
});

test('mixed text and JSON log lines redact quoted values containing spaces',()=>{
  const text=context.redactEvidence('before\n{"token":"abc","password":"two words","ok":true}\nafter');
  assert.doesNotMatch(text,/abc|two|words/);
  assert.match(text,/"ok":true/);
});

test('redact complete quoted log values and nested refresh fields', () => {
  const log = context.redactEvidence("password='two words' token='one\\'s phrase' ok=true");
  assert.doesNotMatch(log, /two|words|one|phrase/);
  assert.match(log, /ok=true/);
  assert.doesNotMatch(context.redactEvidence({inner:{refresh_token:'hidden value',accessToken:'more'}}), /hidden|value|more/);
});
