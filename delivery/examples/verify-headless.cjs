'use strict';
// Explicit, potentially billable, two-turn test. No repository contents, secrets
// or configured project prompts are used. Never retry with another account.
const {randomBytes}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {invokeAgent}=require('../worker.cjs');
const {providers}=require('../model-policy.cjs');
async function verify(provider) {
  if (!providers.includes(provider)) throw Error('Supply a supported developer CLI');
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-probe-'));
  const token='DB'+randomBytes(6).toString('hex');
  const spec={role:'developer',provider,timeoutMs:90000};
  const result={provider,echo:false,resume:false,turns:[]};
  try {
    execFileSync('git',['init','-q'],{cwd});
    let sessionId;
    for(const prompt of ['Reply with exactly '+token+'. No punctuation. Do not use tools or change files.',
      'The response was returned for verification. Repeat exactly the previous code without punctuation. Do not use tools or change files.']){
      const r=await invokeAgent({agents:{probe:spec}},'probe',prompt,{cwd,sessionId,mode:sessionId?'repair':'initial'});
      const ok=r.code===0 && r.message?.trim()===token;
      result.turns.push({ok,code:r.code,diagnostic:r.failure?.code,usage:r.tokens||null,session:!!r.sessionId});
      if(!sessionId)result.echo=ok;
      else result.resume=ok && r.context.resumed && r.sessionId===sessionId;
      if(!ok || !r.sessionId)break;
      sessionId=r.sessionId;
    }
    return result;
  }finally{fs.rmSync(cwd,{recursive:true,force:true});}
}
module.exports={verify};
if(require.main===module)verify(process.argv[2]).then(r=>{
  console.log(JSON.stringify(r));if(!r.resume)process.exitCode=1;
}).catch(e=>{console.error(e.code||'Probe unavailable');process.exitCode=1;});
