#!/usr/bin/env node
'use strict';
// Run against a clean worktree. Keep the approved object, exact steps and timeout
// intact. One local origin per batch keeps the 600 s process lifetime bounded.
// This audit never authorizes publication or substitutes for runner evidence.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {artifacts,revisionFor}=require('../delivery/protocol.cjs');
const {webCases}=require('../delivery/testing.cjs');
const {checkedTrace}=require('../delivery/blackbox.cjs');
function check(value,message){if(!value)throw Error(message)}
function git(...args){return execFileSync('git',args,{encoding:'utf8'}).trim()}
function split(cases,size){
 const batches=[];
 for(let i=0;i<cases.length;i+=size)batches.push(cases.slice(i,i+size));
 return batches;
}
// Prime persisted user state through actual controls in a previous tab.
// An empty profile cannot exercise selection recovery or a later deletion.
function factoryInputs(scene,context){
 const inputs={viewport:{width:1440,height:900}};
 if(scene==='C17')inputs.reducedMotion='reduce';
 if(['C11','C13','C65','C66'].includes(scene))inputs.prepare=async(page,origin)=>{
   await page.goto(origin+'?view=factory&projectId=devbaton');
   const q=id=>page.getByTestId(id);
   if(scene==='C66')await q('filter.running').click();
   const task=scene==='C65'?'A':scene==='C66'?'B':'K';
   await q('task.'+task).click();
   await q('task.selected').filter({hasText:task}).waitFor({state:'attached'});
   if(scene==='C13'){
     await q('lane.next').click();
     await q('lane.page').filter({hasText:'2/4'}).waitFor({state:'attached'});
   }
   await page.waitForFunction(id=>document.querySelector('[data-testid="task.'+id+'"]')?.getAttribute('aria-selected')==='true',task);
 };
 if(['C10','C17','C66'].includes(scene)){
   let pid;
   context.onSpawn=value=>{pid=value};
   inputs.advance=()=>{
     check(process.platform!=='win32'&&pid,'Scheduled fixture input unavailable');
     process.kill(pid,'SIGUSR2');
   };
 }
 return inputs;
}
async function measure({draft,output,mode,workers=2,stepTimeoutMs=12000,pairs,selection}){
 check(['red','candidate'].includes(mode),'Choose red or candidate');
 check([1,2,3,4].includes(workers),'Invalid concurrency');
 check(Number.isSafeInteger(stepTimeoutMs)&&stepTimeoutMs>=1000&&stepTimeoutMs<=30000,'Invalid step timeout');
 const sha=git('rev-parse','HEAD'),cwd=process.cwd();
 const assertClean=()=>check(git('rev-parse','HEAD')===sha&&!git('status','--porcelain'),'Worktree changed during measurement');
 assertClean();
 check(draft.platform==='web'&&/^[0-9a-f]{40}$/.test(draft.baseSha),'Missing Web baseline');
 check(git('merge-base',draft.baseSha,sha)===draft.baseSha&&((mode==='red')===(sha===draft.baseSha)),'Unrelated revision');
 check(draft.cases.length&&draft.cases.every(c=>c.check==='functional')&&
  new Set(draft.cases.map(c=>c.id)).size===draft.cases.length,'Only complete, unique functional suites are supported');
 check(!fs.existsSync(output),'Choose a new evidence directory');
 fs.mkdirSync(output,{recursive:true});
 const plan=revisionFor(draft);
 // A partial replay stays attached to the full original revision. It can
 // never stand in for a complete project run.
 const selected=selection?draft.cases.filter(c=>selection.includes(c.id)):draft.cases;
 check(selected.length>0&&(!selection||selection.length===selected.length),'Invalid case selection');
 const themed=c=>pairs&&/^C3[4-8]$/.test(c.id);
 const scene=c=>mode==='candidate'&&['C01','C02','C10','C11','C12','C13','C17','C62','C63','C65','C66'].includes(c.id);
 // Discussion state lives on the host, independently of browser profiles.
 // A sent message, cancelled turn or draft may not bleed into the next case.
 const discussion=c=>/^C(0[789]|1[689]|2[0-5])$/.test(c.id);
 const batches=split(selected.filter(c=>!themed(c)&&!scene(c)&&!discussion(c)),Math.max(1,Math.min(10,Math.floor(120000/stepTimeoutMs))));
 for(const c of selected.filter(c=>themed(c)||scene(c)||discussion(c)))batches.push([c]);
 check(!pairs||JSON.parse(fs.readFileSync(pairs[0]+'-themes.json')).sourceSha===draft.baseSha,'Reference revision mismatch');
 const jobs=batches.map((cases,i)=>({cases,i}));
 const results=new Map();
 async function worker(){
  while(jobs.length){
   const {cases,i}=jobs.shift();
   const store=artifacts(path.join(output,'artifacts',String(i)));
   const spec={mode:'web',origin:'http://127.0.0.1:0',start:['node','delivery/examples/independent-pilot.cjs','{port}'],
     stepTimeoutMs,navigationTimeoutMs:15000};
   if(scene(cases[0]))spec.start.push(cases[0].id);
   if(themed(cases[0])){
    check(mode==='candidate','Reference scenarios need candidate frames');
    spec.start=['node','scripts/focus-acceptance.cjs','--pair-host','{port}',cases[0].id,...pairs];
   }
   const context={signal:AbortSignal.timeout(590000),cwd,candidateSha:sha,tddBaseline:mode==='red',
     evidence:{screenshots:'all',recording:'off',screenshotUnavailable:'allow_verified_controls'}};
   let report;
   try{
    const fixture=scene(cases[0])?factoryInputs(cases[0].id,context):undefined;
    const raw=await webCases(spec,cases,context,store,fixture);
    report={...raw,cases:cases.map(c=>{
      const item=raw.cases.find(r=>r.id===c.id);
      if(!item)return {id:c.id,status:'BLOCK',summary:'没有返回此用例'};
      try{checkedTrace(c,item,'web',store,sha,mode==='red'&&item.status==='FAIL');
        return {...item,traceVerified:true}}
      catch(e){return {...item,traceVerified:false,traceError:e.message}}
    })};
   }catch(e){
    report={status:'BLOCK',cases:cases.map(c=>({id:c.id,status:'BLOCK',summary:e.message}))};
   }
   assertClean();
   fs.writeFileSync(path.join(output,'batch-'+i+'.json'),JSON.stringify({sha,plan,spec,...report},null,2));
   for(const row of report.cases)results.set(row.id,{...row,batch:i});
   console.log('batch',i,'passed',report.cases.filter(r=>r.status==='PASS'&&r.traceVerified).map(r=>r.id).join(','));
  }
 }
 await Promise.all(Array.from({length:workers},worker));
 assertClean();
 const cases=selected.map(c=>{
  const r=results.get(c.id);
  const verified=r.status==='PASS'&&r.traceVerified;
  return {id:c.id,owner:c.owner,title:c.title||c.expected,precondition:c.precondition,batch:r.batch,
    status:r.status==='PASS'&&!verified?'BLOCK':r.status,traceVerified:!!r.traceVerified,
    reason:r.summary||r.traceError,category:r.category};
 });
 const passed=cases.filter(r=>r.status==='PASS').length;
 const summary={mode,sha,baseSha:draft.baseSha,plan,passed,total:cases.length,...(selection?{partial:true,selection}:{}),cases};
 fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(summary,null,2));
 return summary;
}
// C34–38 need mutually exclusive data, so each gets a new temporary registry.
// Only the disposable fixture's initial state is seeded. Confirmation under test
// runs through the normal page and cannot edit the source project's registry.
async function pairHost(port,scenario,before,after){
 const {start}=require('../delivery/examples/independent-pilot.cjs');
 const {createBaselines}=require('../delivery/verify/theme-baselines.cjs');
 check(/^C3[4-8]$/.test(scenario),'Unknown reference scenario');
 function read(prefix){
   const meta=JSON.parse(fs.readFileSync(prefix+'-themes.json'));
   const images=['dark','light'].map(theme=>{
     const row=meta.images.find(i=>i.theme===theme);
     check(row?.observedTheme===theme,'Unverified input theme');
     return {...row,png:fs.readFileSync(prefix+'-'+theme+'.png')};
   });
   return {...meta,images};
 }
 const base=read(before),candidate=read(after);
 check(base.sourceSha!==candidate.sourceSha&&candidate.sourceSha===git('rev-parse','HEAD'),'Unrelated candidate');
 await start(Number(port),'',undefined,{manageBaselines:scenario!=='C36',async prepare({state,project}){
   const manager=createBaselines({project,state,repo:process.cwd()});
   const actor={actor:'isolated-setup',canStage:true,canManage:true};
   async function stage(input,active){
     const row=await manager('baseline.stage',input,actor);
     if(active)await manager('baseline.confirm',{revision:row.revision,id:row.selected.id},actor);
   }
   await stage(base,true);
   if(scenario==='C35')candidate.images=candidate.images.slice(0,1);
   if(scenario==='C38')candidate.images[0]={...candidate.images[1],theme:'dark'};
   if(scenario!=='C36')await stage(candidate,scenario==='C37');
 }});
}
module.exports={measure,split};
if(require.main===module&&process.argv[2]==='--pair-host'){
 pairHost(...process.argv.slice(3)).catch(error=>{console.error(error);process.exitCode=1});
}else if(require.main===module){
 const [, ,file,output,mode,workers,base,candidate]=process.argv;
 const pairs=base&&candidate?[path.resolve(base),path.resolve(candidate)]:undefined;
 if(!file||!output)throw Error('node scripts/focus-acceptance.cjs draft.json NEW_OUTPUT_DIR candidate|red [1-4] [PINNED_PREFIX CANDIDATE_PREFIX]');
 const input=JSON.parse(fs.readFileSync(file));
 measure({draft:input.draft||input,output:path.resolve(output),mode,pairs,workers:Number(workers||2)}).then(r=>{
  console.log(r.sha,r.passed+'/'+r.total);
  if(r.passed!==r.total)process.exitCode=1;
 }).catch(error=>{console.error(error);process.exitCode=1});
}
