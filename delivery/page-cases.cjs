// A library supplies declarative Web or ArkUI steps only. Execution commands and
// application origins come from the trusted project configuration.
const fs = require('node:fs');
const path = require('node:path');
const { git } = require('./git.cjs');
const { SHA, hash, id, json, requireThat } = require('./protocol.cjs');
const { validateWeb, validateNative, isBlackbox } = require('./blackbox.cjs');
const limit = 512 * 1024;

function parseCases(bytes, platform = 'web') {
  requireThat(bytes.length <= limit, '用例库不能超过 512 KiB');
  const suite = JSON.parse(bytes.toString('utf8'));
  requireThat(suite?.version === 'uiforge/page-cases/v1' && Array.isArray(suite.cases) && suite.cases.length, '用例库需要 version 和 cases');
  requireThat(['web', 'arkui'].includes(platform) && (suite.platform || 'web') === platform, '用例库与当前平台不匹配');
  const seen = new Set();
  return suite.cases.map(row => {
    const key = id(row?.id, 'page case ID');
    requireThat(!seen.has(key), '重复用例 ' + key);
    seen.add(key);
    requireThat(typeof row.expected === 'string' && row.expected.trim(), key + ' 缺少预期结果');
    (platform === 'arkui' ? validateNative : validateWeb)(row);
    return { id: key, expected: row.expected, steps: row.steps };
  });
}

async function githubFile(spec, fetcher) {
  const { repository, commit, tokenEnv } = spec;
  requireThat(typeof repository === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repository) &&
    repository.split('/').every(part => !['.', '..'].includes(part)) && SHA.test(commit || ''), 'GitHub 用例库必须配置 owner/repo 和完整提交 SHA');
  const headers = { Accept: 'application/vnd.github.raw+json' };
  if (tokenEnv) {
    requireThat(process.env[tokenEnv], '未配置用例库只读访问凭据');
    headers.Authorization = 'Bearer ' + process.env[tokenEnv];
  }
  const file = spec.path.split('/').map(encodeURIComponent).join('/');
  const result = await fetcher('https://api.github.com/repos/' + repository + '/contents/' + file + '?ref=' + commit,
    { headers, signal: AbortSignal.timeout(15000), redirect: 'error' });
  requireThat(result.ok, '读取 GitHub 用例失败，HTTP ' + result.status);
  let length = 0;
  const parts = [];
  for await (const chunk of result.body) {
    length += chunk.length;
    requireThat(length <= limit, '用例库不能超过 512 KiB');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function readLibrary(config, baseSha, fetcher = fetch) {
  const spec = config.caseLibrary;
  requireThat(['web', 'arkui'].includes(config.platform) && spec, '请先配置项目的 caseLibrary');
  requireThat(SHA.test(baseSha || ''), '用例需要完整基线 SHA');
  const file = spec.path;
  requireThat(typeof file === 'string' && file.endsWith('.json') && !/[\\:\x00-\x1f]/.test(file) &&
    file.split('/').every(part => part && part !== '.' && part !== '..'), '用例库需要仓库内的 JSON 文件路径');
  let bytes, repository, commit;
  if (spec.repository) {
    bytes = await githubFile(spec, fetcher);
    repository = spec.repository;
    commit = spec.commit;
  } else if (spec.demo === true && file === 'page-cases.json') {
    bytes = fs.readFileSync(path.join(__dirname, 'examples/demo/page-cases.json'));
    repository = 'DevBaton 示例';
    commit = null;
  } else {
    const object = baseSha + ':' + file;
    const size = Number(await git(config.repo, ['cat-file', '-s', object]));
    requireThat(size > 0 && size <= limit, '仓库中的用例库需要 1 到 512 KiB 的 JSON 文件');
    bytes = Buffer.from(await git(config.repo, ['cat-file', 'blob', object], undefined, true));
    repository = config.project;
    commit = baseSha;
  }
  return { source: { repository, path: file, commit, sha256: hash(bytes) }, cases: parseCases(bytes, config.platform) };
}

async function verifySources(config, draft) {
  const bound = draft.cases.filter(row => row.pageSource !== undefined);
  if (!bound.length) return;
  const suite = await readLibrary(config, draft.baseSha);
  for (const test of bound) {
    const row = suite.cases.find(item => item.id === test.pageSource?.caseId);
    const spec = config.checks?.[test.check];
    requireThat(isBlackbox(spec, config.platform) && row &&
      json(test.pageSource) === json({ ...suite.source, caseId: row.id }) && test.expected === row.expected &&
      json(test.steps) === json(row.steps), test.id + ' 的用例来源或步骤已变化，请重新导入，或解除关联后作为自定义用例');
  }
}

module.exports = { parseCases, readLibrary, verifySources };
