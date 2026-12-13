const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { git } = require('../delivery/git.cjs');
const { controls, getTestIds, validateTestIds } = require('../delivery/test-ids.cjs');

test('ID suggestions are limited to literal controls and the configured commit', async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-id-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const src = path.join(repo, 'host.html');
  const button = '<button data-testid="save">保存</button>';
  fs.writeFileSync(src, button + button + '<input data-testid="name" aria-label="名称"/>');
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-m', 'UI']);
  const baseSha = await git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(src, '<div data-testid="uncommitted"></div>');
  const config = { repo, platform: 'web', testIds: { files: ['host.html', 'absent.html'] } };
  assert.deepEqual(await getTestIds(config, baseSha), { baseSha, items: [
    { id: 'save', kind: 'button', label: '保存' }, { id: 'name', kind: 'input', label: '名称' }],
    skipped: ['absent.html'] });
  assert.throws(() => validateTestIds({ files: ['../elsewhere'] }));
  assert.deepEqual(controls("Button('Off').id('mode-off')", 'arkui'), [{ id: 'mode-off', kind: 'Button', label: 'Off' }]);
});
