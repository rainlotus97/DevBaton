'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {git}=require('../delivery/git.cjs');
const {createService}=require('../delivery/studio/service.cjs');
const workflow='.github/workflows/desktop-project.yml';
const repository='team/project';
const success={status:'completed',conclusion:'success'};
const none={mac:false,windows:false,complete:false};

async function fixture(t){
  const repo=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'project ci ')));
  t.after(()=>fs.rmSync(repo,{recursive:true,force:true}));
  const runGit=(...args)=>git(repo,args);
  await runGit('init','-b','topic');
  await runGit('remote','add','origin','https://github.com/'+repository+'.git');
  fs.mkdirSync(path.dirname(path.join(repo,workflow)),{recursive:true});
  fs.copyFileSync(path.resolve(__dirname,'..',workflow),path.join(repo,workflow));
  await runGit('add',workflow);await runGit('commit','-m','workflow');
  const sha=await runGit('rev-parse','HEAD');
  const remote={id:44,full_name:repository};
  const run={id:104,run_number:7,run_attempt:2,workflow_id:94,name:'Desktop project checks',
    event:'pull_request',path:workflow,head_sha:sha,repository:{...remote},head_repository:{...remote},
    pull_requests:[{head:{sha,repo:{id:44}},base:{ref:'dev',repo:{id:44}}}],...success};
  const jobs=['macos-latest','windows-latest'].map((os,index)=>({
    id:500+index,run_id:104,run_attempt:2,head_sha:sha,name:'project ('+os+')',labels:[os],...success,
    steps:['Verify local project identity, MCP, board, presentation and task drafts','Identify the tested source and host']
      .map(name=>({name,...success}))
  }));
  const settings={repository,tokenEnv:'DEVBATON_TEST_PROJECT_CI'};
  const context={project:'p',repo,state:repo,preview:false,access:{canRun:true},client:{},
    config:{repo,id:'p',project:'p',github:settings}};
  const calls=[],runs=[run];
  const request={};
  // Exercise the real forge client with synthetic HTTP responses. Never contact GitHub.
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls.push({url,method:init.method||'GET',redirect:init.redirect});
    if(request.fail)return new Response('not authorized',{status:403});
    if(url.includes('/jobs'))await request.onJobs?.();
    return Response.json(url.includes('/jobs')?{total_count:jobs.length,jobs}:{total_count:runs.length,workflow_runs:runs});
  });
  const previous=process.env[settings.tokenEnv];
  process.env[settings.tokenEnv]='local-test-value';
  t.after(()=>{if(previous===undefined)delete process.env[settings.tokenEnv];else process.env[settings.tokenEnv]=previous});
  const call=createService(context);
  const audit=()=>call('coverage.audit',{sha:'forged',repository:'evil/repo',success:true,platform:'win32',complete:true});
  return {audit,context,runGit,settings,sha,run,runs,jobs,calls,request,repo};
}

test('explicit project audit reads one exact GitHub Actions attempt and never upgrades native coverage',async t=>{
  const {calls,audit,sha}=await fixture(t);
  assert.deepEqual(calls,[]);
  const result=await audit();
  assert.deepEqual(result,{...none,bridge:{sha,mac:true,windows:true,url:'https://github.com/team/project/actions/runs/104/attempts/2'}});
  assert.equal(calls.length,2);
  for(const request of calls){
    assert.equal(request.method,'GET');assert.equal(request.redirect,'error');
    assert.ok(request.url.startsWith('https://api.github.com/repos/team/project/actions/runs'));
  }
  const search=new URL(calls[0].url).searchParams;
  assert.equal(search.get('event'),'pull_request');assert.equal(search.get('head_sha'),sha);
  assert.match(calls[1].url,/runs\/104\/attempts\/2\/jobs/);
});

test('no bridge credit for a different source, workflow, PR, attempt, skipped step or newer failing run',async t=>{
  const {run,runs,jobs,audit,request}=await fixture(t);
  const original=structuredClone({run,jobs});
  for(const invalidate of [
    ()=>run.head_repository.full_name='fork/project',()=>run.repository.full_name='team/other',
    ()=>run.path='other.yml',()=>run.event='push',()=>run.head_sha='0'.repeat(40),
    ()=>run.pull_requests[0].base.ref='master',()=>run.conclusion='failure',
    ()=>jobs[1].head_sha='0'.repeat(40),()=>jobs[1].run_id++,()=>jobs[1].run_attempt--,
    ()=>jobs[1].labels=['ubuntu-latest'],()=>jobs[1].steps[0].conclusion='skipped',
    ()=>jobs[1].conclusion='failure',()=>jobs[1].name='unrelated',()=>jobs[1]={...jobs[0]},
    ()=>runs.push({...run,id:105,run_number:8,status:'in_progress',conclusion:null}),
    ()=>request.fail=true
  ]){
    invalidate();
    const result=await audit();
    assert.equal(result.complete,false);
    assert.ok(!result.bridge?.windows,invalidate.toString());
    Object.assign(run,structuredClone(original.run));
    runs.splice(1);jobs.splice(0,jobs.length,...structuredClone(original.jobs));
  }
});

test('preview, absent grant, untrusted remote and workflow replacement never contact GitHub',async t=>{
  const {context,settings,calls,audit,repo,runGit}=await fixture(t);
  for(const options of [{preview:true},{access:{canRun:false}},{config:{repo}},{config:{...context.config,id:'other'}}]){
    assert.deepEqual(await createService({...context,...options})('coverage.audit',{}),none);
  }
  settings.api='https://proxy.invalid';
  assert.deepEqual(await audit(),none);
  delete settings.api;
  delete process.env[settings.tokenEnv];
  assert.deepEqual(await audit(),none);
  process.env[settings.tokenEnv]='local-test-value';
  await runGit('remote','set-url','origin','https://github.com/other/project.git');
  assert.deepEqual(await audit(),none);
  await runGit('remote','set-url','origin','https://github.com/team/project.git');
  fs.writeFileSync(path.join(repo,workflow),'name: Desktop project checks');
  await runGit('commit','-am','replace workflow');
  assert.deepEqual(await audit(),none);
  assert.deepEqual(calls,[]);
});

test('head movement during a GitHub audit invalidates the response',async t=>{
  const {runGit,request,audit,calls}=await fixture(t);
  request.onJobs=()=>runGit('commit','--allow-empty','-m','head moved');
  assert.deepEqual(await audit(),none);
  assert.equal(calls.length,2);
});
