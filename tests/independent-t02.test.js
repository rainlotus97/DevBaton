const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {defaultRoles, validateRoles, resolveAgent, assertAllowedAgent} = require('../delivery/model-policy.cjs');
const {read, snapshot} = require('../delivery/model-store.cjs');

test('custom Claude models and ordered fallbacks survive project reads and snapshots', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-policy-'));
  try {
    const roles = defaultRoles();
    roles.qa = {provider:'claude', model:'sonnet', effort:'low'};
    roles.developer.fallbacks = [
      {provider:'codex', model:'B', effort:'high'},
      {provider:'codex', model:'A', effort:'low'}
    ];
    const first = path.join(dir, 'first');
    const second = path.join(dir, 'second');
    fs.mkdirSync(first); fs.mkdirSync(second);
    fs.writeFileSync(path.join(first, 'role-models.json'), JSON.stringify({version:'v1', roles}));
    const saved = snapshot({modelCenter:true, state:first});
    assert.equal(saved.qa.model, 'sonnet');
    assert.deepEqual(saved.developer.fallbacks.map(row => row.model), ['B', 'A']);
    assert.equal(snapshot({modelCenter:true, state:second}).qa.model, '');
    roles.qa.model = 'opus';
    fs.writeFileSync(path.join(first, 'role-models.json'), JSON.stringify({version:'v2', roles}));
    assert.equal(saved.qa.model, 'sonnet');
    assert.equal(read(path.join(first, 'role-models.json')).roles.qa.model, 'opus');
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('duplicate fallbacks and disabled agents are rejected', () => {
  const roles = defaultRoles();
  roles.developer.fallbacks = [
    {provider:'codex', model:'A', effort:'low'},
    {provider:'codex', model:'a', effort:'high'}
  ];
  assert.throws(() => validateRoles(roles), /备用模型重复/);
  assert.throws(() => assertAllowedAgent({command:'/usr/bin/agy'}), /已禁用/);
  assert.throws(() => resolveAgent({provider:'codex', args:['--model=other']}, 'qa', defaultRoles()), /冲突/);
});

test('discovered effort limits remain enforced after reopening', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../delivery/desktop/model-center.js'), 'utf8');
  const module = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const state = module.createCatalogState();
  state.open('shop');
  state.set({codex:{models:[{id:'restricted', efforts:['low','medium']}]}});
  state.open('shop');
  assert.deepEqual(module.allowedEfforts(state.get(), 'codex', 'restricted'), ['low','medium']);
  state.open('studio');
  assert.deepEqual(module.allowedEfforts(state.get(), 'codex', 'restricted'), ['low','medium','high','xhigh','max','ultra']);
});
