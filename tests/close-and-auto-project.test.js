const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { createRunner } = require('../delivery/runner.cjs');
const { drafts } = require('../delivery/examples/demo/draft.cjs');
const { git } = require('../delivery/git.cjs');
const { evidence, revisionFor } = require('../delivery/protocol.cjs');
const { detectProject, onboardProject } = require('../delivery/project-auto.cjs');
const { projects } = require('../delivery/desktop/projects.cjs');
const { bridge } = require('../delivery/desktop.cjs');
const { Client } = require('../delivery/mcp.cjs');
const { passingCase, traceFixture } = require('./delivery-trace-fixture.cjs');
const { receipt } = require('./delivery-agent-fixture.cjs');

test('close_run cleanly archives a paused run with provenance and stops all future dispatches', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const { original: draft } = drafts('a'.repeat(40));
  const config = {
    profile: 'local', project: draft.project, platform: draft.platform,
    agents: { first: { provider: 'codex' }, reviewer: { provider: 'codex' } },
    defaultAgent: 'first', reviewAgent: 'reviewer', requiredChecks: ['functional', 'review'],
    checks: { functional: { mode: 'web', start: ['node', 's.cjs', '{port}'], origin: 'http://127.0.0.1:49000' } },
    stages: { requirements: 'req', implement: 'impl', review: 'review', test: 'test' }
  };
  let dispatches = 0;
  const store = traceFixture(t);
  const clients = new Map([['req', { call: async () => ({ baseline: draft, revision: revisionFor(draft) }) }]]);
  for (const stage of ['implement', 'review', 'test']) {
    clients.set(stage === 'implement' ? 'impl' : stage, {
      async call(tool, { request } = {}) {
        if (tool === 'describe_stage') {
          return { version: draft.version, stage, platform: 'web', project: draft.project, checks: ['functional'], contract: stage };
        }
        dispatches++;
        if (stage === 'implement') return { state: 'FINISHED', result: { status: 'PASS', candidateSha: 'b'.repeat(40), inputSha: draft.baseSha, ...receipt(request.agent, 'developer') } };
        if (stage === 'test') return { state: 'FINISHED', result: { status: 'PASS', checks: [evidence(request, 'functional', 'PASS', { cases: draft.cases.map(c => passingCase(c, store)) })] } };
        return { state: 'FINISHED', result: { status: 'PASS', check: evidence(request, 'review', 'PASS', receipt(request.agent, 'review')) } };
      }
    });
  }
  const runner = createRunner(db, config, store, clients);
  const plan1 = await runner.tools.validate_draft.call({ draft });
  const { id: oldId } = await runner.tools.approve_and_start.call({ draftId: 'pilot', version: 1, planHash: plan1.planHash, approval: plan1.revision });
  const plan2 = await runner.tools.validate_draft.call({ draft });
  const { id: newerId } = await runner.tools.approve_and_start.call({ draftId: 'pilot-2', version: 1, planHash: plan2.planHash, approval: plan2.revision });

  // Unpaused run cannot be closed
  assert.throws(() => runner.tools.close_run.call({
    runId: oldId, reason: 'abandoned', note: 'stop', confirmed: true
  }), /请先暂停/);

  runner.tools.pause_run.call({ runId: oldId });
  assert.throws(() => runner.tools.close_run.call({
    runId: oldId, reason: 'abandoned', note: 'stop', confirmed: false
  }), /明确确认/);
  assert.throws(() => runner.tools.close_run.call({
    runId: oldId, reason: 'abandoned', note: '   ', confirmed: true
  }), /原因说明/);

  const closed = runner.tools.close_run.call({
    runId: oldId, reason: 'superseded', supersededBy: newerId, note: 'Superseded by newer baseline run', confirmed: true
  });
  assert.equal(closed.phase, 'complete');
  assert.equal(closed.paused, false);
  assert.equal(closed.decision.action, 'closed');
  assert.equal(closed.decision.reason, 'superseded');
  assert.equal(closed.decision.supersededBy, newerId);
  assert.equal(closed.decision.previousPhase, 'develop');
  assert.equal(closed.events.at(-1).kind, 'RUN_CLOSED');

  const listed = runner.tools.list_runs.call();
  const row = listed.runs.find(r => r.id === oldId);
  assert.equal(row.phase, 'complete');
  assert.equal(row.closed, true);

  // Ticking only advances newerId, never oldId
  const before = dispatches;
  await runner.tick();
  assert.ok(dispatches >= before);
  assert.equal(runner.tools.run_status.call({ runId: oldId }).phase, 'complete');
});

test('detectProject and onboardProject auto-detect stacks without manual YAML and persist managed projects', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-project-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const nodeRepo = path.join(root, 'my-web-app');
  fs.mkdirSync(nodeRepo, { recursive: true });
  fs.writeFileSync(path.join(nodeRepo, 'package.json'), JSON.stringify({
    name: '@acme/web-portal',
    scripts: { lint: 'eslint .', test: 'node --test' }
  }));
  await git(nodeRepo, ['init', '-b', 'main']);
  await git(nodeRepo, ['remote', 'add', 'origin', 'https://github.com/acme/web-portal.git']);
  await git(nodeRepo, ['add', '.']);
  await git(nodeRepo, ['commit', '-m', 'init']);

  const pyRepo = path.join(root, '123-data-tool');
  fs.mkdirSync(pyRepo, { recursive: true });
  fs.writeFileSync(path.join(pyRepo, 'pyproject.toml'), '[project]\nname="data-tool"\n');
  await git(pyRepo, ['init', '-b', 'develop']);
  await git(pyRepo, ['add', '.']);
  await git(pyRepo, ['commit', '-m', 'init']);

  const detectedNode = await detectProject(nodeRepo);
  assert.equal(detectedNode.id, 'my-web-app');
  assert.equal(detectedNode.label, '@acme/web-portal');
  assert.equal(detectedNode.stack.platform, 'web');
  assert.deepEqual(detectedNode.config.checks.standards.command, ['npm', 'run', 'lint']);
  assert.deepEqual(detectedNode.config.checks.build.command, ['npm', 'test']);
  assert.equal(detectedNode.config.github.repository, 'acme/web-portal');

  const detectedPy = await detectProject(pyRepo, [detectedNode.config]);
  assert.equal(detectedPy.id, 'p-123-data-tool');
  assert.deepEqual(detectedPy.config.checks.standards.command, ['git', 'diff', '--check', '{baseSha}', 'HEAD', '--']);
  assert.deepEqual(detectedPy.config.checks.build.command, ['pytest']);
  assert.notEqual(detectedPy.config.port, detectedNode.config.port);

  // Registry onboarding without modifying user's repo directory
  const regFile = path.join(root, 'desktop.projects.json');
  fs.writeFileSync(regFile, JSON.stringify({ projects: [] }));
  const registry = projects(regFile);
  const alreadyOpen = projects(regFile);

  const preview = await onboardProject(registry, { directory: nodeRepo, apply: false });
  assert.equal(preview.applied, false);
  assert.equal(fs.existsSync(path.join(registry.root, 'managed-projects.json')), false);

  const beforeFiles = fs.readdirSync(nodeRepo).sort();
  const applied = await onboardProject(registry, { directory: nodeRepo, apply: true });
  assert.equal(applied.applied, true);
  assert.equal(applied.projectId, 'my-web-app');
  // User's business repository stays untouched (no YAML/JSON added inside it)
  assert.deepEqual(fs.readdirSync(nodeRepo).sort(), beforeFiles);
  // Directory is bound immediately in bindings.sqlite
  assert.equal(registry.bindings.match(nodeRepo).projectId, 'my-web-app');

  assert.equal(alreadyOpen.bindings.match(nodeRepo).projectId, 'my-web-app');
  assert.ok((await alreadyOpen.list()).some(p => p.id === 'my-web-app'));
  // Survives registry reload
  const reloaded = projects(regFile);
  assert.equal(reloaded.bindings.match(nodeRepo).projectId, 'my-web-app');
  const list = await reloaded.list();
  assert.ok(list.some(p => p.id === 'my-web-app'));

  const cfgFile = path.join(registry.managedDir, 'my-web-app', 'project.json');
  const original = fs.readFileSync(cfgFile, 'utf8');
  await git(pyRepo, ['remote', 'add', 'origin', 'https://github.com/acme/web-portal.git']);
  const second = await onboardProject(alreadyOpen, {directory:pyRepo,apply:false});
  assert.equal(second.alreadyRegistered,false);
  await assert.rejects(onboardProject(alreadyOpen,{directory:pyRepo,apply:true,id:'my-web-app'}), /代号/);
  assert.equal(fs.readFileSync(cfgFile,'utf8'),original);

  // Re-onboarding same repo returns alreadyRegistered without duplicating
  const dup = await onboardProject(reloaded, { directory: nodeRepo, apply: true });
  assert.equal(dup.alreadyRegistered, true);
  assert.equal(dup.projectId, 'my-web-app');

  // setup_project works over focused MCP without prior focus
  const shared = require('../delivery/desktop/selection.cjs').selections(reloaded);
  const server = bridge(reloaded, 0);
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const mcp = new Client(origin + '/mcp');
  const pyPreview = await mcp.call('setup_project', { directory: pyRepo, apply: false });
  assert.equal(pyPreview.applied, false);
  assert.equal(pyPreview.detected.id, 'p-123-data-tool');
  const pySaved = await mcp.call('setup_project', { directory: pyRepo, apply: true });
  assert.equal(pySaved.applied, true);
  assert.equal(reloaded.bindings.match(pyRepo).projectId, 'p-123-data-tool');
});

test('timestamps: briefs, drafts, runs and brief-derived tasks preserve immutable createdAt and separate updatedAt', async t => {
  const { planningTools } = require('../delivery/planning.cjs');
  const { requirementTools } = require('../delivery/requirements.cjs');
  const { localBrief } = require('../delivery/desktop/local-briefs.cjs');
  const { tasks: taskStore } = require('../delivery/desktop/tasks.cjs');
  const { taskTool } = require('../delivery/desktop/task-tool.cjs');
  const { artifacts } = require('../delivery/protocol.cjs');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timestamps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const repo = path.join(dir, 'repo');
  await git(dir, ['init', '-b', 'main', repo]);
  fs.writeFileSync(path.join(repo, 'App.tsx'), '<div data-testid="btn" />');
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-m', 'init']);
  const sha = await git(repo, ['rev-parse', 'HEAD']);

  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const blobs = artifacts(path.join(dir, 'artifacts'));
  const req = requirementTools(db, blobs);
  const service = () => ({ call: (name, args) => req[name].call(args) });
  const { original: draftPlan } = drafts(sha);
  const cfg = {
    repo, project: draftPlan.project, platform: draftPlan.platform, profile: 'local',
    requiredChecks: ['functional', 'review'],
    checks: { functional: { mode: 'web', start: ['node', 's.cjs', '{port}'], origin: 'http://127.0.0.1:49000' } },
    defaultAgent: 'dev', reviewAgent: 'rev',
    agents: { dev: { provider: 'codex' }, rev: { role: 'review', provider: 'codex' } },
    stages: { requirements: 'req', implement: 'impl', review: 'review', test: 'test' }
  };
  const planning = planningTools(db, cfg, blobs, { service, verifyComponents: () => {} });
  t.after(() => planning.close());

  // 1. Connected brief: immutable createdAt + advancing updatedAt
  const brief = await planning.tools.create_brief.call({ input: { note: '需求A' } });
  assert.ok(Number.isFinite(Date.parse(brief.createdAt)));
  assert.equal(brief.createdAt, brief.updatedAt);

  await new Promise(r => setTimeout(r, 15));
  const turned = await planning.tools.brief_turn.call({ briefId: brief.briefId, version: 1, message: '补充细节' });
  assert.equal(turned.createdAt, brief.createdAt);
  assert.ok(turned.updatedAt > brief.createdAt);

  // 2. Plan & adopt_plan -> draft inherits brief.createdAt; update_draft updates only updatedAt
  const proposed = await planning.tools.answer_brief.call({
    briefId: brief.briefId, version: turned.version,
    reply: { message: '方案已定', plan: draftPlan }
  });
  await new Promise(r => setTimeout(r, 15));
  const adopted = await planning.tools.adopt_plan.call({ briefId: brief.briefId, version: proposed.version });
  assert.equal(adopted.createdAt, brief.createdAt);
  const draftRead = await req.get_draft.call({ draftId: adopted.draftId });
  assert.equal(draftRead.createdAt, brief.createdAt);

  await new Promise(r => setTimeout(r, 15));
  const updatedDraft = await req.update_draft.call({ draftId: adopted.draftId, version: 1, draft: { ...draftRead.draft, title: '改标题' } });
  assert.equal(updatedDraft.createdAt, brief.createdAt);
  assert.ok(updatedDraft.updatedAt > updatedDraft.createdAt);

  // 3. Local brief timestamps
  const lb = await localBrief(db, 'owner-1', blobs, 'create_brief', { input: { note: '本地需求' } });
  assert.ok(Number.isFinite(Date.parse(lb.createdAt)));
  assert.equal(lb.createdAt, lb.updatedAt);
  await new Promise(r => setTimeout(r, 15));
  const lb2 = await localBrief(db, 'owner-1', blobs, 'brief_turn', { briefId: lb.briefId, version: 1, message: '继续' });
  assert.equal(lb2.createdAt, lb.createdAt);
  assert.ok(lb2.updatedAt > lb.createdAt);

  // 4. Task created from brief inherits brief.createdAt; updating task mutates only task.updatedAt
  const store = taskStore(dir);
  const scoped = (desc, fields, reqFields, cb) => ({
    description: desc,
    inputSchema: { type: 'object', properties: fields },
    call: args => cb({
      id: cfg.project,
      info: { workspaceKey: 'wk-ts', profile: 'local', project: cfg.project, platform: cfg.platform, baseSha: sha },
      call: (name, a) => planning.tools[name].call(a)
    }, args)
  });
  const tool = taskTool(scoped, { tasks: store });

  const standalone = await tool.call({ action: 'create', kind: 'task', note: '独立任务' });
  assert.equal(standalone.createdAt, standalone.updatedAt);
  await new Promise(r => setTimeout(r, 15));
  const standaloneUpd = await tool.call({ action: 'update', taskId: standalone.taskId, version: 1, status: 'doing' });
  assert.equal(standaloneUpd.createdAt, standalone.createdAt);
  assert.ok(standaloneUpd.updatedAt > standalone.createdAt);

  const briefRow = await planning.tools.get_brief.call({ briefId: brief.briefId });
  await new Promise(r => setTimeout(r, 15));
  const derived = await tool.call({
    action: 'create', kind: 'task', note: '由需求拆出的子任务',
    briefId: brief.briefId, briefVersion: briefRow.version
  });
  assert.equal(derived.createdAt, brief.createdAt);
  assert.equal(derived.updatedAt, brief.createdAt);

  await new Promise(r => setTimeout(r, 15));
  const derivedUpd = await tool.call({ action: 'update', taskId: derived.taskId, version: 1, status: 'doing', message: '开始做' });
  assert.equal(derivedUpd.createdAt, brief.createdAt);
  assert.ok(derivedUpd.updatedAt > derived.createdAt);

  // Re-reading brief proves brief.createdAt stayed completely immutable
  const briefAfter = await planning.tools.get_brief.call({ briefId: brief.briefId });
  assert.equal(briefAfter.createdAt, brief.createdAt);

  // List endpoints preserve timestamps
  const briefsListed = (await planning.tools.list_briefs.call()).briefs;
  assert.equal(briefsListed[0].createdAt, brief.createdAt);
  const tasksListed = (await tool.call({ action: 'list' })).items;
  const listedDerived = tasksListed.find(row => row.taskId === derived.taskId);
  assert.equal(listedDerived.createdAt, brief.createdAt);
  assert.equal(listedDerived.updatedAt, derivedUpd.updatedAt);

  // 5. Runner list_runs & run_status expose createdAt and updatedAt
  const clients = new Map([['req', { call: async () => ({ baseline: draftPlan, revision: revisionFor(draftPlan) }) }]]);
  for (const stage of ['implement', 'review', 'test']) {
    clients.set(stage === 'implement' ? 'impl' : stage, {
      call: async tool => tool === 'describe_stage'
        ? { version: draftPlan.version, stage, platform: 'web', project: draftPlan.project, checks: ['functional'], contract: stage }
        : { state: 'QUEUED' }
    });
  }
  const runner = createRunner(db, cfg, blobs, clients);
  const p = await runner.tools.validate_draft.call({ draft: draftPlan });
  const run = await runner.tools.approve_and_start.call({ draftId: 'ts-run', version: 1, planHash: p.planHash, approval: p.revision });
  assert.ok(Number.isFinite(Date.parse(run.createdAt)));
  assert.ok(Number.isFinite(Date.parse(run.updatedAt)));
  const listedRuns = runner.tools.list_runs.call().runs;
  const tsRun = listedRuns.find(r => r.id === run.id);
  assert.equal(tsRun.createdAt, run.createdAt);
  assert.equal(tsRun.updatedAt, run.updatedAt);
});

test('standalone upgrade binds after verification, preserves pinned design, history and retries', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'upgrade-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const directory=path.join(root,'store');
  fs.mkdirSync(directory);
  await git(directory,['init','-b','main']);
  await git(directory,['-c','user.name=Test','-c','user.email=test@example.org','commit','--allow-empty','-m','base']);
  const file=path.join(root,'registry.json');
  fs.writeFileSync(file,'{"projects":[]}');
  const registry=projects(file);
  const old=await registry.resolve(registry.manage({action:'create',label:'临时'}).project.id);
  registry.bindings.set({directory,projectId:old.id});
  const id=(await old.call('inbox_add',{name:'A',collection:'test',svg:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="20" height="20" fill="red"/></svg>'})).id;
  const {briefId}=await old.call('create_brief',{input:{note:'示例',files:[{name:'a.md',text:'input'}],
    designs:[{bundleId:'@project-inbox',itemId:id}]}});
  await old.call('brief_turn',{briefId,version:1,message:'第二轮',decisions:['已确认'],files:[{name:'style.css',text:'body{color: red}'}]});
  const create={action:'create',note:'组件',briefId,briefVersion:2,designs:[{id}],requestId:'retry'};
  const first=registry.tasks.call(old,create);
  const second=registry.tasks.call(old,{...create,note:'页面',requestId:'second',dependsOn:[first.taskId]});
  const preview=async()=> (await onboardProject(registry,{directory})).migration;
  const stale=await preview();
  registry.tasks.call(old,{action:'update',taskId:second.taskId,version:1,status:'doing',message:'执行中'});
  const apply=migrationDigest=>onboardProject(registry,{directory,apply:true,migrationDigest});
  await assert.rejects(apply(stale.digest),/预览/);
  await assert.rejects(apply(),/预览/);
  const current=await preview();
  assert.deepEqual([current.tasks,current.events,current.designs,current.briefs,current.documents],[2,3,1,1,2]);
  const original=await old.call('get_brief',{briefId});
  const blob=path.join(registry.root,old.id,'artifacts',original.original.sources[0].raw.sha256);
  fs.writeFileSync(blob,'corrupt');
  await assert.rejects(apply(current.digest),/checksum/);
  assert.equal(registry.bindings.match(directory).projectId,old.id);
  assert.equal(registry.registeredConfigs().length,0);
  fs.writeFileSync(blob,'input');
  const register=registry.registerManaged;
  registry.registerManaged=()=>{throw Error('模拟注册失败');};
  await assert.rejects(apply(current.digest),/模拟注册失败/);
  assert.equal(registry.bindings.match(directory).projectId,old.id);
  assert.equal(registry.registeredConfigs().length,0);
  registry.registerManaged=register;
  const done=await apply(current.digest);
  assert.equal(registry.bindings.match(directory).projectId,done.projectId);
  const config=registry.registeredConfigs()[0];
  const project={id:done.projectId,info:{workspaceKey:require('../delivery/inbox.cjs').workspaceKey(config)}};
  assert.deepEqual(registry.tasks.exportSnapshot(project),registry.tasks.exportSnapshot(old));
  assert.equal(registry.tasks.call(project,create).taskId,first.taskId);
  const db=require('../delivery/jobs.cjs').database(path.join(config.state,'workflow'),'delivery');
  t.after(()=>db.close());
  const store=require('../delivery/protocol.cjs').artifacts(path.join(config.state,'artifacts'));
  const runner=createRunner(db,config,store);
  const result=await runner.tools.get_brief.call({briefId});
  assert.equal(result.version,2);
  assert.deepEqual(result.messages,original.messages);
  assert.deepEqual(result.decisions,['已确认']);
  assert.equal(store.get(result.supplements[0].raw).toString(),'body{color: red}');
  assert.equal(result.original.components[0].id,id);
  assert.equal((await runner.tools.inbox_list.call({})).items[0].id,id);
  assert.deepEqual(await old.call('get_brief',{briefId}),original);
  await assert.rejects(apply(current.digest),/已接入/);
});
