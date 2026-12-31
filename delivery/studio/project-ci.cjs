'use strict';
const fs=require('node:fs'),path=require('node:path');
const {git}=require('../git.cjs');
const {createForgeClient}=require('../forges.cjs');
const {matchesPushUrl}=require('../github-auth.cjs');
const workflow='.github/workflows/desktop-project.yml';
const steps=['Verify local project identity, MCP, board, presentation and task drafts','Identify the tested source and host'];
const passed=row=>row?.status==='completed'&&row.conclusion==='success';
const positive=n=>Number.isSafeInteger(n)&&n>0;

function selectRun(result,repository,sha){
  const list=result?.workflow_runs;
  // Do not fall back to an old green run when a newer run is pending or failed.
  if(!Array.isArray(list)||result.total_count!==list.length)return;
  const candidates=list.filter(r=>r.path===workflow).sort((a,b)=>b.run_number-a.run_number);
  const run=candidates[0];
  if(!passed(run)||run.event!=='pull_request'||run.name!=='Desktop project checks'||run.head_sha!==sha||
     ![run.id,run.run_number,run.run_attempt,run.workflow_id,run.repository?.id].every(positive)||
     candidates.slice(1).some(r=>!positive(r.run_number)||r.run_number>=run.run_number))return;
  if([run.repository,run.head_repository].some(r=>r?.full_name?.toLowerCase()!==repository.toLowerCase()||
      r.id!==run.repository.id))return;
  if(!run.pull_requests?.some(pr=>pr.head?.sha===sha&&pr.base?.ref==='dev'&&
    pr.head.repo?.id===run.repository.id&&pr.base.repo?.id===run.repository.id))return;
  return run;
}

function verifiedJob(jobs,run,os){
  const matches=jobs.filter(job=>job.name==='project ('+os+')');
  if(matches.length!==1)return false;
  const job=matches[0];
  return passed(job)&&positive(job.id)&&job.run_id===run.id&&job.head_sha===run.head_sha&&
    (job.run_attempt===undefined||job.run_attempt===run.run_attempt)&&
    Array.isArray(job.labels)&&job.labels.includes(os)&&Array.isArray(job.steps)&&
    steps.every(name=>job.steps.some(step=>step.name===name&&passed(step)));
}

// Requested only by the platform audit. The registered project, not the page,
// supplies the repository. No artifact is executed or treated as native GUI proof.
async function projectChecks({config,project,repo,preview,access}){
  if(preview||access?.canRun!==true||config?.id!==project||!config.repo)return;
  const settings={...config.github,...config.release};
  const {repository,remote='origin',provider='github',api='https://api.github.com'}=settings;
  if(provider!=='github'||api!=='https://api.github.com'||typeof repository!=='string'||
    !/^[\w-]+\/[\w-][\w.-]*$/.test(repository)||!/^\w[\w.-]*$/.test(remote))return;
  try{
    if(fs.realpathSync(config.repo)!==fs.realpathSync(repo))return;
    const signal=AbortSignal.timeout(12000);
    const read=(...args)=>git(repo,args,signal);
    const identity=async()=>Promise.all([read('rev-parse','HEAD'),read('remote','get-url',remote)]);
    const [sha,url]=await identity();
    if(!/^[0-9a-f]{40}$/.test(sha)||!matchesPushUrl(url,repository))return;
    // Only accept the checkout and test recipe shipped with this installation.
    // Compare the committed blob, never an edited file in the project.
    const normalize=text=>text.replace(/\r\n/g,'\n').trim();
    const recipe=fs.readFileSync(path.join(__dirname,'../..',workflow),'utf8');
    if(normalize(await read('show',sha+':'+workflow))!==normalize(recipe))return;

    const {call}=createForgeClient('github',settings,'',{},signal);
    const root='/repos/'+repository+'/actions/runs';
    const run=selectRun(await call(root+'?event=pull_request&head_sha='+sha+'&per_page=100'),repository,sha);
    if(!run)return;
    const attempt='/'+run.id+'/attempts/'+run.run_attempt;
    const result=await call(root+attempt+'/jobs?per_page=100');
    const jobs=result?.jobs;
    if(!Array.isArray(jobs)||jobs.length!==2||result.total_count!==jobs.length||jobs[0].id===jobs[1].id)return;
    const mac=verifiedJob(jobs,run,'macos-latest'),windows=verifiedJob(jobs,run,'windows-latest');
    if(!mac&&!windows)return;
    const [current,remoteUrl]=await identity();
    if(current!==sha||remoteUrl!==url)return;
    return {sha,mac,windows,url:'https://github.com/'+repository+'/actions/runs'+attempt};
  }catch{
    // Missing token, insufficient Actions access, unknown source or offline GitHub.
    return undefined;
  }
}
module.exports={projectChecks};
