// Isolated gate integration with real Git and collector. Stage clients below
// simulate the prerequisite failed review only, not the repair API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { localRepair } = require('../delivery/local-repair.cjs');
const { createRunner } = require('../delivery/runner.cjs');
const { git } = require('../delivery/git.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { settingsFor } = require('../delivery/plan.cjs');
const { evidence, revisionFor } = require('../delivery/protocol.cjs');
const { passingCase, traceFixture } = require('./delivery-trace-fixture.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');
const fixtureSource=`const test=require('node:test'),assert=require('node:assert/strict');
test('value on disk',()=>{
  const value=require('node:fs').readFileSync('file.js','utf8').trim();
  assert.equal(value,'const a = 3;');
  console.log('observation '+value);
});
`;
test('operator validates collector and runner correction receipt binding and denies approval replay', async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'local-repair-preflight-'));
  t.after(() => fs.rmSync(repo, { force: true, recursive: true }));
  const g = (...args) => git(repo, args);
  await g('init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'file.js'), 'const a = 1;\n');
  fs.mkdirSync(path.join(repo,'tests'));
  fs.writeFileSync(path.join(repo,'tests/verify.test.js'),fixtureSource);
  await g('add','tests','file.js');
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
  const fullConfig = {state:repo,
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
  const {hash}=require('../delivery/protocol.cjs');
  const {readProof}=require('../delivery/local-proof.cjs');
  const {candidateReceipts}=require('../delivery/review-evidence.cjs');
  const configFile=path.join(repo,'cfg.json');
  fs.writeFileSync(configFile,JSON.stringify(fullConfig));
  const caseId=draft.cases[0].id;
  const sourceId=require('node:child_process').execFileSync(process.execPath,[
    'delivery/local-proof.cjs',configFile,runId,caseId,fixSha,'tests/verify.test.js:value on disk'
  ],{encoding:'utf8',env:{...process.env,NODE_TEST_CONTEXT:undefined}}).trim();
  const prove={candidate:fixSha,previous:prevSha,runId};
  const invoke=opts=>runner.tools.verify_local_repair.call({...prove,...opts});
  const proofs=[{caseId,sourceId}];
  const dir=path.join(repo,'review-receipts');
  const report=fs.readFileSync(path.join(dir,sourceId));
  const state=()=>runner.tools.run_status.call({runId});
  const reject=async patch=>{
    const data=Buffer.from(JSON.stringify({...JSON.parse(report),...patch}));
    const key='local-'+hash(data);
    fs.writeFileSync(path.join(dir,key),data);
    await assert.rejects(invoke({proofs:[{caseId,sourceId:key}]}),/本地报告与本次核证不匹配/);
    assert.equal(state().candidateSha,prevSha);
    assert.equal(state().paused,true);
  };
  for(const patch of [{sha:prevSha},{caseId:'other'},{runId:'other'},{project:'other'},{platform:'other'},{rows:[]},{rows:[{id:'x',file:'x',status:'FAIL',assertions:['a']}]}])await reject(patch);
  const noProof=await invoke({});
  const preview=await invoke({proofs});
  assert.notEqual(noProof.planHash,preview.planHash);
  await assert.rejects(invoke({approval:preview.planHash}),/Correction changed/);
  await assert.rejects(invoke({approval:noProof.planHash,proofs}),/Correction changed/);
  fs.appendFileSync(path.join(dir,sourceId),' ');
  await assert.rejects(invoke({approval:preview.planHash,proofs}),/报告已损坏/);
  fs.writeFileSync(path.join(dir,sourceId),report);
  assert.equal(state().candidateSha,prevSha);
  const accepted=await invoke({approval:preview.planHash,proofs});
  assert.equal(accepted.phase,'test');
  assert.equal(accepted.candidateSha,fixSha);
  assert.equal(accepted.paused,false);
  assert.equal(accepted.reviewSupplements.length,1);
  assert.equal(accepted.reviewSupplements[0].sourceId,sourceId);
  assert.deepEqual(accepted.reviewSupplements[0].rows[0].observations,['const a = 3;']);
  assert.equal(accepted.evidence.length,0);
  await assert.rejects(invoke({approval:preview.planHash,proofs}),/Only a paused/);
  console.log('observation Candidate module source '+readProof.toString().replace(/\s+/g,' '));
  console.log('observation Candidate module source '+candidateReceipts.toString().replace(/\s+/g,' '));
  console.log('observation Isolated real git + operator local-proof collector + in-memory SQLite createRunner.verify_local_repair. Fixture stages only to reach paused review. Collector executed value on disk. Rejected individually rehashed wrong SHA, case, run, project, platform, empty rows and FAIL. Approval removal, addition, byte tamper and replay rejected. Correct proof retained and all candidate gates pending, phase '+accepted.phase);
});
