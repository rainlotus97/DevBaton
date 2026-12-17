'use strict';
const path=require('node:path');
function probe(spec,context) {
  const log=[];
  const active=spec.start?.[0]==='node' && spec.start[1]==='delivery/examples/independent-pilot.cjs';
  if(!active)return {command:spec.start,context};
  let pending='';
  function onStdout(data){
    pending+=data.toString();
    const rows=pending.split('\n');pending=rows.pop().slice(-2048);
    for(const row of rows) if(row.startsWith('DB_OBS ')&&row.length<2048&&log.length<24){
      try{log.push(JSON.parse(row.slice(7)));}catch{}
    }
  }
  return {command:['node','--require',path.resolve(__dirname,'examples/pilot-observer.cjs'),...spec.start.slice(1)],
    context:{...context,onStdout},log};
}
// The pilot has a read-only historical run. Inspect it in a second tab so
// supplemental clicks never change the page, sequence or assertions under test.
async function inspectStages(page,artifacts) {
  const observer=await page.context().browser().newPage({serviceWorkers:'block'});
  observer.setDefaultTimeout(5000);
  try {
    const location=new URL(page.url());
    await observer.route('**/*',route=>new URL(route.request().url()).origin===location.origin?route.continue():route.abort());
    await observer.goto(location.href,{waitUntil:'domcontentloaded'});
    const entry=observer.getByText('历史回放 · 验收前',{exact:true}).first();
    await entry.click();
    const result={fixture:await entry.innerText(),page:'workspace.plan',observations:[]};
    for(const key of ['quality','test','review']){
      const button=observer.locator('[data-stage="'+key+'"]:visible');
      await button.click();
      const detail=observer.getByTestId('stage.detail.'+key);
      await detail.waitFor({state:'visible'});
      const rows=detail.locator('article:visible > strong');
      await rows.first().waitFor({state:'visible'});
      const values=await rows.allInnerTexts();
      const checks=observer.locator('.wb-details:visible > .wb-card-head:visible');
      await checks.first().waitFor({state:'visible'});
      const evidence=await checks.allInnerTexts();
      if(await button.getAttribute('aria-expanded')!=='true'||!values.length||!evidence.length)
        throw Error('未读到展开阶段的检查明细 '+key);
      const screenshot=artifacts.put('image/png',await observer.screenshot({scale:'css'}));
      result.observations.push({clicked:key,visiblePanel:'stage.detail.'+key,
        rows:values.slice(0,8).map(s=>s.slice(0,100)),screenshot});
      result.visibleChecks=evidence.slice(0,10).map(s=>s.slice(0,100));
    }
    return result;
  } finally {await observer.close();}
}
function watch(page,test,log,artifacts) {
  if(!log)return;
  const ids=new Set(test.steps.map(s=>s.testId));
  const extra={};
  const snapshots=[];
  if(ids.has('run.attemptCount')||ids.has('run.actualModel')){
    page.on('response',response=>{
      try{
        if(!response.url().endsWith('/mcp') || response.request().postDataJSON()?.params?.name!=='run_status')return;
        snapshots.push(response.json().then(data=>{
          const run=data.result.structuredContent;
          return {paused:run.paused,attempts:run.modelAttempts?.map(({provider,model,status,reason})=>({provider,model,status,reason})),
            allAttempts:Object.values(run.units).flatMap(u=>u.attempts.map(a=>a.result?.status))};
        }).catch(()=>undefined));
      }catch{}
    });
  }
  async function visible(id) {
    const item=page.getByTestId(id);
    if(await item.isVisible()) extra[id]=(await item.innerText()).trim().slice(0,220);
  }
  return {
    async step(id){
      if(id==='workspace.plan' && ids.has('workspace.tests') && !extra.stageInspection)
        extra.stageInspection=await inspectStages(page,artifacts).catch(error=>({unavailable:error.message.slice(0,200)}));
      if(id==='workspace.tests' && extra.stageInspection)
        extra.visibleTestCenter=(await page.getByTestId(id).innerText()).trim().slice(0,220);
      if(['models.planner.options','release.owner','run.actualModel'].includes(id))await visible(id);
    },
    async end(){
      if(ids.has('models.qa.model'))await visible('models.qa.provider.trigger');
      if(ids.has('release.mode')){await visible('release.state');extra.localGitHub=log.filter(x=>x.draft!==undefined);}
      if(ids.has('release.owner'))extra.localGit=log.filter(x=>x.originalAuthor||x.commitAuthor);
      if(ids.has('release.mergeCount')){await visible('release.mode');extra.localGitHub=log.filter(x=>x.reviewed||x.checks||x.merged);}
      if(snapshots.length)extra.runStatus=(await Promise.all(snapshots)).filter(Boolean).at(-1);
      return Object.keys(extra).length?extra:undefined;
    }
  };
}
module.exports={probe,watch};
