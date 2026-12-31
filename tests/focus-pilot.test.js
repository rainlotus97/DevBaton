'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {once}=require('node:events');
const {pathToFileURL}=require('node:url');
const {execFileSync}=require('node:child_process');
const {createPrFixture}=require('./pr-automerge-e2e.test.js');
const {receipt}=require('./delivery-agent-fixture.cjs');
const {createService}=require('../delivery/studio/service.cjs');
const {checkedTrace}=require('../delivery/blackbox.cjs');
const {acceptReceipt}=require('../delivery/verification-scope.cjs');
const {git}=require('../delivery/git.cjs');
const {revisionFor,hash,evidence}=require('../delivery/protocol.cjs');
const {launchBrowser}=require('../packages/verifier/playwright-collector.js');

// Only these two edits belong to the isolated developer. The desktop,
// artifact reader, tester, scheduler and publication policy run unmodified.
const selectFix="document.querySelector('#selected').textContent = result.id;";
const countFix="document.querySelector('#count').textContent = String(result.count);";
const initial=`document.querySelector('button').onclick = async () => {
  const rows = ['A', 'B'].filter(id => id === 'B');
  const result = {id: rows[0], count: rows.length};
  document.querySelector('#selected').textContent = 'A';
  document.querySelector('#count').textContent = '—';
  if (window.exercise) await window.exercise();
};
`;
async function seed(browser,repo){
  const pagePath=path.join(repo,'card.html');
  fs.writeFileSync(pagePath,`<!doctype html><meta charset="utf-8">
    <style>:root{color-scheme:light dark}body{margin:0}main{box-sizing:border-box;width:320px;height:150px;
    padding:22px;font:16px system-ui;background:light-dark(#fafcff,#1a212f);color:light-dark(#173462,#ebf1ff)}
    button{font:inherit;border:none;padding:8px 16px;border-radius:8px;background:#275bd5;color:white}</style>
    <main data-ir-id="card"><button data-testid="trial.refresh">Refresh</button>
    <p>Task <b data-testid="trial.selected" id="selected">—</b> · Results <b data-testid="results" id="count">—</b></p></main>
    <script src="src/app.js"></script>`);
  fs.writeFileSync(path.join(repo,'src/app.js'),initial);
  fs.writeFileSync(path.join(repo,'s.cjs'),`
    const fs=require('node:fs');
    require('node:http').createServer((req,res)=>{
      const script=req.url==='/src/app.js';
      res.setHeader('Content-Type',script?'text/javascript':'text/html');
      res.end(fs.readFileSync(script?'src/app.js':'card.html'));
    }).listen(Number(process.argv[2]),'127.0.0.1');`);
  fs.writeFileSync(path.join(repo,'ir.json'),JSON.stringify({root:{id:'card',type:'Box',
    layout:{boundingBox:{x:0,y:0,width:320,height:150}}}}));
  for(const colorScheme of ['light','dark']){
    const page=await browser.newPage({viewport:{width:320,height:150},colorScheme,locale:'zh-CN'});
    await page.goto(pathToFileURL(pagePath).href);
    await page.screenshot({path:path.join(repo,colorScheme+'.png')});
    await page.close();
  }
  assert.notEqual(hash(fs.readFileSync(path.join(repo,'light.png'))),hash(fs.readFileSync(path.join(repo,'dark.png'))));
}

function gitSync(cwd,...args){
  return execFileSync('git',['-c','user.name=Isolated Pilot','-c','user.email=pilot@localhost',
    '-c','commit.gpgsign=false',...args],{cwd,encoding:'utf8'}).trim();
}
function squash(remote,pr){
  const tree=gitSync(remote,'rev-parse',pr.head.sha+'^{tree}');
  const merged=gitSync(remote,'commit-tree',tree,'-p',pr.base.sha,'-m','Squash pilot PR #'+pr.number);
  gitSync(remote,'update-ref','refs/heads/dev',merged,pr.base.sha);
  return merged;
}

async function localServer(t,handler){
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    handler(req,res).catch(err=>{res.statusCode=409;res.end(JSON.stringify({error:err.message}))});
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  return 'http://127.0.0.1:'+server.address().port;
}
async function input(req){
  let text='';
  for await(const chunk of req)text+=chunk;
  return JSON.parse(text);
}

// The deployed page and the bytes verified by createDeployment are identical.
// An exercise only counts once the running application reports its own result.
async function environment(t,remote,pulls){
  let manifest,artifact,trial;
  const builds=['441','443'];
  const origin=await localServer(t,async(req,res)=>{
    const send=data=>res.end(JSON.stringify(data));
    if(req.url==='/deploy'&&req.method==='POST'){
      const plan=await input(req);
      const pr=pulls.get(plan.pr);
      assert.equal(pr.merged,true);
      assert.equal(plan.sourceSha,pr.head.sha);
      assert.equal(plan.commit,pr.merge_commit_sha);
      assert.equal(plan.commit,gitSync(remote,'rev-parse','dev'));
      assert.equal(req.headers['idempotency-key'],revisionFor(plan));
      const read=file=>gitSync(remote,'show',plan.commit+':'+file);
      artifact=Buffer.from(read('card.html').replace('<script src="src/app.js"></script>',
        '<script>'+read('src/app.js')+'</script>')+`<script>
          addEventListener('message',event=>{
            if(event.source!==parent||event.data?.type!=='devbaton:environment')return;
            window.exercise=async()=>{
              const r=await fetch('/exercise',{method:'POST',body:JSON.stringify({
                receipt:event.data.receipt,build:event.data.build,selected:document.querySelector('#selected').innerText,
                count:document.querySelector('#count').innerText})});
              if(r.ok)parent.postMessage({type:'devbaton:trial',receipt:event.data.receipt},event.origin);
            };
          });</script>`);
      manifest={...plan,build:builds.shift(),digest:hash(artifact)};
      trial=undefined;
      return send({build:manifest.build});
    }
    assert.ok(manifest);
    if(req.url==='/manifest')return send(manifest);
    if(req.url==='/health')return send({...manifest,healthy:hash(artifact)===manifest.digest});
    if(req.url==='/artifact')return res.end(artifact);
    if(req.url==='/'){
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.end(artifact);
    }
    if(req.url==='/exercise'&&req.method==='POST'){
      const record=await input(req);
      assert.equal(record.receipt,revisionFor(manifest));
      assert.equal(record.build,manifest.build);
      assert.equal(record.selected,'B');
      if(record.build==='443')assert.equal(record.count,'1');
      trial={...record,completed:true};
      return send({observed:true});
    }
    if(req.url==='/trial?receipt='+revisionFor(manifest))return send(trial||{completed:false});
    res.statusCode=404;return send({});
  });
  return {name:'test',origin};
}

function pipeline(t,fixture,reviewed,ci,{lightRegression=false}={}){
  const {clients,store,runChecks,runner,draft,repoDir,root}=fixture;
  t.after(()=>runner.close());
  const red=new Set();
  const identity={account:'local-pilot',engine:'fixture',thread:'S28',cwd:repoDir};
  const click={action:'click',testId:'trial.refresh'};
  const assertion=(testId,value)=>({action:'text',testId,value});
  draft.title='Restore the selected task on refresh';
  draft.tasks[0].title='fix(tasks): restore selected task';
  Object.assign(draft.behaviors[0],{requirement:draft.title,flow:'Refresh and inspect the selected task',ui:{kind:'modify_page',route:'/'}});
  draft.cases[0]={...draft.cases[0],expected:'Task B remains selected',steps:[click,assertion('trial.selected','B')]};
  let repair,version=1;
  function replace(name,execute){
    const describe=clients.get(name);
    clients.set(name,{call:(tool,args)=>tool==='describe_stage'?describe.call(tool,args):execute(args.request)});
  }
  const done=result=>({state:'FINISHED',result});
  replace('impl',async request=>{
    if(request.operation==='integrate'){
      const [candidateSha]=request.commits;
      await git(repoDir,['merge-base','--is-ancestor',draft.baseSha,candidateSha]);
      return done({status:'PASS',candidateSha,candidateRef:'refs/delivery/'+request.runId+'/'+candidateSha});
    }
    assert.ok(red.has(request.runId),'red must precede implementation');
    const cwd=repair?.cwd||path.join(root,'developer');
    if(!repair)await git(repoDir,['worktree','add','--detach',cwd,draft.baseSha]);
    assert.equal(await git(cwd,['rev-parse','HEAD']),draft.baseSha);
    const file=path.join(cwd,'src/app.js');
    const before=fs.readFileSync(file,'utf8');
    const updated=repair?before.replace("document.querySelector('#count').textContent = '—';",countFix):
      before.replace("document.querySelector('#selected').textContent = 'A';",selectFix);
    assert.notEqual(before,updated);
    const problem="if(matchMedia('(prefers-color-scheme: light)').matches)document.querySelector('main').style.background='black';";
    fs.writeFileSync(file,lightRegression?updated+problem:updated);
    await git(cwd,['commit','-am',draft.tasks[0].title]);
    const candidateSha=await git(cwd,['rev-parse','HEAD']);
    return done({status:'PASS',candidateSha,inputSha:draft.baseSha,files:['src/app.js'],...receipt(request.agent,'developer')});
  });
  function attestation(req,agent,role,observations){
    const row=receipt(agent,role);
    row.log=store.put(row.log.type,observations);
    if(role==='qa')row.summary='Replayed '+observations.cases.length+' captured cases and compared both theme images';
    else row.findings=[{severity:'note',summary:'Checked the isolated patch to '+observations.file+' and verified its syntax'}];
    return evidence(req,role,'PASS',row);
  }
  replace('test',async request=>{
    const result=await runChecks({...request,includeQA:false},{key:request.jobKey,signal:AbortSignal.timeout(60000)});
    const cases=result.checks.find(c=>c.check==='functional').cases;
    const baseline=request.operation==='tdd-red';
    if(lightRegression&&!baseline){
      const visual=result.checks.find(c=>c.check==='visual');
      const night=result.checks.find(c=>c.check==='night');
      assert.equal(result.checks.find(c=>c.check==='functional').status,'PASS');
      assert.equal(night.status,'PASS');
      assert.equal(visual.status,'FAIL');
      assert.ok(visual.metrics.diffPercent>0);
      assert.equal(result.status,'FAIL');
      return done(result);
    }
    assert.equal(result.status,baseline?'FAIL':'PASS',JSON.stringify(result.checks.map(c=>[c.check,c.status,c.summary])));
    const trace=cases.map(row=>checkedTrace(request.cases.find(c=>c.id===row.id),row,'web',store,request.candidateSha,
      baseline&&row.status==='FAIL'));
    if(baseline){
      assert.deepEqual(cases.filter(c=>c.status==='FAIL').map(c=>c.id),[repair?.regression.id||'C01']);
      red.add(request.runId);
    }else{
      assert.ok(request.includeQA);
      const comparisons=['visual','night'].map(name=>{
        const row=result.checks.find(c=>c.check===name);
        assert.equal(row.metrics.diffPercent,0);
        assert.equal(row.status,'PASS');
        return {name,actual:hash(store.get(row.images.actual)),reference:hash(store.get(row.images.truth))};
      });
      assert.notEqual(comparisons[0].actual,comparisons[1].actual);
      result.checks.push(attestation(request,request.qaAgent,'qa',{cases:trace,comparisons}));
    }
    return done(result);
  });
  replace('review',async request=>{
    const file=await git(repoDir,['diff','--name-only',request.baseSha,request.candidateSha]);
    assert.equal(file,'src/app.js');
    const patch=await git(repoDir,['diff',request.baseSha,request.candidateSha]);
    assert.ok(patch.includes('+'+'  '+(repair?countFix:selectFix)));
    await git(repoDir,['diff','--check',request.baseSha,request.candidateSha]);
    const code=await git(repoDir,['show',request.candidateSha+':'+file]);
    execFileSync(process.execPath,['--check','-'],{input:code});
    reviewed.add(request.candidateSha);
    return done({status:'PASS',check:attestation(request,request.agent,'review',{file,diff:hash(patch)})});
  });
  async function deliver(onCandidate){
    const plan=await runner.tools.validate_draft.call({draft});
    const run=await runner.tools.approve_and_start.call({draftId:'pilot',version,planHash:plan.planHash,
      approval:plan.revision,autoMerge:plan.planHash});
    const status=()=>runner.tools.run_status.call({runId:run.id});
    let row,observed=false;
    for(let i=0;i<18;i++){
      await runner.tick();
      row=await status();
      assert.equal(row.paused,false,JSON.stringify([row.hold,row.jobs,row.mergeChecks]));
      if(lightRegression&&row.phase==='develop'&&row.units.T01.repairs===1)return row;
      if(row.candidateSha&&!observed){
        observed=true;
        if(onCandidate)await onCandidate(row,status);
      }
      if(row.pr?.number){
        assert.ok(ci.has(row.candidateSha));
        const head=gitSync(fixture.remoteDir,'rev-parse',row.pr.branch);
        assert.equal(head,row.candidateSha);
      }
      if(row.mergeResult?.status==='merged')break;
    }
    assert.equal(observed,true);
    assert.equal(row.mergeResult?.status,'merged',JSON.stringify([row.phase,row.jobs,row.mergeResult]));
    assert.notEqual(row.mergeResult.sha,row.candidateSha);
    assert.equal(row.mergeChecks.eligible,true);
    assert.equal(row.decisions.length,1);
    assert.equal(row.decision.policyMerge,true);
    assert.deepEqual(row.mergeChecks.tdd.redIds,[repair?.regression.id||'C01']);
    assert.deepEqual(row.mergeChecks.visual.comparisons.map(c=>[c.theme,c.diffPercent]),[['light',0],['dark',0]]);
    return row;
  }
  return {deliver,resolveOwner:async()=>identity,resumeOwner:async next=>{
    assert.equal(next.thread,identity.thread);
    assert.equal(next.account,identity.account);
    assert.equal(next.note,'缺少结果数');
    assert.notEqual(next.cwd,identity.cwd);
    assert.equal(next.evidence.commit,next.baseSha);
    repair=next;version++;
    draft.baseSha=repair.baseSha;
    draft.tasks[0].title='fix(tasks): report the number of results';
    draft.behaviors[0].cases.push(next.regression.id);
    draft.cases.push({...next.regression,expected:'Exactly one result',steps:[click,assertion('results','1')]});
    return next;
  }};
}

// Render the actual inspector, acceptance overlay and application in distinct
// loopback origins. No Playwright route intercepts or mocked browser verdicts.
async function desktop(t,browser,service,project){
  const bundle=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:path.resolve(__dirname,'..'),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {EnvironmentAcceptance} from './web/src/components/EnvironmentAcceptance';
    import {studioCall} from './web/src/components/QuickDiscussion';
    import {PipelinePanel} from './web/src/lib/api';
    import './web/src/styles/tokens.css';
    function App(){
      const [active,select]=React.useState('');
      const runId=location.pathname.slice(1),projectId=${JSON.stringify(project)};
      return active?<EnvironmentAcceptance runId={active} projectId={projectId} close={()=>select('')}/>:
        <PipelinePanel projectId={projectId} runId={runId} view="plan" onAccept={select}
          studioCall={(p,a,args)=>studioCall(p,a.startsWith('deploy.')?'pipeline.'+a:a,args)}/>;
    }
    createRoot(document.getElementById('app')).render(<App/>);
  `},bundle:true,write:false,outfile:'pilot.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
  const origin=await localServer(t,async(req,res)=>{
    if(req.url==='/studio/project'){
      assert.equal(req.method,'POST');
      assert.equal(req.headers['x-uiforge-inbox'],'1');
      const {projectId,action,args}=await input(req);
      assert.equal(projectId,project);
      const row=await service(action,args);
      return res.end(JSON.stringify(row));
    }
    if(req.url==='/pilot.js'||req.url==='/pilot.css'){
      res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':'text/css');
      return res.end(bundle.find(f=>f.path.endsWith(req.url.slice(1))).contents);
    }
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<!doctype html><html lang="zh-CN"><link rel="stylesheet" href="/pilot.css"><div id="app"></div><script src="/pilot.js"></script></html>');
  });
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  page.setDefaultTimeout(12000);
  const node=key=>page.getByTestId(key);
  const click=key=>node(key).click();
  const value=async(key,text)=>assert.equal(await node(key).textContent(),text);
  async function open(runId,build,{exit=false,experienced=false}={}){
    await page.goto(origin+'/'+runId);
    await click('pipeline.open');
    await click('deploy.verify');
    await click('accept.open');
    await value('accept.build',build);
    await value('layout.navigationHeight','0');
    assert.equal(await node('accept.confirm').isDisabled(),!experienced);
    await value('trial.state',experienced?'已体验':'待体验');
    if(exit){
      await click('accept.exit');
      await node('accept.exit').waitFor({state:'detached'});
      return;
    }
    const frame=node('trial.frame').contentFrame();
    await frame.getByTestId('trial.refresh').waitFor();
    const application=page.frames().find(f=>f.parentFrame()===page.mainFrame());
    await application.waitForFunction(()=>typeof window.exercise==='function');
    await frame.getByTestId('trial.refresh').click();
    assert.equal(await frame.getByTestId('trial.selected').textContent(),'B');
    assert.equal(await frame.getByTestId('results').textContent(),build==='441'?'—':'1');
    await page.waitForFunction(()=>document.querySelector('[data-testid="accept.confirm"]')?.disabled===false);
    await value('trial.state','已体验');
    await click('accept.evidence');
    await value('evidence.build',build);
    await click('accept.trial');
    assert.equal(await frame.getByTestId('trial.selected').textContent(),'B');
  }
  return {open,value,click,node};
}

test('C69 C70 real browser red/green, two local Git merges, trial, repair, stale write and archive',{timeout:180000},async t=>{
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const reviewed=new Set(),ci=new Set();
  const fixture=await createPrFixture(t,true,{firstNumber:86,merge:squash,seed:repo=>seed(browser,repo),
    audit(sha,role){
      if(role==='review')return reviewed.has(sha);
      const {remoteDir}=fixture;
      const parent=gitSync(remoteDir,'rev-parse',sha+'^');
      if(parent!==gitSync(remoteDir,'rev-parse','dev'))return false;
      gitSync(remoteDir,'diff','--check',parent,sha);
      const code=gitSync(remoteDir,'show',sha+':src/app.js');
      execFileSync(process.execPath,['--check','-'],{input:code});
      ci.add(sha);
      return true;
    }});
  const {runner,config,repoDir,remoteDir,stateDir,pulls}=fixture;
  const {deliver,resolveOwner,resumeOwner}=pipeline(t,fixture,reviewed,ci);
  const project=config.project,taskId='T01';
  const getRun=runId=>runner.tools.run_status.call({runId});
  const acceptanceEnvironment=await environment(t,remoteDir,pulls);
  const options={project,repo:repoDir,state:stateDir,config:{...config,acceptanceEnvironment},getRun,
    access:{actor:'isolated-tester',canRun:true},resolveOwner,resumeOwner};
  const service=createService(options);
  const a=await deliver();
  assert.equal(a.pr.number,86);
  const published=await service('pipeline.sync',{runId:a.id});
  assert.deepEqual(published.red,{caseId:'C01',actual:'A',status:'FAIL'});
  assert.deepEqual(published.green,{caseId:'C01',actual:'B',status:'PASS'});
  assert.equal(published.checks.tdd.status,'PASS');
  t.diagnostic(JSON.stringify({runId:a.id,red:published.red,green:published.green,tdd:published.checks.tdd}));
  assert.equal(published.pr.head,a.candidateSha);
  assert.equal(published.pr.state,'已合入');
  assert.equal(published.mergeCount,1);
  assert.equal(published.premergeCount,0);
  assert.equal(fixture.mergedCount,1);
  const deploy=async row=>{
    const proof=await service('deploy.retry',{runId:row.id});
    assert.equal(proof.verified,true,JSON.stringify(proof));
    assert.equal(proof.commit,row.mergeResult.sha);
    return proof;
  };
  const first=await deploy(a);
  assert.equal(first.build,'441');
  const open=runId=>service('accept.open',{runId,taskId});
  const original=await open(a.id);
  assert.equal(original.status,'待体验');
  await assert.rejects(service('accept.trial',original),/体验/);
  // A separate acceptance store exercises the alternative archive path for 441.
  // Keep the main pilot untouched so it can return the same build for repair.
  const alternate={...options,state:path.join(stateDir,'separate-acceptance')};
  const archiveService=createService(alternate);
  const clientA=await desktop(t,browser,archiveService,project);
  const clientB=await desktop(t,browser,createService(alternate),project);
  await clientA.open(a.id,'441',{exit:true});
  const args={runId:a.id,taskId};
  const left=await archiveService('accept.open',args);
  assert.equal(left.status,'待体验');
  assert.equal(left.decisionId,undefined);
  assert.equal(left.repair,undefined);
  assert.deepEqual(await archiveService('accept.history',args),[]);
  await clientA.open(a.id,'441');
  await clientB.open(a.id,'441',{experienced:true});
  await clientA.click('accept.confirm');
  await clientA.value('archive.state','已归档');
  await clientB.click('accept.return');
  await clientB.node('return.note').fill('仍有问题');
  await clientB.click('return.submit');
  await clientB.node('accept.overview').waitFor();
  await clientB.value('accept.status','决定冲突');
  const archived=await createService(alternate)('accept.archive',args);
  assert.equal(archived.archive.build,'441');
  assert.equal(archived.repair,undefined);
  assert.equal((await archiveService('accept.history',args)).length,1);
  const ui=await desktop(t,browser,service,project);
  await ui.open(a.id,'441');
  await ui.click('accept.return');
  await ui.node('return.note').fill('缺少结果数');
  await ui.click('return.submit');
  await ui.node('repair.feedback').waitFor();
  const sent=await open(a.id);
  assert.equal(sent.status,'已打回');
  assert.equal(sent.repair.owner,taskId);
  assert.equal(sent.repair.round,2);
  assert.equal(sent.repair.thread,'S28');
  assert.equal(sent.repair.originalPr,86);
  assert.equal(sent.repair.checks,'待重验');
  const repair={taskId,runId:a.id,decisionId:sent.decisionId};
  const resumed=await service('repair.resume',repair);
  assert.equal(resumed.status,'已恢复',JSON.stringify(resumed));
  const b=await deliver(async(row,status)=>{
    assert.notEqual(row.candidateSha,a.candidateSha);
    assert.throws(()=>acceptReceipt(row,a),/版本冲突/);
    assert.throws(()=>runner.tools.accept_candidate.call({runId:row.id,candidateSha:a.candidateSha,
      acceptanceKey:a.decision.acceptanceKey,action:'draft_pr',target:a.target,repository:a.repository}),/not awaiting acceptance/);
    assert.equal((await status()).candidateSha,row.candidateSha);
    assert.equal(row.mergeChecks.eligible,false);
    assert.equal(row.mergeBase,undefined);
  });
  assert.equal(b.pr.number,87);
  const linked=await service('repair.verify',{...repair,repairRunId:b.id});
  assert.equal(linked.originalPr,86);
  assert.equal(linked.newPr,87);
  const second=await deploy(b);
  assert.equal(second.build,'443');
  const current=await open(b.id);
  assert.equal(current.round,2);
  assert.equal(current.previous,'缺少结果数');
  assert.equal(current.trial,false);
  await assert.rejects(service('accept.confirm',{...current,receipt:original.receipt}),/版本冲突/);
  await assert.rejects(service('accept.confirm',current),/体验/);
  await ui.open(b.id,'443');
  await ui.value('trial.count','2');
  await ui.value('accept.previous','缺少结果数');
  await ui.click('accept.evidence');
  await ui.value('evidence.build','443');
  await ui.click('accept.trial');
  await ui.click('accept.confirm');
  await ui.click('archive.open');
  await ui.value('archive.rounds','2');
  await ui.value('archive.build','443');
  await ui.value('archive.originalPr','86');
  await assert.rejects(service('accept.return',{...current,note:'stale edit'}),/决定冲突/);
  const saved=await createService(options)('accept.archive',{runId:b.id,taskId});
  assert.equal(saved.status,'已归档');
  assert.equal(saved.archive.evidence.digest,second.digest);
  assert.equal(saved.archive.evidence.commit,b.mergeResult.sha);
  assert.equal(saved.archive.history[0].feedback,'缺少结果数');
  assert.deepEqual(saved.archive.history.map(h=>h.build),['441','443']);
  assert.equal(fixture.mergedCount,2);
  assert.equal(pulls.get(86).merge_commit_sha,a.mergeResult.sha);
  assert.equal(gitSync(remoteDir,'rev-parse','dev'),b.mergeResult.sha);
  t.diagnostic(JSON.stringify({provider:'loopback',trial:'automated',deployments:[first,second].map(
    ({build,sourceSha,commit,digest,pr,runId})=>({runId,pr,build,sourceSha,commit,digest})),
    archived:saved.archive.rounds,regression:resumed.regression.id}));
});


test('C42 light-only visual regression enters developer repair before any PR', {timeout:120000},async t=>{
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const fixture=await createPrFixture(t,true,{seed:repo=>seed(browser,repo)});
  const {deliver}=pipeline(t,fixture,new Set(),new Set(),{lightRegression:true});
  const row=await deliver();
  assert.equal(row.units.T01.repairs,1);
  assert.equal(row.phase,'develop');
  assert.equal(row.candidateSha,undefined);
  assert.equal(fixture.pulls.size,0);
  assert.equal(fixture.mergedCount,0);
  const inspect=createService({project:row.project,repo:fixture.repoDir,state:fixture.stateDir,
    config:fixture.config,getRun:async runId=>fixture.runner.tools.run_status.call({runId}),access:{canRun:true}});
  const status=await inspect('pipeline.sync',{runId:row.id});
  assert.equal(status.taskState,'返修中');
  assert.equal(status.pr.blocker,'浅色差异超限');
  assert.equal(status.canMerge,false);
  assert.equal(status.mergeCount,0);
});
