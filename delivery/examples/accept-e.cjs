'use strict';
// Local release exercises. Git operates exclusively on a disposable pair of repos.
// Only GitHub's API, review approval, and the developer resolving a conflict are simulated.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { git } = require('../git.cjs');
const { VERSION, artifacts, evidence, hash, revisionFor, acceptanceKey, requireThat } = require('../protocol.cjs');
const { policyFor, inspectRelease, validSubject, mergeDecision } = require('../release-policy.cjs');
const { gitHubPublisher, grantFor, mergeGitHub } = require('../publish.cjs');

const repository = 'local/exercise';
const target = 'dev';
const project = 'devbaton';
const commit = { types: ['fix', 'feat'], template: '{type}({scope}): {description}' };
const filename = 'flow.json';
const random = () => randomBytes(16).toString('hex');

// Measure the example before the repair commit as the delivery scheduler does.
function exerciseChecks(root, repo, baseSha) {
  const { testing } = require('../testing.cjs');
  const store = artifacts(path.join(root,'evidence'));
  const checks = {
    functional:{mode:'web',origin:'http://127.0.0.1:0',start:['node','server.cjs','{port}'],stepTimeoutMs:800},
    visual:{mode:'visual',html:'retry.html',ir:'retry.json',truth:'ready.png',maxDiffPercent:0}
  };
  const cases = [{id:'retry',check:'functional',steps:[{action:'text',testId:'retry',value:'1'}]},
    {id:'ready',check:'visual',expected:'Retry indicator is green'}];
  const revision = revisionFor({baseSha,cases});
  const planHash = revisionFor({revision,checks});
  const test = testing({project,repo,platform:'web',checks},root,store);
  const stageAttempts = [];
  async function measure(candidateSha) {
    const red = candidateSha === baseSha;
    const jobKey = red ? 'before' : 'after';
    const request = {version:VERSION,project,platform:'web',runId:'merge-ready',jobKey,revision,
      candidateSha,baseSha,includeQA:false,cases:red?cases.slice(0,1):cases,
      checks:red?['functional']:Object.keys(checks),operation:red?'tdd-red':undefined,
      mergeVerification:{planHash,stage:red?'red':'green',round:1}};
    const result = await test(request,{key:jobKey,signal:AbortSignal.timeout(60000)});
    requireThat(result.status===(red?'FAIL':'PASS'),'请核对演练项目的基线和候选检查');
    stageAttempts.push({jobId:jobKey,stage:red?'tdd-red':'test',round:1,candidateSha,status:result.status,result});
  }
  return {store,checks,measure,revision,planHash,stageAttempts,cases};
}

async function createHistory(root) {
  const repo = path.join(root, 'work');
  const remote = path.join(root, 'origin.git');
  await git(root, ['init', '--bare', remote]);
  await git(root, ['init', '-b', target, repo]);
  const run = (...args) => git(repo, args);
  async function save(retry, timeout, message) {
    fs.writeFileSync(path.join(repo, filename), JSON.stringify({ retry, timeout }) + '\n');
    await run('add', filename);
    await run('commit', '-m', message);
    return run('rev-parse', 'HEAD');
  }
  fs.writeFileSync(path.join(repo,'server.cjs'), `
    const { retry } = require('./flow.json');
    require('node:http').createServer((req,res)=>{
      res.setHeader('Content-Type','text/html');
      res.end('<main data-testid="retry">'+retry+'</main>');
    }).listen(Number(process.argv[2]),'127.0.0.1');`);
  fs.writeFileSync(path.join(repo,'retry.html'), `<body style="margin:0">
    <div data-ir-id="indicator" style="width:80px;height:40px;background:red"></div>
    <script>fetch('flow.json').then(r=>r.json()).then(f=>{
      if(f.retry===1)document.querySelector('div').style.background='#008858';
    })</script>`);
  fs.writeFileSync(path.join(repo,'retry.json'),JSON.stringify({root:{id:'indicator',type:'Box',
    layout:{boundingBox:{x:0,y:0,width:80,height:40}}}}));
  fs.writeFileSync(path.join(repo,'ready.png'),require('../../packages/verifier/png-diff.js')
    .encodePng(80,40,Buffer.alloc(80*40*4,Buffer.from([0,136,88,255]))));
  await run('add','server.cjs','retry.html','retry.json','ready.png');
  const baseSha = await save(0, 5, 'feat(flow): initial');
  const verification = exerciseChecks(root,repo,baseSha);
  verification.pins = await require('../plan.cjs').visualPins(repo,baseSha,verification.checks.visual);
  await verification.measure(baseSha);
  await run('remote', 'add', 'origin', remote);
  await run('push', 'origin', target);
  const candidateSha = await save(1, 5, 'fix(flow): retry');
  const owner = await run('show', '-s', '--format=%an', candidateSha);
  await run('checkout', '-b', 'maintenance', baseSha);
  const previous = await save(0, 10, 'fix(flow): timeout');
  await run('update-ref', 'refs/remotes/origin/maintenance', previous);
  await run('update-ref', 'refs/remotes/historical/'+target, previous);
  async function verify(sha, timeout = 5) {
    const flow = JSON.parse(await run('show', sha + ':' + filename));
    requireThat(flow.retry === 1 && flow.timeout === timeout, '流程配置复测失败');
    await run('diff', '--check', baseSha, sha);
  }
  async function repair() {
    try {
      await run('cherry-pick', candidateSha);
      throw new Error('预期冲突未出现');
    } catch (error) {
      if (await run('diff', '--name-only', '--diff-filter=U') !== filename) throw error;
    }
    const ours = JSON.parse(await run('show', ':2:' + filename));
    const theirs = JSON.parse(await run('show', ':3:' + filename));
    const fixed = await save(theirs.retry, ours.timeout, 'fix(flow): preserve timeout and retry');
    await verify(fixed, 10);
    return fixed;
  }
  return { repo, remote, run, baseSha, candidateSha, owner, verify, repair, verification };
}

function mockGitHub(history, token) {
  const { remote, verify, candidateSha } = history;
  const pulls = [];
  const merges = [];
  async function route(req) {
    requireThat(req.headers.authorization === 'Bearer ' + token, 'Unauthorized');
    const url = new URL(req.url, 'http://127.0.0.1');
    const prefix = '/repos/' + repository;
    requireThat(url.pathname.startsWith(prefix + '/'), 'Unknown repository');
    const endpoint = url.pathname.slice(prefix.length);
    let bytes = '';
    for await (const chunk of req) bytes += chunk;
    const input = bytes && JSON.parse(bytes);
    const ref = async name => ({
      ref: name, repo: { full_name: repository }, sha: await git(remote, ['rev-parse', 'refs/heads/' + name])
    });
    if (endpoint === '/pulls' && req.method === 'GET') {
      return pulls.filter(pr => url.searchParams.get('head') === 'local:' + pr.head.ref &&
        url.searchParams.get('base') === pr.base.ref);
    }
    if (endpoint === '/pulls' && req.method === 'POST') {
      requireThat(input.draft && input.base === target && /^codex\/(sandbox|merge-ready)$/.test(input.head), 'Unexpected draft');
      const number = pulls.length + 1;
      const pr = { number, user: { id: 1 }, html_url: 'http://127.0.0.1:' + server.address().port + '/pull/' + number,
        head: await ref(input.head), base: await ref(input.base), draft: input.draft, state: 'open', merged: false };
      pulls.push(pr);
      return pr;
    }
    if (endpoint === '/commits/' + candidateSha + '/check-runs') {
      await verify(candidateSha);
      return { total_count: 1, check_runs: [{ head_sha: candidateSha, conclusion: 'success', status: 'completed' }] };
    }
    if (endpoint === '/commits/' + candidateSha + '/status') return { total_count: 0, sha: candidateSha };
    const [, , number, action] = endpoint.split('/');
    const pr = pulls.find(item => item.number === Number(number));
    requireThat(pr && pr.head.ref === 'codex/merge-ready', 'Unknown PR');
    if (!action && req.method === 'GET') return pr;
    if (action === 'reviews') return [{ state: 'APPROVED', user: { id: 2 }, commit_id: pr.head.sha }];
    if (action === 'merge' && req.method === 'PUT') {
      merges.push(pr.number);
      requireThat(!pr.draft && !pr.merged && input.sha === pr.head.sha, 'Stale PR');
      pr.merged = true;
      pr.state = 'closed';
      return { merged: true, sha: pr.head.sha };
    }
    throw new Error('Unexpected method');
  }
  const server = createServer(async (req, res) => {
    try { res.end(JSON.stringify(await route(req))); }
    catch { res.writeHead(400); res.end('{}'); }
  });
  return { server, pulls, merges };
}

async function scenarios() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-release-'));
  const tokenEnv = 'LOCAL_TOKEN_' + random();
  const grantEnv = 'LOCAL_GRANT_' + random();
  let hub;
  function close() {
    hub?.server.close();
    hub?.server.closeAllConnections();
    delete process.env[tokenEnv];
    delete process.env[grantEnv];
    fs.rmSync(root, { recursive: true, force: true });
  }
  try {
    const history = await createHistory(root);
    const { repo, remote, run, candidateSha, baseSha, owner, repair, verify, verification } = history;
    process.env[tokenEnv] = random();
    process.env[grantEnv] = random();
    hub = mockGitHub(history, process.env[tokenEnv]);
    hub.server.listen(0, '127.0.0.1');
    await once(hub.server, 'listening');
    const api = 'http://127.0.0.1:' + hub.server.address().port;
    const config = { project, repo, platform: 'web', profile: 'delivery', target, requiredChecks: ['build', 'review'],
      agents: { inspector: { command: 'git', readOnly: true, role: 'review' } }, reviewAgent: 'inspector',
      github: { api, testRemote: remote, tokenEnv, grantEnv, repository, target, commit } };
    const revision = verification.revision;
    const publish = gitHubPublisher(config);
    const titles = { policy: '提交规范', baseline: '历史变更', sandbox: '草稿 PR', conflict: '移植至维护分支', 'merge-ready': '自动合并' };
    const runs = {};
    for (const [id, title] of Object.entries(titles)) {
      runs[id] = { id, title, project, phase: 'complete', profile: 'local', platform: 'web', testOnly: true,
        releaseExercise: ['policy', 'baseline'].includes(id) ? { commit } : {},
        revision, repository, target, baseline: { baseSha }, candidateSha, events: [], tasks: [], units: {},
        evidence: [], requiredChecks: [], jobs: {}, round: 1 };
    }
    async function createDraft(id) {
      const request = { version: VERSION, project, platform: 'web', revision, candidateSha, baseSha, target,
        title: titles[id], runId: id, round: 1, reviewAgent: config.reviewAgent };
      await verify(candidateSha);
      // This offline reviewer is a read-only Git command, not a model invocation.
      const args = ['diff', '--name-status', baseSha, candidateSha];
      const log = await run(...args);
      requireThat(log === 'M\t' + filename, '候选包含非预期文件');
      fs.writeFileSync(path.join(root, id + '.review'), log);
      request.evidence = [evidence(request, 'build', 'PASS'), evidence(request, 'review', 'PASS', {
        agent: config.reviewAgent, context: { coverage:{complete:true}, role: 'review', mode: 'fresh', resumed: false, resumeRequested: false,
          promptBytes: Buffer.byteLength(args.join(' ')) },
        findings: [{severity:'note',summary:'Controlled receipt for isolated runner test'}], evidenceGaps: [], log: { version: VERSION, type: 'review/log', sha256: hash(log) }
      })];
      const measured = id==='merge-ready';
      if (measured) {
        // Only the merge exercise needs Chromium to test the candidate and
        // capture the visual comparison. Keep ordinary pilot startup light.
        if (verification.stageAttempts.length === 1) await verification.measure(candidateSha);
        request.evidence.push(...verification.stageAttempts[1].result.checks);
      }
      const planHash = measured ? verification.planHash : revisionFor({ revision, id });
      const key = acceptanceKey({ ...request, id, planHash });
      request.decision = { action: 'draft_pr', at: new Date().toISOString(), repository, target,
        candidateSha, round: 1, planHash, acceptanceKey: key };
      request.grant = grantFor(process.env[grantEnv], request);
      const pr = await publish(request, { signal: AbortSignal.timeout(15000) });
      requireThat(pr.status === 'PASS', pr.message || pr.code);
      return { ...request, id, planHash, pr, repository, profile: 'delivery', phase: 'complete',
        baseline: { baseSha, cases:verification.cases }, requiredChecks:['functional','visual','build','review'],
        mergeVerification: measured, stageAttempts:verification.stageAttempts,visualBaselines:{visual:verification.pins} };
    }
    const auto = { ...config, checks:verification.checks, github: { ...config.github, autoMerge: true, cherryPick: { targets: ['maintenance'] } } };
    const pick = (await inspectRelease(auto, runs.conflict)).picks[0];
    let fixed, ready;
    async function exercise({ runId, operation, subject }) {
      requireThat(Object.hasOwn(runs, runId), '未找到发布验证');
      const current = runs[runId];
      const branch = 'codex/' + runId;
      if (current.releaseExercise.commit) {
        requireThat(['status', 'preview'].includes(operation), '仅允许预览');
        const settings = runId === 'baseline' ? { ...config, github: { ...config.github, remote: 'historical' } } : config;
        const preview = await inspectRelease(settings, current);
        const refs = await git(remote, ['for-each-ref', '--format=%(refname)', 'refs/heads/' + branch]);
        return { ...preview, subjectValid: operation === 'preview' && validSubject(subject, preview.commit),
          pushCount: refs.split('\n').filter(Boolean).length };
      }
      if (runId === 'sandbox') {
        requireThat(['status', 'createDraft', 'retry'].includes(operation), '仅允许创建草稿');
        if (operation !== 'status') await createDraft(runId);
        const prCount = hub.pulls.filter(item => item.head.ref === branch).length;
        return { autoMerge: policyFor(config).autoMerge, prCount, state: prCount ? 'draft' : undefined,
          actions: [prCount ? 'retry' : 'createDraft'] };
      }
      requireThat(['status', 'refresh'].includes(operation), '仅允许刷新状态');
      const policy = policyFor(auto);
      if (runId === 'conflict') {
        requireThat(pick.status === 'conflict', '无法复现移植冲突，请检查本机 Git 版本');
        if (!fixed && operation === 'refresh') fixed = await repair();
        const approval = { sha: fixed || candidateSha, repository, target: pick.branch, number: 1 };
        const state = mergeDecision(policy, { ...approval, conflict: !fixed, draft: false, open: true,
          approved: false, checks: fixed ? 'PASS' : 'BLOCKED', mergeable: !!fixed }, approval);
        return { autoMerge: policy.autoMerge, owner: !fixed ? owner : undefined, state,
          retest: fixed ? 'PASS' : undefined, actions: fixed ? [] : ['refresh'] };
      }
      if (operation === 'refresh') {
        if (!ready) {
          ready = await createDraft(runId);
          const item = hub.pulls.find(pr => pr.number === ready.pr.number);
          Object.assign(item, { draft: false, mergeable: true, mergeable_state: 'clean' });
        }
        const approval = { confirm: true, runId, repository, target, sha: candidateSha,
          baseSha, number: ready.pr.number, acceptanceKey: ready.decision.acceptanceKey };
        ready.receipt = await mergeGitHub(auto, ready, approval, undefined, verification.store);
      }
      return { state: ready?.receipt?.status, mergeCount: hub.merges.length, autoMerge: policy.autoMerge, actions: ['refresh'] };
    }
    // Serialize retries, including those arriving from two tabs.
    let pending = Promise.resolve();
    function release_exercise(input) {
      const result = pending.then(() => exercise(input));
      pending = result.catch(() => {});
      return result;
    }
    return { runs, handlers: { release_exercise }, close };
  } catch (error) { close(); throw error; }
}

module.exports = { scenarios };
