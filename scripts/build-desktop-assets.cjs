#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const { values } = parseArgs({
  options: {
    out: { type: 'string' }
  }
});
const outDir = path.resolve(values.out || path.join(root, 'delivery/desktop/dist'));
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const targets = [
  {
    name: 'card',
    entryPoint: path.join(root, 'delivery/desktop/card.js'),
    options: {
      bundle: true,
      minify: true,
      format: 'iife',
      platform: 'browser',
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"' },
      absWorkingDir: root,
      write: false
    }
  },
  {
    name: 'codex-client',
    entryPoint: path.join(root, 'delivery/desktop/codex-client.js'),
    options: {
      bundle: true,
      minify: true,
      platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      absWorkingDir: root,
      write: false
    }
  }
];

function buildAll() {
  fs.mkdirSync(outDir, { recursive: true });
  const bundles = {};
  for (const target of targets) {
    const result = esbuild.buildSync({
      entryPoints: [target.entryPoint],
      ...target.options
    });
    const file = target.name + '.bundle.js';
    const bytes = Buffer.from(result.outputFiles[0].contents);
    fs.writeFileSync(path.join(outDir, file), bytes);
    bundles[target.name] = {
      file,
      sha256: sha256(bytes),
      bytes: bytes.length
    };
  }
  const manifest = {
    schema: 1,
    builtAt: new Date().toISOString(),
    bundles
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log('Built desktop assets -> ' + outDir);
  for (const [name, info] of Object.entries(bundles)) {
    console.log('  ' + name + ': ' + info.file + ' (' + info.bytes + ' bytes, sha256=' + info.sha256.slice(0, 12) + '...)');
  }
}

buildAll();
