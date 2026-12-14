'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { zipSync, unzipSync, strToU8, strFromU8 } = require('fflate');
const { normalizeRemoteUrl } = require('../git-config.cjs');
const { requireThat } = require('../protocol.cjs');

const FORMAT_VERSION = 1;

const GIT_IDENTITY = [
  '-c', 'user.name=DevBaton Handoff',
  '-c', 'user.email=handoff@devbaton.local',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.quotepath=false',
  '-c', 'core.filemode=false',
  '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
  ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [])
];

const SENSITIVE_PATTERNS = [
  /(^|\/)\.env(\..+)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\.pub)?$/i,
  /(^|\/)[^/]*(credentials|secret|secrets)[^/]*\.json$/i
];
const SENSITIVE_ALLOWLIST = /(^|\/)\.env\.(example|sample|template|defaults)$/i;

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function runGit(cwd, args, { env = {}, input, raw = false, allowFail = false, timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...GIT_IDENTITY, ...args], {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const outChunks = [];
    const errChunks = [];
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`git ${args[0]} timed out`));
    }, timeout);

    child.stdout.on('data', c => outChunks.push(c));
    child.stderr.on('data', c => errChunks.push(c));
    child.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', code => {
      clearTimeout(timer);
      const stdoutBuf = Buffer.concat(outChunks);
      const stderr = Buffer.concat(errChunks).toString('utf8').trim();
      if (code !== 0 && !allowFail) {
        return reject(new Error(`git ${args[0]}: ${stderr || stdoutBuf.toString('utf8').trim() || `exit ${code}`}`));
      }
      const stdout = raw ? stdoutBuf : stdoutBuf.toString('utf8').trim();
      resolve(allowFail ? { code, stdout, stderr } : stdout);
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function listSubmodulePaths(repoRoot) {
  const out = await runGit(repoRoot, ['ls-files', '--stage', '-z'], { raw: true });
  const text = out.toString('utf8');
  const paths = new Set();
  for (const entry of text.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const meta = entry.slice(0, tab);
    const filePath = entry.slice(tab + 1);
    if (meta.startsWith('160000 ')) paths.add(filePath.replace(/\/+$/, ''));
  }
  return paths;
}

function isUnderSubmodule(filePath, submodulePaths) {
  const norm = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (submodulePaths.has(norm)) return true;
  for (const sub of submodulePaths) {
    if (norm.startsWith(sub + '/')) return true;
  }
  return false;
}

function parsePorcelainZ(buf, submodulePaths) {
  const entries = [];
  const raw = buf.toString('utf8');
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const xy = token.slice(0, 2);
    const filePath = token.slice(3);
    let origPath;
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      origPath = tokens[++i];
    }
    if (!filePath || isUnderSubmodule(filePath, submodulePaths)) continue;
    if (origPath && isUnderSubmodule(origPath, submodulePaths)) continue;
    entries.push({ xy, path: filePath, origPath });
  }
  return entries;
}

function scanSensitiveFiles(paths) {
  const flagged = [];
  for (const p of paths) {
    const norm = p.replace(/\\/g, '/');
    if (SENSITIVE_ALLOWLIST.test(norm)) continue;
    if (SENSITIVE_PATTERNS.some(re => re.test(norm))) flagged.push(norm);
  }
  return [...new Set(flagged)];
}

async function inspectRepoForHandoff(directory) {
  requireThat(typeof directory === 'string' && directory.trim(), '请提供仓库目录');
  const resolved = fs.realpathSync.native(path.resolve(directory));
  const topRes = await runGit(resolved, ['rev-parse', '--show-toplevel'], { allowFail: true });
  requireThat(topRes.code === 0 && topRes.stdout, '当前目录不是有效的 Git 仓库');
  const repoRoot = fs.realpathSync.native(topRes.stdout);

  const branchRes = await runGit(repoRoot, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true });
  requireThat(branchRes.code === 0 && branchRes.stdout, '当前处于 detached HEAD 状态，请先切换到具体分支后再交接');
  const branch = branchRes.stdout;

  const headRes = await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD'], { allowFail: true });
  requireThat(headRes.code === 0 && headRes.stdout, '当前分支还没有任何提交，请先完成至少一次提交');
  const headSha = headRes.stdout;

  const originRes = await runGit(repoRoot, ['remote', 'get-url', 'origin'], { allowFail: true });
  requireThat(originRes.code === 0 && originRes.stdout, '未配置 origin 远程仓库，无法校验跨设备同步身份');
  const originUrl = originRes.stdout;
  const originIdentity = normalizeRemoteUrl(originUrl);
  requireThat(originIdentity, '无法解析 origin 远程仓库地址: ' + originUrl);

  const submodulePaths = await listSubmodulePaths(repoRoot);
  const statusBuf = await runGit(repoRoot, ['status', '--porcelain=v1', '-z', '--ignore-submodules=all'], { raw: true });
  const entries = parsePorcelainZ(statusBuf, submodulePaths);
  const dirtyFiles = entries.map(e => e.path);
  const untrackedFiles = entries.filter(e => e.xy === '??').map(e => e.path);

  return {
    repoRoot,
    branch,
    headSha,
    originUrl,
    originIdentity,
    submodulePaths,
    entries,
    dirtyFiles,
    untrackedFiles,
    clean: entries.length === 0
  };
}

async function buildSnapshotCommit(repoRoot, info, message) {
  const tmpIndex = path.join(os.tmpdir(), `devbaton-idx-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: tmpIndex };
  try {
    await runGit(repoRoot, ['read-tree', 'HEAD'], { env });
    const toAdd = [];
    const toRemove = [];
    for (const entry of info.entries) {
      const abs = path.join(repoRoot, entry.path);
      if (fs.existsSync(abs)) {
        const st = fs.lstatSync(abs);
        if (!st.isDirectory() || st.isSymbolicLink()) toAdd.push(entry.path);
      } else {
        toRemove.push(entry.path);
      }
      if (entry.origPath && !fs.existsSync(path.join(repoRoot, entry.origPath))) {
        toRemove.push(entry.origPath);
      }
    }
    if (toAdd.length) {
      await runGit(repoRoot, ['update-index', '--add', '--replace', '-z', '--stdin'], {
        env,
        input: Buffer.from(toAdd.join('\0') + '\0', 'utf8')
      });
    }
    if (toRemove.length) {
      await runGit(repoRoot, ['update-index', '--force-remove', '-z', '--stdin'], {
        env,
        input: Buffer.from(toRemove.join('\0') + '\0', 'utf8')
      });
    }
    const treeSha = await runGit(repoRoot, ['write-tree'], { env });
    const headTreeSha = await runGit(repoRoot, ['rev-parse', 'HEAD^{tree}']);
    if (treeSha === headTreeSha) {
      return { snapshotSha: info.headSha, hasWorkingChanges: false };
    }
    const snapshotSha = await runGit(repoRoot, ['commit-tree', treeSha, '-p', info.headSha, '-m', message]);
    return { snapshotSha, hasWorkingChanges: true };
  } finally {
    try { fs.rmSync(tmpIndex, { force: true }); } catch {}
  }
}

async function createHandoffPackage({
  repoDir,
  outFile,
  mode = 'in_progress',
  knownBaseSha,
  taskState = null,
  sourceDevice = os.hostname(),
  allowSensitive = false,
  note = ''
}) {
  requireThat(['completed', 'in_progress'].includes(mode), '交接模式仅支持 completed 或 in_progress');
  const info = await inspectRepoForHandoff(repoDir);

  if (!allowSensitive && info.dirtyFiles.length) {
    const sensitive = scanSensitiveFiles(info.dirtyFiles);
    requireThat(!sensitive.length, `检测到疑似敏感未忽略文件（${sensitive.join(', ')}），请移除后再交接或确认 allowSensitive=true`);
  }

  const handoffId = 'H-' + randomUUID().replaceAll('-', '').slice(0, 12);
  const { snapshotSha, hasWorkingChanges } = await buildSnapshotCommit(
    info.repoRoot,
    info,
    `devbaton handoff ${handoffId} (${mode})`
  );

  const headRef = `refs/devbaton/handoff/${handoffId}/head`;
  const snapRef = `refs/devbaton/handoff/${handoffId}/snap`;
  await runGit(info.repoRoot, ['update-ref', headRef, info.headSha]);
  await runGit(info.repoRoot, ['update-ref', snapRef, snapshotSha]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-bundle-'));
  try {
    const bundlePath = path.join(tmpDir, 'repo.bundle');
    const revArgs = [];
    let incrementalBase = null;
    if (knownBaseSha) {
      const anc = await runGit(info.repoRoot, ['merge-base', '--is-ancestor', knownBaseSha, info.headSha], { allowFail: true });
      requireThat(anc.code === 0, '双方分支历史已分叉（接收方存在发送方没有的提交），无法增量打包');
      incrementalBase = knownBaseSha;
      if (knownBaseSha !== info.headSha) revArgs.push(headRef);
      if (hasWorkingChanges) revArgs.push(snapRef);
      else if (knownBaseSha !== info.headSha) revArgs.push(snapRef);
      revArgs.push(`^${knownBaseSha}`);
    } else {
      revArgs.push(headRef, snapRef);
    }

    let bundleBytes = Buffer.alloc(0);
    let emptyBundle = false;
    if (incrementalBase === info.headSha && !hasWorkingChanges) {
      emptyBundle = true;
    } else {
      await runGit(info.repoRoot, ['bundle', 'create', bundlePath, ...revArgs]);
      bundleBytes = fs.readFileSync(bundlePath);
    }

    const statePayload = {
      handoffId,
      mode,
      note,
      sourceDevice,
      createdAt: new Date().toISOString(),
      taskState
    };
    const stateBytes = Buffer.from(JSON.stringify(statePayload, null, 2), 'utf8');

    const manifest = {
      version: FORMAT_VERSION,
      handoffId,
      mode,
      originIdentity: info.originIdentity,
      branch: info.branch,
      headSha: info.headSha,
      snapshotSha,
      hasWorkingChanges,
      dirtyFiles: info.dirtyFiles,
      incrementalBase,
      emptyBundle,
      bundleSha256: sha256(bundleBytes),
      stateSha256: sha256(stateBytes),
      sourceDevice,
      createdAt: statePayload.createdAt
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');

    const archive = zipSync({
      'manifest.json': new Uint8Array(manifestBytes),
      'state.json': new Uint8Array(stateBytes),
      'repo.bundle': new Uint8Array(bundleBytes)
    }, { level: 6 });

    const targetFile = outFile
      ? path.resolve(outFile)
      : path.join(os.tmpdir(), `${handoffId}.handoff.zip`);
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, archive);

    return {
      handoffId,
      packageFile: targetFile,
      packageSha256: sha256(Buffer.from(archive)),
      manifest,
      state: statePayload
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function applyHandoffPackage({
  repoDir,
  packageFile,
  backupAndOverwrite = false,
  handoffStore = null
}) {
  requireThat(packageFile && fs.existsSync(packageFile), '找不到交接包文件');
  const rawZip = fs.readFileSync(packageFile);
  const files = unzipSync(new Uint8Array(rawZip));
  requireThat(files['manifest.json'] && files['state.json'] && files['repo.bundle'] !== undefined, '交接包格式无效或缺少必要文件');

  const manifest = JSON.parse(strFromU8(files['manifest.json']));
  const stateBytes = Buffer.from(files['state.json']);
  const bundleBytes = Buffer.from(files['repo.bundle']);
  requireThat(manifest.version === FORMAT_VERSION, '不支持的交接包版本');
  requireThat(sha256(stateBytes) === manifest.stateSha256, '交接包状态校验失败（SHA-256 不匹配）');
  requireThat(sha256(bundleBytes) === manifest.bundleSha256, '交接包代码校验失败（SHA-256 不匹配）');
  const state = JSON.parse(stateBytes.toString('utf8'));

  if (handoffStore && handoffStore.hasImported(manifest.handoffId)) {
    throw new Error(`交接包 ${manifest.handoffId} 已导入过，请勿重复导入`);
  }

  const info = await inspectRepoForHandoff(repoDir);
  requireThat(
    info.originIdentity === manifest.originIdentity,
    `origin 远程仓库不一致，无法同步（当前: ${info.originIdentity}，交接包: ${manifest.originIdentity}）`
  );
  requireThat(
    info.branch === manifest.branch,
    `当前分支不一致，无法同步（当前: ${info.branch}，交接包: ${manifest.branch}）`
  );

  if (!info.clean && !backupAndOverwrite) {
    throw new Error(`接收方工作区不干净（${info.dirtyFiles.slice(0, 5).join(', ')}），请先提交/清理，或传入 backupAndOverwrite=true 先备份再覆盖`);
  }

  const backupSnap = await buildSnapshotCommit(
    info.repoRoot,
    info,
    `devbaton backup before ${manifest.handoffId}`
  );
  const backupRef = `refs/devbaton/backup/${manifest.handoffId}`;
  await runGit(info.repoRoot, ['update-ref', backupRef, backupSnap.snapshotSha]);
  const backupHeadRef = `refs/devbaton/backup-head/${manifest.handoffId}`;
  await runGit(info.repoRoot, ['update-ref', backupHeadRef, info.headSha]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbaton-unbundle-'));
  const incomingHeadRef = `refs/devbaton/incoming-head/${manifest.handoffId}`;
  const incomingSnapRef = `refs/devbaton/incoming-snap/${manifest.handoffId}`;
  const sourceHeadRef = `refs/devbaton/handoff/${manifest.handoffId}/head`;
  const sourceSnapRef = `refs/devbaton/handoff/${manifest.handoffId}/snap`;

  try {
    if (!manifest.emptyBundle) {
      const bundlePath = path.join(tmpDir, 'repo.bundle');
      fs.writeFileSync(bundlePath, bundleBytes);
      await runGit(info.repoRoot, ['bundle', 'verify', bundlePath]);
      const fetchRefs = [];
      if (manifest.incrementalBase !== manifest.headSha) {
        fetchRefs.push(`${sourceHeadRef}:${incomingHeadRef}`);
      }
      if (manifest.hasWorkingChanges || manifest.incrementalBase !== manifest.headSha) {
        fetchRefs.push(`${sourceSnapRef}:${incomingSnapRef}`);
      }
      if (fetchRefs.length) {
        await runGit(info.repoRoot, ['fetch', '--no-tags', bundlePath, ...fetchRefs]);
      }
    }

    const anc = await runGit(info.repoRoot, ['merge-base', '--is-ancestor', info.headSha, manifest.headSha], { allowFail: true });
    requireThat(anc.code === 0, '双方分支历史已分叉（接收方存在发送方没有的提交），请先手动合并后再同步');

    // Clear dirty files only after all validations and bundle fetch succeeded
    if (!info.clean) {
      await cleanWorkingTreePreservingSubmodules(info.repoRoot, info);
    }

    if (info.headSha !== manifest.headSha) {
      await runGit(info.repoRoot, ['merge', '--ff-only', manifest.headSha]);
    }

    if (manifest.hasWorkingChanges && manifest.snapshotSha !== manifest.headSha) {
      await applySnapshotDiffToWorkingTree(info.repoRoot, manifest.headSha, manifest.snapshotSha, info.submodulePaths);
    }

    if (handoffStore) {
      handoffStore.recordImport({
        handoffId: manifest.handoffId,
        originIdentity: manifest.originIdentity,
        branch: manifest.branch,
        headSha: manifest.headSha,
        snapshotSha: manifest.snapshotSha,
        backupRef,
        backupHeadRef,
        mode: manifest.mode,
        sourceDevice: manifest.sourceDevice
      });
    }

    return {
      applied: true,
      handoffId: manifest.handoffId,
      mode: manifest.mode,
      branch: info.branch,
      previousHeadSha: info.headSha,
      headSha: manifest.headSha,
      hasWorkingChanges: manifest.hasWorkingChanges,
      backupRef,
      state
    };
  } catch (err) {
    // Rollback on any failure after backup creation
    try {
      await restoreFromBackupRefs(info.repoRoot, backupHeadRef, backupRef, info.submodulePaths);
    } catch {}
    throw err;
  } finally {
    await runGit(info.repoRoot, ['update-ref', '-d', incomingHeadRef], { allowFail: true }).catch(() => {});
    await runGit(info.repoRoot, ['update-ref', '-d', incomingSnapRef], { allowFail: true }).catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function cleanWorkingTreePreservingSubmodules(repoRoot, info) {
  await runGit(repoRoot, ['reset', '--hard', 'HEAD']);
  for (const entry of info.entries) {
    if (entry.xy === '??' && !isUnderSubmodule(entry.path, info.submodulePaths)) {
      const target = path.join(repoRoot, entry.path);
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
}

async function applySnapshotDiffToWorkingTree(repoRoot, baseHeadSha, snapshotSha, submodulePaths) {
  const diffBuf = await runGit(repoRoot, ['diff', '--no-renames', '--name-status', '-z', baseHeadSha, snapshotSha], { raw: true });
  const tokens = diffBuf.toString('utf8').split('\0');
  const toCheckout = [];
  const toDelete = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i];
    const filePath = tokens[i + 1];
    if (!status || !filePath || isUnderSubmodule(filePath, submodulePaths)) continue;
    if (status === 'D') toDelete.push(filePath);
    else toCheckout.push(filePath);
  }
  for (const rel of toDelete) {
    fs.rmSync(path.join(repoRoot, rel), { recursive: true, force: true });
  }
  if (toCheckout.length) {
    const batchSize = 100;
    for (let i = 0; i < toCheckout.length; i += batchSize) {
      const slice = toCheckout.slice(i, i + batchSize);
      await runGit(repoRoot, ['checkout', snapshotSha, '--', ...slice]);
      await runGit(repoRoot, ['reset', '--quiet', 'HEAD', '--', ...slice]);
    }
  }
}

async function restoreFromBackupRefs(repoRoot, backupHeadRef, backupSnapRef, submodulePaths) {
  const headSha = await runGit(repoRoot, ['rev-parse', '--verify', backupHeadRef]);
  const snapSha = await runGit(repoRoot, ['rev-parse', '--verify', backupSnapRef]);
  const currentInfo = await inspectRepoForHandoff(repoRoot);
  await cleanWorkingTreePreservingSubmodules(repoRoot, currentInfo);
  await runGit(repoRoot, ['reset', '--hard', headSha]);
  if (snapSha !== headSha) {
    await applySnapshotDiffToWorkingTree(repoRoot, headSha, snapSha, submodulePaths);
  }
}

async function rollbackHandoff(repoDir, handoffId) {
  const info = await inspectRepoForHandoff(repoDir);
  const backupHeadRef = `refs/devbaton/backup-head/${handoffId}`;
  const backupSnapRef = `refs/devbaton/backup/${handoffId}`;
  const hasHead = await runGit(info.repoRoot, ['rev-parse', '--verify', backupHeadRef], { allowFail: true });
  const hasSnap = await runGit(info.repoRoot, ['rev-parse', '--verify', backupSnapRef], { allowFail: true });
  requireThat(hasHead.code === 0 && hasSnap.code === 0, `未找到交接 ${handoffId} 的本地备份点`);
  await restoreFromBackupRefs(info.repoRoot, backupHeadRef, backupSnapRef, info.submodulePaths);
  return { rolledBack: true, handoffId, headSha: hasHead.stdout };
}

function handoffStore(root) {
  const filename = path.join(root, 'handoffs.sqlite');
  function access(use) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(filename);
    try {
      db.exec(`PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS handoff_imports (
          handoffId TEXT PRIMARY KEY, originIdentity TEXT NOT NULL, branch TEXT NOT NULL,
          headSha TEXT NOT NULL, snapshotSha TEXT NOT NULL, backupRef TEXT NOT NULL,
          backupHeadRef TEXT NOT NULL, mode TEXT NOT NULL, sourceDevice TEXT NOT NULL,
          importedAt TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS handoff_exports (
          handoffId TEXT PRIMARY KEY, owner TEXT NOT NULL, taskId TEXT,
          originIdentity TEXT NOT NULL, branch TEXT NOT NULL, headSha TEXT NOT NULL,
          mode TEXT NOT NULL, status TEXT NOT NULL, targetDevice TEXT,
          createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
        );`);
      return use(db);
    } finally { db.close(); }
  }
  function hasImported(handoffId) {
    if (!fs.existsSync(filename)) return false;
    return access(db => Boolean(db.prepare('SELECT 1 FROM handoff_imports WHERE handoffId=?').get(handoffId)));
  }
  function recordImport(entry) {
    return access(db => {
      db.prepare(`INSERT INTO handoff_imports
        (handoffId, originIdentity, branch, headSha, snapshotSha, backupRef, backupHeadRef, mode, sourceDevice, importedAt)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(entry.handoffId, entry.originIdentity, entry.branch, entry.headSha, entry.snapshotSha,
          entry.backupRef, entry.backupHeadRef, entry.mode, entry.sourceDevice || 'unknown', new Date().toISOString());
    });
  }
  function recordExport(entry) {
    const now = new Date().toISOString();
    return access(db => {
      db.prepare(`INSERT INTO handoff_exports
        (handoffId, owner, taskId, originIdentity, branch, headSha, mode, status, targetDevice, createdAt, updatedAt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(entry.handoffId, entry.owner || '', entry.taskId || null, entry.originIdentity, entry.branch,
          entry.headSha, entry.mode, entry.status || 'pending', entry.targetDevice || null, now, now);
    });
  }
  function markHandedOff(handoffId, targetDevice) {
    return access(db => {
      db.prepare('UPDATE handoff_exports SET status=?, targetDevice=?, updatedAt=? WHERE handoffId=?')
        .run('handed_off', targetDevice || 'peer', new Date().toISOString(), handoffId);
    });
  }
  function list() {
    if (!fs.existsSync(filename)) return { imports: [], exports: [] };
    return access(db => ({
      imports: db.prepare('SELECT * FROM handoff_imports ORDER BY importedAt DESC LIMIT 50').all(),
      exports: db.prepare('SELECT * FROM handoff_exports ORDER BY createdAt DESC LIMIT 50').all()
    }));
  }
  return { hasImported, recordImport, recordExport, markHandedOff, list };
}

module.exports = {
  inspectRepoForHandoff,
  scanSensitiveFiles,
  createHandoffPackage,
  applyHandoffPackage,
  rollbackHandoff,
  handoffStore
};
