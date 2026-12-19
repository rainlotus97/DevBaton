const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { routeFailures } = require('../delivery/repair-policy.cjs');
const { repairGroups } = require('../delivery/review-repairs.cjs');
const { localRepair } = require('../delivery/local-repair.cjs');
const { reviewInput } = require('../delivery/context.cjs');
const { review } = require('../delivery/review.cjs');
const { worker } = require('../delivery/worker.cjs');
const { createRunner } = require('../delivery/runner.cjs');
const { git } = require('../delivery/git.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { settingsFor } = require('../delivery/plan.cjs');
const { evidence, revisionFor, VERSION } = require('../delivery/protocol.cjs');
const { passingCase, traceFixture } = require('./delivery-trace-fixture.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');

test('routeFailures pauses with QA_DISAGREEMENT when QA fails with assessments or without linked cases while functional passes', () => {
  const run = {
    profile: 'local', testOnly: false, retesting: false, requiredChecks: ['functional', 'qa', 'review'],
    units: { t1: { state: 'PASS', repairs: 0 } },
    order: ['t1'],
    baseline: { tasks: [{ id: 't1', paths: ['a.js'], behaviors: ['b1'], dependsOn: [] }], cases: [] },
    policy: { maxRepairs: 2, maxAttempts: 10 }, attempts: 3, deadline: Date.now() + 60000
  };
  const stopUnlinked = routeFailures(run, 'test', {
    status: 'FAIL',
    checks: [
      { check: 'functional', status: 'PASS', cases: [] },
      { check: 'qa', status: 'FAIL', summary: 'QA disagreed via relay without assessments' }
    ]
  });
  assert.equal(stopUnlinked.code, 'QA_DISAGREEMENT');

  const stopAssessments = routeFailures(run, 'test', {
    status: 'FAIL',
    checks: [
      { check: 'functional', status: 'PASS', cases: [] },
      { check: 'qa', status: 'FAIL', cases: [{ id: 'c1', status: 'FAIL' }], assessments: [{ id: 'c1', status: 'FAIL' }], summary: 'disputed' }
    ]
  });
  assert.equal(stopAssessments.code, 'QA_DISAGREEMENT');
});

test('repairGroups and repair_review reuse untouched downstream tasks and save budget', () => {
  const tasks = [
    { id: 'a', paths: ['a.js'], behaviors: ['ba'], dependsOn: [] },
    { id: 'join', paths: ['join.js'], behaviors: ['bj'], dependsOn: ['a'] }
  ];
  const run = {
    phase: 'review', profile: 'local', paused: true, candidateSha: 'c'.repeat(40), jobs: {}, attempts: 5,
    baseline: { tasks }, order: ['a', 'join'], policy: { maxRepairs: 2, maxAttempts: 9 },
    units: {
      a: { repairs: 0, state: 'PASS' },
      join: { repairs: 0, state: 'PASS', inputSha: '1'.repeat(40), commit: '2'.repeat(40), attempts: [{ result: { status: 'PASS' } }] }
    },
    hold: { stage: 'review', result: { status: 'FAIL', findings: [{ severity: 'blocking', path: 'a.js' }] } }
  };
  // affected = {a, join} (2), reused = [join] (1) => 5 + (2 - 1) + 3 = 9 <= 9
  const groups = repairGroups(run, 'c'.repeat(40));
  assert.deepEqual([...groups.keys()], ['a']);
  assert.deepEqual(groups.reused, ['join']);

  run.attempts = 6;
  assert.throws(() => repairGroups(run, 'c'.repeat(40)), /Insufficient/);
});

test('repair_review keeps reused downstream unit PASS with rebase=true in runner', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { original: draft } = drafts('a'.repeat(40));
  draft.behaviors.push({ ...draft.behaviors[0], id: 'join-behavior', cases: ['join-case'] });
  draft.tasks = [
    { id: 'a', title: 'Task A', paths: ['a.js'], behaviors: [draft.behaviors[0].id], dependsOn: [] },
    { id: 'join', title: 'Task Join', paths: ['join.js'], behaviors: ['join-behavior'], dependsOn: ['a'] }
  ];
  draft.cases = draft.cases.map(c => ({ ...c, owner: 'a' }));
  draft.cases.push({ ...draft.cases[0], id: 'join-case', owner: 'join' });
  const config = {
    profile: 'local', project: draft.project, platform: draft.platform,
    agents: { first: { provider: 'codex' }, reviewer: { provider: 'codex' } },
    defaultAgent: 'first', reviewAgent: 'reviewer', requiredChecks: ['functional', 'review'],
    checks: { functional: { mode: 'web', start: ['node', 's.cjs', '{port}'], origin: 'http://127.0.0.1:49000' } },
    stages: { requirements: 'req', implement: 'impl', review: 'review', test: 'test' }
  };
  const store = traceFixture(t);
  let phaseReviewCount = 0;
  const clients = new Map([['req', { call: async () => ({ baseline: draft, revision: revisionFor(draft) }) }]]);
  for (const stage of ['implement', 'review', 'test']) {
    clients.set(stage === 'implement' ? 'impl' : stage, {
      async call(tool, { request } = {}) {
        if (tool === 'describe_stage') return { version: draft.version, stage, platform: 'web', project: draft.project, checks: ['functional'], contract: stage };
        if (stage === 'implement') {
          if (request.operation === 'integrate') return { state: 'FINISHED', result: { status: 'PASS', candidateSha: 'd'.repeat(40), inputSha: draft.baseSha } };
          return { state: 'FINISHED', result: { status: 'PASS', candidateSha: request.task.id === 'a' ? 'b'.repeat(40) : 'c'.repeat(40), inputSha: draft.baseSha, ...receipt(request.agent, 'developer') } };
        }
        if (stage === 'test') return { state: 'FINISHED', result: { status: 'PASS', checks: [evidence(request, 'functional', 'PASS', { cases: draft.cases.map(c => passingCase(c, store)) })] } };
        phaseReviewCount++;
        return { state: 'FINISHED', result: { status: 'FAIL', findings: [{ severity: 'blocking', path: 'a.js', line: 1, summary: 'fix a' }, { severity: 'blocking', path: 'ambiguous.js', line: 1, summary: 'unowned' }], check: evidence(request, 'review', 'FAIL', receipt(request.agent, 'review')) } };
      }
    });
  }
  const runner = createRunner(db, config, store, clients);
  const plan = await runner.tools.validate_draft.call({ draft });
  const { id: runId } = await runner.tools.approve_and_start.call({ draftId: 'pilot', version: 1, planHash: plan.planHash, approval: plan.revision });
  for (let i = 0; i < 15; i++) {
    await runner.tick();
    if (runner.tools.run_status.call({ runId }).paused) break;
  }
  const paused = runner.tools.run_status.call({ runId });
  assert.equal(paused.hold.code, 'REPAIR_UNASSIGNED');
  // Manually resolve hold findings to only 'a.js' and trigger repair_review
  const row = JSON.parse(db.prepare('SELECT data FROM runs WHERE id=?').get(runId).data);
  row.hold.result.findings = [{ severity: 'blocking', path: 'a.js', line: 1, summary: 'fix a' }];
  db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(row), runId);

  const repaired = runner.tools.repair_review.call({ runId, candidateSha: 'd'.repeat(40) });
  assert.equal(repaired.phase, 'develop');
  assert.equal(repaired.units.a.state, 'READY');
  assert.equal(repaired.units.join.state, 'PASS');
  assert.equal(repaired.units.join.rebase, true);
  assert.equal(phaseReviewCount, 1);
});

test('localRepair and verify_local_repair skip redundant preflight when valid preflightEvidence exists for baseSha', async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'local-repair-preflight-'));
  t.after(() => fs.rmSync(repo, { force: true, recursive: true }));
  const g = (...args) => git(repo, args);
  await g('init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'file.js'), 'const a = 1;\n');
  await g('add', 'file.js');
  await g('commit', '-m', 'base');
  const baseSha = await g('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'file.js'), 'const a = 2;\n');
  await g('add', 'file.js');
  await g('commit', '-m', 'cand1');
  const prevSha = await g('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'file.js'), 'const a = 3;\n');
  await g('add', 'file.js');
  await g('commit', '-m', 'cand2');
  const fixSha = await g('rev-parse', 'HEAD');

  const config = { project: 'project', profile: 'local', repo, agents: {} };
  const run = {
    id: 'local', profile: 'local', phase: 'review', paused: true, jobs: {}, candidateSha: prevSha,
    settings: settingsFor(config), hold: { stage: 'review', result: { status: 'FAIL' } },
    baseline: { baseSha, tasks: [{ paths: ['file.js'] }] },
    qualityChecks: ['standards'],
    preflightEvidence: [{ check: 'standards', status: 'PASS', candidateSha: baseSha }],
    attempts: 4, policy: { maxAttempts: 6 }, planHash: 'original', round: 2
  };
  const result = await localRepair(config, run, prevSha, fixSha);
  assert.equal(result.needsPreflight, false);
  assert.deepEqual(result.files, ['file.js']);

  // In runner, verify_local_repair routes directly to 'test' without wiping preflightEvidence
  const { original: draft } = drafts(baseSha);
  draft.tasks = [{ id: 'settings', title: 'Update file', paths: ['file.js'], behaviors: draft.behaviors.map(b => b.id), dependsOn: [] }];
  draft.cases = draft.cases.map(c => ({ ...c, owner: 'settings' }));
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = traceFixture(t);
  const fullConfig = {
    profile: 'local', project: draft.project, platform: draft.platform, repo,
    maxRepairs: 0,
    agents: { first: { provider: 'codex' }, reviewer: { provider: 'codex' } },
    defaultAgent: 'first', reviewAgent: 'reviewer', requiredChecks: ['standards', 'functional', 'review'],
    checks: {
      standards: { mode: 'quality', kind: 'standards', command: ['node', '--check', 'file.js'] },
      functional: { mode: 'web', start: ['node', 'file.js', '{port}'], origin: 'http://127.0.0.1:49000' }
    },
    stages: { requirements: 'req', implement: 'impl', review: 'review', test: 'test' }
  };
  const clients = new Map([['req', { call: async () => ({ baseline: draft, revision: revisionFor(draft) }) }]]);
  for (const stage of ['implement', 'review', 'test']) {
    clients.set(stage === 'implement' ? 'impl' : stage, {
      async call(tool, { request } = {}) {
        if (tool === 'describe_stage') return { version: draft.version, stage, platform: 'web', project: draft.project, checks: ['standards', 'functional'], contract: stage };
        if (stage === 'implement') return { state: 'FINISHED', result: { status: 'PASS', candidateSha: prevSha, inputSha: baseSha, ...receipt(request.agent, 'developer') } };
        if (stage === 'test') {
          const std = req => evidence(req, 'standards', 'PASS', {
            kind: 'standards', source: 'command', metrics: { exitCode: 0, elapsedMs: 10 },
            log: store.put('test/log', Buffer.from('ok'))
          });
          if (request.operation === 'preflight') {
            return { state: 'FINISHED', result: { status: 'PASS', checks: [std({ ...request, candidateSha: baseSha })] } };
          }
          return { state: 'FINISHED', result: { status: 'PASS', checks: [
            std(request),
            evidence(request, 'functional', 'PASS', { cases: draft.cases.map(c => passingCase(c, store)) })
          ] } };
        }
        return { state: 'FINISHED', result: { status: 'FAIL', findings: [{ severity: 'blocking', path: 'file.js', line: 1, summary: 'fail' }], check: evidence(request, 'review', 'FAIL', receipt(request.agent, 'review')) } };
      }
    });
  }
  const runner = createRunner(db, fullConfig, store, clients);
  const plan = await runner.tools.validate_draft.call({ draft });
  const { id: runId } = await runner.tools.approve_and_start.call({ draftId: 'pilot', version: 1, planHash: plan.planHash, approval: plan.revision });
  for (let i = 0; i < 15; i++) {
    await runner.tick();
    if (runner.tools.run_status.call({ runId }).paused) break;
  }
  const previewFix = await runner.tools.verify_local_repair.call({ runId, previous: prevSha, candidate: fixSha });
  assert.equal(previewFix.needsPreflight, false);
  const applied = await runner.tools.verify_local_repair.call({ runId, previous: prevSha, candidate: fixSha, approval: previewFix.planHash });
  assert.equal(applied.phase, 'test');
  assert.equal(applied.preflightEvidence.length, 1);
});

test('reviewInput and review pass incrementalDiff and re-review guidance when previousCandidateSha is present', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-incr-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const repo = path.join(root, 'repo');
  const state = path.join(root, 'state');
  fs.mkdirSync(repo, { recursive: true });
  const g = (...args) => git(repo, args);
  await g('init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'app.js'), 'const v = 1;\n');
  await g('add', 'app.js');
  await g('commit', '-m', 'base');
  const baseSha = await g('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'app.js'), 'const v = 2;\n');
  await g('add', 'app.js');
  await g('commit', '-m', 'prev');
  const prevSha = await g('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'app.js'), 'const v = 3;\n');
  await g('add', 'app.js');
  await g('commit', '-m', 'curr');
  const currSha = await g('rev-parse', 'HEAD');

  const promptFile = path.join(root, 'captured-prompt.txt');
  const fakeReviewer = path.join(root, 'reviewer.cjs');
  fs.writeFileSync(fakeReviewer, `
    const fs = require('node:fs');
    const prompt = fs.readFileSync(0, 'utf8');
    fs.writeFileSync(${JSON.stringify(promptFile)}, prompt);
    console.log(JSON.stringify(require(${JSON.stringify(require.resolve("../delivery/examples/demo/review-fixture.cjs"))}).demoReview(prompt)));
  `);
  const store = traceFixture(t);
  const inline = reviewInput({ baseSha, candidateSha: currSha, deliveryHistory: { previousCandidateSha: prevSha } }, '1 file changed', [], store, 'app.js | 2 +-');
  assert.match(inline, /"incrementalDiff":"app\.js \| 2 \+-"/)

  const config = {
    project: 'proj', platform: 'web', repo, state, requiredChecks: ['review'],
    agents: { reviewer: { role: 'review', command: process.execPath, args: [fakeReviewer], readOnly: true } },
    reviewAgent: 'reviewer'
  };
  const runReview = review(config, state, store);
  const res = await runReview({
    version: VERSION, runId: 'run-1', project: 'proj', platform: 'web', revision: 'a'.repeat(64),
    baseSha, candidateSha: currSha, requiredChecks: [], evidence: [], baselineEvidence: [],
    behaviors: [], cases: [], deliveryHistory: { previousCandidateSha: prevSha }, agent: 'reviewer'
  }, { key: 'rev-1', signal: new AbortController().signal });
  assert.equal(res.status, 'PASS');
  const prompt = fs.readFileSync(promptFile, 'utf8');
  assert.match(prompt, /measurement-scope caveats.*severity "note"/);
  assert.match(prompt, /previousCandidateSha\.\.candidateSha/);
  assert.match(prompt, /Report ALL blocking defects across all changed files in one single response/);
  assert.match(prompt, /incrementalDiff/);

  // A stale reviewer hint may name another branch. It must not narrow the scope.
  await g('checkout','-b','unrelated',baseSha);
  fs.writeFileSync(path.join(repo,'app.js'),'const v = 4;\n');
  await g('commit','-am','other branch');
  const unrelated = await g('rev-parse','HEAD');
  await runReview({
    version: VERSION, runId: 'run-1', project: 'proj', platform: 'web', revision: 'a'.repeat(64),
    baseSha, candidateSha: currSha, requiredChecks: [], evidence: [], baselineEvidence: [],
    behaviors: [], cases: [], deliveryHistory: { previousCandidateSha: unrelated,
      previousBlockers:[{summary:'check the failure path'}] }, agent: 'reviewer'
  }, { key: 'rev-2', signal: new AbortController().signal });
  const full = fs.readFileSync(promptFile,'utf8');
  assert.match(full,/Complete patch from/);
  assert.match(full,/check the failure path/);
  assert.doesNotMatch(full,/incrementalDiff|previousCandidateSha/);
});

test('worker preserves normal session resume across 3+ repairs without cutting off context', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-resume-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const repo = path.join(root, 'repo');
  const state = path.join(root, 'state');
  fs.mkdirSync(repo, { recursive: true });
  const g = (...args) => git(repo, args);
  await g('init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'app.js'), '0\n');
  await g('add', 'app.js');
  await g('commit', '-m', 'base');
  const baseSha = await g('rev-parse', 'HEAD');

  const callsLog = path.join(root, 'calls.jsonl');
  const fakeDev = path.join(root, 'dev.cjs');
  fs.writeFileSync(fakeDev, `
    const fs = require('node:fs');
    const prompt = fs.readFileSync(0, 'utf8');
    const argv = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ argv, firstLine: prompt.split('\\n')[0] }) + '\\n');
    console.log(JSON.stringify({ session_id: argv[0] || 'sess-initial', result: 'ok', usage: { input_tokens: 700000, output_tokens: 100 } }));
  `);
  const store = traceFixture(t);
  const config = {
    project: 'proj', platform: 'web', repo, state,
    agents: { dev: { role: 'developer', command: process.execPath, args: [fakeDev], resumeArgs: ['{session}'], readOnly: false } },
    defaultAgent: 'dev'
  };
  const runWorker = worker(config, state, store);
  const req = key => ({
    version: VERSION, runId: 'run-resume', project: 'proj', platform: 'web', revision: 'a'.repeat(64),
    baseSha, task: { id: 'T01', title: 'Edit app', paths: ['app.js'], behaviors: [] },
    behaviors: [], cases: [], agent: 'dev', jobKey: key
  });

  for (const i of [1, 2, 3, 4]) {
    const res = await runWorker(req('job-' + i), { signal: new AbortController().signal });
    assert.equal(res.status, 'PASS');
  }

  const lines = fs.readFileSync(callsLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.length, 4);
  assert.match(lines[0].firstLine, /^Implement this approved task/);
  assert.deepEqual(lines[0].argv, []);
  for (const idx of [1, 2, 3]) {
    assert.match(lines[idx].firstLine, /^Repair this task/);
    assert.deepEqual(lines[idx].argv, ['sess-initial']);
  }
});

test('testing and qa-report batch all failed QA cases in one pass', async t => {
  const { summary } = require('../delivery/qa-report.cjs');
  const multi = {
    status: 'FAIL',
    caseId: 'c1',
    cases: [
      { id: 'c1', status: 'FAIL', lastControl: 'k1', reason: 'first issue' },
      { id: 'c2', status: 'PASS', lastControl: 'k2', reason: 'ok' },
      { id: 'c3', status: 'FAIL', lastControl: 'k3', reason: 'second issue' }
    ]
  };
  assert.equal(summary(multi), '独立 QA · 1/3 条通过 · 失败 c1、c3 · c1 first issue');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-batch-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const repo = path.join(root, 'repo');
  const state = path.join(root, 'state');
  fs.mkdirSync(repo, { recursive: true });
  const g = (...args) => git(repo, args);
  await g('init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'web.cjs'), `
    const http = require('node:http');
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><div data-testid="k1">1</div><div data-testid="k2">2</div><div data-testid="k3">3</div></body></html>');
    });
    srv.listen(Number(process.argv[2]), '127.0.0.1');
  `);
  const qaScript = `console.log(JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'agent_message',
      text: JSON.stringify({
        status: 'FAIL', caseId: 'c1', summary: 'multiple gaps',
        cases: [
          { id: 'c1', status: 'FAIL', lastControl: 'k1', reason: 'gap 1' },
          { id: 'c2', status: 'PASS', lastControl: 'k2', reason: 'ok' },
          { id: 'c3', status: 'FAIL', lastControl: 'k3', reason: 'gap 3' }
        ]
      })
    }
  }));`;
  const fakeQa = path.join(root, 'qa.cjs');
  fs.writeFileSync(fakeQa, `#!${process.execPath}\n${qaScript}\n`);
  fs.chmodSync(fakeQa, 0o755);
  if (process.platform === 'win32') fs.writeFileSync(path.join(repo, 'exec'), qaScript + '\n');
  await g('add', '.');
  await g('commit', '-m', 'base');
  const candidateSha = await g('rev-parse', 'HEAD');

  const { testing } = require('../delivery/testing.cjs');
  const store = traceFixture(t);
  const config = {
    project: 'proj', platform: 'web', repo, state,
    agents: { qa: { provider: 'codex', role: 'qa', command: process.platform === 'win32' ? process.execPath : fakeQa, args: [], readOnly: true } },
    qaAgent: 'qa',
    checks: { functional: { mode: 'web', start: ['node', 'web.cjs', '{port}'], origin: 'http://127.0.0.1:49123' } }
  };
  const verify = testing(config, state, store);
  const res = await verify({
    version: VERSION, runId: 'run-qa', project: 'proj', platform: 'web', revision: 'a'.repeat(64),
    candidateSha, checks: ['functional'], includeQA: true, qaAgent: 'qa',
    cases: ['c1', 'c2', 'c3'].map((id, idx) => ({
      id, check: 'functional',
      steps: [{ action: 'go', path: '/' }, { action: 'visible', testId: 'k' + (idx + 1) }]
    }))
  }, { key: 'qa-batch', signal: new AbortController().signal });
  assert.equal(res.status, 'FAIL');
  const qa = res.checks.find(c => c.check === 'qa');
  assert.equal(qa.status, 'FAIL');
  assert.deepEqual(qa.cases.map(c => c.id), ['c1', 'c3']);
  assert.match(qa.summary, /c1、c3/);
});

test('failed lint, missing receipt, incomplete review or changed plan cannot advance the review range',()=>{
  const {previousReview}=require('../delivery/review.cjs');
  const candidateSha='d'.repeat(40),revision='1'.repeat(64),platform='web';
  const findings=Array.from({length:21},(_,i)=>({severity:'blocking',summary:'defect '+i}));
  const result={status:'FAIL',findings};
  const run={revision,platform,stageAttempts:[{stage:'review',status:'FAIL',candidateSha,result}]};
  const read=()=>previousReview(run,'r');
  assert.equal(read().previousCandidateSha,undefined);
  result.check=evidence({revision,platform,candidateSha},'review','FAIL',{
    agent:'r',findings,evidenceGaps:[],log:{type:'review/log',version:VERSION,sha256:'2'.repeat(64)},
    context:{coverage:{complete:true},role:'review',mode:'fresh',resumed:false,resumeRequested:false,promptBytes:100,reviewMode:'full'}});
  assert.equal(read().previousCandidateSha,candidateSha);
  assert.deepEqual(read().previousBlockers,findings);
  assert.equal(previousReview(run,'another').previousCandidateSha,undefined);
  for(const patch of [{revision:'3'.repeat(64)},{candidateSha:'a'.repeat(40)},{log:undefined},
    {evidenceGaps:['qa']},{context:{...result.check.context,reviewMode:'scoped'}}]){
    const old=result.check;
    result.check={...old,...patch};
    assert.equal(read().previousCandidateSha,undefined);
    result.check=old;
  }
});
