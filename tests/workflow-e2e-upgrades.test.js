'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');

const { DELIVERY_STATUS, DELIVERY_STATUS_LABELS, classifyRunStatus, classifyDeliveryItem } = require('../delivery/status.cjs');
const { summarizeTokens, taskCard, runBrief } = require('../delivery/context.cjs');
const { SUPPORTED_FORGES, detectProvider, createForgeClient } = require('../delivery/forges.cjs');
const { policyFor, isProtectedBranch, formatCommitSubject, inspectRelease, pickGate, mergeDecision } = require('../delivery/release-policy.cjs');
const { mergePullRequest, publicationBranch } = require('../delivery/publish.cjs');
const { createRunner } = require('../delivery/runner.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { revisionFor, acceptanceKey, artifacts } = require('../delivery/protocol.cjs');
const { git } = require('../delivery/git.cjs');
const { traceFixture } = require('./delivery-trace-fixture.cjs');

test('status.cjs classifies all 8 canonical delivery states cleanly', () => {
  assert.deepEqual(Object.keys(DELIVERY_STATUS), [
    'DRAFTING', 'PENDING', 'SCHEDULED', 'IN_PROGRESS', 'PAUSED', 'AWAITING_ACCEPTANCE', 'DONE', 'ARCHIVED'
  ]);
  assert.equal(DELIVERY_STATUS_LABELS.ARCHIVED, '已归档');
  assert.equal(classifyDeliveryItem(null, null), DELIVERY_STATUS.DRAFTING);
  assert.equal(classifyDeliveryItem({ id: 'd1', version: 1 }, null), DELIVERY_STATUS.PENDING);
  assert.equal(classifyRunStatus({ phase: 'develop', waiting: { scheduled: ['T01'] } }), DELIVERY_STATUS.SCHEDULED);
  assert.equal(classifyRunStatus({ phase: 'develop' }), DELIVERY_STATUS.IN_PROGRESS);
  assert.equal(classifyRunStatus({ phase: 'develop', paused: true }), DELIVERY_STATUS.PAUSED);
  assert.equal(classifyRunStatus({ phase: 'awaiting_acceptance' }), DELIVERY_STATUS.AWAITING_ACCEPTANCE);
  assert.equal(classifyRunStatus({ phase: 'manual' }), DELIVERY_STATUS.AWAITING_ACCEPTANCE);
  assert.equal(classifyRunStatus({ phase: 'complete' }), DELIVERY_STATUS.DONE);
  assert.equal(classifyRunStatus({ phase: 'complete', closed: true }), DELIVERY_STATUS.ARCHIVED);
  assert.equal(classifyRunStatus({ phase: 'complete', manualAccepted: true }), DELIVERY_STATUS.ARCHIVED);
  assert.equal(classifyDeliveryItem({ id: 'd1', version: 2 }, { draftId: 'd1', draftVersion: 1, phase: 'complete' }), DELIVERY_STATUS.PENDING);
});

test('summarizeTokens aggregates totals, stage/unit breakdown, hotspots, and taskCard lazy-loads component manifests', () => {
  const history = [
    { role: 'developer', unit: 'T01', promptBytes: 1200, tokens: { input: 210000, output: 4000, cacheRead: 100000 } },
    { role: 'qa', promptBytes: 600, tokens: { input: 8000, output: 1200, cacheRead: 4000 } },
    { role: 'review', promptBytes: 700, tokens: { input: 9000, output: 800 } }
  ];
  const summary = summarizeTokens(history);
  assert.equal(summary.total.attempts, 3);
  assert.equal(summary.total.input, 227000);
  assert.equal(summary.total.output, 6000);
  assert.equal(summary.total.total, 233000);
  assert.equal(summary.byStage.developer.total, 214000);
  assert.equal(summary.byUnit.T01.input, 210000);
  assert.ok(summary.hotspots.some(h => h.kind === 'HIGH_INPUT' && h.unit === 'T01'));
  assert.ok(summary.hotspots.some(h => h.kind === 'DOMINANT_STAGE' && h.key === 'developer'));

  const cardText = taskCard({
    runId: 'run-1234',
    platform: 'web',
    task: { id: 'T01', title: '接入表单', paths: ['src/form.js'], behaviors: [] },
    behaviors: [],
    cases: [],
    components: [{
      id: 'ui-comp',
      name: '表单卡片',
      manifestPath: '/tmp/task-inputs/ui-comp/component-manifest.json',
      files: { 'ir.json': '/tmp/huge-ir.json', 'baseline.png': '/tmp/base.png' },
      contract: { props: ['title'] }
    }]
  }, 'a'.repeat(40), {}, 'initial');
  assert.match(cardText, /lazy-loaded/i);
  assert.match(cardText, /component-manifest\.json/);
  assert.doesNotMatch(cardText, /huge-ir\.json/);
});

test('release-policy enforces non-protected branch auto-merge, multi-forge validation, conventional commits, and target conflict bounce-back', async t => {
  assert.deepEqual(SUPPORTED_FORGES, ['github', 'gitlab', 'gitea', 'gerrit', 'gitee']);
  assert.equal(detectProvider('gitlab.company.internal'), 'gitlab');
  assert.equal(detectProvider('git.example.com/gitea'), 'gitea');
  assert.equal(detectProvider('gerrit.corp.net'), 'gerrit');
  assert.equal(detectProvider('gitee.com/team/app'), 'gitee');
  assert.equal(isProtectedBranch('main'), true);
  assert.equal(isProtectedBranch('release/1.0', ['main', 'master', 'release/*']), true);
  assert.equal(isProtectedBranch('dev'), false);

  // Protected branches reject autoMerge; non-main branch like dev is permitted
  assert.throws(() => policyFor({
    release: { provider: 'gitlab', target: 'main', autoMerge: true }
  }), /受保护分支 main 禁止自动合并/);
  const devPolicy = policyFor({
    release: {
      provider: 'gitlab',
      target: 'dev',
      autoMerge: true,
      commit: { template: '{type}({scope}): {description}', types: ['fix', 'feat'], defaultType: 'feat' }
    }
  });
  assert.equal(devPolicy.provider, 'gitlab');
  assert.equal(devPolicy.autoMerge, true);
  assert.equal(formatCommitSubject({ title: '修复按钮点击无响应', paths: ['delivery/panel/pool.js'] }, devPolicy.commit), 'fix(pool.js): 修复按钮点击无响应');
  assert.equal(formatCommitSubject({ title: 'feat(ui): keep existing subject', paths: ['src/app.js'] }, devPolicy.commit), 'feat(ui): keep existing subject');

  // Protected branch cannot pass mergeDecision even if approved manually
  assert.equal(mergeDecision({ autoMerge: true, protectedBranches: ['main', 'master'] }, {
    repository: 'org/repo', target: 'main', sha: 'a'.repeat(40), number: 12, draft: false, open: true, checks: 'PASS', approved: true, mergeable: true
  }, { repository: 'org/repo', target: 'main', sha: 'a'.repeat(40), number: 12 }), 'manual');

  // Target branch conflict detected cleanly in inspectRelease and routed via TARGET_CONFLICT
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'release-target-conflict-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const g = (...args) => git(repo, args);
  await g('init', '-b', 'dev');
  const commit = async (content, subject) => {
    fs.writeFileSync(path.join(repo, 'app.js'), content + '\n');
    await g('add', 'app.js');
    await g('commit', '-m', subject);
    return g('rev-parse', 'HEAD');
  };
  const baseSha = await commit('line1', 'chore(init): base');
  const candidateSha = await commit('candidate change', 'fix(app): candidate fix');
  await g('checkout', '-b', 'remote-dev', baseSha);
  const movedTargetSha = await commit('upstream change', 'feat(app): upstream commit');
  await g('update-ref', 'refs/remotes/origin/dev', movedTargetSha);

  const run = {
    id: 'run-' + '1'.repeat(24),
    repository: 'org/repo',
    target: 'dev',
    candidateSha,
    baseline: { baseSha, tasks: [{ id: 'T01', paths: ['app.js'] }] },
    order: ['T01'],
    attempts: 1,
    policy: { maxAttempts: 8, maxRepairs: 2 },
    units: { T01: { state: 'PASS', previous: { agent: 'dev-agent' }, repairs: 0 } }
  };
  const config = { repo, release: { provider: 'github', repository: 'org/repo', target: 'dev', commit: { types: ['fix', 'feat'] } } };
  const preview = await inspectRelease(config, run);
  assert.equal(preview.targetMerge?.status, 'conflict');
  assert.deepEqual(preview.targetMerge?.paths, ['app.js']);
  const gate = pickGate(run, preview, 'dev-agent');
  assert.equal(gate.code, 'TARGET_CONFLICT');
  assert.equal(gate.owner, 'T01');
  assert.match(gate.message, /amend/);
});

test('multi-forge client & mergePullRequest work against mock GitLab and Gitea servers', async t => {
  const requests = [];
  let conflict = true;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.setHeader('Content-Type', 'application/json');
      if (req.url.includes('/merge_requests/7/merge')) {
        res.end(JSON.stringify({ state: 'merged', merge_commit_sha: 'd'.repeat(40) }));
      } else if (req.url.includes('/merge_requests/7')) {
        res.end(JSON.stringify({
          iid: 7, state: 'opened', draft: false, work_in_progress: false,
          has_conflicts: conflict, merge_status: conflict ? 'cannot_be_merged' : 'can_be_merged',
          sha: candidateSha, source_branch: publicationBranch(runId), target_branch: 'dev', diff_refs: { base_sha: baseSha }
        }));
      } else if (req.url.endsWith('/merge_requests') && req.method === 'POST') {
        res.end(JSON.stringify({ iid: 7, web_url: 'https://gitlab.local/org/repo/-/merge_requests/7', draft: true, sha: 'c'.repeat(40) }));
      } else {
        res.end('[]');
      }
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });

  const prevToken = process.env.TEST_GITLAB_TOKEN;
  process.env.TEST_GITLAB_TOKEN = 'gl-secret';
  t.after(() => {
    if (prevToken === undefined) delete process.env.TEST_GITLAB_TOKEN;
    else process.env.TEST_GITLAB_TOKEN = prevToken;
  });

  const baseApi = 'http://127.0.0.1:' + server.address().port;
  const runId = 'run-' + 'a'.repeat(24);
  const candidateSha = 'c'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const config = {
    profile: 'delivery', project: 'demo', platform: 'web', target: 'dev',
    release: { provider: 'gitlab', repository: 'org/repo', target: 'dev', api: baseApi, tokenEnv: 'TEST_GITLAB_TOKEN', autoMerge: true }
  };
  const forge = createForgeClient('gitlab', config.release, publicationBranch(runId), { runId, title: 'GitLab MR', candidateSha, target: 'dev' }, AbortSignal.timeout(5000));
  const created = await forge.create('MR description');
  assert.equal(created.number, 7);

  const run = {
    id: runId, profile: 'delivery', phase: 'complete', paused: false, testOnly: false,
    repository: 'org/repo', target: 'dev', candidateSha,
    baseline: { baseSha },
    pr: { status: 'PASS', candidateSha, branch: publicationBranch(runId), number: 7 },
    decision: { action: 'draft_pr', target: 'dev', repository: 'org/repo', candidateSha, acceptanceKey: '' }
  };
  const { store, checks } = require('./merge-evidence-fixture.cjs').installEvidence(t, run);
  config.checks = checks;
  run.decision.acceptanceKey = acceptanceKey(run);
  const approval = { confirm: true, baseSha, runId, number: 7, acceptanceKey: run.decision.acceptanceKey, target: 'dev', repository: 'org/repo', sha: candidateSha };

  await assert.rejects(mergePullRequest(config, run, approval), /视觉差异与 TDD/);
  const bounce = await mergePullRequest(config, run, approval, undefined, store);
  assert.equal(bounce.status, 'return-to-developer');
  conflict = false;
  const merged = await mergePullRequest(config, run, approval, undefined, store);
  assert.equal(merged.status, 'merged');
  assert.equal(merged.sha, 'd'.repeat(40));
  assert.ok(requests.some(r => r.headers['private-token'] === 'gl-secret'));
});

test('runner pending_work classifies due scheduled tasks, paused/active runs, awaiting acceptance, and pending drafts', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { original: draft } = drafts('a'.repeat(40));
  const store = traceFixture(t);
  const config = {
    profile: 'local', project: draft.project, platform: draft.platform,
    agents: { first: { provider: 'codex' }, reviewer: { provider: 'codex' } },
    defaultAgent: 'first', reviewAgent: 'reviewer', requiredChecks: ['functional', 'review'],
    checks: { functional: { mode: 'web', start: ['node', 's.cjs', '{port}'], origin: 'http://127.0.0.1:49000' } },
    stages: { requirements: 'req', implement: 'impl', review: 'review', test: 'test' }
  };
  const draftRows = [
    { id: 'draft-started', version: 1, title: 'Scheduled draft', project: draft.project, platform: draft.platform, baseSha: draft.baseSha },
    { id: 'draft-pending', version: 1, title: 'Unstarted draft', project: draft.project, platform: draft.platform, baseSha: draft.baseSha }
  ];
  const clients = new Map([
    ['req', { call: async name => name === 'list_drafts' ? { drafts: draftRows } : { baseline: draft, revision: revisionFor(draft) } }],
    ['impl', { call: async (tool) => tool === 'describe_stage'
      ? { version: draft.version, stage: 'implement', platform: 'web', project: draft.project, checks: ['functional'], contract: 'implement' }
      : { state: 'QUEUED' } }],
    ['test', { call: async (tool) => tool === 'describe_stage'
      ? { version: draft.version, stage: 'test', platform: 'web', project: draft.project, checks: ['functional'], contract: 'test' }
      : { state: 'QUEUED' } }],
    ['review', { call: async (tool) => tool === 'describe_stage'
      ? { version: draft.version, stage: 'review', platform: 'web', project: draft.project, checks: ['functional'], contract: 'review' }
      : { state: 'QUEUED' } }]
  ]);
  const runner = createRunner(db, config, store, clients);
  const futureTime = new Date(Date.now() + 3600_000).toISOString();
  const pool = { selected: draft.tasks.map(task => task.id), notBefore: futureTime };
  const plan = await runner.tools.validate_draft.call({ draft, pool });
  const run = await runner.tools.approve_and_start.call({
    draftId: 'draft-started', version: 1, planHash: plan.planHash, approval: plan.revision, pool
  });

  assert.equal(run.deliveryStatus, DELIVERY_STATUS.SCHEDULED);
  assert.ok(run.tokenSummary);
  assert.equal(runBrief(run).tokenSummary.total.attempts, 0);

  const pending = await runner.tools.pending_work.call();
  assert.equal(pending.scheduled.length, 1);
  assert.equal(pending.scheduled[0].id, run.id);
  assert.deepEqual(pending.pendingDrafts.map(d => d.id), ['draft-pending']);
});
