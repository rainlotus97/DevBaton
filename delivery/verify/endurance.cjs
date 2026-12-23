'use strict';
// A separate diagnostic, never substituted for evidence on an approved run.
// The app process persists. Each scenario still owns its browser clients.
const fs=require('node:fs'),path=require('node:path');
const {artifacts,requireThat,revisionFor,writeAtomic}=require('../protocol.cjs');
const {compile}=require('./assets.cjs');
const {git}=require('../git.cjs');
// A growing JS heap is a diagnostic signal. Do not label it an application leak.
function trend(samples){
  return samples.length===5&&samples[4]-samples[0]>32*1024*1024&&samples.every((n,i)=>Number.isFinite(n)&&(!i||n>samples[i-1]));
}
async function run(config,suite,rounds,folder,signal){
  requireThat(Number.isInteger(rounds)&&rounds>0&&rounds<=10000,'轮次必须是 1–10000');
  const {repo,checks,platform}=config;
  requireThat(platform==='web'&&checks?.functional?.mode==='web','长稳需要 Web 功能执行器');
  const cases=compile(suite,platform);
  const commit=async()=>{
    requireThat(!(await git(repo,['status','--porcelain'],signal)),'请在干净的测试副本执行');
    return git(repo,['rev-parse','HEAD'],signal);
  };
  const candidate=await commit();
  fs.mkdirSync(folder);
  const store=artifacts(path.join(folder,'objects'));
  const start=Date.now();
  const report={status:'NOT_RUN',candidate,contract:revisionFor([suite,checks.functional]),rounds,completed:0,modelCalls:0};
  const save=()=>writeAtomic(path.join(folder,'report.json'),JSON.stringify({...report,elapsedMs:Date.now()-start},null,2));
  save();
  const heaps=new Map();
  let prior;
  const onRound=async(index,rows)=>{
    const failure=rows.find(row=>row.status!=='PASS');
    const samples=rows.map(({id,status,durationMs,heap})=>({id,status,durationMs,heap}));
    fs.appendFileSync(path.join(folder,'samples.ndjson'),JSON.stringify({index,samples})+'\n');
    if(index===1)report.first=rows;
    for(const {id,heap} of samples){
      const window=[...(heaps.get(id)||[]),heap].slice(-5);
      heaps.set(id,window);
      if(trend(window)&&!report.memoryReview)report.memoryReview={id,index,bytes:window};
    }
    report.completed=index;
    if(failure){
      report.firstFailure={index,case:failure.id,summary:failure.summary,before:prior,current:rows};
      report.status=failure.status;
    }
    report.last=prior=rows;
    save();
  };
  try{
    const result=await require('../testing.cjs').webCases(checks.functional,cases,
      {cwd:repo,signal,candidateSha:candidate,traceOnFailure:true,endurance:{rounds,onRound}},store);
    requireThat(await commit()===candidate,'测试版本已变化');
    report.status=result.status==='PASS'&&report.memoryReview?'REVIEW':result.status;
  }catch(error){
    report.status='INVALID';
    report.reason=error.message;
  }finally{save()}
  return {status:report.status,completed:report.completed,report:path.resolve(folder,'report.json')};
}
module.exports={run,trend};
