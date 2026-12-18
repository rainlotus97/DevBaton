#!/usr/bin/env node
// Run the repository's page contract in CI using the same engine as test_draft.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { once } = require('node:events');
const { parseArgs } = require('node:util');
const { git } = require('./git.cjs');
const { webCases, testing } = require('./testing.cjs');
const { readLibrary } = require('./page-cases.cjs');
const { parseConfig } = require('./server.cjs');
const { protectEnvironment } = require('./jobs.cjs');
const { artifacts, revisionFor, VERSION, requireThat, id } = require('./protocol.cjs');

async function verify(file) {
  const out = path.resolve('reports/page-cases');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-acceptance-'));
  const blobs = artifacts(path.join(tmp, 'artifacts'));
  const signal = AbortSignal.timeout(480000);
  fs.mkdirSync(out, { recursive: true });
  let report = { status: 'UNAVAILABLE' };
  try {
    const config = file ? parseConfig(file) : { platform: 'web', repo: path.join(__dirname, 'examples/demo'),
      caseLibrary: { demo: true, path: 'page-cases.json' } };
    protectEnvironment(config);
    const sha = file ? await git(config.repo, ['rev-parse', 'HEAD']) :
      revisionFor(['host.cjs','delivery-options.json','page-cases.json'].map(name=>fs.readFileSync(path.join(config.repo,name),'utf8')));
    const suite = await readLibrary(config, sha);
    report = { ...report, source: suite.source, platform: config.platform, candidateSha: sha };
    if (!file) {
      // The reference app is the working checkout, including any current edits.
      const socket = net.createServer().listen(0, '127.0.0.1');
      await once(socket, 'listening');
      const port = socket.address().port;
      await new Promise(resolve => socket.close(resolve));
      const spec = { origin: 'http://127.0.0.1:' + port, start: ['node', 'host.cjs', '{port}'] };
      report = { ...report, example: true, ...await webCases(spec, suite.cases, { cwd: config.repo, signal }, blobs) };
    } else {
      const check = config.checks?.functional;
      requireThat(config.platform === 'web' ? check?.mode === 'web' : check?.mode === 'arkui' && check.uiTest === true,
        'functional 必须使用 Web 或 ArkUI 声明式页面验收');
      const request = { version: VERSION, project: config.project, platform: config.platform,
        baseSha: sha, candidateSha: sha, revision: revisionFor(suite), checks: ['functional'], includeQA: false,
        cases: suite.cases.map(row => ({ ...row, check: 'functional' })) };
      const result = await testing(config, tmp, blobs)(request, { signal, key: 'ci' });
      report = { ...report, status: result.status, summary: result.message || result.checks[0].summary,
        cases: result.checks[0].cases || [] };
    }
    // The temporary content store is deleted at exit. Copy the journal and
    // its referenced frames before publishing the result, even for failures.
    const evidence = fs.mkdtempSync(path.join(out,'run-'));
    report.evidenceDirectory=path.basename(evidence);
    for (const row of report.cases) {
      id(row.id,'page case ID');
      const folder=path.join(evidence,row.id);
      fs.mkdirSync(folder);
      for(const [filename,ref] of [['steps.json',row.trace],['events.log',row.log],['block.json',row.blockProof],
        ...(row.frames||[]).map((frame,i)=>[i+'.png',frame])]){
        if(ref)fs.writeFileSync(path.join(folder,filename),blobs.get(ref));
      }
      if (row.screenshot) fs.writeFileSync(path.join(out, row.id + '.png'), blobs.get(row.screenshot));
      if (row.trace) fs.writeFileSync(path.join(out, row.id + '.json'), blobs.get(row.trace));
      console.log(row.status, row.id, row.summary || '');
    }
    if (report.status !== 'PASS') {
      console.error(report.status, report.summary || '页面验收未通过');
      process.exitCode = 1;
    }
  } catch (error) {
    report.summary = error.message;
    report.status = report.evidenceDirectory ? 'INVALID' : 'UNAVAILABLE';
    throw error;
  } finally {
    if(report.evidenceDirectory)fs.writeFileSync(path.join(out,report.evidenceDirectory,'results.json'),JSON.stringify(report,null,2)+'\n');
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2) + '\n');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports={verify};
if(require.main===module){
const { values } = parseArgs({ options: { config: { type: 'string', short: 'c' } } });
verify(values.config).catch(error => { console.error(error.message); process.exitCode = 1; });
}
