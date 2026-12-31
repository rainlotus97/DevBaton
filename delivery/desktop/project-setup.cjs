'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const execute = require('node:util').promisify(require('node:child_process').execFile);
const { requireThat } = require('../protocol.cjs');
const { repositoryProfile } = require('./repository-profile.cjs');
const { detectEnvironment } = require('./dev-environment.cjs');
const { projectAccess } = require('./project-access.cjs');

const pending = new WeakMap();

// A browser directory handle is not a system path. Only the local process can
// choose the directory. No arguments from the page enter an interpreter.
async function chooseDirectory() {
  let command, args;
  if (process.platform === 'darwin') {
    command = '/usr/bin/osascript';
    args = ['-e', 'try', '-e', 'return POSIX path of (choose folder with prompt "DevBaton · 选择项目目录")',
      '-e', 'on error number -128', '-e', 'return ""', '-e', 'end try'];
  } else if (process.platform === 'win32') {
    command = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    args = ['-NoProfile', '-NonInteractive', '-STA', '-Command',
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;Add-Type -AssemblyName System.Windows.Forms;' +
      '$picker=New-Object System.Windows.Forms.FolderBrowserDialog;$picker.ShowNewFolderButton=$false;' +
      'if($picker.ShowDialog() -eq "OK"){[Console]::Write($picker.SelectedPath)}'];
  } else {
    command = '/usr/bin/zenity';
    args = ['--file-selection','--directory','--title=DevBaton'];
  }
  try {
    const { stdout } = await execute(command, args, { timeout:120000, maxBuffer:16384, windowsHide:true });
    return stdout.replace(/\r?\n$/, '') || null;
  } catch (error) {
    if (command === '/usr/bin/zenity' && error.code === 1) return null;
    throw Error('无法打开系统目录选择器。请检查本机访问权限，或先创建空白项目。');
  }
}

function identify(dir) {
  const canonical = fs.realpathSync.native(dir);
  const stat = fs.statSync(canonical, {bigint:true});
  requireThat(stat.isDirectory(), '请选择已有的项目目录');
  fs.accessSync(canonical, fs.constants.R_OK | fs.constants.X_OK);
  return { dir:canonical, key:String(stat.dev) + ':' + String(stat.ino) };
}

async function inspectDirectory(dir) {
  const [repo, env] = await Promise.all([
    repositoryProfile(dir).catch(() => ({git:false})),
    detectEnvironment(dir).catch(() => ({}))
  ]);
  const { policy } = projectAccess(repo, {policy:'local'});
  return {
    name:path.basename(dir) || dir, policy,
    stack:env.stack || '', manager:env.manager || '',
    git:repo.git, hasCommit:Boolean(repo.head),
    provider:repo.provider || '', branch:repo.branch || ''
  };
}

async function connectDirectory(registry, entry) {
  const {dir,key,summary} = entry;
  const current = identify(dir);
  requireThat(current.dir===dir && current.key===key, '目录已变化，请重新选择');
  const existing = registry.bindings.match(dir);
  if (existing && existing.directory===dir) return { projectId:existing.projectId, restored:true };
  requireThat(!existing, '此目录属于上层项目。请选择项目根目录。');
  if (summary.git && summary.hasCommit) {
    const result = await require('../project-auto.cjs').onboardProject(registry,
      {directory:dir,profile:'local',apply:true,start:true});
    return { projectId:result.projectId, restored:result.alreadyRegistered };
  }
  // Local projects use the same registry and selection history as every
  // other desktop workspace. No git init, config files or remote operations.
  const label = summary.name.replace(/[\x00-\x1f]/g,' ').trim().slice(0,80) || 'Project';
  const {project} = registry.manage({action:'create',label});
  try {
    registry.bindings.set({directory:dir, projectId:project.id});
  } catch (error) {
    registry.manage({action:'remove',projectId:project.id,binding:project.binding});
    throw error;
  }
  return { projectId:project.id, restored:false };
}

async function projectSetup(registry, input) {
  requireThat(!registry.previewProject && registry.bindings, '当前环境不支持添加项目');
  if (!pending.has(registry)) pending.set(registry, new Map());
  const selections = pending.get(registry);
  for (const [id,item] of selections) if (item.expires < Date.now()) selections.delete(id);
  if (input.setup==='choose') {
    requireThat(!selections.has('picker'), '请先完成当前目录选择');
    selections.set('picker',{expires:Date.now()+125000});
    let picked;
    try { picked = await (registry.chooseDirectory || chooseDirectory)(); }
    finally { selections.delete('picker'); }
    if (!picked) return { cancelled:true };
    const current = identify(picked);
    const id = randomUUID();
    if (selections.size>=10) selections.delete(selections.keys().next().value);
    selections.set(id,{...current, expires:Date.now()+120000});
    return { selection:id, name:path.basename(current.dir) };
  }
  const entry = selections.get(input.selection);
  requireThat(entry?.dir, '选择已过期，请重新选择目录');
  if (input.setup==='inspect') {
    entry.summary = await inspectDirectory(entry.dir);
    return entry.summary;
  }
  requireThat(input.setup==='connect' && entry.summary, '请先完成目录识别');
  selections.delete(input.selection);
  return connectDirectory(registry,entry);
}

module.exports = { projectSetup, inspectDirectory };
