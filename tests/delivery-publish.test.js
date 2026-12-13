const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { git } = require('../delivery/git.cjs');
const { acceptanceKey, evidence, VERSION } = require('../delivery/protocol.cjs');
const { grantFor, gitHubPublisher } = require('../delivery/publish.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');

test('publication is bound to the human decision and never replaces remote changes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-pr-'));
  const repo = path.join(root, 'work');
  const remote = path.join(root, 'bare.git');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await git(root, ['init', '--bare', remote]);
  await git(root, ['init', '-b', 'main', repo]);
  async function commit(value) {
    fs.writeFileSync(path.join(repo, 'example.txt'), value);
    await git(repo, ['add', 'example.txt']);
    await git(repo, ['commit', '-m', value]);
    return git(repo, ['rev-parse', 'HEAD']);
  }
  const baseSha = await commit('base');
  await git(repo, ['remote', 'add', 'origin', remote]);
  await git(repo, ['push', 'origin', 'main']);
  const candidateSha = await commit('candidate');
  const branch = 'codex/run-local';
  const headRef = 'refs/heads/' + branch;
  const repository = 'local/project';
  const calls = [];
  let saved = null;
  let onLookup;
  let lookupStatus = 200;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    calls.push(req.method);
    if (req.headers.authorization !== 'Bearer test-only' || url.pathname !== '/repos/local/project/pulls') {
      res.writeHead(401); res.end(); return;
    }
    if (req.method === 'GET') {
      if (onLookup) await onLookup();
      if (url.searchParams.get('head') !== 'local:' + branch || url.searchParams.get('base') !== 'main' ||
        url.searchParams.get('state') !== 'all') {
        res.writeHead(400); res.end(); return;
      }
      res.writeHead(lookupStatus); res.end(JSON.stringify(saved ? [saved] : [])); return;
    }
    if (req.method === 'POST') {
      let input = '';
      for await (const data of req) input += data;
      const pr = JSON.parse(input);
      saved = { ...pr, number: 42, state: 'open', html_url: api + '/pull/42',
        head: { ref: pr.head, sha: await git(remote, ['rev-parse', headRef]), repo: { full_name: repository } },
        base: { ref: pr.base, sha: baseSha, repo: { full_name: repository } } };
      // Simulate the connection dropping after GitHub accepted the change.
      res.destroy(); return;
    }
    res.writeHead(405); res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const api = 'http://127.0.0.1:' + server.address().port;
  t.after(() => { server.close(); server.closeAllConnections(); });
  const config = {
    repo, profile: 'delivery', project: 'pilot', platform: 'web', target: 'main', requiredChecks: ['functional', 'qa', 'review'],
    qaAgent: 'qa', reviewAgent: 'reviewer', agents: {
      qa: { provider: 'codex' }, reviewer: { provider: 'codex' },
      inspector: { provider: 'codex', role: 'qa' }, alternate: { provider: 'codex', role: 'review' }
    },
    checks: { functional: { mode: 'web' } },
    github: { api, repository, testRemote: await git(repo, ['remote', 'get-url', '--push', 'origin']),
      target: 'main', grantEnv: 'TEST_PR_GRANT', tokenEnv: 'TEST_PR_TOKEN' }
  };
  process.env.TEST_PR_GRANT = 'test-only-signature';
  process.env.TEST_PR_TOKEN = 'test-only';
  t.after(() => { delete process.env.TEST_PR_GRANT; delete process.env.TEST_PR_TOKEN; });
  const baseline = { version: VERSION, runId: 'run-local', project: 'pilot', platform: 'web', target: 'main',
    qaAgent: 'inspector', reviewAgent: 'alternate',
    title: 'Settings conflict handling', baseSha, candidateSha, revision: 'd'.repeat(64), round: 2 };
  baseline.cases = [{ id: 'save-mode', check: 'functional', steps: [
    { action: 'click', testId: 'save' }, { action: 'text', testId: 'status', value: 'saved' }] }];
  baseline.evidence = [
    evidence(baseline, 'functional', 'PASS', { cases: [{ id: 'save-mode', status: 'PASS', steps: 2, assertions: 1,
      trace: { version: VERSION, type: 'web/steps', sha256: 'a'.repeat(64) },
      lastAssertion: { step: 2, action: 'text', testId: 'status', expected: 'saved', observed: 'saved' } }] }),
    evidence(baseline, 'qa', 'PASS', receipt(baseline.qaAgent, 'qa')),
    evidence(baseline, 'review', 'PASS', receipt(baseline.reviewAgent, 'review'))
  ];
  function approve(input) {
    const planHash = 'f'.repeat(64);
    return { at: new Date().toISOString(), repository, target: input.target, planHash, round: input.round, action: 'draft_pr', candidateSha,
      acceptanceKey: acceptanceKey({ ...input, id: input.runId, planHash }) };
  }
  baseline.decision = approve(baseline);
  const signed = input => ({ ...input, grant: grantFor(process.env.TEST_PR_GRANT, input) });
  const publisher = gitHubPublisher(config);
  const execute = input => publisher(input, { signal: t.signal });
  const publish = (overrides = {}) => execute(signed({ ...baseline, ...overrides }));
  const readBranch = () => git(remote, ['for-each-ref', '--format=%(objectname)', headRef]);

  await t.test('rejects stale, altered, local-only or incomplete approvals before any remote I/O', async () => {
    assert.equal((await execute({ ...signed(baseline), title: 'different' })).code, 'INVALID_GRANT');
    for (const change of [{ action: 'local' }, { round: 1 }, { repository: 'other/repo' }, { target: 'other' },
      { planHash: 'b'.repeat(64) }, { candidateSha: baseSha }]) {
      assert.equal((await publish({ decision: { ...baseline.decision, ...change } })).code, 'ACCEPTANCE_REQUIRED');
    }
    const incomplete = structuredClone(baseline);
    delete incomplete.evidence[0].cases[0].trace;
    incomplete.decision = approve(incomplete);
    assert.deepEqual((await publish(incomplete)).missing, ['functional']);
    assert.equal((await execute({ ...signed(baseline), cases: [] })).code, 'INVALID_GRANT');
    const input = structuredClone(baseline);
    input.evidence[0].cases[0].status = 'FAIL';
    assert.equal((await publish(input)).code, 'ACCEPTANCE_REQUIRED');
    input.decision = approve(input);
    assert.deepEqual((await publish(input)).missing, ['functional']);
    assert.deepEqual(calls, []);
    assert.equal(await readBranch(), '');
  });

  await t.test('requires the selected QA and reviewer to report fresh independent sessions before any publication', async () => {
    for (const role of ['qa', 'review']) {
      const key = role + 'Agent';
      assert.equal((await execute({ ...signed(baseline), [key]: config[key] })).code, 'INVALID_GRANT');
      for (const mutate of [
        row => { row.agent = config[key]; },
        row => { delete row.log; },
        row => { delete row.context; },
        row => { row.context.role = 'developer'; },
        row => { row.context.mode = 'repair'; },
        row => { row.context.resumed = true; },
        row => { row.context.resumeRequested = true; },
        row => { row.sessionId = 'from-another-task'; }
      ]) {
        const input = structuredClone(baseline);
        mutate(input.evidence.find(row => row.check === role));
        input.decision = approve(input);
        assert.deepEqual((await publish(input)).missing, [role]);
      }
    }
    assert.deepEqual((await publish({ qaAgent: 'alternate' })).missing, ['qa', 'review']);
    assert.deepEqual(calls, []);
    assert.equal(await readBranch(), '');
  });

  await t.test('an unavailable API cannot trigger a push', async () => {
    lookupStatus = 503;
    assert.equal((await publish()).code, 'GITHUB_HTTP_503');
    lookupStatus = 200;
    assert.equal(await readBranch(), '');
  });

  await t.test('protects the branch when another writer creates it between lookup and push', async () => {
    onLookup = () => git(remote, ['update-ref', headRef, baseSha]);
    const result = await publish();
    onLookup = null;
    assert.equal(result.code, 'PUSH_FAILED');
    assert.equal(await readBranch(), baseSha);
    assert.equal((await publish()).code, 'BRANCH_CHANGED');
    assert.equal(saved, null);
    await git(remote, ['update-ref', '-d', headRef, baseSha]);
  });

  await t.test('reconciles concurrent submissions and a lost response without overwriting manual PR edits', async () => {
    const [first, concurrent] = await Promise.all([publish({ jobKey: 'jobA' }), publish({ jobKey: 'jobB' })]);
    assert.equal(first.status, 'PASS', JSON.stringify(first));
    assert.deepEqual(concurrent, first);
    assert.equal(first.number, 42);
    assert.equal(saved.draft, true);
    assert.equal(saved.head.sha, candidateSha);
    assert.ok(saved.body.includes(baseline.decision.acceptanceKey));
    assert.ok(saved.body.includes('functional | PASS | 1'));
    saved.body = 'Reviewer notes';
    assert.deepEqual(await publish(), first);
    assert.equal(saved.body, 'Reviewer notes');
    saved.state = 'closed';
    assert.equal((await publish()).code, 'PR_CHANGED');
    saved.state = 'open';
    saved.draft = false;
    assert.equal((await publish()).code, 'PR_CHANGED');
    saved.draft = true;
    assert.equal(calls.filter(action => action === 'POST').length, 1);
    assert.ok(!calls.includes('PATCH'));
  });

  await t.test('blocks a target that advanced since acceptance', async () => {
    await git(remote, ['update-ref', 'refs/heads/main', candidateSha, baseSha]);
    const result = await publish();
    assert.equal(result.code, 'BASE_CHANGED');
    assert.equal(result.status, 'REVIEW');
    assert.equal(await readBranch(), candidateSha);
    assert.equal(calls.filter(action => action === 'POST').length, 1);
  });
});
