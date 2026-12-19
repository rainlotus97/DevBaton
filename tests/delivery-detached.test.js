'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {Client} = require('../delivery/mcp.cjs');
const {git} = require('../delivery/git.cjs');

test('the service alone runs a browser, handles review rejection and rechecks after the launcher exits', {timeout:90000}, async t=>{
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'devbaton-detached-'));
  const repo=path.join(root,'repo'), file=path.join(root,'conf.json');
  let started=false;
  function stopRunner(){
    if(!started)return;
    cli('down');
    started=false;
  }
  t.after(()=>{stopRunner();fs.rmSync(root,{recursive:true,force:true})});
  const servers=[];
  async function port(){
    const server=require('node:net').createServer().listen(0,'127.0.0.1');
    servers.push(server);
    await once(server,'listening');
    return server.address().port;
  }
  let http, web;
  try { http=await port();web=await port(); } finally { for(const s of servers)s.close(); }
  const demo=path.dirname(require.resolve('../delivery/examples/demo/agent.cjs'));
  fs.mkdirSync(repo);
  for(const name of ['host.cjs','delivery-options.json'])fs.copyFileSync(path.join(demo,name),path.join(repo,name));
  await git(repo,['init','-b','main']);
  await git(repo,['add','.']);
  await git(repo,['commit','-m','initial']);
  const base=await git(repo,['rev-parse','HEAD']);
  const developer=path.join(root,'dev.cjs'),reviewer=path.join(root,'reviewer.cjs');
  fs.writeFileSync(developer,`const fs=require('node:fs');
    const input=fs.readFileSync(0,'utf8');
    const card=JSON.parse(input.slice(input.indexOf('\\n{')+1));
    const fixed=process.argv.includes('demo-session') && card.failure?.findings?.[0]?.summary==='Update the delivery note';
    fs.writeFileSync('delivery-options.json',JSON.stringify({deliveryNote:fixed?'已修复':'待修复'}));
    console.log(JSON.stringify({session_id:'demo-session',result:'updated'}));`);
  // The review CLI reads the actual worktree. No remote models or synthetic runner receipts.
  fs.writeFileSync(reviewer,`let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{
    const fixed=JSON.parse(require('node:fs').readFileSync('delivery-options.json')).deliveryNote==='已修复';
    console.log(JSON.stringify(fixed?require(${JSON.stringify(require.resolve("../delivery/examples/demo/review-fixture.cjs"))}).demoReview(input):{status:'FAIL',findings:[
      {severity:'blocking',path:'delivery-options.json',summary:'Update the delivery note'}]}));
  })`);
  const config={project:'alert-settings-demo',profile:'local',platform:'web',repo,port:http,state:path.join(root,'state'),
    defaultAgent:'dev',qaAgent:'qa',reviewAgent:'review',maxAttempts:12,maxRepairs:2,tickMs:60,
    requiredChecks:['build','functional','qa','review'],
    agents:{dev:{command:process.execPath,args:[developer],resumeArgs:['--resume','{session}']},
      qa:{command:process.execPath,args:[path.join(demo,'agent.cjs'),'qa'],readOnly:true},
      review:{command:process.execPath,args:[reviewer],readOnly:true}},
    checks:{build:{command:['node','--check','host.cjs']},
      functional:{mode:'web',origin:'http://127.0.0.1:'+web,start:['node','host.cjs','{port}']}}};
  fs.writeFileSync(file,JSON.stringify(config));
  const cli=mode=>execFileSync(process.execPath,[require.resolve('../delivery/cli.cjs'),mode,'-c',file],{encoding:'utf8',timeout:25000});
  const address=JSON.parse(cli('up'));
  started=true;
  try {
    const start=`const c=new (require(process.argv[1]).Client)(process.argv[2],process.argv[3]);
    (async()=>{
      const {original:draft}=require(process.argv[4]).drafts(process.argv[5]);
      const {draftId,draftVersion:version}=await c.call('create_draft',{draft});
      const {revision:approval,planHash}=await c.call('validate_draft',{draft});
      const r=await c.call('approve_and_start',{draftId,version,approval,planHash});
      console.log(r.id);
    })()`;
    const runId=execFileSync(process.execPath,['-e',start,require.resolve('../delivery/mcp.cjs'),address.mcp,address.instance||'',
      path.join(demo,'draft.cjs'),base],{encoding:'utf8',timeout:10000}).trim();
    const client=new Client(address.mcp,address.instance);
    let r;
    for(let i=0;i<200;i++){
      await delay(400);
      const view=await client.call('run_brief',{runId});
      if(view.paused || view.phase==='awaiting_acceptance')break;
    }
    r=await client.call('run_status',{runId});
    assert.equal(r.phase,'awaiting_acceptance',JSON.stringify(r.hold)?.slice(0,600));
    assert.deepEqual(r.stageAttempts.filter(s=>s.stage==='review').map(s=>s.status),['FAIL','PASS']);
    assert.equal(r.repairBatches.length,1);
    assert.equal(r.units.settings.attempts[1].result.context.resumed,true);
    const tests=r.stageAttempts.filter(s=>s.stage==='test');
    assert.equal(tests.length,2);
    assert.notEqual(tests[0].candidateSha,tests[1].candidateSha);
    for(const row of tests){
      assert.equal(row.result.checks.find(c=>c.check==='qa').status,'PASS');
      assert.ok(row.result.checks.find(c=>c.check==='functional').cases[0].trace.sha256);
    }
    assert.equal(r.attempts,8);
    assert.equal(r.pr,undefined);
    const actions=require('../delivery/core/session-actions.cjs');
    const wf=(name,args)=>client.call(name,args);
    let intent;
    const packet=await actions.acceptance(wf,runId,r.candidateSha,(action,input)=>{intent={action,input};return 'form'});
    const feedback='Recheck exact copy after refresh';
    const result=await actions.act(wf,intent,{action:'return',caseId:packet.cases[0].id,feedback});
    assert.notEqual(result.phase,'awaiting_acceptance');
    const latest=await wf('run_status',{runId});
    assert.equal(latest.decisions.at(-1).feedback,feedback);
    assert.equal(latest.decisions.at(-1).caseId,packet.cases[0].id);
    console.log('observation native case return reached detached runner',result.phase,packet.cases[0].id,latest.decisions.at(-1).feedback);
    await assert.rejects(actions.act(wf,intent,{action:'local'}));
    assert.equal(await git(repo,['rev-parse','HEAD']),base);
  } finally {stopRunner();}
});
