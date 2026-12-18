'use strict';
// Operator-only entry point. No command, checkout or script path from an MCP
// request is ever executed. Run only on a trusted local project.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {SHA, requireThat, revisionFor, json, hash} = require('./protocol.cjs');

function readProof(config,run,sourceId,caseId) {
  requireThat(/^local-[a-f0-9]{64}$/.test(sourceId),'无效的本地核证编号');
  const bytes = fs.readFileSync(path.join(config.state,'review-receipts',sourceId));
  requireThat(bytes.length <= 65536 && sourceId==='local-'+hash(bytes),'补测报告已损坏');
  const proof = JSON.parse(bytes);
  requireThat(proof.sha===run.candidateSha && proof.project===run.project && proof.platform===run.platform &&
    proof.runId===run.id && proof.caseId===caseId && run.baseline.cases.some(c=>c.id===caseId) &&
    proof.rows?.length && proof.rows.every(row=>row.status==='PASS' && row.id && row.file && row.assertions?.length),
    '本地报告与本次核证不匹配');
  return {caseId,sourceId,sha:proof.sha,rows:proof.rows,digest:revisionFor(proof)};
}

function collect(config,runId,caseId,sha,files) {
  requireThat(SHA.test(sha) && files.length && files.length<=8,'请指定完整提交和测试文件及用例名');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-proof-'));
  const git=(...args)=>execFileSync('git',args,{cwd:config.repo,encoding:'utf8'}).trim();
  try {
    requireThat(git('rev-parse','--verify',sha+'^{commit}')===sha,'未找到候选提交');
    const root=path.join(dir,'source');
    fs.mkdirSync(root);
    const archive=path.join(dir,'snapshot.tar');
    git('archive','--format=tar','--output='+archive,sha);
    execFileSync('tar',['-xf',archive,'-C',root]);
    fs.symlinkSync(path.resolve(__dirname,'../node_modules'),path.join(root,'node_modules'),'junction');
    const rows=files.map(spec=>{
      const [file,...parts]=spec.split(':');
      const name=parts.join(':');
      requireThat(/^tests\/[\w.-]+\.test\.js$/.test(file) && name && name.length<200,'请使用 tests/name.test.js:测试名');
      const content=fs.readFileSync(path.join(root,file),'utf8');
      const block=content.split(/^test\(/m).slice(1).find(s=>s.startsWith("'"+name+"'") || s.startsWith('"'+name+'"'));
      requireThat(block,'未找到指定测试 '+name);
      const assertions=block.split('\n').filter(s=>s.includes('assert.')).slice(0,32).map(s=>s.trim().slice(0,200));
      requireThat(assertions.length,'未找到明确断言');
      const pattern='^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$';
      const output=execFileSync(process.execPath,['--test','--test-reporter=tap','--test-name-pattern='+pattern,file],
        {cwd:root,timeout:120000,encoding:'utf8',env:{...process.env,NODE_PATH:path.resolve(__dirname,'../node_modules')}});
      requireThat(output.includes('\nok 1 - '+name+'\n') && /^# pass 1$/m.test(output) &&
        ['fail','cancelled','skipped','todo'].every(k=>output.includes('# '+k+' 0\n')),'未得到唯一有效通过结果');
      return {file,id:name,status:'PASS',assertions,report:hash(Buffer.from(output)),source:hash(Buffer.from(content))};
    });
    const bytes=Buffer.from(json({project:config.project,platform:config.platform,runId,caseId,sha,rows}));
    const folder=path.join(config.state,'review-receipts');
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    const key='local-'+hash(bytes);
    fs.writeFileSync(path.join(folder,key),bytes,{mode:0o600,flag:'wx'});
    return key;
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
}
if(require.main===module){
  const [file,runId,caseId,sha,...files]=process.argv.slice(2);
  console.log(collect(JSON.parse(fs.readFileSync(file,'utf8')),runId,caseId,sha,files));
}
module.exports={readProof};
