'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {requireThat}=require('./protocol.cjs');
const {runProcess}=require('./jobs.cjs');
function binary(){
  for(const dir of (process.env.PATH||'').split(path.delimiter)){
    if(!path.isAbsolute(dir))continue;
    const file=process.platform==='win32'?path.join(dir,'node_modules/@deepseek-ai/dsh/lib/bin.js'):path.join(dir,'dsh');
    if(!fs.existsSync(file))continue;
    const entry=fs.realpathSync(file);
    const root=path.resolve(entry,'../..');
    const read=p=>JSON.parse(fs.readFileSync(path.join(root,p,'package.json'),'utf8'));
    if(!fs.existsSync(path.join(root,'package.json')))continue;
    if(read('.').name==='@deepseek-ai/dsh'&&read('node_modules/@deepseek-ai/dsh-headless').version==='0.1.5-rc.2')return entry;
  }
  throw Error('需要已验证版本的 DeepSeek Harness headless');
}
async function packet(prompt,{signal,timeout=180000}={}){
  requireThat(process.env.DEEPSEEK_API_KEY?.trim(),'DSH 隔离任务需要 DEEPSEEK_API_KEY');
  requireThat(typeof prompt==='string'&&Buffer.byteLength(prompt)<=131072,'DSH 任务资料过大');
  requireThat(!/-----BEGIN .*PRIVATE KEY|(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]\s*["']?[^\s"']{8}/i.test(prompt),'请先脱敏 DSH 任务资料');
  signal?.throwIfAborted();
  const entry=binary(),cwd=fs.mkdtempSync(path.join(os.tmpdir(),'baton-packet-'));
  const env={HOME:cwd,USERPROFILE:cwd,DSH_HOME:path.join(cwd,'profile'),BATON_DSH_ENTRY:entry};
  for(const key of ['PATH','SystemRoot','TMPDIR','TEMP','TMP','LANG','DEEPSEEK_API_KEY','NODE_EXTRA_CA_CERTS'])
    if(process.env[key])env[key]=process.env[key];
  const options={cwd,processEnv:env,signal,timeout,maxCapture:256*1024};
  try{
    const overlay=path.join(cwd,'packet.yml');
    const base=fs.readFileSync(path.join(entry,'../../node_modules/@deepseek-ai/dsh-base/cordis.patch.yml'),'utf8');
    const disabled=[...base.matchAll(/^    - id: (tool-[\w-]+)/gm)].map(m=>m[1]);
    requireThat(disabled.includes('tool-bash')&&disabled.includes('tool-fs'),'不支持的 DSH Profile');
    disabled.push('llm-retry','headless-runner','plan-mode','agent-instructions','skill-filesystem','attachment-local');
    fs.writeFileSync(overlay,disabled.map(id=>'- id: '+id+'\n  disabled: true\n').join('')+
      '- insert:\n    - id: baton-packet\n      name: devbaton-dsh/packet\n');
    const dir=path.join(env.DSH_HOME,'profiles/headless/node_modules');
    fs.mkdirSync(dir,{recursive:true});
    fs.symlinkSync(path.resolve(__dirname,'../extensions/dsh'),path.join(dir,'devbaton-dsh'),'junction');
    fs.writeFileSync(path.join(cwd,'input.txt'),prompt,{mode:0o600});
    const result=await runProcess(process.execPath,[entry,'--profile','headless','--patch',overlay,'packet'],options)
      .catch(err=>{
        const stage=fs.existsSync(path.join(cwd,'stage'))?fs.readFileSync(path.join(cwd,'stage'),'utf8'):'startup';
        throw Error(signal?.aborted?'DSH 已取消':(/timed out/i.test(err.message)?'DSH 执行超时 · ':'DSH 启动失败 · ')+stage);
      });
    const line=result.stdout.split('\n').find(l=>l.startsWith('BATON_RESULT '));
    requireThat(!result.code&&line,'DSH 未完成隔离调用 '+(result.stdout.match(/BATON_ERROR (\w+)/)?.[1]||'启动失败'));
    const row=JSON.parse(line.slice(13));
    requireThat(typeof row.answer==='string'&&row.answer,'没有收到 DSH 结果');
    return row;
  }finally{fs.rmSync(cwd,{recursive:true,force:true})}
}
module.exports={packet,binary};
