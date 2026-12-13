// Suggestions come from the approved Git tree. Only the running UI can attest
// that a locator is unique, visible and behaves as expected.
const { git, commitExists } = require('./git.cjs');
const { requireThat } = require('./protocol.cjs');
const maxBytes = 512 * 1024;

function controls(source, platform) {
  const matches = [];
  const pattern = platform === 'arkui'
    ? /\.id\(\s*(['"])([^'"\n]{1,256})\1\s*\)/g
    : /<([a-z][\w-]*)\b[^<>]*?\bdata-testid\s*=\s*(['"])([^'"\n]{1,256})\2[^<>]*>/gi;
  for (const match of source.matchAll(pattern)) {
    const native = platform === 'arkui';
    const id = native ? match[2] : match[3];
    if (id !== id.trim() || /[\x00-\x1f]|\$\{|\{\{/.test(id)) continue;
    const prefix = source.slice(Math.max(0, match.index - 220), match.index);
    const component = native && prefix.match(/([A-Z]\w*)\(\s*(['"])([^'"]{1,60})\2\s*\)(?:\.\w+\([^()]*\))*\s*$/);
    const kind = native ? component?.[1] || 'ArkUI' : match[1].toLowerCase();
    const label = native ? component?.[3] : match[0].match(/\baria-label=["']([^"']{1,60})["']/i)?.[1] ||
      (kind === 'button' && source.slice(match.index + match[0].length, match.index + match[0].length + 72).match(/^([^<]{1,60})<\//)?.[1]);
    matches.push({ id, kind, label: label || '' });
  }
  return matches;
}

function validateTestIds(spec) {
  requireThat(Array.isArray(spec?.files) && spec.files.length > 0 && spec.files.length <= 32 &&
    spec.files.every(name => typeof name === 'string' && !/[\\:\x00-\x1f]/.test(name) &&
      name.split('/').every(token => token && token !== '..' && token !== '.')),
    'testIds.files 应包含 1–32 个仓库内的页面文件路径');
}

async function getTestIds(config, baseSha) {
  validateTestIds(config.testIds);
  await commitExists(config.repo, baseSha);
  const records = new Map();
  const skipped = [];
  for (const file of new Set(config.testIds.files)) {
    const source = baseSha + ':' + file;
    let bytes;
    try {
      if (Number(await git(config.repo, ['cat-file', '-s', source])) > maxBytes) {
        skipped.push(file);
        continue;
      }
      bytes = await git(config.repo, ['cat-file', 'blob', source], undefined, true);
    } catch {
      skipped.push(file);
      continue;
    }
    for (const item of controls(bytes, config.platform)) {
      if (!records.has(item.id)) records.set(item.id, item);
      if (records.size >= 500) return { baseSha, items: [...records.values()], truncated: true, skipped };
    }
  }
  return { baseSha, items: [...records.values()], skipped };
}
module.exports = { controls, getTestIds, validateTestIds };
