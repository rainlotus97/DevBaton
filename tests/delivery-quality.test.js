const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { git } = require('../delivery/git.cjs');
const { artifacts, VERSION, revisionFor } = require('../delivery/protocol.cjs');
const { testing } = require('../delivery/testing.cjs');
const { review } = require('../delivery/review.cjs');
const { validateQuality, validQualityEvidence } = require('../delivery/quality.cjs');

const standards = { mode: 'quality', kind: 'standards', command: ['node', '--check', 'source.cjs'] };
const timing = { mode: 'quality', kind: 'performance', maxDurationMs: 60000, command: ['node', 'source.cjs'] };
const memory = { mode: 'quality', kind: 'memory', maxRssMiB: 4096, report: 'metrics.json',
  command: ['node', '-e', "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({peakRssMiB:process.resourceUsage().maxRSS/1024}))",
    '{output}/metrics.json'] };

function reported(spec, content) {
  return { ...spec, report: 'metrics.json', command: ['node', '-e',
    "require('node:fs').writeFileSync(process.argv[1], process.argv[2])", '{output}/metrics.json', content] };
}

async function project(t, checks, initial = "console.log('base');\n") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-quality-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  await git(repo, ['init', '-b', 'main']);
  const source = path.join(repo, 'source.cjs');
  fs.writeFileSync(source, initial);
  await git(repo, ['add', 'source.cjs']);
  await git(repo, ['commit', '-m', 'Base']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(source, "console.log('candidate');\n");
  await git(repo, ['commit', '-am', 'Candidate']);
  const candidateSha = await git(repo, ['rev-parse', 'HEAD']);
  const config = { project: 'pilot', platform: 'web', checks, requiredChecks: Object.keys(checks), repo };
  const store = artifacts(path.join(root, 'artifacts'));
  const state = path.join(root, 'test');
  const run = testing(config, state, store);
  const inspect = review(config, path.join(root, 'review'), store);
  const request = { version: VERSION, project: config.project, platform: config.platform, revision: revisionFor('draft'),
    checks: config.requiredChecks, cases: [], includeQA: false, candidateSha, baseSha };
  const start = (key, data = {}) => run({ ...request, ...data }, { key, signal: new AbortController().signal });
  const audit = (key, data) => inspect({ ...request, ...data }, { key, signal: new AbortController().signal });
  return { state, config, store, start, audit, request };
}

test('quality configuration requires explicit measurements and valid budgets', () => {
  for (const spec of [standards, timing, memory, reported(timing, '{}')]) validateQuality(spec, 'check');
  for (const spec of [
    null, { ...standards, baselineCommand: [] }, { ...standards, kind: 'unknown' }, { ...standards, command: 'lint' }, { ...standards, command: [''] },
    { ...standards, maxDurationMs: 100 }, { ...timing, maxDurationMs: 0 }, { ...timing, maxDurationMs: NaN },
    { ...timing, maxDurationMs: '50' }, { ...timing, timeoutMs: 0 }, { ...memory, maxRssMiB: Infinity },
    { ...memory, command: ['node', 'other.cjs'] }, { ...memory, report: undefined },
    ...['', '../memory.json', 'dir/./memory.json', '/outside.json', 'C:\\file.json'].map(report => ({ ...memory, report }))
  ]) assert.throws(() => validateQuality(spec, 'check'), /check:/);
});

test('fresh baseline and candidate measure command time and process peak RSS and preserve proof', async t => {
  const checks = { lint: standards, time: timing, resident: memory, scenario: reported({ ...timing, maxDurationMs: 5.5 }, '{"durationMs":5.5}') };
  const { store, start, request, config } = await project(t, checks);
  config.qaAgent = 'must-not-run';
  for (const [key, candidateSha] of [['before', request.baseSha], ['after', request.candidateSha]]) {
    const result = await start(key, { candidateSha });
    assert.equal(result.status, 'PASS', JSON.stringify(result));
    assert.deepEqual(result.missing, []);
    assert.equal(result.checks.length, 4);
    for (const row of result.checks) {
      assert.equal(row.candidateSha, candidateSha);
      assert.equal(row.revision, request.revision);
      assert.equal(row.metrics.exitCode, 0);
      assert.ok(row.metrics.elapsedMs > 0);
      assert.ok(row.summary);
      assert.ok(validQualityEvidence(checks[row.check], row));
      assert.equal(validQualityEvidence(checks[row.check], { ...row, log: undefined }), false);
      assert.match(store.get(row.log).toString(), /exitCode=0/);
    }
    const [, command, rss, scenario] = result.checks;
    assert.equal(command.metrics.durationMs, command.metrics.elapsedMs);
    assert.equal(command.source, 'command');
    assert.match(store.get(command.log).toString(), new RegExp(key === 'before' ? 'base' : 'candidate'));
    assert.equal(rss.metrics.peakRssMiB, JSON.parse(store.get(rss.report)).peakRssMiB);
    assert.ok(rss.metrics.peakRssMiB > 0);
    assert.equal(scenario.source, 'report');
    assert.equal(scenario.metrics.durationMs, 5.5);
    assert.equal(scenario.limits.maxDurationMs, 5.5);
    for (const change of [{ report: null }, { limits: {} }, { source: 'command' },
      { metrics: { ...scenario.metrics, durationMs: 6 } }, { metrics: { ...scenario.metrics, durationMs: 0 } }]) {
      assert.equal(validQualityEvidence(checks.scenario, { ...scenario, ...change }), false);
    }
  }
});

test('independent quality gates all run on failure, preserve logs and reject over-budget values', async t => {
  const checks = {
    lint: { ...standards, command: ['node', '-e', "console.error('bad line 2');process.exitCode=2"] },
    later: { command: ['node', 'source.cjs'] },
    slow: reported({ ...timing, maxDurationMs: 5 }, '{"durationMs":5.01}'),
    huge: reported({ ...memory, maxRssMiB: 40 }, '{"peakRssMiB":46.5}'),
    command: { ...timing, maxDurationMs: 0.0001 },
    failedReport: reported(memory, '{"peakRssMiB":40,"status":"FAIL"}')
  };
  const { store, start } = await project(t, checks);
  const result = await start('over');
  assert.equal(result.status, 'FAIL');
  assert.deepEqual(result.checks.map(row => row.status), ['FAIL', 'PASS', 'FAIL', 'FAIL', 'FAIL', 'FAIL']);
  const [lint, , slow, huge] = result.checks;
  assert.equal(lint.metrics.exitCode, 2);
  assert.match(store.get(lint.log).toString(), /bad line 2/);
  assert.deepEqual(result.checks.slice(2, 5).map(row => row.category), Array(3).fill('BUDGET_EXCEEDED'));
  assert.equal(result.checks[5].category, 'QUALITY_REPORT_FAILED');
  assert.match(slow.summary, /5.01 ms/);
  assert.match(huge.summary, /46.5 MiB/);
  assert.equal(store.get(huge.report).toString(), '{"peakRssMiB":46.5}');
});

test('missing, stale, malformed or incomplete reports and timed out processes cannot pass', async t => {
  const checks = {
    timeout: { ...timing, command: ['node', '-e', 'setTimeout(()=>{}, 30000)'], timeoutMs: 100 },
    stale: { ...memory, command: ['node', 'source.cjs', '{output}'] },
    invalid: reported(memory, 'invalid JSON'),
    missing: reported(timing, '{"other":9}'),
    zero: reported(memory, '{"peakRssMiB":0}'),
    wrongType: reported(memory, '{"peakRssMiB":"50"}'),
    unknownStatus: reported(memory, '{"peakRssMiB":40,"status":"UNKNOWN"}')
  };
  const { store, start, state } = await project(t, checks);
  const stale = path.join(state, 'reports', 'bad', 'stale');
  fs.mkdirSync(stale, { recursive: true });
  fs.writeFileSync(path.join(stale, 'metrics.json'), '{"peakRssMiB":12}');
  const result = await start('bad');
  assert.equal(result.status, 'UNAVAILABLE');
  assert.deepEqual(result.missing, Object.keys(checks));
  assert.ok(result.checks.every(row => row.status === 'UNAVAILABLE' && row.log));
  assert.equal(result.checks[0].category, 'ENVIRONMENT_TIMEOUT');
  assert.ok(result.checks.slice(1).every(row => row.category === 'INVALID_QUALITY_REPORT'));
  assert.equal(result.checks[1].report, undefined);
  assert.equal(store.get(result.checks[2].report).toString(), 'invalid JSON');
  const invalidBinding = await start('binding', { checks: ['stale'], cases: [{ check: 'stale', id: 'case' }] });
  assert.match(invalidBinding.checks[0].summary, /cannot attest/);
});

const reader = code => ({ command: process.execPath, args: ['-e', code], readOnly: true });

test('read-only QA and review propagate quota exhaustion and accept a configured replacement', async t => {
  const { config, store, start, audit, request } = await project(t, { rss: memory });
  config.qaAgent = 'limited';
  config.reviewAgent = 'limitedReview';
  config.agents = {
    limitedReview: reader("console.error('usage limit reached private-phrase'); process.exitCode=1"),
    limited: reader("console.error('usage limit reached private-phrase'); process.exitCode=1"),
    qa: reader("console.log(JSON.stringify({status:'PASS',summary:'Measured'}))"),
    reviewer: reader(`let text=''; process.stdin.on('data', part => text+=part); process.stdin.on('end', () => {
      const data = JSON.parse(text.split('\\n').at(-1));
      if (!['[standards]', '[memory]', '[performance]', 'peak RSS'].every(tag => text.includes(tag)) ||
        !data.evidence[0].metrics.peakRssMiB || !data.evidence[0].limits.maxRssMiB ||
        data.baselineEvidence[0].candidateSha !== data.base) process.exitCode=1;
      console.log(JSON.stringify(require(${JSON.stringify(require.resolve("../delivery/examples/demo/review-fixture.cjs"))}).demoReview(text)));
    })`)
  };
  config.reviewNeeds = [];
  const baselineEvidence = (await start('pre', { candidateSha: request.baseSha })).checks;
  const quota = await start('qa-limited', { includeQA: true });
  const qa = await start('replacement', { includeQA: true, qaAgent: 'qa' });
  assert.equal(qa.status, 'PASS');
  assert.equal(qa.checks.at(-1).agent, 'qa');
  assert.equal(quota.checks.at(-1).code, 'QUOTA');
  config.requiredChecks = ['rss', 'qa'];
  const reviewData = { baselineEvidence, evidence: qa.checks, qaAgent: 'qa' };
  const reviewQuota = await audit('review-limited', reviewData);
  for (const result of [quota, reviewQuota]) {
    assert.equal(result.status, 'UNAVAILABLE');
    assert.equal(result.code, 'QUOTA');
    assert.equal(result.agent, result === quota ? 'limited' : 'limitedReview');
    assert.equal(result.failure.code, 'QUOTA');
    assert.deepEqual(JSON.parse(store.get(result.log)), result.failure);
    assert.doesNotMatch(JSON.stringify(result), /private-phrase/);
  }
  const passed = await audit('review-valid', { ...reviewData, agent: 'reviewer' });
  assert.equal(passed.status, 'PASS', JSON.stringify(passed));
  const stale = await audit('review-stale-qa', { ...reviewData, agent: 'reviewer', qaAgent: 'limited' });
  assert.equal(stale.status, 'REVIEW');
  assert.deepEqual(stale.evidenceGaps, ['qa']);
  const gap = await audit('review-gap', { ...reviewData, agent: 'reviewer', baselineEvidence: [{ ...baselineEvidence[0], metrics: {} }] });
  assert.equal(gap.status, 'REVIEW');
  assert.deepEqual(gap.evidenceGaps, ['baseline:rss']);
  assert.equal(gap.context, undefined);
  assert.equal(stale.context, undefined);
  config.agents.uncertain = reader(`console.log(JSON.stringify({status:'REVIEW',
    findings:[{severity:'blocking',path:'code.js',summary:'Observation missing'}]}))`);
  const uncertain = await audit('review-dispute', {...reviewData,agent:'uncertain'});
  assert.equal(uncertain.status,'REVIEW');
});

test('two concurrent model snapshots share the service resource queue', {timeout:20000}, async t=>{
  const {DatabaseSync}=require('node:sqlite');
  const {stageTools}=require('../delivery/server.cjs');
  const {defaultRoles}=require('../delivery/model-policy.cjs');
  const {config,state,store,request}=await project(t,{standards:{...standards,command:['node','-e',`
    const fs=require('node:fs'),path=require('node:path');
    const lock=path.join(process.cwd(),'..','exclusive');
    fs.mkdirSync(lock);
    setTimeout(()=>fs.rmdirSync(lock),400);
  `]}});
  const db=new DatabaseSync(':memory:'), cleanup=[];
  const tools=stageTools('test',{...config,modelCenter:true},db,store,state,cleanup);
  try{
    const jobs=['first','second'].map(jobKey=>{
      const modelRoles=defaultRoles();
      modelRoles.qa.model=jobKey;
      return tools.start.call({request:{...request,jobKey,modelRoles}});
    });
    for(const {jobId} of jobs){
      let row;
      do {
        await new Promise(resolve=>setTimeout(resolve,25));
        row=tools.status.call({jobId});
      } while(row.state!=='FINISHED');
      assert.equal(row.result.status,'PASS',JSON.stringify(row.result));
    }
  }finally{
    await Promise.all(cleanup.map(stop=>stop()));
    db.close();
  }
});

test('fallback checks the entire frozen range even when HEAD alone is clean', async t => {
  const { config, start, store } = await project(t, { standards });
  const { repo } = config;
  config.checks.standards = (await require('../delivery/project-auto.cjs').detectProject(repo)).config.checks.standards;
  const change = async (file, content) => {
    fs.writeFileSync(path.join(repo, file), content);
    await git(repo, ['add', file]);
    await git(repo, ['commit', '-m', file]);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const badBase = await change('first.txt', 'error  \n');
  const preflight = await start('preflight', { baseSha: badBase, candidateSha: badBase });
  assert.equal(preflight.checks[0].status, 'FAIL');
  assert.match(store.get(preflight.checks[0].log).toString(), /first\.txt/);
  const candidateSha = await change('last.txt', 'clean\n');
  await git(repo, ['show', '--check', '--format=short', 'HEAD']);
  const result = await start('missed', { candidateSha });
  assert.equal(result.checks[0].status, 'FAIL');
  assert.match(store.get(result.checks[0].log).toString(), /first\.txt/);
  const clean = await change('first.txt', 'fixed\n');
  assert.equal((await start('fixed', { candidateSha: clean })).status, 'PASS');
  assert.notEqual((await start('missing', { candidateSha: clean, baseSha: undefined })).status, 'PASS');
  assert.notEqual((await start('reversed', { candidateSha, baseSha: clean })).status, 'PASS');
});

test('fallback preflight inspects a root commit against the empty tree', async t => {
  for (const invalid of [true, false]) {
    const { config, start, store, request } = await project(t, { standards }, invalid ? 'bad  \n' : 'clean\n');
    config.checks.standards = (await require('../delivery/project-auto.cjs').detectProject(config.repo)).config.checks.standards;
    const result = await start('root', { candidateSha: request.baseSha });
    assert.equal(result.checks[0].status, invalid ? 'FAIL' : 'PASS');
    if (invalid) assert.match(store.get(result.checks[0].log).toString(), /source\.cjs/);
  }
});

test('fallback preflight checks changes brought in by a merge', async t => {
  const { config, start, store } = await project(t, { standards });
  const { repo } = config;
  config.checks.standards = (await require('../delivery/project-auto.cjs').detectProject(repo)).config.checks.standards;
  await git(repo, ['checkout', '-b', 'side']);
  fs.writeFileSync(path.join(repo, 'side.txt'), 'bad  \n');
  await git(repo, ['add', 'side.txt']);
  await git(repo, ['commit', '-m', 'Side']);
  await git(repo, ['checkout', 'main']);
  await git(repo, ['merge', '--no-ff', '-m', 'Merge', 'side']);
  const sha = await git(repo, ['rev-parse', 'HEAD']);
  const result = await start('merge', { baseSha: sha, candidateSha: sha });
  assert.equal(result.checks[0].status, 'FAIL');
  assert.match(store.get(result.checks[0].log).toString(), /side\.txt/);
});
