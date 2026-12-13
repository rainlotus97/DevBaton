'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const { createRunner } = require('../delivery/runner.cjs');
const { requirementTools } = require('../delivery/requirements.cjs');
const { panel } = require('../delivery/panel.cjs');
const { serve } = require('../delivery/mcp.cjs');
const { graph, batch } = require('../delivery/panel/pool-graph.js');
const { drafts } = require('../delivery/examples/demo/draft.cjs');

const task = (id, ...dependsOn) => ({ id, dependsOn });
test('C07–C09 · chains stay together, forks can be ordered, joins wait for every selected parent', () => {
  const chain = [task('C','A','B'), task('B','A'), task('A')];
  assert.deepEqual(graph(chain), [{ key:'A', ids:['A','B','C'], dependsOn:[] }]);
  assert.throws(() => batch(chain,['B']), /完整/);
  assert.throws(() => graph([task('A','B'),task('B','A')]), /循环/);
  const fork = [task('A'), task('B','A'), task('C','A'), task('D','B','C'), task('E','D')];
  assert.throws(() => batch(fork,['C']), /前置/);
  assert.deepEqual(batch(fork,['A','C']).released, ['A','C']);
  assert.deepEqual(batch(fork,['A','C','B']).released, ['A','C','B','D','E']);
  assert.throws(() => batch(fork,['A','A']), /完整/);
});

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const requirements = requirementTools(db, require('./delivery-trace-fixture.cjs').traceFixture(t));
  const { original } = drafts('a'.repeat(40));
  const tasks = [task('A'),task('B','A'),task('C'),task('D','B','C')];
  const draft = { ...original, origin:{ briefId:'pool' },
    tasks:tasks.map(row => ({ ...row, title:'工作组 ' + row.id, paths:['file-' + row.id],
      behaviors:['story-' + row.id], execution:{mode:'manual'} })),
    behaviors:tasks.map(row => ({ ...original.behaviors[0], id:'story-' + row.id, cases:['case-' + row.id] })),
    cases:tasks.map(row => ({ ...original.cases[0], id:'case-' + row.id, owner:row.id })) };
  const config = { project:draft.project, platform:'web', profile:'local',
    stages:{requirements:'requirements', implement:'implement', test:'test', review:'review'},
    defaultAgent:'dev', reviewAgent:'review', agents:{dev:{command:'unused'},review:{command:'unused',readOnly:true}},
    requiredChecks:['functional','review'], checks:{functional:{mode:'web',origin:'http://127.0.0.1:12345',start:['unused']}} };
  const clients = new Map([['requirements',{call:(name,args)=>requirements[name].call(args)}]]);
  for (const stage of ['implement','test','review']) clients.set(stage, {call(name) {
    assert.equal(name,'describe_stage');
    return {stage, project:draft.project, platform:'web', version:draft.version, contract:stage, checks:['functional']};
  }});
  const init = () => createRunner(db, config, {}, clients);
  const { draftId } = requirements.create_draft.call({ draft });
  return { init, draftId, draft, config };
}

test('F03 · immutable pool selection, restart and atomic chain release across a scheduled wait', async t => {
  const { init, draftId, draft } = fixture(t);
  let now = Date.parse('2029-01-01T00:00Z');
  t.mock.method(Date,'now',()=>now);
  const pool = { selected:['C'], notBefore:'2029-01-01T19:00Z' };
  const first = init();
  const plan = await first.tools.validate_draft.call({ draft, pool });
  const args = {draftId,version:1,approval:plan.revision,planHash:plan.planHash,pool};
  await assert.rejects(first.tools.approve_and_start.call({...args,pool:{...pool,selected:['A']}}),/changed/);
  const { id:runId } = await first.tools.approve_and_start.call(args);
  const runner = init();
  const status = () => runner.tools.run_status.call({runId});
  await runner.tick();
  assert.deepEqual(status().waiting.scheduled,['C']);
  assert.equal(status().attempts,0);
  now = Date.parse(pool.notBefore);
  await runner.tick();
  assert.deepEqual(Object.values(status().jobs).map(job=>job.unit),['C']);
  assert.ok(status().deadline>now);
  runner.tools.schedule_task.call({runId,unitId:'B',mode:'auto'});
  assert.deepEqual(['A','B','C','D'].map(id=>status().units[id].execution.mode),['auto','auto','scheduled','manual']);
  assert.deepEqual(draft.tasks.map(t=>t.execution.mode),Array(4).fill('manual'));
});

test('Pool browser · adopted draft is idle, right-click and full batch both require separate confirmation', async t => {
  const { init, draftId, config } = fixture(t);
  const { tools } = init();
  const server = serve('pool-test', tools, {port:0,panel:panel(config)});
  await once(server,'listening');
  const browser = await require('../packages/verifier/playwright-collector').launchBrowser(require('playwright-core').chromium);
  try {
    const page = await browser.newPage({ viewport:{ width:420,height:820 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/?draft=' + draftId);
    await page.getByTestId('pool.state').waitFor();
    assert.equal(await page.locator('#draft-start').isVisible(),false);
    await page.getByTestId('pool.group.expand').click();
    assert.equal(await page.getByTestId('pool.group.order').innerText(), 'A → B');
    assert.equal(await page.getByTestId('pool.group.lock').innerText(), '整组执行');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByTestId('pool.A.row').locator('strong').click({button:'right'});
    await page.getByTestId('pool.now').click();
    await page.getByTestId('pool.confirm').waitFor();
    assert.match(await page.locator('dialog[open]').innerText(), /2 项任务/);
    await page.keyboard.press('Escape');
    await page.getByTestId('pool.all').click();
    await page.getByTestId('pool.confirm').waitFor();
    assert.match(await page.locator('dialog[open]').innerText(), /4 项任务/);
    assert.equal(tools.list_runs.call().runs.length,0);
    await page.getByTestId('pool.confirm').click();
    await page.waitForURL(/run=/);
    const runId = tools.list_runs.call().runs[0].id;
    assert.deepEqual(tools.run_status.call({runId}).pool.released,['A','B','C','D']);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); server.close(); }
});
