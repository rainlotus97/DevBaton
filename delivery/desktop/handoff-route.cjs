'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { requireThat } = require('../protocol.cjs');
const handoff = require('./handoff.cjs');
const lan = require('./handoff-lan.cjs');

let activeLan = null;

async function stopActiveLan() {
  const current = activeLan;
  activeLan = null;
  if (current) {
    try { await current.close(); } catch {}
  }
}

function summarizeLan(entry) {
  if (!entry) return null;
  return {
    projectId: entry.projectId,
    urls: entry.urls,
    code: entry.code,
    expiresAt: entry.expiresAt,
    originIdentity: entry.originIdentity,
    branch: entry.branch
  };
}

async function handleHandoffRoute(registry, payload) {
  requireThat(payload && typeof payload === 'object', '请提供交接操作参数');
  const { action, projectId } = payload;
  const store = registry.root ? handoff.handoffStore(registry.root) : null;

  if (action === 'stop_lan') {
    await stopActiveLan();
    return { stopped: true, history: store ? store.list() : { imports: [], exports: [] } };
  }

  requireThat(typeof projectId === 'string' && projectId, '请先选择项目');
  const project = await registry.resolve(projectId);
  let repoDir = project.info?.repo;
  if (!repoDir && registry.bindings) {
    const bound = [...registry.bindings.list(), ...registry.bindings.automatic()].find(b => b.projectId === projectId);
    if (bound?.directory) repoDir = bound.directory;
  }
  const history = store ? store.list() : { imports: [], exports: [] };

  if (action === 'inspect') {
    if (!repoDir) {
      return {
        supported: false,
        reason: '当前项目未关联本地 Git 仓库目录，请先在「目录绑定」绑定本地仓库',
        activeLan: summarizeLan(activeLan),
        history
      };
    }
    try {
      const repo = await handoff.inspectRepoForHandoff(repoDir);
      return {
        supported: true,
        repo: {
          repoRoot: repo.repoRoot,
          branch: repo.branch,
          headSha: repo.headSha,
          originIdentity: repo.originIdentity,
          clean: repo.clean,
          dirtyCount: repo.dirtyFiles.length,
          dirtyFiles: repo.dirtyFiles.slice(0, 12)
        },
        activeLan: activeLan?.projectId === projectId ? summarizeLan(activeLan) : null,
        history
      };
    } catch (err) {
      return {
        supported: false,
        reason: err.message,
        activeLan: null,
        history
      };
    }
  }

  requireThat(typeof repoDir === 'string' && repoDir,
    '当前项目未关联本地 Git 仓库，无法执行跨设备交接');

  if (action === 'share_lan') {
    await stopActiveLan();
    const taskItems = registry.tasks?.exportSnapshot ? registry.tasks.exportSnapshot(project, payload.taskId) : [];
    const srv = await lan.startLanHandoffServer({
      repoDir,
      mode: payload.mode || 'in_progress',
      taskState: { tasks: taskItems },
      allowSensitive: payload.allowSensitive === true,
      note: typeof payload.note === 'string' ? payload.note : '',
      handoffStore: store,
      onAck: () => {
        if (activeLan && activeLan.code === srv.code) activeLan = null;
      }
    });
    activeLan = { projectId, ...srv };
    return { activeLan: summarizeLan(activeLan), history: store ? store.list() : history };
  }

  if (action === 'pull_lan') {
    const res = await lan.pullFromLanPeer({
      url: payload.url,
      code: payload.code,
      repoDir,
      backupAndOverwrite: payload.backupAndOverwrite === true,
      handoffStore: store
    });
    const importedTasks = res.state?.taskState?.tasks?.length && registry.tasks?.importSnapshot
      ? registry.tasks.importSnapshot(project, res.state.taskState.tasks, {
          handoffId: res.handoffId,
          mode: res.mode,
          sourceDevice: res.state.sourceDevice,
          note: res.state.note
        })
      : [];
    return { ...res, importedTasks, history: store ? store.list() : history };
  }

  if (action === 'export_file') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-dl-'));
    try {
      const taskItems = registry.tasks?.exportSnapshot ? registry.tasks.exportSnapshot(project, payload.taskId) : [];
      const outFile = path.join(tmpDir, 'handoff.zip');
      const res = await handoff.createHandoffPackage({
        repoDir,
        outFile,
        mode: payload.mode || 'in_progress',
        taskState: { tasks: taskItems },
        allowSensitive: payload.allowSensitive === true,
        note: typeof payload.note === 'string' ? payload.note : ''
      });
      if (store) {
        store.recordExport({
          handoffId: res.handoffId,
          owner: res.manifest.originIdentity,
          taskId: payload.taskId || null,
          originIdentity: res.manifest.originIdentity,
          branch: res.manifest.branch,
          headSha: res.manifest.headSha,
          mode: res.manifest.mode
        });
      }
      const base64 = fs.readFileSync(res.packageFile).toString('base64');
      return {
        filename: `${project.id}-${res.manifest.branch.replace(/[^\w.-]+/g, '_')}-${res.handoffId}.handoff.zip`,
        mime: 'application/zip',
        base64,
        handoffId: res.handoffId,
        manifest: res.manifest,
        history: store ? store.list() : history
      };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  if (action === 'import_file') {
    requireThat(typeof payload.base64 === 'string' && payload.base64.length > 0, '请选择有效的交接包文件');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-ul-'));
    try {
      const pkgFile = path.join(tmpDir, 'upload.handoff.zip');
      fs.writeFileSync(pkgFile, Buffer.from(payload.base64, 'base64'));
      const res = await handoff.applyHandoffPackage({
        repoDir,
        packageFile: pkgFile,
        backupAndOverwrite: payload.backupAndOverwrite === true,
        handoffStore: store
      });
      const importedTasks = res.state?.taskState?.tasks?.length && registry.tasks?.importSnapshot
        ? registry.tasks.importSnapshot(project, res.state.taskState.tasks, {
            handoffId: res.handoffId,
            mode: res.mode,
            sourceDevice: res.state.sourceDevice,
            note: res.state.note
          })
        : [];
      return { ...res, importedTasks, history: store ? store.list() : history };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  if (action === 'rollback') {
    const res = await handoff.rollbackHandoff(repoDir, payload.handoffId);
    return { ...res, history: store ? store.list() : history };
  }

  throw new Error('不支持的交接操作');
}

module.exports = { handleHandoffRoute, stopActiveLan };
