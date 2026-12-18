const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { artifacts, revisionFor } = require('../delivery/protocol.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { git } = require('../delivery/git.cjs');
const { invokeAgent, worker } = require('../delivery/worker.cjs');
const { validateAgentRoles } = require('../delivery/agents.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');
const { qaPrompt, reviewInput } = require('../delivery/context.cjs');
const { createRunner } = require('../delivery/runner.cjs');

function roles() {
  return { profile: 'local', defaultAgent: 'dev', qaAgent: 'qa', reviewAgent: 'review', fallbackAgents: ['backup'],
    requiredChecks: ['functional', 'qa', 'review'],
    agents: Object.fromEntries(['dev', 'backup', 'qa', 'review', 'other'].map(name => [name, { provider: 'codex' }])) };
}

test('shared vendors are permitted, but roles and fallback identities must be distinct', async () => {
  const config = roles();
  assert.doesNotThrow(() => validateAgentRoles(config));
  for (const patch of [{ reviewAgent: 'dev' }, { qaAgent: 'dev' }, { qaAgent: 'review' },
    { fallbackAgents: ['review'] }, { fallbackAgents: ['qa'] }]) {
    assert.throws(() => validateAgentRoles({ ...config, ...patch }), /独立/);
  }
  assert.doesNotThrow(() => validateAgentRoles({ profile: 'candidate', requiredChecks: ['build'] }));
  config.agents.backup.role = 'review';
  assert.throws(() => validateAgentRoles(config), /独立/);
  for (const role of ['qa', 'review']) {
    await assert.rejects(invokeAgent(config, role, 'audit', { role, readOnly: true, sessionId: 'dev-session' }), /Only development/);
    await assert.rejects(invokeAgent(config, 'dev', 'audit', { role, readOnly: true }), /独立/);
    config.agents[role].args = ['--resume=saved'];
    await assert.rejects(invokeAgent(config, role, 'audit', { role, readOnly: true }), /resume/);
  }
});

test('a manual assignment retains its role across a restart and cannot replace QA or review later', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { original: draft } = drafts('a'.repeat(40));
  const config = { ...roles(), project: draft.project, platform: 'web',
    checks: { functional: { mode: 'web', start: ['mock'], origin: 'http://127.0.0.1:12345' } },
    stages: { requirements: 'requirements', implement: 'implement', test: 'test', review: 'review' } };
  const clients = new Map([['requirements', { call: () => ({ revision: revisionFor(draft), baseline: draft }) }]]);
  for (const stage of ['implement', 'test', 'review']) clients.set(stage, { call: async (name, { request } = {}) => {
    if (name === 'describe_stage') return { project: config.project, version: draft.version, platform: 'web', stage,
      checks: config.requiredChecks, contract: stage };
    if (stage === 'test') return { state: 'FINISHED', result: { status: 'UNAVAILABLE', code: 'QUOTA', agent: 'qa' } };
    if (request.task && request.agent !== 'other') return { state: 'FINISHED', result: { status: 'FAIL', agent: 'dev' } };
    return { state: 'FINISHED', result: { status: 'PASS', candidateSha: 'b'.repeat(40), inputSha: draft.baseSha,
      ...(request.task ? receipt(request.agent, 'developer') : {}) } };
  } });
  let runner = createRunner(db, config, {}, clients);
  const plan = await runner.tools.validate_draft.call({ draft });
  const { id: runId } = await runner.tools.approve_and_start.call({ draftId: 'draft', version: 1, planHash: plan.planHash,
    approval: plan.revision });
  const assign = (unitId, agent) => runner.tools.reassign.call({ runId, unitId, agent });
  const info = await runner.tools.project_info.call({});
  assert.deepEqual(info.developmentAgents, ['dev', 'backup', 'other']);
  assert.deepEqual(info.qaAgents, ['qa', 'other']);
  assert.deepEqual(info.reviewAgents, ['review', 'other']);
  await runner.tick();
  await runner.tick();
  assert.throws(() => assign('settings', 'review'), /development agent/);
  assert.throws(() => assign('settings', 'qa'), /development agent/);
  assign('settings', 'other');
  runner.tools.resume_run.call({ runId });
  for (let i = 0; i < 5; i++) await runner.tick();
  runner = createRunner(db, config, {}, clients);
  const held = runner.tools.run_status.call({ runId });
  assert.equal(held.hold.code, 'QUOTA');
  assert.equal(held.agentRoles.other, 'developer');
  assert.throws(() => assign('qa', 'other'), /独立/);
  assert.throws(() => assign('qa', 'review'), /独立/);
  assert.equal(runner.tools.run_status.call({ runId }).paused, true);
});

test('worker starts local children, resumes only its task checkpoint and hands off a scoped brief without prior session data', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-session-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  await git(root, ['init', '-b', 'main', repo]);
  await git(repo, ['commit', '--allow-empty', '-m', 'seed']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);
  const script = path.join(root, 'controlled.cjs');
  const records = path.join(root, 'records');
  fs.writeFileSync(script, [
    "const fs = require('node:fs');",
    "const text = fs.readFileSync(0, 'utf8');",
    "const data = JSON.parse(text.slice(text.indexOf('\\n{') + 1));",
    "const [file, profile, ...args] = process.argv.slice(2);",
    "fs.appendFileSync(file, JSON.stringify({text, data, profile, args}) + '\\n');",
    "fs.appendFileSync(data.task.paths[0], profile + '\\n');",
    "console.log(JSON.stringify({session_id: profile + '-' + data.task.id, result: 'changed'}));"
  ].join('\n'));
  const recordsFor = () => fs.readFileSync(records, 'utf8').trim().split('\n').map(row => JSON.parse(row));
  const { original: draft } = drafts(baseSha);
  const config = { project: draft.project, platform: draft.platform, repo, defaultAgent: 'dev', agents: {} };
  for (const name of ['dev', 'backup']) config.agents[name] = {
    command: process.execPath, args: [script, records, name], resumeArgs: ['resume', '{session}']
  };
  const store = path.join(root, 'blobs');
  const service = () => worker(config, path.join(root, 'worker'), { ...artifacts(store), root: store });
  const run = (jobKey, data = {}) => service()({ ...draft, revision: revisionFor(draft), runId: 'delivery1', jobKey,
    task: draft.tasks[0], ...data }, { signal: new AbortController().signal });
  draft.openapi.paths['/not-assigned'] = { get: { operationId: 'foreignEndpoint' } };
  draft.openapi.components.schemas.SecretOtherTask = { type: 'string' };
  draft.openapi.paths['/api/settings'].get.responses['200'].schema = { $ref: '#/components/schemas/Result' };
  draft.openapi.components.schemas.Result = { type: 'object', properties: { mode: { $ref: '#/components/schemas/Mode' } } };
  draft.openapi.components.schemas.Mode = { type: 'string' };
  draft.behaviors.push({ id: 'foreignBehavior' });
  draft.cases.push({ id: 'foreignCase', owner: 'elsewhere' });
  const first = await run('one', { previous: { agent: 'dev', sessionId: 'external-session' } });
  assert.equal(first.status, 'PASS');
  const failure = { status: 'FAIL', cases: [{ id: draft.cases[0].id, step: 2, action: 'select', observed: 'off', summary: 'mode failed' }],
    log: 'unrelated-log' };
  const repaired = await run('two', { failure });
  const switched = await run('three', { agent: 'backup', failure, previous: { agent: 'dev', sessionId: 'dev-settings' } });
  const other = await run('four', { task: { ...draft.tasks[0], id: 'other', paths: ['other.js'] },
    previous: { agent: 'dev', sessionId: 'dev-settings' } });
  const [initial, repair, handoff, independent] = recordsFor();
  assert.deepEqual(initial.args, []);
  assert.doesNotMatch(initial.text, /foreign|SecretOtherTask|external-session/);
  assert.equal(initial.data.openapi.components.schemas.Mode.type, 'string');
  assert.equal(first.context.promptBytes, Buffer.byteLength(initial.text));
  assert.equal(first.context.resumed, false);
  assert.equal(repaired.worktree, first.worktree);
  assert.deepEqual(repair.args, ['resume', 'dev-settings']);
  assert.equal(repaired.context.resumed, true);
  assert.equal(repaired.context.mode, 'repair');
  assert.ok(repaired.context.promptBytes < first.context.promptBytes);
  assert.equal(repair.data.reproduce[0].id, draft.cases[0].id);
  assert.equal(repair.data.failure.cases[0].observed, 'off');
  assert.doesNotMatch(repair.text, /openapi|unrelated-log/);
  assert.equal(switched.worktree, first.worktree);
  assert.equal(switched.context.mode, 'handoff');
  assert.deepEqual(handoff.args, []);
  assert.doesNotMatch(handoff.text, /dev-settings|openapi|unrelated-log/);
  assert.ok(fs.existsSync(handoff.data.details));
  assert.notEqual(other.worktree, first.worktree);
  assert.deepEqual(independent.args, []);
  assert.equal(other.context.resumed, false);
  assert.equal(await git(repo, ['status', '--porcelain']), '');
});

test('QA and review receive compact observations and metrics without unneeded traces, request bodies or logs', () => {
  const request = {
    baseSha: 'a'.repeat(40), candidateSha: 'b'.repeat(40),
    cases: [{ id: 'case', check: 'functional', expected: 'saved', steps: [
      { action: 'fill', testId: 'field', value: 'unneeded-input' },
      { action: 'response', method: 'PATCH', body: { text: 'unneeded-body' } },
      { action: 'text', testId: 'result', value: 'saved' }
    ] }],
    evidence: [{ check: 'functional', status: 'PASS', log: 'unneeded-log', cases: [
      { id: 'case', status: 'PASS', trace: 'unneeded-trace', assertions: 1, steps: 3,
        lastAssertion: { action: 'text', testId: 'result', observed: 'saved' } }
    ] }], baselineEvidence: [{ check: 'perf', metrics: { peakRssMiB: 24 }, limits: { maxRssMiB: 30 } }]
  };
  const qa = qaPrompt(request, request.evidence);
  request.evidence.push({ check: 'qa', cases: [], assessments: [
    { id: 'case', status: 'PASS', lastControl: 'result', trace: 'unneeded-trace' }
  ] });
  const review = reviewInput(request, 'diff', []);
  assert.deepEqual(JSON.parse(review).evidence.at(-1).assessments, [{ id: 'case', status: 'PASS', lastControl: 'result' }]);
  for (const text of [qa, review]) {
    assert.doesNotMatch(text, /unneeded/);
    assert.match(text, /lastAssertion/);
  }
  assert.match(review, /peakRssMiB/);
});

test('reported token counters exclude intermediate events and never estimate missing usage', async () => {
  const usage = { input_tokens: 111, output_tokens: 20, cached_input_tokens: 72 };
  const invoke = async events => {
    const script = 'console.log(' + JSON.stringify(events.map(event => JSON.stringify(event)).join('\n')) + ')';
    const result = await invokeAgent({ agents: { dev: { command: process.execPath, args: ['-e', script] } } },
      'dev', '实现', { cwd: process.cwd() });
    assert.equal(result.context.promptBytes, 6);
    return result.context.tokens;
  };
  assert.deepEqual(await invoke([{ type: 'turn.completed', usage }, { type: 'partial', usage: { ...usage, input_tokens: 4 } }]),
    { input: 111, output: 20, cacheRead: 72 });
  assert.equal(await invoke([{ result: 'done', usage: { ...usage, output_tokens: -1 } }]), undefined);
});

test('a dropped progress socket is retried once without replaying write operations', async () => {
  const { Client } = require('../delivery/mcp.cjs');
  const client = new Client('http://127.0.0.1:4180/mcp');
  client.initializing = Promise.resolve();
  const calls = [];
  client.request = async (_, { name }) => {
    calls.push(name);
    if (calls.length === 2) return { structuredContent: { phase: 'test' } };
    throw new TypeError('connection dropped', { cause: { code: 'ECONNRESET' } });
  };
  assert.deepEqual(await client.call('run_brief'), { phase: 'test' });
  await assert.rejects(client.call('accept_candidate'), /connection dropped/);
  await assert.rejects(client.call('run_status'), /connection dropped/);
  assert.deepEqual(calls, ['run_brief','run_brief','accept_candidate','run_status','run_status']);
});

test('handoff, QA and review preserve preconditions and the final assertion beyond step 30', () => {
  const contract={id:'long',owner:'card',check:'functional',precondition:'已从第二客户端登录',sr:'P-1.1',
    expected:'持久化生效',steps:[...Array.from({length:30},()=>({action:'click',testId:'next'})),
      {action:'fill',testId:'input',value:'unneeded-input'},
      {client:'secondary',action:'assertText',target:'result',expected:'x'.repeat(175)+'最终业务值'}]};
  const req={cases:[contract],task:{id:'card',title:'持久化',behaviors:[],paths:['app.js']}};
  const handoff=require('../delivery/context.cjs').taskCard(req,'a'.repeat(40),{},'initial');
  for(const text of [handoff,qaPrompt(req,[]),reviewInput(req,'',[])]) {
    assert.match(text,/已从第二客户端登录/);
    assert.match(text,/最终业务值/);
    assert.match(text,/secondary/);
    assert.match(text,/P-1\.1/);
    if(text!==handoff) assert.doesNotMatch(text,/unneeded-input/);
  }
});

test('QA attributes reloads to the right browser and distinguishes verified long values from previews',()=>{
  let trace;
  const storage={put(type,rows){trace=rows;return {version:'delivery/v1',type,sha256:'1'.repeat(64)}},get(){return JSON.stringify(trace)}};
  const value='x'.repeat(190)+'尾部值';
  const spec={id:'two',check:'functional',steps:[
    {action:'reload'},{action:'text',testId:'result',value},
    {action:'text',client:'secondary',testId:'result',value:'unchanged'}]};
  const recorder=require('../delivery/blackbox.cjs').caseRecord(spec,'web/steps',storage);
  for(const observed of ['页面刷新',value,'unchanged']) recorder.record({observed});
  const checks=[{check:'functional',cases:[recorder.pass()]}];
  const prompt=()=>qaPrompt({platform:'web',cases:[spec]},checks,storage);
  const observations=JSON.parse(prompt().split('\n').at(-1)).checks[0].cases[0].observations;
  assert.equal(observations[0].fullValueHashMatched,true);
  assert.deepEqual(observations.map(s=>s.afterReload),[true,false]);
  trace[1].valueHash='0'.repeat(64);
  assert.throws(prompt,/步骤断言不一致/);
});
