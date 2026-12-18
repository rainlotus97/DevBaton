'use strict';

// Stage only ordinary pilot source files. The offline build checks the
// unsigned archive, and never modifies or signs the application under test.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { hap } = require('../arkui-pilot/test/check-hap.cjs');

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'component-lab-'));
try {
  for (const file of ['AppScope', 'entry/src/main', 'entry/build-profile.json5', 'entry/hvigorfile.ts',
    'entry/oh-package.json5', 'hvigor/hvigor-config.json5', 'build-profile.json5', 'hvigorfile.ts',
    'oh-package.json5', 'test']) {
    fs.cpSync(path.join(__dirname, '../arkui-pilot', file), path.join(cwd, file), { recursive: true,
      filter(source) { const stat = fs.lstatSync(source); return stat.isDirectory() || stat.isFile(); } });
  }
  const main = path.join(cwd, 'entry/src/main');
  for (const file of ['ComponentLabAbility.ets', 'pages/AlarmCard.ets', 'pages/ComponentLab.ets']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(main, 'ets', file), fs.constants.COPYFILE_EXCL);
  }
  const manifestFile = path.join(main, 'module.json5');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const ability = 'ComponentLabAbility';
  manifest.module.abilities.push({ ...manifest.module.abilities[0], name:ability, srcEntry:'./ets/ComponentLabAbility.ets' });
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const profiles = 'resources/base/profile/main_pages.json';
  const profile = JSON.parse(fs.readFileSync(path.join(main, profiles), 'utf8'));
  profile.src.push('pages/ComponentLab');
  fs.writeFileSync(path.join(main, profiles), JSON.stringify(profile));
  execFileSync(process.execPath, ['test/build-hap.cjs', '--offline'], { cwd, stdio: 'inherit' });
  const entry = name => JSON.parse(execFileSync('unzip', ['-p', hap, name], { cwd, encoding: 'utf8' }));
  assert.ok(entry('module.json').module.abilities.some(a => a.name === ability));
  assert.ok(entry(profiles).src.includes('pages/ComponentLab'));
  if (process.argv[2]) fs.copyFileSync(path.join(cwd, hap), path.resolve(process.argv[2]), fs.constants.COPYFILE_EXCL);
  console.log('ComponentLabAbility and pages/ComponentLab registered in the unsigned OpenHarmony pilot HAP.');
} finally {
  fs.rmSync(cwd, { recursive: true, force: true });
}
