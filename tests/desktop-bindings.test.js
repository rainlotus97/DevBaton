const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bindings } = require('../delivery/desktop/bindings.cjs');
const { collections } = require('../delivery/desktop/collections.cjs');

function fixture(t) {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-binding-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const folder = name => {
    const dir = path.join(temp, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const root = path.join(temp, 'registry');
  const all = new Map();
  const designs = collections(root, all);
  function addWorkflow(id, repo, patch = {}) {
    const file = path.join(temp, id + '.json');
    const config = { project: id, platform: 'web', repo: path.relative(temp, repo), ...patch };
    fs.writeFileSync(file, JSON.stringify(config));
    all.set(id, { id, label: id.toUpperCase(), file });
    return file;
  }
  const create = label => designs.manage({ action: 'create', label }).project;
  const open = () => bindings({ root, all, designs });
  return { all, root, folder, create, open, addWorkflow, designs };
}

test('unbound directories stay unbound and have no storage side effects; explicit selection requires an absolute existing folder', t => {
  const f = fixture(t);
  const b = f.open();
  const dir = f.folder('未绑定');
  assert.equal(b.match(dir), null);
  assert.deepEqual(b.list(), []);
  assert.equal(fs.existsSync(f.root), false);
  const other = f.addWorkflow('demo', f.folder('demo'));
  for (const directory of [null, '', '.', 'demo', other, path.join(dir, 'missing')]) {
    assert.throws(() => b.match(directory), /目录/);
    assert.throws(() => b.set({ directory, projectId: 'demo' }), /目录/);
  }
  assert.throws(() => b.set({ directory: dir, projectId: 'unknown' }), /不存在/);
  assert.throws(() => b.set({ directory: dir, projectId: null }), /没有显式/);
  assert.deepEqual(b.list(), []);
});

test('nearest real folder wins, sibling prefixes and linked checkouts do not inherit, mappings persist per registry', t => {
  const f = fixture(t);
  const a = f.create('设计一'), b = f.create('设计二');
  const dir = f.folder('shop'), child = f.folder('shop/admin'), src = f.folder('shop/admin/src');
  const alias = path.join(path.dirname(dir), 'alias');
  fs.symlinkSync(child, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const db = f.open(), second = f.open();
  assert.deepEqual(db.set({ directory: dir, projectId: a.id }), { directory: dir, projectId: a.id });
  assert.equal(second.match(src).projectId, a.id);
  db.set({ directory: alias, projectId: b.id });
  assert.deepEqual(second.match(src), { directory: child, projectId: b.id });
  assert.deepEqual(f.open().list(), [
    { directory: dir, projectId: a.id, label: a.label },
    { directory: child, projectId: b.id, label: b.label }
  ]);
  assert.equal(f.open().match(f.folder('shop-tools')), null);
  assert.equal(bindings({ root: path.join(f.root, 'separate'), all: f.all, designs: f.designs }).match(src), null);
  assert.throws(() => db.set({ directory: src, projectId: null }), /没有显式/);
  assert.deepEqual(db.set({ directory: alias, projectId: null }), { directory: child, projectId: null });
  assert.equal(second.match(src).projectId, a.id);
  const nested = f.folder('shop/nested');
  fs.writeFileSync(path.join(nested, '.git'), 'gitdir: ../fake');
  assert.equal(db.match(f.folder('shop/nested/src')), null);
  f.folder('shop/vendor/.git');
  assert.equal(db.match(f.folder('shop/vendor/lib')), null);
});

test('workflow roots resolve relative to their config and ambiguous checkouts require explicit selection', t => {
  const f = fixture(t);
  const repo = f.folder('work repo');
  const child = f.folder('work repo/source');
  const yaml = path.join(path.dirname(repo), 'example.yaml');
  fs.writeFileSync(yaml, 'project: demo\nplatform: web\nrepo: work repo\n');
  f.all.set('web', { label: 'Web', file: yaml });
  f.all.set('not-ready', { label: 'Offline', file: yaml + '.missing' });
  const db = f.open();
  assert.deepEqual(db.match(child), { directory: repo, projectId: 'web' });
  assert.deepEqual(db.list(), []);
  assert.throws(() => db.set({ directory: repo, projectId: 'not-ready' }), /配置/);
  f.addWorkflow('mobile', repo, { platform: 'arkui' });
  assert.throws(() => db.match(child), /多个工作流/);
  db.set({ directory: repo, projectId: 'mobile' });
  assert.equal(db.match(child).projectId, 'mobile');
  db.set({ directory: repo, projectId: null });
  assert.throws(() => db.match(repo), /多个工作流/);
});

test('session identities track automatic config changes without exposing them in tool results', t => {
  const f = fixture(t);
  const directory = f.folder('app');
  f.addWorkflow('work', directory, { port: 4800 });
  const db = f.open();
  const initial = db.match(directory);
  assert.match(initial.identity, /^[a-f0-9]{64}$/);
  assert.equal(initial.identity, f.open().match(f.folder('app/src')).identity);
  assert.deepEqual(JSON.parse(JSON.stringify(initial)), { directory, projectId: 'work' });
  f.addWorkflow('work', directory, { port: 4900 });
  assert.notEqual(db.match(directory).identity, initial.identity);
  db.set({ directory, projectId: 'work' });
  const selected = db.match(directory);
  assert.ok(selected.identity);
  f.addWorkflow('work', f.folder('another'));
  assert.throws(() => f.open().match(directory), /失效/);
  assert.match(db.list()[0].label, /失效/);
});

test('automatic listings exclude ambiguous, missing and explicitly overridden roots without changing the manual list', t => {
  const f = fixture(t);
  const directory = f.folder('one');
  const repeated = f.folder('two');
  f.addWorkflow('web', directory);
  f.addWorkflow('shared', repeated);
  f.addWorkflow('same', repeated);
  f.addWorkflow('missing', path.join(directory, 'absent'));
  const db = f.open();
  const expected = [{ directory, projectId: 'web', label: 'WEB', automatic: true }];
  assert.deepEqual(db.automatic(), expected);
  assert.deepEqual(db.list(), []);
  const project = f.create('手动');
  db.set({ directory, projectId: project.id });
  assert.deepEqual(db.automatic(), []);
  assert.deepEqual(db.list(), [{ directory, projectId: project.id, label: project.label }]);
  db.set({ directory, projectId: null });
  assert.deepEqual(db.automatic(), expected);
});

test('retired projects and replaced folders cannot fall back to a different workflow; missing folders require exact removal', t => {
  const f = fixture(t);
  const project = f.create('订单');
  const repo = f.folder('repo');
  f.addWorkflow('flow', repo);
  const directory = f.folder('repo/orders');
  const db = f.open();
  db.set({ directory, projectId: project.id });
  f.designs.manage({ action: 'rename', projectId: project.id, binding: project.binding, label: '最新名称' });
  assert.equal(db.list()[0].label, '最新名称');
  f.designs.manage({ action: 'remove', projectId: project.id, binding: project.binding });
  assert.throws(() => db.match(directory), /失效/);
  f.designs.manage({ action: 'restore', projectId: project.id, binding: project.binding });
  assert.equal(db.match(directory).projectId, project.id);
  fs.renameSync(directory, directory + '-old');
  f.folder('repo/orders');
  assert.throws(() => f.open().match(directory), /失效/);
  fs.rmdirSync(directory);
  assert.throws(() => db.set({ directory: directory + path.sep, projectId: null }), /目录/);
  assert.equal(db.list().length, 1);
  db.set({ directory, projectId: null });
  assert.deepEqual(db.list(), []);
  assert.equal(db.match(repo).projectId, 'flow');
});

test('a replaced folder cannot silently redirect a binding into a different checkout', t => {
  const f = fixture(t);
  const target = f.folder('target');
  f.folder('target/src');
  f.addWorkflow('flow', target);
  const directory = f.folder('selected');
  const db = f.open();
  db.set({ directory, projectId: f.create('选中的目录').id });
  fs.rmdirSync(directory);
  fs.symlinkSync(target, directory, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => db.match(path.join(directory, 'src')), /失效/);
  assert.equal(db.match(target).projectId, 'flow');
  db.set({ directory, projectId: null });
  assert.equal(db.match(directory).projectId, 'flow');
});

test('two clones of the same remote stay separate, and A → B → A cannot revive old panels',t=>{
  const f=fixture(t);
  for(const name of ['checkout','clone']){
    fs.writeFileSync(path.join(f.folder(name+'/.git'),'config'),'[remote "origin"]\n  url = https://github.com/example/shared.git\n');
  }
  f.addWorkflow('app',f.folder('checkout'));
  const db=f.open(),directory=f.folder('clone');
  assert.equal(db.match(directory),null);
  const other=f.create('另一个项目').id;
  db.set({directory,projectId:'app'});
  const first=db.match(directory);
  db.set({directory,projectId:'app'});
  assert.equal(db.match(directory).identity,first.identity);
  db.set({directory,projectId:other});
  db.set({directory,projectId:'app'});
  assert.notEqual(db.match(directory).identity,first.identity);
});
