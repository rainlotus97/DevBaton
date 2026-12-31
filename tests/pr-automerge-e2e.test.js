'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');

const { createRunner } = require('../delivery/runner.cjs');
const { gitHubPublisher } = require('../delivery/publish.cjs');
const { git } = require('../delivery/git.cjs');
const { formatCommitSubject } = require('../delivery/release-policy.cjs');
const { artifacts, revisionFor, evidence, VERSION } = require('../delivery/protocol.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');
const { testing } = require('../delivery/testing.cjs');
const { encodePng } = require('../packages/verifier/png-diff.js');

// Reusable loopback remote and real Runner. A caller can provide a local
// application, independent audit worker and a bare-repository merge strategy.
async function createPrFixture(t, automatic, options={}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-pr-e2e-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const remoteDir = path.join(root, 'remote.git');
  const repoDir = path.join(root, 'repo');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(remoteDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  await git(remoteDir, ['init', '--bare', '-b', 'dev']);
  await git(root, ['clone', remoteDir, repoDir]);
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'src/app.js'), 'export const v = 1;\n');
  fs.writeFileSync(path.join(repoDir, 's.cjs'), `
    const old = require('node:fs').readFileSync('src/app.js','utf8').includes('v = 1');
    require('node:http').createServer((req,res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<div data-testid="ok">' + (old ? 'old' : 'fixed') + '</div>');
    }).listen(Number(process.argv[2]),'127.0.0.1');`);
  fs.writeFileSync(path.join(repoDir, 'card.html'), `<style>body { margin:0; background:#fff }
    @media (prefers-color-scheme:dark) {body {background:#191b20}}
    #ok { width:40px;height:8px; background:#ff803f; position:absolute;left:8px;top:8px }
    </style><div data-ir-id="card" style="width:120px;height:80px"><div id="ok"></div></div>`);
  fs.writeFileSync(path.join(repoDir, 'ir.json'), JSON.stringify({ root: { id: 'card', type: 'Box',
    layout: { boundingBox: { x: 0, y: 0, width: 120, height: 80 } } } }));
  for (const [name,background] of [['light',[255,255,255,255]],['dark',[25,27,32,255]]]) {
    const buf = Buffer.alloc(120*80*4, Buffer.from(background));
    for(let y=8;y<16;y++) buf.fill(Buffer.from([255,128,63,255]),(120*y+8)*4,(120*y+48)*4);
    fs.writeFileSync(path.join(repoDir, name+'.png'), encodePng(120,80,buf));
  }
  await options.seed?.(repoDir);
  await git(repoDir, ['add', '.']);
  await git(repoDir, ['commit', '-m', 'chore(init): seed dev']);
  await git(repoDir, ['push', 'origin', 'HEAD:refs/heads/dev']);
  const baseSha = await git(repoDir, ['rev-parse', 'HEAD']);

  // Mock GitHub REST API supporting PR #10 (conflicting) and PR #11 (clean & mergeable)
  const pulls = new Map();
  let nextNumber = options.firstNumber ?? (automatic ? 11 : 10);
  const tip=ref=>require('node:child_process').execFileSync('git',['rev-parse','--verify',ref],{cwd:remoteDir,encoding:'utf8'}).trim();
  let mergedCount = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      const u = req.url.split('?')[0];
      if (u === '/repos/acme/devbaton/pulls' && req.method === 'GET') {
        const q = new URL(req.url, 'http://127.0.0.1').searchParams;
        const head = (q.get('head') || '').split(':')[1];
        const found = [...pulls.values()].filter(p => p.head.ref === head && p.base.ref === q.get('base'));
        return res.end(JSON.stringify(found));
      }
      if (u === '/repos/acme/devbaton/pulls' && req.method === 'POST') {
        const body = JSON.parse(raw);
        const num = nextNumber++;
        const sha = fs.existsSync(remoteDir)
          ? require('node:child_process').execFileSync('git', ['rev-parse', 'refs/heads/' + body.head], { cwd: remoteDir, encoding: 'utf8' }).trim()
          : '';
        const pr = {
          number: num,
          state: 'open',
          draft: automatic ? body.draft : true,
          merged: false,
          mergeable: automatic || num === 11,
          mergeable_state: automatic || num === 11 ? 'clean' : 'dirty',
          user: { id: 1 },
          html_url: 'https://github.com/acme/devbaton/pull/' + num,
          head: { sha, ref: body.head, repo: { full_name: 'acme/devbaton' } },
          base: { sha: tip('refs/heads/'+body.base), ref: body.base, repo: { full_name: 'acme/devbaton' } }
        };
        pulls.set(num, pr);
        return res.end(JSON.stringify(pr));
      }
      const prMatch = /^\/repos\/acme\/devbaton\/pulls\/(\d+)$/.exec(u);
      if (prMatch && req.method === 'GET') {
        const pr = pulls.get(Number(prMatch[1]));
        if (!pr) { res.statusCode = 404; return res.end('{}'); }
        // Mark Ready for Review when merge_pr polls GET /pulls/:num
        pr.draft = false;
        return res.end(JSON.stringify(pr));
      }
      const revMatch = /^\/repos\/acme\/devbaton\/pulls\/(\d+)\/reviews$/.exec(u);
      if (revMatch) {
        const pr = pulls.get(Number(revMatch[1]));
        if(options.audit && !options.audit(pr.head.sha,'review'))return res.end('[]');
        return res.end(JSON.stringify([{ user: { id: 2 }, state: 'APPROVED', commit_id: pr.head.sha }]));
      }
      if (u.endsWith('/check-runs')) {
        const sha = u.split('/commits/')[1].split('/')[0];
        if(options.audit && !options.audit(sha,'ci'))return res.end(JSON.stringify({total_count:0,check_runs:[]}));
        return res.end(JSON.stringify({ total_count: 1, check_runs: [{ head_sha: sha, status: 'completed', conclusion: 'success' }] }));
      }
      if (u.endsWith('/status')) {
        const sha = u.split('/commits/')[1].split('/')[0];
        return res.end(JSON.stringify({ sha, total_count: 0 }));
      }
      const mergeMatch = /^\/repos\/acme\/devbaton\/pulls\/(\d+)\/merge$/.exec(u);
      if (mergeMatch && req.method === 'PUT') {
        const pr = pulls.get(Number(mergeMatch[1]));
        const expected=JSON.parse(raw).sha;
        if (pr.merged || expected !== pr.head.sha || expected !== tip('refs/heads/'+pr.head.ref) ||
          pr.base.sha !== tip('refs/heads/'+pr.base.ref)) {
          res.statusCode=409;
          return res.end('{}');
        }
        pr.merge_commit_sha = options.merge ? options.merge(remoteDir,pr) : pr.head.sha;
        pr.merged = true;
        mergedCount++;
        return res.end(JSON.stringify({ merged: true, sha: pr.merge_commit_sha }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });

  const prevSecret = process.env.DELIVERY_PUBLISH_SECRET;
  const prevToken = process.env.PR_E2E_TOKEN;
  process.env.DELIVERY_PUBLISH_SECRET = 'e2e-signing-secret';
  process.env.PR_E2E_TOKEN = 'e2e-gh-token';
  t.after(() => {
    if (prevSecret === undefined) delete process.env.DELIVERY_PUBLISH_SECRET; else process.env.DELIVERY_PUBLISH_SECRET = prevSecret;
    if (prevToken === undefined) delete process.env.PR_E2E_TOKEN; else process.env.PR_E2E_TOKEN = prevToken;
  });

  const configPath = path.join(root, 'project.json');
  const config = {
    configFile: configPath,
    project: 'devbaton-e2e',
    platform: 'web',
    profile: 'delivery',
    repo: repoDir,
    state: stateDir,
    target: 'dev',
    agents: { dev: { provider: 'codex' }, qa: { provider: 'codex' }, review: { provider: 'codex' } },
    defaultAgent: 'dev', qaAgent: 'qa', reviewAgent: 'review',
    requiredChecks: ['functional', 'visual', 'night', 'qa', 'review'],
    checks: { functional: { mode: 'web', start: ['node', 's.cjs', '{port}'], origin: 'http://127.0.0.1:0', stepTimeoutMs: 800 },
      visual: { mode: 'visual', ir: 'ir.json', truth: 'light.png', html: 'card.html', theme: 'light' },
      night: { mode: 'visual', ir: 'ir.json', truth: 'dark.png', html: 'card.html', theme: 'dark' } },
    github: {
      provider: 'github',
      repository: 'acme/devbaton',
      target: 'dev',
      remote: 'origin',
      api: 'http://127.0.0.1:' + server.address().port,
      testRemote: remoteDir,
      tokenEnv: 'PR_E2E_TOKEN',
      autoMerge: true,
      protectedBranches: ['main', 'master'],
      commit: { template: '{type}({scope}): {description}', types: ['fix', 'feat'] }
    },
    release: {
      provider: 'github',
      repository: 'acme/devbaton',
      target: 'dev',
      remote: 'origin',
      api: 'http://127.0.0.1:' + server.address().port,
      testRemote: remoteDir,
      tokenEnv: 'PR_E2E_TOKEN',
      autoMerge: true,
      protectedBranches: ['main', 'master'],
      commit: { template: '{type}({scope}): {description}', types: ['fix', 'feat'] }
    },
    stages: { requirements: 'req', implement: 'impl', test: 'test', review: 'review', publish: 'pub' }
  };
  if(automatic)config.github.prMode=config.release.prMode="ready_pr";
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

  const draft = {
    version: VERSION,
    project: 'devbaton-e2e',
    platform: 'web',
    title: '修复 PR 自动合并流程',
    baseSha,
    behaviors: [{ id: 'B01', requirement: '支持 dev 自动合并', flow: '提交并合并', api: { decision: 'none' }, ui: { kind: 'none' }, cases: ['C01','V01','V02'] }],
    tasks: [{ id: 'T01', title: '修复分支自动合并逻辑', paths: ['src/app.js'], behaviors: ['B01'] }],
    cases: [{ id: 'C01', owner: 'T01', check: 'functional', expected: '合并成功', steps: [{ action: 'text', testId: 'ok', value: 'fixed' }] },
      { id: 'V01', owner: 'T01', check: 'visual', expected: '浅色布局保持一致' },
      { id: 'V02', owner: 'T01', check: 'night', expected: '深色布局保持一致' }]
  };

  const store = artifacts(path.join(stateDir, 'artifacts'));
  function scopedReceipt(agent,role){
    const row=receipt(agent,role);
    if(automatic)row.log=store.put(row.log.type,Buffer.from('local fixture '+role));
    return row;
  }
  const runChecks = testing(config, stateDir, store);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());

  let roundNum = 0;
  let candidate1, candidate2;
  const publisher = gitHubPublisher(config);

  const clients = new Map([
    ['req', { call: async () => ({ baseline: draft, revision: revisionFor(draft) }) }],
    ['impl', { call: async (tool, { request } = {}) => {
      if (tool === 'describe_stage') return { version: VERSION, stage: 'implement', platform: 'web', project: 'devbaton-e2e', checks: ['functional'], contract: 'implement' };
      if (request.operation === 'integrate') {
        const sha = request.commits[0];
        return { state: 'FINISHED', result: { status: 'PASS', candidateSha: sha, candidateRef: 'refs/delivery/' + request.runId + '/' + sha } };
      }
      roundNum++;
      // Create a real commit in a detached worktree using formatCommitSubject
      const wt = path.join(root, 'wt-' + roundNum);
      await git(repoDir, ['worktree', 'add', '--detach', wt, baseSha]);
      fs.writeFileSync(path.join(wt, 'src/app.js'), 'export const v = ' + (roundNum + 1) + ';\n');
      await git(wt, ['add', 'src/app.js']);
      const msg = formatCommitSubject(request.task, config.release.commit);
      await git(wt, ['commit', '-m', msg]);
      const sha = await git(wt, ['rev-parse', 'HEAD']);
      if (roundNum === 1) candidate1 = sha;
      else candidate2 = sha;
      return { state: 'FINISHED', result: { status: 'PASS', candidateSha: sha, files: ['src/app.js'], inputSha: baseSha, ...receipt(request.agent, 'developer') } };
    } }],
    ['test', { call: async (tool, { request } = {}) => tool === 'describe_stage'
      ? { version: VERSION, stage: 'test', platform: 'web', project: 'devbaton-e2e', checks: ['functional', 'visual', 'night', 'qa'], contract: 'test' }
      : await (async () => {
        if (request.operation === 'tdd-red') assert.equal(roundNum, 0);
        const result = await runChecks({ ...request, includeQA: false },
          { key: request.jobKey, signal: AbortSignal.timeout(45000) });
        if (request.includeQA) result.checks.push(evidence(request, 'qa', 'PASS', scopedReceipt(request.qaAgent, 'qa')));
        return { state: 'FINISHED', result };
      })() }],
    ['review', { call: async (tool, { request } = {}) => tool === 'describe_stage'
      ? { version: VERSION, stage: 'review', platform: 'web', project: 'devbaton-e2e', checks: ['functional'], contract: 'review' }
      : { state: 'FINISHED', result: { status: 'PASS', check: evidence(request, 'review', 'PASS', scopedReceipt(request.agent, 'review')) } } }],
    ['pub', { call: async (tool, { request } = {}) => {
      if (tool === 'describe_stage') return { version: VERSION, stage: 'publish', platform: 'web', project: 'devbaton-e2e', checks: ['functional'], contract: 'publish' };
      const res = await publisher(request, { signal: AbortSignal.timeout(10000) });
      return { state: 'FINISHED', result: res };
    } }]
  ]);

  const runner = createRunner(db, config, store, clients);

  return {root,repoDir,remoteDir,stateDir,runner,clients,store,draft,baseSha,config,pulls,runChecks,
    get candidate1(){return candidate1},get candidate2(){return candidate2},get mergedCount(){return mergedCount}};
}
module.exports={createPrFixture};

if(require.main===module) for (const automatic of [false,true])test(automatic?'full delivery workflow: start consent, real red, green, paired render and unattended local PR':'full delivery workflow: publish Draft PR -> conflict bounce-back -> single-commit repair -> auto-merge on dev (blocked on main)', async t => {
  const fixture=await createPrFixture(t,automatic);
  const {runner,draft,baseSha,stateDir}=fixture;
  // Verify main branch auto-merge is rejected via configure_git_pr
  await assert.rejects(runner.tools.configure_git_pr.call({
    provider: 'github', repository: 'acme/devbaton', target: 'main', autoMerge: true, apply: false
  }), /受保护分支 main 禁止自动合并/);

  const plan = await runner.tools.validate_draft.call({ draft });
  assert.equal(plan.mergeVerification, true);
  const run = await runner.tools.approve_and_start.call({
    draftId: 'draft-e2e', version: 1, planHash: plan.planHash, approval: plan.revision, ...(automatic&&{autoMerge:plan.planHash})
  });

  if(automatic){
    for(let i=0;i<14;i++)await runner.tick();
    const row=await runner.tools.run_status.call({runId:run.id});
    assert.equal(row.phase,'complete',JSON.stringify([row.hold,row.mergeChecks]));
    assert.equal(row.decision.policyMerge,true);
    assert.equal(row.mergeResult?.status,'merged',JSON.stringify(row.mergeResult));
    assert.equal(row.mergeResult.sha,fixture.candidate1);
    assert.equal(row.pr.number,11);
    assert.deepEqual(row.mergeChecks.tdd.redIds,['C01']);
    assert.deepEqual(row.mergeChecks.visual.comparisons.map(v=>[v.theme,v.diffPercent]),[['light',0],['dark',0]]);
    assert.equal(row.decisions.length,1);
    assert.equal(fixture.mergedCount,1);
    await runner.close();
    return;
  }
  // Drive round 1 through awaiting_acceptance -> publish Draft PR #10
  for (let i = 0; i < 8; i++) await runner.tick();
  const r1 = await runner.tools.run_status.call({ runId: run.id });
  assert.equal(r1.phase, 'awaiting_acceptance', JSON.stringify([r1.hold, r1.evidence]));
  assert.deepEqual(r1.mergeChecks.tdd.redIds, ['C01']);
  assert.equal(r1.mergeChecks.visual.status, 'PASS', JSON.stringify(r1.mergeChecks));
  assert.deepEqual(r1.mergeChecks.visual.comparisons.map(v=>[v.theme,v.diffPercent]),[['light',0],['dark',0]]);
  assert.equal(r1.mergeChecks.eligible, true, JSON.stringify(r1.mergeChecks));
  assert.equal(r1.candidateSha, fixture.candidate1);

  await runner.tools.accept_candidate.call({
    runId: run.id, candidateSha: fixture.candidate1, acceptanceKey: r1.acceptance.acceptanceKey,
    action: 'draft_pr', repository: 'acme/devbaton', target: 'dev'
  });
  for (let i = 0; i < 4; i++) await runner.tick();
  const afterPub1 = await runner.tools.run_status.call({ runId: run.id });
  assert.equal(afterPub1.phase, 'complete', JSON.stringify({ hold: afterPub1.hold, jobs: afterPub1.jobs }));
  assert.equal(afterPub1.pr.number, 10);

  // Attempt merge_pr on PR #10 -> conflict -> return-to-developer!
  const merge1 = await runner.tools.merge_pr.call({
    runId: run.id, repository: 'acme/devbaton', target: 'dev', number: 10,
    sha: fixture.candidate1, baseSha, acceptanceKey: afterPub1.decision.acceptanceKey, confirm: true
  });
  assert.equal(merge1.status, 'return-to-developer');

  const bounced = await runner.tools.run_status.call({ runId: run.id });
  assert.equal(bounced.phase, 'develop');
  assert.equal(bounced.units.T01.state, 'READY');

  // Drive round 2 -> publish repair PR #11 -> merge_pr succeeds!
  for (let i = 0; i < 8; i++) await runner.tick();
  const r2 = await runner.tools.run_status.call({ runId: run.id });
  assert.equal(r2.phase, 'awaiting_acceptance');
  assert.equal(r2.candidateSha, fixture.candidate2);

  await runner.tools.accept_candidate.call({
    runId: run.id, candidateSha: fixture.candidate2, acceptanceKey: r2.acceptance.acceptanceKey,
    action: 'draft_pr', repository: 'acme/devbaton', target: 'dev'
  });
  for (let i = 0; i < 4; i++) await runner.tick();
  const afterPub2 = await runner.tools.run_status.call({ runId: run.id });
  assert.equal(afterPub2.phase, 'complete', JSON.stringify({ hold: afterPub2.hold, jobs: afterPub2.jobs }));
  assert.equal(afterPub2.pr.number, 11);
  assert.match(afterPub2.pr.branch, /-repair-2$/);

  assert.equal(afterPub2.mergeChecks.round, 2);
  assert.equal(afterPub2.mergeChecks.candidateSha, fixture.candidate2);
  assert.equal(afterPub2.mergeBase, baseSha);
  // Stored labels cannot authorize either API. Simulate loss after approval.
  const args = { runId: run.id, repository: 'acme/devbaton', target: 'dev', number: 11,
    sha: fixture.candidate2, baseSha, acceptanceKey: afterPub2.decision.acceptanceKey, confirm: true };
  for (const [tool, ref] of [
    ['merge_pr', afterPub2.stageAttempts.find(a => a.stage === 'tdd-red').result.checks[0].cases[0].trace],
    ['github_merge', afterPub2.evidence.find(e => e.check === 'visual').images.diff]
  ]) {
    const file = path.join(stateDir, 'artifacts', ref.sha256);
    const bytes = fs.readFileSync(file);
    fs.writeFileSync(file, 'corrupt');
    const status = await runner.tools.run_status.call({runId:run.id});
    assert.equal(status.mergeChecks.eligible,false);
    assert.equal(status.mergeBase,undefined);
    await assert.rejects(runner.tools[tool].call(args), /视觉差异与 TDD/);
    assert.equal(fixture.mergedCount, 0);
    fs.writeFileSync(file, bytes);
  }
  const merge2 = await runner.tools.merge_pr.call({
    runId: run.id, repository: 'acme/devbaton', target: 'dev', number: 11,
    sha: fixture.candidate2, baseSha, acceptanceKey: afterPub2.decision.acceptanceKey, confirm: true
  });
  assert.equal(merge2.status, 'merged');
  assert.equal(merge2.sha, fixture.candidate2);
  assert.equal(fixture.mergedCount, 1);
  const final = await runner.tools.run_status.call({runId:run.id});
  assert.equal(final.mergeBase, undefined);
  assert.equal((await runner.tools.list_runs.call({})).runs[0].mergePending,false);
});
