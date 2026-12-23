// Optional operator checks against a trusted, isolated candidate snapshot.
const test=require('node:test');
const assert=require('node:assert/strict');
const {Client}=require('../delivery/mcp.cjs');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const {projects}=require('../delivery/desktop/projects.cjs');
const {onboardProject}=require('../delivery/project-auto.cjs');
const {createRunner}=require('../delivery/runner.cjs');
const {git}=require('../delivery/git.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const options={skip:!process.env.PROOF_RUN};

test('inspect actual run in candidate Chromium stage graph',options,async t=>{
  const client=new Client('http://127.0.0.1:'+process.env.PROOF_PORT+'/mcp');
  const run=await client.call('run_status',{runId:process.env.PROOF_RUN});
  assert.equal(run.candidateSha,process.env.PROOF_SHA);
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1200,height:800}});
  page.setDefaultTimeout(5000);
  const code=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {PipelineGraph,buildPipelineStages} from './web/src/components/PipelineGraph';
    const run=window.input;
    function Graph(){
      const [selectedStage,onSelectStage]=React.useState();
      return <PipelineGraph run={run} title="test" stages={buildPipelineStages(run)} selectedStage={selectedStage} onSelectStage={onSelectStage}/>;
    }
    createRoot(document.body).render(<Graph/>);`},bundle:true,write:false,jsx:'automatic',platform:'browser',define:{'process.env.NODE_ENV':'"production"'}});
  await page.evaluate(data=>{window.input=data},run);
  await page.addScriptTag({content:code.outputFiles[0].text});
  for(const [name,expected] of Object.entries({plan:run.planBehaviors[0].requirement,develop:run.tasks[0].title,quality:'build',test:'functional',review:'review'})){
    await page.locator('[data-stage="'+name+'"]').click();
    const detail=await page.getByTestId('stage.detail.'+name).innerText();
    if(['quality','test','review'].includes(name)){
      const panel=page.getByTestId('stage.detail.'+name);
      const check=panel.locator('[data-check="'+expected+'"]');
      const evidence=run.evidence.findLast(e=>e.check===expected);
      assert.ok(evidence,'missing '+expected+' receipt');
      // Old snapshots show raw check keys. Newer views localize the label
      // and keep the stable key on the element itself.
      const header=await panel.locator('[data-check]').count()
        ? await check.innerText()
        : await panel.locator('article strong').filter({hasText:new RegExp('^'+expected+' ·')}).innerText();
      assert.match(header,evidence.status==='PASS'?/ · (通过|PASS|Passed)$/i:/ · (待确认|Review)$/i);
    }else assert.ok(detail.includes(expected),detail);
    assert.equal(await page.locator('.db-stage-details').count(),1);
    if(name==='develop'&&!run.tokenSummary.byStage.developer.hasUsage)assert.match(detail,/Token 未上报/);

    console.log('observation '+name+' '+detail.replace(/\s+/g,' ').slice(0,230));
  }
});

test('live isolated migration and retry',options,async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'db-live-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const directory=path.join(root,'app'),file=path.join(root,'registry.json');
  fs.mkdirSync(directory);
  await git(directory,['init','-b','main']);
  await git(directory,['commit','--allow-empty','-m','base']);
  fs.writeFileSync(file,'{"projects":[]}');
  const registry=projects(file);
  const old=await registry.resolve(registry.manage({action:'create',label:'临时'}).project.id);
  registry.bindings.set({directory,projectId:old.id});
  const png=require('../packages/verifier/png-diff.js').encodePng(4,3,Buffer.alloc(48,255));
  const files=[{name:'screen.png',base64:png.toString('base64')},{name:'form.html',text:'<button>确定</button>'},{name:'theme.css',text:'button{color:red}'}];
  const {briefId}=await old.call('create_brief',{input:{note:'多格式验证',files}});
  const original=await old.call('get_brief',{briefId});
  const task={action:'create',briefId,briefVersion:1,note:'组件'};
  const first=registry.tasks.call(old,task);
  const preview=async()=> (await onboardProject(registry,{directory})).migration;
  const stale=await preview();
  registry.tasks.call(old,{...task,note:'集成',dependsOn:[first.taskId]});
  const apply=migrationDigest=>onboardProject(registry,{directory,apply:true,migrationDigest});
  await assert.rejects(apply(stale.digest),/预览/);
  assert.equal(registry.bindings.match(directory).projectId,old.id);
  const current=await preview();
  const done=await apply(current.digest);
  assert.equal(registry.bindings.match(directory).projectId,done.projectId);
  const config=registry.registeredConfigs()[0];
  const project={id:done.projectId,info:{workspaceKey:require('../delivery/inbox.cjs').workspaceKey(config)}};
  assert.deepEqual(registry.tasks.exportSnapshot(project),registry.tasks.exportSnapshot(old));
  const db=require('../delivery/jobs.cjs').database(path.join(config.state,'workflow'),'delivery');
  t.after(()=>db.close());
  const store=require('../delivery/protocol.cjs').artifacts(path.join(config.state,'artifacts'));
  const runner=createRunner(db,config,store);
  t.after(()=>runner.close());
  const result=await runner.tools.get_brief.call({briefId});
  const sources=result.original.sources;
  assert.deepEqual(sources,original.original.sources);
  assert.deepEqual(store.get(sources[0].raw),png);
  assert.equal(store.get(sources[1].raw).toString(),files[1].text);
  assert.equal(store.get(sources[2].raw).toString(),files[2].text);
  assert.deepEqual(await old.call('get_brief',{briefId}),original);
  console.log('observation stale rejected, retry bound '+done.projectId+' tasks='+current.tasks+' references and original preserved '+sources.map(s=>s.raw.sha256.slice(0,12)).join(' '));
});
