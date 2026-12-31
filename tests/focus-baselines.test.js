'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {git}=require('../delivery/git.cjs');
const {createBaselines}=require('../delivery/verify/theme-baselines.cjs');
const {encodePng}=require('../packages/verifier/png-diff.js');
const mgr={actor:'owner',canManage:true};
const capturer={actor:'worker',canStage:true};
function stamped(theme,png,route='/?view=factory'){
 const {hash,revisionFor}=require('../delivery/protocol.cjs');
 const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
 const recipe={width,height,dpr:1,locale:'zh-CN',fixedTime:'2025-01-01T00:00:00.000Z',actions:[],component:false,regions:[]};
 const before={width,height,dpr:1,locale:recipe.locale,fixedTime:recipe.fixedTime,state:'summary',testId:'panel',route,
   visible:true,observedTheme:theme,scheme:theme,loading:false,overflow:false,dialogs:[],selected:[],
   box:{x:0,y:0,width,height},data:revisionFor([])};
 return {theme,observedTheme:theme,png,snapshot:{platform:'web',hostPlatform:process.platform,browser:'fixture',recipe,
   theme,before,after:before,stateName:before.state,sha256:hash(png)}};
}
const image=(shade,theme)=>stamped(theme,encodePng(4,3,Buffer.alloc(4*3*4,shade)));
const pair=(n=0)=>[image(16+n,'dark'),image(220+n,'light')];
async function setup(t){
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'baselines-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const repo=path.join(state,'repo');fs.mkdirSync(repo);
 await git(repo,['init','-q']);await git(repo,['commit','--allow-empty','-qm','source']);
 const sourceSha=await git(repo,['rev-parse','HEAD']);
 const context={state,project:'demo',repo};
 const service=createBaselines(context);
 const input={sourceSha,route:'/?view=factory',scene:'工厂'};
 const stage=(images=pair(),extra={})=>service('baseline.stage',{...input,images,...extra},capturer);
 await stage();
 await service('baseline.confirm',{id:'B1',revision:1},mgr);
 return {context,service,stage,input};
}
test('C34 C37 approved pairs survive a restart and rollback keeps both receipts',async t=>{
 const {context,service,stage}=await setup(t);
 const second=await stage(pair(1));
 assert.equal(second.active,'B1');
 const preview=await service('baseline.preview',{id:'B2'});
 assert.match(preview.preview.light,/^data:image\/png;base64,/);
 assert.equal(preview.active,'B1');
 await service('baseline.confirm',{id:'B2',revision:second.revision},mgr);
 const reload=createBaselines(context);
 const read=await reload('baseline.list',{},mgr);
 assert.equal(read.active,'B2');
 assert.equal(read.previous,'B1');
 assert.equal(read.history.at(-1).actor,'owner');
 assert.equal(JSON.stringify(read).includes('base64'),false);
 const back=await reload('baseline.restore',{id:'B1',revision:read.revision},mgr);
 assert.equal(back.active,'B1');assert.equal(back.previous,'B2');
 assert.deepEqual(back.history.map(x=>x.id),['B1','B2','B1']);
 assert.equal((await createBaselines({...context,project:'other'})('baseline.list')).active,null);
});
test('C35 C38 missing, identical, or relabelled frames never replace the confirmed baseline',async t=>{
 const {service,stage}=await setup(t);
 for(const images of [[image(16,'dark')], [image(17,'light'),{...image(9,'light'),theme:'dark'}],
   [image(16,'dark'),image(16,'light')],[image(16,'dark'),{...image(220,'light'),png:encodePng(2,2,Buffer.alloc(16))}]]){
    const {revision,selected}=await stage(images);
    assert.ok(selected.issue);
    await assert.rejects(service('baseline.confirm',{id:selected.id,revision},mgr));
    assert.equal((await service('baseline.list')).active,'B1');
 }
});
test('C36 read-only, forged roles and stale clients cannot change the active version',async t=>{
 const {service,stage,input}=await setup(t);
 const second=await stage(pair(1));
 await assert.rejects(service('baseline.stage',{...input,images:pair()},mgr),/权限/);
 await assert.rejects(service('baseline.confirm',{id:'B2',revision:second.revision,canManage:true}),/权限/);
 await assert.rejects(service('baseline.restore',{id:'B2',revision:second.revision},mgr),/历史/);
 await stage(pair(2));
 await assert.rejects(service('baseline.confirm',{id:'B2',revision:second.revision},mgr),/版本冲突/);
 assert.equal((await service('baseline.list')).active,'B1');
});
test('separate routes and measurement sizes cannot overwrite each other',async t=>{
 const {service,stage}=await setup(t);
 const b=await stage(pair(3).map(({theme,png})=>stamped(theme,png,'/?view=tests')),{route:'/?view=tests'});
 assert.equal(b.active,null);
 await service('baseline.confirm',{id:b.selected.id,revision:b.revision},mgr);
 assert.equal((await service('baseline.list',{id:'B1'})).active,'B1');
 assert.equal((await service('baseline.list',{id:'B2'})).active,'B2');
});

test('C34–C38 browser confirms, reopens and restores a real pair without overwriting a valid baseline',async t=>{
 const {service,stage}=await setup(t);
 await stage(pair(1));
 const browser=await require('../packages/verifier/playwright-collector').launchBrowser(require('playwright-core').chromium);
 t.after(()=>browser.close());
 const page=await browser.newPage({reducedMotion:'reduce'});
 page.setDefaultTimeout(4000);
 let access=mgr;
 const app=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:path.resolve(__dirname,'..'),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ThemeBaselines} from './web/src/components/ThemeBaselines.tsx';
    createRoot(document.querySelector('main')).render(<ThemeBaselines projectId="demo"/>);
 `},bundle:true,write:false}).outputFiles[0].text;
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/studio/project'){
     const {projectId,action,args}=route.request().postDataJSON();
     assert.equal(projectId,'demo');
     await route.fulfill({json:await service(action,args,access)});return;
   }
   await route.fulfill(url.pathname==='/app.js'?{contentType:'text/javascript',body:app}:
     {contentType:'text/html',body:'<main></main><script src="/app.js"></script>'});
 });
 await page.goto('http://localhost/');
 const el=k=>page.getByTestId('baseline.'+k),click=k=>el(k).click();
 const expect=(k,value)=>el(k).filter({hasText:value}).waitFor();
 await click('open');
 await expect('active','B1');
 assert.equal(await el('B2').getAttribute('aria-selected'),'false');
 await click('B2');await click('confirm');await expect('active','B2');
 await page.reload();await expect('dark','B2');await expect('light','B2');
 assert.equal(await el('B2').getAttribute('aria-selected'),'true');
 await click('restore');await click('confirm');await expect('active','B1');await expect('previous','B2');
 await page.addStyleTag({content:'.db-badge{display:inline-flex;gap:5px}'});
 await stage([image(16,'dark')]);await click('preview');
 await expect('missing','浅色');assert.equal(await el('missing').textContent(),'浅色');assert.ok(await el('confirm').isDisabled());
 await stage([image(16,'light'),{...image(222,'light'),theme:'dark'}]);await click('verify');
 await expect('error','缺少深色');assert.equal((await el('error').innerText()).replace(/\s+/g,' '),'缺少深色');assert.ok(await el('confirm').isDisabled());
 access={};await page.reload();await expect('access','只读');await expect('active','B1');
 assert.ok(await el('confirm').isDisabled());
});
test('a separate candidate compares against both immutable source images',async t=>{
 const {context,service,input}=await setup(t);
 const {history}=await service('baseline.list');
 const compare=(src,images,digest=history[0].digest)=>service('baseline.compare',
    {...input,sourceSha:src,images,digest,id:'B1'},capturer);
 await assert.rejects(compare(input.sourceSha,pair()),/同一/);
 await git(context.repo,['commit','--allow-empty','-qm','candidate']);
 const sha=await git(context.repo,['rev-parse','HEAD']);
 await assert.rejects(compare(sha,pair(),'wrong'),/版本冲突/);
 const pass=await compare(sha,pair());
 assert.equal(pass.status,'PASS');
 assert.deepEqual(pass.comparisons.map(c=>c.metrics.theme),['dark','light']);
 const fail=await compare(sha,[image(16,'dark'),image(70,'light')]);
 assert.equal(fail.status,'FAIL');
 assert.equal(fail.comparisons[1].status,'FAIL');
 assert.equal((await service('baseline.list')).versions.length,1);
});

test('approved project pair is immutable, requires both themes and excludes the candidate',async t=>{
 const {context,service,input}=await setup(t);
 const {themePin}=require('../delivery/verify/theme-baselines.cjs');
 const {digest}=(await service('baseline.list')).history.at(-1);
 const spec={mode:'visual',kind:'regression',themeBaseline:{id:'B1',digest},testId:'panel'};
 const config={...context,platform:'web',requiredChecks:['functional','day','night'],
   checks:{functional:{mode:'web'},day:{...spec,theme:'light'},night:{...spec,theme:'dark'}}};
 const read=()=>themePin(config,config.checks.day,'f'.repeat(40));
 assert.equal(read().sourceSha,input.sourceSha);
 assert.throws(()=>themePin(config,config.checks.day,input.sourceSha),/候选/);
 config.checks.night.theme='light';assert.throws(read);config.checks.night.theme='dark';
 config.checks.day.maxDiffPercent=4;assert.throws(read);delete config.checks.day.maxDiffPercent;
 const staged=await service('baseline.stage',{...input,images:pair(4)},capturer);
 const pin=read();
 config.checks.day.themeBaseline={id:'B2',digest};
 assert.throws(read);config.checks.day.themeBaseline=spec.themeBaseline;
 const next=await service('baseline.confirm',{id:'B2',revision:staged.revision},mgr);
 assert.throws(read);
 await service('baseline.restore',{id:'B1',revision:next.revision},mgr);
 assert.notDeepEqual(read(),pin);
});

test('approved project pair captures both live themes and independently rechecks current evidence',t=>exerciseMerge(t,false));
test('debug tolerance replays TDD, captures both themes and cannot reuse evidence after disabling',t=>exerciseMerge(t,true));
async function exerciseMerge(t,debug){
 const {context,service,input}=await setup(t);
 const {state,repo}=context;
 const {themePin}=require('../delivery/verify/theme-baselines.cjs');
 const {testing}=require('../delivery/testing.cjs');
 const {evaluate}=require('../delivery/merge-checks.cjs');
 const {VERSION,artifacts,revisionFor}=require('../delivery/protocol.cjs');
 // Independent design swatches, never copied from the tested application.
 const browser=await require('../packages/verifier/browser').launchBrowser(require('playwright-core').chromium);
 const frames=[];
 try{
   for(const theme of ['dark','light']){
     const n=theme==='dark'?16:220;
     const frame=stamped(theme,encodePng(640,400,Buffer.alloc(640*400*4,Buffer.from([n,n,n,255]))));
     frame.snapshot.browser=browser.version();
     Object.assign(frame.snapshot.before,{fixture:null,project:null});
     frames.push(frame);
   }
 }finally{await browser.close()}
 const staged=await service('baseline.stage',{...input,images:frames},capturer);
 const {history}=await service('baseline.confirm',{id:'B2',revision:staged.revision},mgr);
 const {digest}=history.at(-1);
 const spec={mode:'visual',kind:'regression',themeBaseline:{id:'B2',digest},testId:'panel'};
 if(debug)spec.themeBaseline.debugMaxDiffPercent=10;
 const config={...context,platform:'web',requiredChecks:['functional','day','night'],checks:{
   functional:{mode:'web',origin:'http://127.0.0.1:0',start:['node','site.cjs','{port}'],stepTimeoutMs:700},
   day:{...spec,theme:'light'},night:{...spec,theme:'dark'}}};
 fs.writeFileSync(path.join(repo,'site.cjs'),"require('node:http').createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(require('fs').readFileSync('index.html'))}).listen(+process.argv[2],'127.0.0.1')");
 async function page(text){
   fs.writeFileSync(path.join(repo,'index.html'),`<!doctype html><style>body{margin:0;background:#dcdcdc;color-scheme:light}${debug?'body:after{content:"";position:fixed;inset:95% 0 0;background:red}':''}@media(prefers-color-scheme:dark){body{background:#101010;color-scheme:dark}}</style><main data-testid="panel" style="height:100vh" data-visual-state="summary">${text}</main><script>document.querySelector('main').dataset.appearance=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'</script>`);
   await git(repo,['add','.']);await git(repo,['commit','-qm',text]);return git(repo,['rev-parse','HEAD']);
 }
 const baseSha=await page('old'),candidateSha=await page('new');
 const baseline={baseSha,tasks:[{id:'T1',paths:['index.html']}],cases:[
   {id:'label',check:'functional',owner:'T1',expected:'new',steps:[{action:'text',testId:'panel',value:'new'}]}]};
 const store=artifacts(path.join(state,'proof'));
 const perform=testing(config,path.join(state,'test'),store);
 const launch=t.mock.method(require('playwright-core').chromium,'launch');
 const visualBaselines=Object.fromEntries(['day','night'].map(k=>[k,themePin(config,config.checks[k],candidateSha)]));
 const run={baseline,candidateSha,visualBaselines,id:'demo',project:'demo',revision:revisionFor(baseline),platform:'web',
   requiredChecks:config.requiredChecks,mergeVerification:true,planHash:revisionFor(visualBaselines),round:1,stageAttempts:[]};
 for(const red of [true,false]){
   const key=red?'red':'green',stage=red?'tdd-red':'test',sha=red?baseSha:candidateSha;
   const previous=launch.mock.callCount();
   const result=await perform({version:VERSION,jobKey:key,project:'demo',runId:run.id,operation:stage,revision:run.revision,
     baseSha,candidateSha:sha,platform:'web',cases:baseline.cases,checks:red?['functional']:config.requiredChecks,
     mergeVerification:{stage:key,round:1,planHash:run.planHash}},{key,signal:AbortSignal.timeout(30000)});
   assert.equal(result.status,red?'FAIL':'PASS',JSON.stringify(result.checks.map(c=>c.summary)));
   const browsers=(await Promise.allSettled(launch.mock.calls.slice(previous).map(call=>call.result)))
     .filter(attempt=>attempt.status==='fulfilled').map(attempt=>attempt.value);
   assert.equal(browsers.length,1,'one browser for the candidate, including both theme checks');
   assert.equal(browsers[0].isConnected(),false,'a completed job must release its browser');
   run.stageAttempts.push({stage,jobId:key,status:result.status,round:1,candidateSha:sha,result});
   if(!red)run.evidence=result.checks;
 }
 const review=()=>evaluate(config,run,store);
 assert.equal(review().eligible,true,JSON.stringify(review()));
 assert.equal(review().visual.comparisons.length,2);
 if(debug){
   assert.equal(review().tdd.status,'PASS');
   assert.ok(review().visual.comparisons.every(c=>c.diffPercent>4&&c.maxDiffPercent===10));
   delete spec.themeBaseline.debugMaxDiffPercent;
   assert.equal(review().eligible,false);
   spec.themeBaseline.debugMaxDiffPercent=10;
 }
 const dark=run.evidence.find(c=>c.check==='night');
 const file=path.join(state,'proof',dark.images.diff.sha256),diff=fs.readFileSync(file);
 fs.rmSync(file);
 assert.equal(review().eligible,false);
 fs.writeFileSync(file,diff);
 assert.equal(review().eligible,true);
 const next=await service('baseline.stage',{...input,images:frames},capturer);
 await service('baseline.confirm',{id:'B3',revision:next.revision},mgr);
 assert.equal(review().visual.status,'FAIL');
 assert.equal(review().eligible,false);
}

test('debug tolerance belongs to an approved pair and is measured independently per theme',async t=>{
 const {context,service,input}=await setup(t);
 const {themePin}=require('../delivery/verify/theme-baselines.cjs');
 const workflow=require('../delivery/workflow-config.cjs');
 const frame=(theme,changed=0)=>{
   const pixels=Buffer.alloc(100*100*4,255),shade=theme==='dark'?0:255;
   for(let i=0;i<10000;i++)pixels.fill(i<changed?255-shade:shade,i*4,i*4+3);
   return stamped(theme,encodePng(100,100,pixels));
 };
 const {revision}=await service('baseline.stage',{...input,images:[frame('dark'),frame('light')]},capturer);
 const {history}=await service('baseline.confirm',{id:'B2',revision},mgr);
 const {digest}=history.at(-1);
 const spec=theme=>({mode:'visual',kind:'regression',theme,testId:'panel',themeBaseline:{id:'B2',digest}});
 const config={...context,platform:'web',requiredChecks:['functional','day','night'],
   checks:{functional:{mode:'web'},day:spec('light'),night:spec('dark')}};
 await git(context.repo,['commit','--allow-empty','-qm','candidate']);
 const sourceSha=await git(context.repo,['rev-parse','HEAD']);
 const read=(cfg=config)=>themePin(cfg,cfg.checks.day,sourceSha);
 const check=(host,n)=>host('baseline.compare',{...input,sourceSha,id:'B2',digest,debugMaxDiffPercent:10,
   maxDiffPercent:10,images:[frame('light',1000),frame('dark',n)]},capturer);
 assert.equal(read().maxDiffPercent,0.5);
 assert.equal((await check(service,1000)).status,'FAIL');
 config.checks.day.themeBaseline.debugMaxDiffPercent=10;
 assert.throws(()=>read());
 for(const invalid of ['10',true,0,10.01,100,null]){
   config.checks.night.themeBaseline.debugMaxDiffPercent=config.checks.day.themeBaseline.debugMaxDiffPercent=invalid;
   assert.throws(()=>read());
 }
 config.checks.night.themeBaseline.debugMaxDiffPercent=config.checks.day.themeBaseline.debugMaxDiffPercent=10;
 assert.equal(read().maxDiffPercent,10);
 assert.equal(read().criticalDiffPercent,0.2);
 assert.equal(read(workflow.apply(config,workflow.resolve())).maxDiffPercent,10);
 config.checks.day.maxDiffPercent=0.1;
 assert.throws(()=>workflow.apply(config,workflow.resolve({testing:{visual:{overrides:{day:{maxDiffPercent:10}}}}})));
 delete config.checks.day.maxDiffPercent;
 assert.throws(()=>workflow.resolve({testing:{visual:{overrides:{day:{themeBaseline:{debugMaxDiffPercent:10}}}}}}));
 config.checks.night.pixelThreshold=0.5;assert.throws(()=>read());delete config.checks.night.pixelThreshold;
 config.checks.night.maxDiffPercent=11;assert.throws(()=>read());delete config.checks.night.maxDiffPercent;
 const host=createBaselines({ ...context,config });
 const boundary=await check(host,1000);
 assert.equal(boundary.status,'PASS');
 assert.deepEqual(boundary.comparisons.map(c=>[c.metrics.diffPercent,c.metrics.maxDiffPercent]),[[10,10],[10,10]]);
 assert.ok(boundary.comparisons.every(c=>c.images.diff.sha256));
 const over=await check(host,1001);
 assert.equal(over.status,'FAIL');
 assert.deepEqual(over.comparisons.map(c=>c.status),['FAIL','PASS']);
 assert.equal((await service('baseline.list')).active,'B2');
});
