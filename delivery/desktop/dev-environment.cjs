'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const MAX_BYTES = 65536, MAX_WORKSPACES = 12, MAX_VARS = 200;
const EMPTY_CMDS = Object.freeze({ install: '', dev: '', build: '', test: '' });
const MANIFESTS = ['package.json', 'Cargo.toml', 'pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py', 'go.mod', 'Package.swift', 'pom.xml', 'build.gradle', 'build.gradle.kts'];
const JS_CMDS = {
  npm: { install: 'npm install', dev: 'npm run dev', start: 'npm start', build: 'npm run build', test: 'npm test' },
  pnpm: { install: 'pnpm install', dev: 'pnpm run dev', start: 'pnpm start', build: 'pnpm run build', test: 'pnpm test' },
  yarn: { install: 'yarn install', dev: 'yarn dev', start: 'yarn start', build: 'yarn build', test: 'yarn test' },
  bun: { install: 'bun install', dev: 'bun run dev', start: 'bun start', build: 'bun run build', test: 'bun test' },
};
const STATIC_CMDS = {
  cargo: { install: 'cargo fetch', dev: 'cargo run', build: 'cargo build', test: 'cargo test' },
  go: { install: 'go mod download', dev: 'go run .', build: 'go build ./...', test: 'go test ./...' },
  swift: { install: 'swift package resolve', dev: 'swift run', build: 'swift build', test: 'swift test' },
  uv: { install: 'uv sync', dev: '', build: 'uv build', test: 'uv run pytest' },
  poetry: { install: 'poetry install', dev: '', build: 'poetry build', test: 'poetry run pytest' },
  pipenv: { install: 'pipenv install', dev: '', build: '', test: 'pipenv run pytest' },
  pipReq: { install: 'pip install -r requirements.txt', dev: '', build: 'python3 -m build', test: 'pytest' },
  pipPkg: { install: 'pip install -e .', dev: '', build: 'python3 -m build', test: 'pytest' },
  gradlew: { install: './gradlew dependencies', dev: './gradlew run', build: './gradlew build', test: './gradlew test' },
  gradle: { install: 'gradle dependencies', dev: 'gradle run', build: 'gradle build', test: 'gradle test' },
  mvnw: { install: './mvnw dependency:resolve', dev: '', build: './mvnw package', test: './mvnw test' },
  mvn: { install: 'mvn dependency:resolve', dev: '', build: 'mvn package', test: 'mvn test' },
};
const joinRel = (dir, name) => (dir ? `${dir}/${name}` : name);
const parseJson = (text) => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
const hasScript = (s, k) => typeof s?.[k] === 'string' && s[k].trim().length > 0;
async function safeResolve(rootReal, rel, isDir = false) {
  if (typeof rel !== 'string' || rel.includes('\0')) return null;
  const full = path.resolve(rootReal, rel);
  if (full !== rootReal && !full.startsWith(rootReal + path.sep)) return null;
  try {
    const st = await fs.lstat(full);
    if (st.isSymbolicLink() || (isDir ? !st.isDirectory() : !st.isFile())) return null;
    const real = await fs.realpath(full);
    return real === rootReal || real.startsWith(rootReal + path.sep) ? real : null;
  } catch { return null; }
}
async function readText(rootReal, rel) {
  const file = await safeResolve(rootReal, rel, false);
  if (!file) return null;
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const buf = Buffer.allocUnsafe(MAX_BYTES);
    const { bytesRead } = await fh.read(buf, 0, MAX_BYTES, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch { return null; } finally { if (fh) await fh.close().catch(() => {}); }
}
const hasFile = (rootReal, rel) => safeResolve(rootReal, rel, false).then(Boolean);
const hasManifest = (rootReal, dir) => Promise.all(MANIFESTS.map((f) => hasFile(rootReal, joinRel(dir, f)))).then((r) => r.some(Boolean));
function parseEnvNames(text) {
  if (!text) return [];
  const names = new Set();
  for (const line of text.split(/\r?\n/)) { const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/); if (m && names.size < MAX_VARS) names.add(m[1]); }
  return [...names];
}
function extractPatterns(pkg, pnpmWs, cargo, goWork, pom, gSet) {
  const out = [];
  const ws = Array.isArray(pkg?.workspaces) ? pkg.workspaces : pkg?.workspaces?.packages;
  if (Array.isArray(ws)) out.push(...ws.filter((v) => typeof v === 'string'));
  if (pnpmWs) for (const m of pnpmWs.matchAll(/^\s*-\s*['"]?([^'"#\s]+)['"]?/gm)) out.push(m[1]);
  const cBlk = cargo?.match(/\[workspace\][\s\S]*?members\s*=\s*\[([\s\S]*?)\]/);
  if (cBlk) for (const m of cBlk[1].matchAll(/['"]([^'"]+)['"]/g)) out.push(m[1]);
  if (goWork) {
    for (const m of goWork.matchAll(/^\s*use\s+(?:\.\/)?([^\s(]+)/gm)) out.push(m[1]);
    for (const b of goWork.matchAll(/use\s*\(([\s\S]*?)\)/g)) for (const m of b[1].matchAll(/^\s*(?:\.\/)?([A-Za-z0-9_./-]+)\s*$/gm)) out.push(m[1]);
  }
  if (pom) for (const m of pom.matchAll(/<module>\s*([^<\s]+)\s*<\/module>/g)) out.push(m[1]);
  if (gSet) for (const m of gSet.matchAll(/include\s*\(?([^)\n]+)\)?/g)) for (const s of m[1].matchAll(/['"]:?([^'"]+)['"]/g)) out.push(s[1].replace(/:/g, '/'));
  return out;
}
async function resolveWorkspaces(rootReal, patterns) {
  const found = new Set();
  for (const raw of patterns.slice(0, 64)) {
    if (found.size >= MAX_WORKSPACES) break;
    const pat = String(raw).trim().replace(/^\.\//, '').replace(/\/+$/, '');
    if (!pat || pat.startsWith('!') || pat.startsWith('/') || pat.includes('..')) continue;
    if (pat.endsWith('/*') || pat.endsWith('/**')) {
      const base = pat.replace(/\/\*\*?$/, '');
      const dirReal = await safeResolve(rootReal, base, true);
      if (!dirReal) continue;
      const entries = await fs.readdir(dirReal, { withFileTypes: true }).catch(() => []);
      for (const e of entries.slice(0, 128)) {
        if (found.size >= MAX_WORKSPACES) break;
        if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'target') continue;
        const rel = `${base}/${e.name}`;
        if ((await safeResolve(rootReal, rel, true)) && (await hasManifest(rootReal, rel))) found.add(rel);
      }
    } else if ((await safeResolve(rootReal, pat, true)) && (await hasManifest(rootReal, pat))) found.add(pat);
  }
  return [...found];
}
async function detectAt(rootReal, dir = '') {
  const f = (n) => joinRel(dir, n);
  const pkg = parseJson(await readText(rootReal, f('package.json')));
  if (pkg) {
    const [pnpm, yarn, bun, bunTxt, tsCfg] = await Promise.all(['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', 'tsconfig.json'].map((n) => hasFile(rootReal, f(n))));
    const pm = typeof pkg.packageManager === 'string' ? pkg.packageManager : '';
    const manager = pnpm || pm.startsWith('pnpm') ? 'pnpm' : yarn || pm.startsWith('yarn') ? 'yarn' : bun || bunTxt || pm.startsWith('bun') ? 'bun' : 'npm';
    const c = JS_CMDS[manager], s = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    return {
      stack: tsCfg || pkg.devDependencies?.typescript || pkg.dependencies?.typescript ? 'typescript' : 'javascript', manager, pkg,
      commands: { install: c.install, dev: hasScript(s, 'dev') ? c.dev : hasScript(s, 'start') ? c.start : '', build: hasScript(s, 'build') ? c.build : '', test: hasScript(s, 'test') ? c.test : '' },
    };
  }
  if (await hasFile(rootReal, f('Cargo.toml'))) return { stack: 'rust', manager: 'cargo', commands: { ...STATIC_CMDS.cargo } };
  if ((await hasFile(rootReal, f('go.mod'))) || (await hasFile(rootReal, f('go.work')))) return { stack: 'go', manager: 'go', commands: { ...STATIC_CMDS.go } };
  if (await hasFile(rootReal, f('Package.swift'))) return { stack: 'swift', manager: 'swift', commands: { ...STATIC_CMDS.swift } };
  const [pyproj, req, pipfile, setupPy] = await Promise.all([readText(rootReal, f('pyproject.toml')), hasFile(rootReal, f('requirements.txt')), hasFile(rootReal, f('Pipfile')), hasFile(rootReal, f('setup.py'))]);
  if (pyproj !== null || req || pipfile || setupPy) {
    const [uv, poetry, pipenv] = await Promise.all(['uv.lock', 'poetry.lock', 'Pipfile.lock'].map((n) => hasFile(rootReal, f(n))));
    const manager = uv ? 'uv' : poetry || pyproj?.includes('[tool.poetry]') ? 'poetry' : pipenv || pipfile ? 'pipenv' : 'pip';
    return { stack: 'python', manager, commands: { ...STATIC_CMDS[manager === 'pip' ? (req ? 'pipReq' : 'pipPkg') : manager] } };
  }
  const [gr, grKts, grSet, grSetKts, pom] = await Promise.all(['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'pom.xml'].map((n) => hasFile(rootReal, f(n))));
  if (gr || grKts || grSet || grSetKts) return { stack: 'java', manager: 'gradle', commands: { ...STATIC_CMDS[(await hasFile(rootReal, f('gradlew'))) ? 'gradlew' : 'gradle'] } };
  if (pom) return { stack: 'java', manager: 'maven', commands: { ...STATIC_CMDS[(await hasFile(rootReal, f('mvnw'))) ? 'mvnw' : 'mvn'] } };
  return { stack: '', manager: '', commands: { ...EMPTY_CMDS } };
}
async function detectEnvironment(directory) {
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('目录路径无效');
  let rootReal;
  try { rootReal = await fs.realpath(directory); if (!(await fs.stat(rootReal)).isDirectory()) throw new Error(); }
  catch { throw new Error('目标目录不存在或无法访问'); }
  const [envText, rootInfo, pnpmWs, cargo, goWork, pom, gSet, gSetKts] = await Promise.all([
    readText(rootReal, '.env.example'), detectAt(rootReal, ''), readText(rootReal, 'pnpm-workspace.yaml'), readText(rootReal, 'Cargo.toml'),
    readText(rootReal, 'go.work'), readText(rootReal, 'pom.xml'), readText(rootReal, 'settings.gradle'), readText(rootReal, 'settings.gradle.kts'),
  ]);
  const workspaces = await resolveWorkspaces(rootReal, extractPatterns(rootInfo.pkg, pnpmWs, cargo, goWork, pom, gSet || gSetKts));
  const info = !rootInfo.stack && workspaces.length ? await detectAt(rootReal, workspaces[0]) : rootInfo;
  const version = [await readText(rootReal,'.nvmrc'),await readText(rootReal,'.node-version'),info.pkg?.engines?.node].find(v=>typeof v==='string'&&/^[v~^>=<\d.* |+-]{1,42}$/.test(v.trim()));
  return { runtime:version?.trim()||'', cwd:rootInfo.stack?'.':workspaces[0]||'.', source:info.stack?'manifest':'',stack: info.stack || '', manager: info.manager || '', commands: { ...EMPTY_CMDS, ...info.commands }, variables: parseEnvNames(envText), roots: rootInfo.stack ? ['.', ...workspaces] : workspaces };
}
module.exports = { detectEnvironment };
