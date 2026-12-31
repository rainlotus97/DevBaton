const test = require('node:test');
const assert = require('node:assert/strict');
const {repairGroups} = require('../delivery/review-repairs.cjs');
test('local review repair routes each blocker once and reserves the downstream and verification budget',()=>{
  const tasks=['a','b','join'].map((id,i)=>({id,paths:[id+'.js'],behaviors:[id],dependsOn:i===2?['a','b']:[]}));
  const findings=[{severity:'blocking',path:'a.js'},{severity:'blocking',behavior:'b'}, {severity:'note',path:'join.js'}];
  const run={phase:'review',profile:'local',paused:true,candidateSha:'candidate',jobs:{},attempts:5,
    baseline:{tasks},order:tasks.map(t=>t.id),policy:{maxRepairs:2,maxAttempts:11},units:{a:{repairs:0},b:{repairs:1}},
    hold:{stage:'review',result:{status:'FAIL',findings}}};
  const route=()=>repairGroups(run,'candidate');
  assert.deepEqual([...route().keys()],['a','b']);
  assert.throws(()=>repairGroups(run,'stale'),/matching/);
  run.attempts++;assert.throws(route,/Insufficient/);run.attempts--;
  run.units.b.repairs++;assert.throws(route,/Repair limit/);run.units.b.repairs--;
  findings.push({severity:'blocking',path:'unknown'});assert.throws(route,/ownership/);
});

test('automatic publication is bound to an explicit start for this plan, base and protected target',()=>{
  const {mergeConsent}=require('../delivery/runner.cjs');
  const config={profile:'delivery',github:{repository:'sandbox/demo',autoMerge:true,prMode:'ready_pr',target:'dev'}};
  const plan={profile:'delivery',planHash:'1'.repeat(64),mergeVerification:true,repository:'sandbox/demo',target:'dev'};
  const base='a'.repeat(40);
  assert.equal(mergeConsent(config,plan,base),undefined);
  const valid=mergeConsent(config,plan,base,plan.planHash);
  assert.equal(valid.baseSha,base);
  assert.equal(valid.target,'dev');
  assert.throws(()=>mergeConsent(config,plan,base,'stale'));
  for(const change of [{target:'main'},{repository:'other/demo'},{prMode:'draft_pr'},{autoMerge:false}]){
    assert.throws(()=>mergeConsent({...config,github:{...config.github,...change}},plan,base,plan.planHash));
  }
});
test('withdrawal during remote checks suppresses merge and stale local receipt writes',async()=>{
  const {advancePublished}=require('../delivery/runner.cjs');
  const run={id:'x',phase:'complete',settings:'a',decision:{policyMerge:true},mergeAuthorization:{planHash:'h'},pr:{number:1}};
  let saves=0,writes=0;
  const host={load:()=>structuredClone(run),save:()=>saves++,matches:r=>r.settings==='a',merge:async(r,current)=>{
    delete run.mergeAuthorization;
    if(current())writes++;
    return {status:'waiting'};
  }};
  await advancePublished('x',host);
  assert.equal(saves,0);assert.equal(writes,0);
  run.mergeAuthorization={planHash:'h'};
  host.merge=async(r,current)=>{if(current())writes++;return {status:'merged',sha:'a'.repeat(40)}};
  host.save=next=>{saves++;Object.assign(run,next)};
  await advancePublished('x',host);
  await advancePublished('x',host);
  assert.equal(writes,1);assert.equal(saves,1);
});

for(const board of [false,true])test(board?'C43 board review tab withdraws through the live run identity':'C43 desktop withdrawal reaches the scoped MCP action and revokes only the active plan',async t=>{
  const {createPrFixture}=require('./pr-automerge-e2e.test.js');
  const fixture=await createPrFixture(t,true);
  const {runner,draft,config}=fixture;
  t.after(()=>runner.close());
  const plan=await runner.tools.validate_draft.call({draft});
  const run=await runner.tools.approve_and_start.call({draftId:'draft-e2e',version:1,
    approval:plan.revision,planHash:plan.planHash,autoMerge:plan.planHash});
  const input={runId:run.id,planHash:plan.planHash};
  const status=()=>runner.tools.run_status.call({runId:run.id});
  const project={id:config.project,info:{profile:'delivery',readOnly:true},
    call:(action,args)=>runner.tools[action].call(args)};
  const registry={resolve:async id=>{assert.equal(id,project.id);return project}};
  const {workspaceTools}=require('../delivery/desktop/tools.cjs');
  const tools=workspaceTools(registry);
  assert.ok(tools.workflow.inputSchema.properties.action.enum.includes('revoke_merge'));
  const dispatch=require('../delivery/mcp.cjs').dispatcher('desktop',tools);
  const invoke=async(name,args)=>{
    const row=await dispatch({id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}});
    if(row.result?.isError||row.error)throw Error(row.result?.content[0].text||row.error.message);
    return row.result.structuredContent;
  };
  const revoke=body=>invoke('workflow',{projectId:project.id,action:'revoke_merge',input:body});
  await assert.rejects(revoke(input),/只读/);
  project.info.readOnly=false;
  await assert.rejects(revoke({...input,planHash:'0'.repeat(64)}),/授权/);
  assert.deepEqual((await status()).mergeAuthorization,run.mergeAuthorization);
  const {launchBrowser}=require('../packages/verifier/playwright-collector');
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.exposeFunction('desktopCall',invoke);
  const bundle=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:require('node:path').resolve(__dirname,'..'),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {FactoryMonitors} from './web/src/components/FactoryMonitors';
    import {RunDetail} from './web/src/views/RunDetail';
    import {createWorkflowClient} from './delivery/desktop/ui/api.js';
    const wf=createWorkflowClient({standalone:false,call:window.desktopCall});
    const project={id:${JSON.stringify(project.id)},profile:'delivery',online:true};
    const root=createRoot(document.body.appendChild(document.createElement('div')));
    const run=${JSON.stringify({id:run.id,phase:run.phase,round:run.round})};
    window.board=(preview=false)=>root.render(<FactoryMonitors trace card={{kind:'run',id:run.id,key:run.id,run}}
      source={{projectId:project.id,wf,info:{profile:'delivery',project:project.id},preview}} labels={[]} color="blue"/>);
    if(${board})window.board(true);
    else root.render(<RunDetail
      project={project} runId=${JSON.stringify(run.id)} info={{profile:'delivery'}}
      deps={{wf,store:{state:{view:'plan'}}}} runsMeta={[]} draftsMeta={[]} onReload={()=>{}}/>);
    `},bundle:true,write:false,outfile:'revoke.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
  await page.addScriptTag({content:bundle.find(f=>f.path.endsWith('.js')).text});
  if(board){
    await page.getByTestId('trace.review').click();
    await page.getByTestId('factory.copyReview').waitFor();
    assert.equal(await page.getByTestId('run.revoke').count(),0);
    await page.evaluate(()=>window.board());
    await page.getByTestId('run.revoke').waitFor({timeout:3000});
  }
  const button=page.getByTestId('run.revoke');
  await button.click();
  await page.getByTestId('run.confirm').locator('[data-cancel]').click();
  assert.ok((await status()).mergeAuthorization);
  await button.click();
  await page.getByTestId('run.approve').click();
  await button.waitFor({state:'detached'});
  if(board){
    await page.getByTestId('run.confirm').waitFor({state:'detached'});
    await page.getByTestId('factory.copyReview').waitFor();
    assert.equal(await button.count(),0);
  }
  assert.equal((await status()).mergeAuthorization,undefined);
  await assert.rejects(revoke(input),/授权/);
  assert.equal(fixture.mergedCount,0);
  assert.deepEqual(errors,[]);
});

test('C43 standalone workflow proxy requires a pinned writable delivery project for withdrawal',async t=>{
  const {workflowRoute}=require('../delivery/desktop/workflows.cjs');
  const {once}=require('node:events');
  const {createServer}=require('node:http');
  async function serve(handler){
    const server=createServer(handler).listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close()});
    return 'http://127.0.0.1:'+server.address().port;
  }
  let forwarded=0;
  const base=await serve((req,res)=>{
    forwarded++;
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({ok:true}));
  });
  const key='e'.repeat(64),project={id:'delivery',base,info:{profile:'delivery',workspaceKey:key}};
  const cfg={id:project.id,readOnly:true};
  const registry={registeredConfigs:()=>[cfg],resolve:async()=>project};
  const origin=await serve((req,res)=>workflowRoute(req,res,registry,origin));
  const revoke=(pin=key,[name,args]=['revoke_merge',{}],originHeader=origin)=>fetch(origin+'/workflows/delivery/mcp',{
    method:'POST',headers:{'Content-Type':'application/json',...(originHeader&&{Origin:originHeader}),...(pin&&{'X-UIForge-Project':pin})},
    body:JSON.stringify({id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}})
  });
  assert.equal((await revoke()).status,403);
  cfg.readOnly=false;
  assert.equal((await revoke('')).status,403);
  assert.equal((await revoke('wrong')).status,409);
  project.preview=true;
  assert.equal((await revoke()).status,403);
  project.preview=false;
  assert.equal(forwarded,0);
  assert.equal((await revoke()).status,200);
  assert.equal(forwarded,1);
  for(const pair of publishWrites){
    cfg.readOnly=true;
    assert.equal((await revoke(key,pair)).status,403,pair[0]);
    cfg.readOnly=false;
    assert.equal((await revoke('',pair)).status,403,pair[0]);
    assert.equal((await revoke('stale',pair)).status,409,pair[0]);
    assert.equal((await revoke(key,pair,'')).status,403,pair[0]);
    assert.equal((await revoke(key,pair,'http://localhost')).status,403,pair[0]);
    registry.previewProject=project.id;
    assert.equal((await revoke(key,pair)).status,403,pair[0]);
    registry.previewProject=undefined;
  }
  assert.equal(forwarded,1);
  for(const pair of publishWrites)assert.equal((await revoke(key,pair)).status,200);
  project.info.profile='local';
  for(const pair of ordinary)assert.equal((await revoke('',pair,'')).status,200);
  assert.equal(forwarded,1+publishWrites.length+ordinary.length);
});

const publishWrites=[
  ['approve_and_start',{autoMerge:'a'.repeat(64)}],
  ['approve_and_start',{autoDraftPR:'b'.repeat(64)}],
  ['merge_pr',{}],['github_merge',{}],['revoke_merge',{}],
  ['accept_candidate',{action:'draft_pr'}],
  ['configure_git_pr',{apply:true}],['workflow_settings',{apply:true,patch:{release:{autoMerge:true}}}]
];
const ordinary=[['run_status',{}],['approve_and_start',{planHash:'a'.repeat(64)}],
  ['accept_candidate',{action:'local'}],['configure_git_pr',{apply:false}],['workflow_settings',{}]];

test('MCP publication permissions apply to grants, policy changes and remote writes in the current project',async()=>{
  const cfg={id:'demo',readOnly:true},calls=[];
  const project={id:'demo',info:{profile:'delivery'},call:async(name,args)=>calls.push([name,args]),schema:name=>name};
  const registry={resolve:async()=>project,registeredConfigs:()=>[cfg]};
  const tool=require('../delivery/desktop/tools.cjs').workspaceTools(registry).workflow;
  const invoke=([action,input],describe=false)=>tool.call({projectId:'demo',action,input,describe});
  for(const pair of publishWrites){
    assert.equal(await invoke(pair,true),pair[0]);
    await assert.rejects(invoke(pair),/只读/);
  }
  cfg.readOnly=false;
  project.info.readOnly=true;
  for(const pair of publishWrites)await assert.rejects(invoke(pair),/只读/);
  project.info.readOnly=false;
  project.preview=true;
  for(const pair of publishWrites)await assert.rejects(invoke(pair),/预览/);
  project.preview=false;
  assert.equal(calls.length,0);
  for(const pair of publishWrites)await invoke(pair);
  assert.deepEqual(calls,publishWrites);
  project.info.profile='local';
  for(const pair of ordinary)await invoke(pair);
  assert.deepEqual(calls.slice(publishWrites.length),ordinary);
});
