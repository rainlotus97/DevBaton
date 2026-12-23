const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { parseConfig } = require('../server.cjs');
const { workspaceKey } = require('../inbox.cjs');
const { requireThat, revisionFor } = require('../protocol.cjs');

const key = directory => process.platform === 'win32' ? directory.toLowerCase() : directory;
const app = key(fs.realpathSync.native(path.resolve(__dirname, '../..')));
const stale = '目录绑定已失效，请明确重新绑定或解除原绑定';
const retired = '目录绑定已失效，项目已移除。请在回收站恢复或在设置中另选项目';

function absolute(directory) {
  requireThat(typeof directory === 'string' && path.isAbsolute(directory) &&
    !(process.platform === 'win32' && path.parse(directory).root.length === 1), '请提供本机的绝对目录路径');
}
function canonical(directory) {
  absolute(directory);
  try {
    const resolved = fs.realpathSync.native(directory);
    if (fs.statSync(resolved).isDirectory()) return resolved;
  } catch { /* avoid exposing arbitrary filesystem errors to clients */ }
  throw new Error('目录不存在或不可访问，请指定已有文件夹');
}

// Walk actual ancestors, never string prefixes. Both .git directories and
// linked worktree .git files stop inheritance from an unrelated outer checkout.
function ancestry(directory) {
  const dirs = [];
  for (let at = directory; ; at = path.dirname(at)) {
    dirs.push(at);
    const git = fs.lstatSync(path.join(at, '.git'), { bigint: true, throwIfNoEntry: false });
    if (git || key(at) === app || path.dirname(at) === at) {
      return { dirs, checkout: git && [key(at), String(git.dev), String(git.ino)] };
    }
  }
}

function identity(directory) {
  const stat = fs.statSync(directory, { bigint: true });
  return revisionFor([String(stat.dev), String(stat.ino), ancestry(directory).checkout]);
}

function result(directory, projectId, target) {
  // An active session can detect a replacement checkout under the same ID.
  // Keep internal identifiers out of the user-facing JSON and tool schemas.
  return Object.defineProperty({ directory, projectId }, 'identity', {
    value: revisionFor([key(directory), identity(directory), projectId, target])
  });
}

function bindings({ root, all, designs, refreshManaged }) {
  const filename = path.join(root, 'bindings.sqlite');
  function access(use) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(filename);
    try {
      db.exec(`PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS directory_bindings (
          location TEXT PRIMARY KEY, directory TEXT NOT NULL, source TEXT NOT NULL,
          projectId TEXT NOT NULL, label TEXT NOT NULL, target TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS binding_versions (location TEXT PRIMARY KEY, version TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS binding_insert AFTER INSERT ON directory_bindings BEGIN
          INSERT INTO binding_versions VALUES (NEW.location, hex(randomblob(16)))
            ON CONFLICT(location) DO UPDATE SET version=excluded.version;
        END;
        CREATE TRIGGER IF NOT EXISTS binding_change AFTER UPDATE ON directory_bindings
          WHEN NEW.projectId != OLD.projectId OR NEW.source != OLD.source OR NEW.target != OLD.target BEGIN
          INSERT INTO binding_versions VALUES (NEW.location, hex(randomblob(16)))
            ON CONFLICT(location) DO UPDATE SET version=excluded.version;
        END;
        CREATE TRIGGER IF NOT EXISTS binding_remove AFTER DELETE ON directory_bindings BEGIN
          INSERT INTO binding_versions VALUES (OLD.location, hex(randomblob(16)))
            ON CONFLICT(location) DO UPDATE SET version=excluded.version;
        END`);
      return use(db);
    } finally { db.close(); }
  }
  function records() {
    if (!fs.existsSync(filename)) return [];
    return access(db => db.prepare('SELECT * FROM directory_bindings ORDER BY directory').all());
  }
  function workflow(row) {
    const config = parseConfig(row.file);
    const repo = config.repo && canonical(config.repo);
    const target = revisionFor(['workflow', fs.realpathSync.native(row.file), workspaceKey(config),
      repo && key(repo), repo && identity(repo)]);
    return { label: row.label, target, repo, session: revisionFor([target, config]) };
  }
  function project(id) {
    if (all.has(id)) {
      try { return workflow(all.get(id)); }
      catch { throw new Error('工作流项目配置或仓库不可用，请检查项目清单'); }
    }
    const design = designs.list().find(row => row.id === id);
    requireThat(design, '项目不存在或已移除，请重新选择');
    return { label: design.label, target: revisionFor(['design', design.id, design.binding]) };
  }
  function current(row) {
    try {
      const dest = project(row.projectId);
      if (dest.target === row.target && identity(row.directory) === row.source) return dest;
    } catch { /* keep stale records visible until an explicit rebind or removal */ }
    return null;
  }
  function list() {
    refreshManaged?.();
    const states=designs.lifecycle();
    return records().filter(row=>!states.get(row.projectId)?.removed).map(row => ({
      directory: row.directory, projectId: row.projectId,
      label: current(row)?.label ?? row.label + '（绑定已失效）'
    }));
  }
  function set({ directory, projectId }) {
    refreshManaged?.();
    if (projectId === null) {
      absolute(directory);
      // A removed directory cannot be resolved anymore. Only its exact saved
      // spelling may delete the old association, never a nearby ancestor.
      const saved = records().find(row => row.directory === directory);
      if (!saved) directory = canonical(directory);
      const removed = fs.existsSync(filename) && access(db =>
        db.prepare('DELETE FROM directory_bindings WHERE location=? AND directory=?')
          .run(key(directory), directory).changes);
      requireThat(removed, '这个目录没有显式绑定');
    } else {
      directory = canonical(directory);
      requireThat(typeof projectId === 'string' && projectId, '请选择已有项目');
      requireThat(!designs.lifecycle().get(projectId)?.removed,retired);
      const { target, label } = project(projectId);
      access(db => db.prepare(`INSERT INTO directory_bindings VALUES (?,?,?,?,?,?)
        ON CONFLICT(location) DO UPDATE SET directory=excluded.directory, source=excluded.source,
          projectId=excluded.projectId, label=excluded.label, target=excluded.target`)
        .run(key(directory), directory, identity(directory), projectId, label, target));
    }
    return { directory, projectId };
  }
  function byRepository() {
    const groups = new Map();
    for (const [id, row] of all) {
      let subject;
      try { subject = workflow(row); }
      catch { continue; } // An uninitialized project must not hide a usable one.
      const { repo, session, target } = subject;
      if (!repo || key(repo) === app) continue;
      const location = key(repo);
      if (!groups.has(location)) groups.set(location, []);
      groups.get(location).push({ id, session, target, repo, label: row.label });
    }
    return groups;
  }
  function automatic() {
    refreshManaged?.();
    const explicit = new Set(records().map(row => row.location));
    const matches = [];
    const states=designs.lifecycle();
    for (const [location, group] of byRepository()) {
      const projects=group.filter(p=>!states.get(p.id)?.removed);
      if (explicit.has(location) || projects.length !== 1) continue;
      const [{ repo, id, label }] = projects;
      matches.push({ directory: repo, projectId: id, label, automatic: true });
    }
    return matches;
  }
  function match(directory,{bindingOnly=false}={}) {
    refreshManaged?.();
    const { dirs } = ancestry(canonical(directory));
    // Changing A → B → A must not resurrect panels issued before the change.
    const rows = fs.existsSync(filename) ? access(db => db.prepare(`
      SELECT d.*, v.location AS boundLocation, v.version FROM directory_bindings d
      FULL OUTER JOIN binding_versions v USING(location)`).all()) : [];
    const manual = new Map(rows.filter(row=>row.projectId).map(row => [row.location, row]));
    const versions = new Map(rows.map(row => [row.boundLocation, row.version]));
    const states=designs.lifecycle();
    const session=(id,target)=>states.get(id)?.generation?
      revisionFor([target,states.get(id).generation]):target;
    // A previously bound folder may have been replaced by a link into an
    // unrelated workflow. Do not silently follow it into a new selection.
    if (key(path.resolve(directory)) !== key(dirs[0])) {
      for (let at = path.resolve(directory); ; at = path.dirname(at)) {
        if (manual.has(key(at))) requireThat(key(canonical(at)) === key(at), stale);
        if (path.dirname(at) === at) break;
      }
    }
    const workflows = byRepository();
    for (const at of dirs) {
      const explicit = manual.get(key(at));
      if (explicit) {
        requireThat(!states.get(explicit.projectId)?.removed,retired);
        const selected = current(explicit);
        requireThat(selected, stale);
        return result(explicit.directory, explicit.projectId, session(explicit.projectId,[bindingOnly ? selected.target : selected.session ?? selected.target,explicit.version]));
      }
      const group = workflows.get(key(at));
      if (group) {
        // A retired root must not silently create a new standalone project or
        // inherit an unrelated outer checkout when its directory is reopened.
        const matches=group.filter(p=>!states.get(p.id)?.removed);
        requireThat(matches.length,retired);
        requireThat(matches.length === 1, '同一仓库对应多个工作流，请明确绑定项目');
        return result(at, matches[0].id, session(matches[0].id,[bindingOnly ? matches[0].target : matches[0].session,versions.get(key(at))]));
      }
    }
    // Two clones or worktrees of the same remote may serve different
    // customers or branches. Only an explicit binding may join them.
    return null;
  }
  // git init changes checkout identity. Permit explicit upgrade preview for
  // that exact stale inbox only. Ordinary session lookup must still fail.
  function forUpgrade(directory, sourceId) {
    try { return match(directory); }
    catch(error) {
      if(error.message!==stale || !sourceId) throw error;
      const dir=canonical(directory);
      const row=access(db=>db.prepare(`SELECT d.*,v.version FROM directory_bindings d
        JOIN binding_versions v USING(location) WHERE d.location=?`).get(key(dir)));
      requireThat(row && row.projectId===sourceId && !all.has(sourceId) && project(sourceId).target===row.target,stale);
      return {directory:dir,projectId:sourceId,identity:revisionFor([identity(dir),row.version]),stale:true};
    }
  }
  // A first git init is the only change allowed here. Never recover a
  // different directory, replacement checkout, inherited binding or workflow.
  function initializedInbox(directory){
    const dir=canonical(directory);
    const row=records().find(x=>x.location===key(dir));
    const stat=fs.statSync(dir,{bigint:true});
    requireThat(row&&!all.has(row.projectId)&&fs.existsSync(path.join(dir,'.git'))&&
      row.source===revisionFor([String(stat.dev),String(stat.ino),undefined])&&
      forUpgrade(dir,row.projectId)?.stale,stale);
    return row.projectId;
  }
  return { list, set, match, automatic, forUpgrade, initializedInbox };
}

module.exports = { bindings };
