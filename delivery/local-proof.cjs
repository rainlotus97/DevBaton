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

// Older reporters emit a SKIP row for every nonmatching sibling. Accept
// exactly one executed test, identified by name rather than its TAP number.
function requirePassingTest(output,name){
  const lines=output.split(/\r?\n/);
  const results=lines.filter(line=>/^(not )?ok \d+ - /.test(line));
  const passed=results.filter(line=>! / # (SKIP|TODO)\b/i.test(line));
  requireThat(passed.length===1 && passed[0].replace(/^ok \d+ - /,'')===name &&
    !results.some(line=>line.startsWith('not ok ')) &&
    ['pass 1','fail 0','cancelled 0','todo 0','skipped '+(results.length-1)].every(s=>lines.includes('# '+s)),
    '未得到唯一有效通过结果');
}

// Keep assertion arguments (including the part list of a for-of) and
// observations intact. A cropped PASS can cause a second, unnecessary run.
function proofDetails(block,output){
  const source=block.split('\n');
  const assertions=[];
  for(let i=0;i<source.length;i++){
    if(!source[i].includes('assert.'))continue;
    const start=i&&/^\s*for\s*\(.*\)\s*$/.test(source[i-1])?i-1:i;
    while(i+1<source.length && /[(,[]\s*$/.test(source[i]))i++;
    assertions.push(source.slice(start,i+1).map(s=>s.trim()).join(' '));
  }
  const observations=output.split(/\r?\n/).filter(s=>s.startsWith('# observation ')).map(s=>s.slice(14));
  requireThat(assertions.length,'未找到明确断言');
  return {assertions,observations};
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
      const external=file.startsWith('tests/proof-');
      if(external){
        const dest=path.join(root,file);
        requireThat(fs.lstatSync(path.dirname(dest)).isDirectory(),'测试目录不能为链接');
        const src=path.resolve(__dirname,'..',file);
        if(fs.existsSync(dest))requireThat(fs.lstatSync(dest).isFile() && fs.readFileSync(src).equals(fs.readFileSync(dest)),'候选已包含不同版本的核证脚本');
        else fs.copyFileSync(src,dest,fs.constants.COPYFILE_EXCL);
      }
      const content=fs.readFileSync(path.join(root,file),'utf8');
      const block=content.split(/^test\(/m).slice(1).find(s=>s.startsWith("'"+name+"'") || s.startsWith('"'+name+'"'));
      requireThat(block,'未找到指定测试 '+name);

      const pattern='^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$';
      const output=execFileSync(process.execPath,['--test','--test-reporter=tap','--test-name-pattern='+pattern,file],
        {cwd:root,timeout:file==='tests/proof-dsh.test.js'?480000:120000,encoding:'utf8',env:{...process.env,PROOF_PORT:config.port,PROOF_RUN:runId,PROOF_SHA:sha,NODE_PATH:path.resolve(__dirname,'../node_modules')}});
      requirePassingTest(output,name);
      return {file,external,...proofDetails(block,output),id:name,status:'PASS',report:hash(Buffer.from(output)),source:hash(Buffer.from(content))};
    });
    const bytes=Buffer.from(json({project:config.project,platform:config.platform,runId,caseId,sha,rows}));
    requireThat(bytes.length<=65536,'核证超过 64 KiB，请按用例分组保存。未截断断言或观测。');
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
module.exports={proofDetails,readProof,requirePassingTest};
