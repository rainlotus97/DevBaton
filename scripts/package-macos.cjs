#!/usr/bin/env node
'use strict';

// Build from an allowlist. Nothing under a user's project registry, CLI home,
// test artifacts, browser profile or .delivery-state is used as an app resource.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const dependencies = ['cross-spawn', 'yaml', 'saxes', 'fflate', 'pixelmatch', 'playwright-core'];
const mkdir = folder => fs.mkdirSync(folder, { recursive: true });
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function run(program, ...args) {
  return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function copyFile(from, to) {
  if (!fs.lstatSync(from).isFile()) throw new Error('Expected regular file: ' + from);
  mkdir(path.dirname(to));
  fs.copyFileSync(from, to);
}

function copyTree(from, to, accept, rel = '') {
  if (!fs.lstatSync(from).isDirectory()) throw new Error('Expected regular directory: ' + from);
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const name = entry.name;
    if (name.startsWith('.') || ['__tests__', 'node_modules', 'tests', 'fixtures', 'coverage'].includes(name)) continue;
    const source = path.join(from, name), target = path.join(to, name);
    const item = rel + name;
    if (entry.isDirectory()) copyTree(source, target, accept, item + '/');
    if (entry.isFile() && accept(item)) copyFile(source, target);
  }
}

function includeProjectFile(file) {
  if (/(^|\/)\.|(^|\/)(secrets?|creds|token|auth|credentials|state|settings|config\.local)\.json$/i.test(file)) return false;
  if (file.startsWith('macos/DevBaton/ui/')) return /\.(?:html|css|js|mjs|svg|png|webp|woff2?)$/i.test(file);
  if (file.startsWith('macos/DevBaton/Trial/')) return file.endsWith('.cjs');
  if (file.startsWith('macos/DevBaton/runtime/')) return /\.(?:cjs|mjs|js)$/.test(file);
  if (/^delivery\/(?:packet|planning|qa)-instructions\.md$/.test(file)) return true;
  if (file.startsWith('delivery/')) return !/^delivery\/(?:examples|pi)\//.test(file) &&
    (/\.cjs$/.test(file) || /^delivery\/core\/[^/]+\.json$/.test(file) || /\.schema\.json$/.test(file));
  return /^packages\/(?:verifier|emitters|ir2-core)\/[^/]+\.js$/.test(file);
}

function copyModules(destination, packages = dependencies, base = root, seen = new Set()) {
  for (const name of packages) {
    if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw new Error('Invalid module name: ' + name);
    let folder = path.dirname(require.resolve(name, { paths: [base] }));
    while (!fs.existsSync(path.join(folder, 'package.json')) ||
           readJson(path.join(folder, 'package.json')).name !== name) {
      if (path.dirname(folder) === folder) throw new Error('Missing module metadata: ' + name);
      folder = path.dirname(folder);
    }
    const dest = path.join(destination, 'node_modules', name);
    if (seen.has(folder)) continue;
    seen.add(folder);
    if (fs.existsSync(dest)) throw new Error('Multiple installed versions require explicit resolution: ' + name);
    copyTree(folder, dest, file => /\.(?:js|cjs|mjs|json|html|css|woff2?|svg|png)$/.test(file) ||
      /^(?:LICENSE|NOTICE|ThirdPartyNotices)(?:\.\w+)?$/i.test(file));
    copyModules(destination, Object.keys(readJson(path.join(folder, 'package.json')).dependencies || {}), folder, seen);
  }
}

function addResources(resources) {
  const dest = path.join(resources, 'app');
  for (const dir of ['macos/DevBaton/ui', 'macos/DevBaton/runtime', 'macos/DevBaton/Trial', 'delivery',
                     'packages/verifier', 'packages/ir2-core', 'packages/emitters']) {
    copyTree(path.join(root, dir), path.join(dest, dir), file => includeProjectFile(dir + '/' + file));
  }
  for (const name of ['devbaton.png', 'devbaton.svg']) {
    for (const dir of ['assets', 'macos/DevBaton/ui/assets']) {
      copyFile(path.join(root, 'assets', name), path.join(dest, dir, name));
    }
  }
  copyFile(path.join(root,'macos/DevBaton/Trial/trial-ui.js'),path.join(dest,'macos/DevBaton/ui/trial-ui.js'));
  const ui = path.join(dest, 'macos/DevBaton/ui/index.html');
  const source = fs.readFileSync(ui, 'utf8');
  if (!/<head\b[^>]*>/i.test(source)) throw new Error('UI entry needs an HTML head');
  const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; frame-src 'none'; form-action 'none'";
  fs.writeFileSync(ui, source.replace(/<head\b[^>]*>/i, head =>
    head + '<meta http-equiv="Content-Security-Policy" content="' + csp + '">'));
  const { name, version } = readJson(path.join(root, 'package.json'));
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({ name, version, private: true }));
  copyModules(dest);
  const runtime = path.join(dest, 'macos/DevBaton/runtime/main.cjs');
  run(process.execPath, '--check', runtime);
}

function addIcon(resources, stage) {
  const dir = path.join(stage, 'DevBaton.iconset');
  mkdir(dir);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      const file = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png';
      run('/usr/bin/sips', '-z', pixels, pixels, path.join(root, 'assets/devbaton.png'), '--out', path.join(dir, file));
    }
  }
  run('/usr/bin/iconutil', '-c', 'icns', dir, '-o', path.join(resources, 'DevBaton.icns'));
}

function build(stage, app) {
  const contents = path.join(app, 'Contents');
  const resources = path.join(contents, 'Resources');
  const binary = path.join(contents, 'MacOS', 'DevBaton');
  const node = path.join(contents, 'Helpers', 'node');
  const { version } = readJson(path.join(root, 'package.json'));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected numeric package version');
  mkdir(path.dirname(binary));
  mkdir(resources);
  addResources(resources);
  copyFile(process.execPath, node);
  copyFile(path.resolve(process.execPath, '../../LICENSE'), path.join(resources, 'Node-LICENSE.txt'));
  run('/usr/bin/codesign', '--verify', '--strict', node);
  if (run('/usr/bin/otool', '-L', node).split('\n').slice(1).some(line => !/^\s+\/(usr\/lib|System\/Library)\//.test(line)))
    throw new Error('Use a self-contained Node distribution without Homebrew-linked libraries');
  const template = fs.readFileSync(path.join(root, 'macos/Packaging/Info.plist'), 'utf8');
  const info = path.join(contents, 'Info.plist');
  fs.writeFileSync(info, template.replaceAll('VERSION', version));
  run('/usr/bin/plutil', '-lint', info);
  addIcon(resources, stage);
  const sources = ['main.swift', 'Runtime.swift', 'DirectoryPicker/DirectoryDropView.swift'].map(file => path.join(root, 'macos/DevBaton', file));
  run('/usr/bin/xcrun', 'swiftc', '-swift-version', '5', '-O', '-target', 'arm64-apple-macosx13.5', ...sources, '-o', binary);
  run('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', app);
  run('/usr/bin/codesign', '--verify', '--strict', '--deep', app);
}

function packageMac(argv) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.versions.node.split('.')[0] !== '24')
    throw new Error('Build on Apple Silicon using the standalone Node.js 24 distribution');
  const index = argv.indexOf('--out');
  if (index >= 0 && !argv[index + 1]) throw new Error('Missing --out directory');
  const out = index < 0 ? path.join(root, 'dist/macos') : path.resolve(argv[index + 1]);
  const appOnly = argv.includes('--app-only');
  const dest = path.join(out, 'DevBaton.app');
  const image = path.join(out, 'DevBaton.dmg');
  if (fs.existsSync(dest) || (!appOnly && fs.existsSync(image)))
    throw new Error('Existing build preserved. Use --out with a new directory.');
  mkdir(out);
  const stage = fs.mkdtempSync(path.join(out, '.stage-'));
  try {
    const contents = path.join(stage, 'image');
    const app = path.join(contents, 'DevBaton.app');
    build(stage, app);
    const result = { app: dest, arch: 'arm64', signing: 'ad-hoc', node: process.version };
    if (!appOnly) {
      fs.symlinkSync('/Applications', path.join(contents, 'Applications'));
      const dmg = path.join(stage, 'DevBaton.dmg');
      run('/usr/bin/hdiutil', 'create', '-quiet', '-volname', 'DevBaton', '-fs', 'HFS+', '-format', 'UDZO',
          '-srcfolder', contents, dmg);
      run('/usr/bin/hdiutil', 'verify', '-quiet', dmg);
      result.sha256 = createHash('sha256').update(fs.readFileSync(dmg)).digest('hex');
      result.dmg = image;
      fs.renameSync(dmg, image);
    }
    fs.renameSync(app, dest);
    return result;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { includeProjectFile, copyTree, copyModules, packageMac };
if (require.main === module) console.log(JSON.stringify(packageMac(process.argv.slice(2)), null, 2));
