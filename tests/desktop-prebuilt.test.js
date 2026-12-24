'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readPrebuilt } = require('../delivery/desktop/card-build.cjs');

test('readPrebuilt verifies manifest sha256 and honors DEVBATON_NO_PREBUILT', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prebuilt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(readPrebuilt('card', dir), null);

  const code = Buffer.from('console.log(123);');
  const sha = createHash('sha256').update(code).digest('hex');
  fs.writeFileSync(path.join(dir, 'card.bundle.js'), code);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    schema: 1,
    bundles: {
      card: { file: 'card.bundle.js', sha256: sha, bytes: code.length }
    }
  }));

  assert.equal(readPrebuilt('card', dir), 'console.log(123);');
  assert.equal(readPrebuilt('../card', dir), null);

  fs.writeFileSync(path.join(dir, 'card.bundle.js'), 'tampered');
  assert.equal(readPrebuilt('card', dir), null);

  fs.writeFileSync(path.join(dir, 'card.bundle.js'), code);
  process.env.DEVBATON_NO_PREBUILT = '1';
  try {
    assert.equal(readPrebuilt('card', dir), null);
  } finally {
    delete process.env.DEVBATON_NO_PREBUILT;
  }
});
