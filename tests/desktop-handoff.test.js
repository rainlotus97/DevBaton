const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { normalizeRemoteUrl } = require('../delivery/git-config.cjs');
const { bindings } = require('../delivery/desktop/bindings.cjs');
const { collections } = require('../delivery/desktop/collections.cjs');
const { tasks } = require('../delivery/desktop/tasks.cjs');
const {
  inspectRepoForHandoff,
  createHandoffPackage,
  applyHandoffPackage,
  rollbackHandoff,
  handoffStore
} = require('../delivery/desktop/handoff.cjs');
const {
  isLanOrLoopbackIp,
  startLanHandoffServer,
  pullFromLanPeer
} = require('../delivery/desktop/handoff-lan.cjs');

const normLf = s => s.replace(/\r\n/g, '\n');

function gitSync(cwd, args) {
  return execFileSync('git', [
    '-c', 'user.name=Tester',
    '-c', 'user.email=tester@example.com',
    '-c', 'commit.gpgsign=false',
    ...args
  ], { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function setupTwoMachines(t) {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-handoff-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const bare = path.join(temp, 'origin.git');
  fs.mkdirSync(bare, { recursive: true });
  gitSync(bare, ['init', '--bare', '-b', 'main']);

  const machineA = path.join(temp, 'machine-a', 'repo');
  fs.mkdirSync(path.dirname(machineA), { recursive: true });
  gitSync(temp, ['clone', bare, machineA]);
  fs.writeFileSync(path.join(machineA, 'README.md'), '# App\nhello\n');
  fs.writeFileSync(path.join(machineA, 'keep.txt'), 'initial\n');
  fs.writeFileSync(path.join(machineA, 'remove-me.txt'), 'to be deleted\n');
  gitSync(machineA, ['add', '.']);
  gitSync(machineA, ['commit', '-m', 'init']);
  gitSync(machineA, ['push', '-u', 'origin', 'main']);

  const machineB = path.join(temp, 'machine-b', 'other-folder-name');
  fs.mkdirSync(path.dirname(machineB), { recursive: true });
  gitSync(temp, ['clone', bare, machineB]);

  return { temp, bare, machineA, machineB };
}

test('normalizeRemoteUrl unifies ssh, https, credentials, and .git suffix across platforms', () => {
  assert.equal(normalizeRemoteUrl('git@github.com:Org/My-Repo.git'), 'github.com/org/my-repo');
  assert.equal(normalizeRemoteUrl('https://user:token@github.com/Org/My-Repo.git/'), 'github.com/org/my-repo');
  assert.equal(normalizeRemoteUrl('ssh://git@github.com:22/Org/My-Repo'), 'github.com/org/my-repo');
  assert.equal(normalizeRemoteUrl('Org/My-Repo'), 'github.com/org/my-repo');
  assert.equal(normalizeRemoteUrl('http://192.168.1.50:8080/Team/App.git'), '192.168.1.50:8080/team/app');
  assert.equal(isLanOrLoopbackIp('192.168.1.10'), true);
  assert.equal(isLanOrLoopbackIp('::ffff:10.0.0.5'), true);
  assert.equal(isLanOrLoopbackIp('8.8.8.8'), false);
});

test('handoff between clones requires explicit project mapping even when origin matches', t => {
  const { temp, machineA, machineB } = setupTwoMachines(t);
  const root = path.join(temp, 'registry');
  const all = new Map();
  const cfgFile = path.join(temp, 'app.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ project: 'app', platform: 'web', repo: machineA }));
  all.set('app', { id: 'app', label: 'App', file: cfgFile });

  const b = bindings({ root, all, designs: collections(root, all) });
  const matchedA = b.match(machineA);
  assert.equal(b.match(machineB),null);
  b.set({directory:machineB,projectId:'app'});
  const matchedB = b.match(machineB);
  assert.equal(matchedA.projectId, 'app');
  assert.equal(matchedB.projectId, 'app');
  assert.equal(matchedB.directory, machineB);
});

test('handoff transfers committed + uncommitted + untracked + deleted changes and task state cleanly', async t => {
  const { temp, machineA, machineB } = setupTwoMachines(t);

  // Machine A: one unpushed commit + working tree modifications + untracked + deleted
  fs.writeFileSync(path.join(machineA, 'committed.txt'), 'from commit\n');
  gitSync(machineA, ['add', 'committed.txt']);
  gitSync(machineA, ['commit', '-m', 'feat: local unpushed commit']);

  fs.writeFileSync(path.join(machineA, 'keep.txt'), 'modified uncommitted\n');
  fs.writeFileSync(path.join(machineA, 'new-untracked.txt'), 'untracked file\n');
  fs.rmSync(path.join(machineA, 'remove-me.txt'));

  // Task state on Machine A
  const rootA = path.join(temp, 'state-a');
  const storeA = tasks(rootA);
  const projA = { id: 'app', info: { workspaceKey: 'wk-a', profile: 'local' } };
  const created = storeA.call(projA, { action: 'create', kind: 'task', note: 'Implement feature X', expected: 'All tests pass' });
  const updated = storeA.call(projA, { action: 'update', taskId: created.taskId, version: created.version, status: 'doing', message: 'Halfway done on A' });

  const pkgPath = path.join(temp, 'relay.handoff.zip');
  const exported = await createHandoffPackage({
    repoDir: machineA,
    outFile: pkgPath,
    mode: 'in_progress',
    taskState: { tasks: storeA.exportSnapshot(projA) },
    sourceDevice: 'laptop-A',
    note: 'taking over on B'
  });

  // Machine A working tree and staged area remain intact
  assert.equal(fs.existsSync(path.join(machineA, 'new-untracked.txt')), true);
  assert.equal(gitSync(machineA, ['diff', '--cached', '--name-only']), '');

  // Import on Machine B
  const rootB = path.join(temp, 'state-b');
  const hStoreB = handoffStore(rootB);
  const applied = await applyHandoffPackage({
    repoDir: machineB,
    packageFile: exported.packageFile,
    handoffStore: hStoreB
  });

  assert.equal(applied.applied, true);
  assert.equal(applied.mode, 'in_progress');
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'committed.txt'), 'utf8')), 'from commit\n');
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'keep.txt'), 'utf8')), 'modified uncommitted\n');
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'new-untracked.txt'), 'utf8')), 'untracked file\n');
  assert.equal(fs.existsSync(path.join(machineB, 'remove-me.txt')), false);
  // Staged index on B stays clean; changes are unstaged in working tree
  assert.equal(gitSync(machineB, ['diff', '--cached', '--name-only']), '');

  // Sync task state into B's tasks.sqlite
  const storeB = tasks(rootB);
  const projB = { id: 'app', info: { workspaceKey: 'wk-b', profile: 'local' } };
  const importedTasks = storeB.importSnapshot(projB, applied.state.taskState.tasks, {
    handoffId: applied.handoffId,
    mode: applied.mode,
    sourceDevice: applied.state.sourceDevice,
    note: applied.state.note
  });
  assert.equal(importedTasks.length, 1);
  assert.equal(importedTasks[0].taskId, updated.taskId);
  assert.equal(importedTasks[0].status, 'doing');
  assert.match(importedTasks[0].history.at(-1).message, /laptop-A/);

  // Duplicate import is rejected
  await assert.rejects(
    () => applyHandoffPackage({ repoDir: machineB, packageFile: exported.packageFile, handoffStore: hStoreB }),
    /已导入过/
  );
});

test('handoff enforces origin, branch, divergence, dirty workspace, sensitive files, and supports rollback', async t => {
  const { temp, machineA, machineB } = setupTwoMachines(t);

  // 1. Sensitive file detection
  fs.writeFileSync(path.join(machineA, '.env'), 'SECRET=123\n');
  await assert.rejects(
    () => createHandoffPackage({ repoDir: machineA, outFile: path.join(temp, 'bad.zip') }),
    /敏感未忽略文件/
  );
  fs.rmSync(path.join(machineA, '.env'));

  // 2. Branch mismatch rejected
  fs.writeFileSync(path.join(machineA, 'work.txt'), 'v1\n');
  const pkg = await createHandoffPackage({ repoDir: machineA, outFile: path.join(temp, 'main.zip'), mode: 'completed' });
  gitSync(machineB, ['checkout', '-b', 'feature/other']);
  await assert.rejects(
    () => applyHandoffPackage({ repoDir: machineB, packageFile: pkg.packageFile }),
    /当前分支不一致/
  );
  gitSync(machineB, ['checkout', 'main']);

  // 3. Origin mismatch rejected
  const origRemote = gitSync(machineB, ['remote', 'get-url', 'origin']);
  gitSync(machineB, ['remote', 'set-url', 'origin', 'https://github.com/other/repo.git']);
  await assert.rejects(
    () => applyHandoffPackage({ repoDir: machineB, packageFile: pkg.packageFile }),
    /origin 远程仓库不一致/
  );
  gitSync(machineB, ['remote', 'set-url', 'origin', origRemote]);

  // 4. Diverged history rejected
  fs.writeFileSync(path.join(machineB, 'diverge.txt'), 'b-only\n');
  gitSync(machineB, ['add', 'diverge.txt']);
  gitSync(machineB, ['commit', '-m', 'b diverges']);
  await assert.rejects(
    () => applyHandoffPackage({ repoDir: machineB, packageFile: pkg.packageFile }),
    /历史已分叉/
  );
  gitSync(machineB, ['reset', '--hard', 'origin/main']);

  // 5. Dirty workspace rejected by default, allowed with backupAndOverwrite and can rollback
  fs.writeFileSync(path.join(machineB, 'keep.txt'), 'local-dirty-on-b\n');
  await assert.rejects(
    () => applyHandoffPackage({ repoDir: machineB, packageFile: pkg.packageFile }),
    /工作区不干净/
  );
  const applied = await applyHandoffPackage({
    repoDir: machineB,
    packageFile: pkg.packageFile,
    backupAndOverwrite: true
  });
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'work.txt'), 'utf8')), 'v1\n');
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'keep.txt'), 'utf8')), 'initial\n');

  await rollbackHandoff(machineB, applied.handoffId);
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'keep.txt'), 'utf8')), 'local-dirty-on-b\n');
  assert.equal(fs.existsSync(path.join(machineB, 'work.txt')), false);
});

test('handoff ignores relative submodules and only manages the root project', async t => {
  const { temp, machineA, machineB } = setupTwoMachines(t);

  // Create a sub-repo and register it as a submodule in machineA
  const subBare = path.join(temp, 'sub.git');
  fs.mkdirSync(subBare, { recursive: true });
  gitSync(subBare, ['init', '--bare', '-b', 'main']);
  const subWork = path.join(temp, 'sub-work');
  gitSync(temp, ['clone', subBare, subWork]);
  fs.writeFileSync(path.join(subWork, 'sub.txt'), 'sub v1\n');
  gitSync(subWork, ['add', '.']);
  gitSync(subWork, ['commit', '-m', 'sub init']);
  gitSync(subWork, ['push', '-u', 'origin', 'main']);

  gitSync(machineA, ['-c', 'protocol.file.allow=always', 'submodule', 'add', subBare, 'deps/sub']);
  gitSync(machineA, ['commit', '-m', 'add submodule']);
  gitSync(machineA, ['push', 'origin', 'main']);
  gitSync(machineB, ['pull', 'origin', 'main']);

  // Make dirty uncommitted changes inside submodule AND inside root project
  fs.writeFileSync(path.join(machineA, 'deps/sub/sub-dirty.txt'), 'ignore me\n');
  fs.writeFileSync(path.join(machineA, 'root-change.txt'), 'include me\n');

  const infoA = await inspectRepoForHandoff(machineA);
  assert.deepEqual(infoA.dirtyFiles, ['root-change.txt']);

  const pkg = await createHandoffPackage({ repoDir: machineA, outFile: path.join(temp, 'sub-ignored.zip') });
  const res = await applyHandoffPackage({ repoDir: machineB, packageFile: pkg.packageFile });
  assert.equal(res.applied, true);
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'root-change.txt'), 'utf8')), 'include me\n');
  assert.equal(fs.existsSync(path.join(machineB, 'deps/sub/sub-dirty.txt')), false);
});

test('LAN peer-to-peer handoff transfers incremental bundle with pairing code and closes after ack', async t => {
  const { temp, machineA, machineB } = setupTwoMachines(t);
  fs.writeFileSync(path.join(machineA, 'lan.txt'), 'over-lan\n');
  const storeA = handoffStore(path.join(temp, 'lan-store-a'));
  const storeB = handoffStore(path.join(temp, 'lan-store-b'));

  let acked = false;
  const server = await startLanHandoffServer({
    repoDir: machineA,
    mode: 'completed',
    handoffStore: storeA,
    onAck: () => { acked = true; }
  });
  t.after(() => server.close());

  const localUrl = `http://127.0.0.1:${server.port}`;

  // Wrong pairing code fails
  await assert.rejects(
    () => pullFromLanPeer({ url: localUrl, code: '000000', repoDir: machineB, handoffStore: storeB }),
    /配对码无效/
  );

  // Correct pairing code succeeds and acks
  const result = await pullFromLanPeer({
    url: localUrl,
    code: server.code,
    repoDir: machineB,
    handoffStore: storeB
  });
  assert.equal(result.applied, true);
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'lan.txt'), 'utf8')), 'over-lan\n');
  assert.equal(acked, true);
  assert.equal(storeA.list().exports[0].status, 'handed_off');
});

test('handleHandoffRoute supports inspect, export_file, import_file, share_lan, pull_lan, and rollback', async t => {
  const { temp, machineA, machineB } = setupTwoMachines(t);
  const { handleHandoffRoute, stopActiveLan } = require('../delivery/desktop/handoff-route.cjs');
  t.after(() => stopActiveLan());

  fs.writeFileSync(path.join(machineA, 'route.txt'), 'via-route\n');
  const rootA = path.join(temp, 'route-a');
  const rootB = path.join(temp, 'route-b');
  const taskStoreA = tasks(rootA);
  const taskStoreB = tasks(rootB);

  const projA = { id: 'app', info: { repo: machineA, profile: 'local', workspaceKey: 'wk-ra' } };
  const projB = { id: 'app', info: { repo: machineB, profile: 'local', workspaceKey: 'wk-rb' } };
  const created = taskStoreA.call(projA, { action: 'create', kind: 'task', note: 'Route sync task' });

  const regA = { root: rootA, resolve: async () => projA, tasks: taskStoreA };
  const regB = { root: rootB, resolve: async () => projB, tasks: taskStoreB };

  const inspected = await handleHandoffRoute(regA, { action: 'inspect', projectId: 'app' });
  assert.equal(inspected.supported, true);
  assert.equal(inspected.repo.branch, 'main');
  assert.equal(inspected.repo.clean, false);

  const exported = await handleHandoffRoute(regA, { action: 'export_file', projectId: 'app', mode: 'in_progress' });
  assert.equal(typeof exported.base64, 'string');
  assert.match(exported.filename, /\.handoff\.zip$/);

  const imported = await handleHandoffRoute(regB, { action: 'import_file', projectId: 'app', base64: exported.base64 });
  assert.equal(imported.applied, true);
  assert.equal(normLf(fs.readFileSync(path.join(machineB, 'route.txt'), 'utf8')), 'via-route\n');
  assert.equal(imported.importedTasks.length, 1);
  assert.equal(imported.importedTasks[0].taskId, created.taskId);

  const rolled = await handleHandoffRoute(regB, { action: 'rollback', projectId: 'app', handoffId: imported.handoffId });
  assert.equal(rolled.rolledBack, true);
  assert.equal(fs.existsSync(path.join(machineB, 'route.txt')), false);

  const shared = await handleHandoffRoute(regA, { action: 'share_lan', projectId: 'app', mode: 'completed' });
  assert.match(shared.activeLan.code, /^\d{6}$/);
  const stopped = await handleHandoffRoute(regA, { action: 'stop_lan' });
  assert.equal(stopped.stopped, true);
});
