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
    // The fixture contains status labels without independent receipts.
    // Compare the actual UI to that input, never to the live project's gate.
    const input=require('./examples/round-history.json').checks;
    const result={fixture:await entry.innerText(),page:'workspace.plan',observations:[],
      sourceChecks:input.map(row=>({check:row.check,status:row.status,
        ...(['qa','review'].includes(row.check)&&{hasFreshReceipt:!!row.agent&&row.context?.mode==='fresh'})}))};
    for(const key of ['quality','test','review']){
      const button=observer.locator('[data-stage="'+key+'"]:visible');
      await button.click();
      const detail=observer.getByTestId('stage.detail.'+key);
      await detail.waitFor({state:'visible'});
      const rows=detail.locator('article:visible > strong');
      await rows.first().waitFor({state:'visible'});
      const values=await rows.allInnerTexts();
      const keys=await rows.evaluateAll(items=>items.map(el=>el.dataset.check));
      const checks=observer.locator('.wb-details:visible > .wb-card-head:visible');
      await checks.first().waitFor({state:'visible'});
      const evidence=await checks.allInnerTexts();
      if(await button.getAttribute('aria-expanded')!=='true'||!values.length||!evidence.length)
        throw Error('未读到展开阶段的检查明细 '+key);
      const screenshot=artifacts.put('image/png',await observer.screenshot({scale:'css'}));
      result.observations.push({clicked:key,visiblePanel:'stage.detail.'+key,
        keys:keys.slice(0,8),rows:values.slice(0,8).map(s=>s.slice(0,100)),screenshot});
      result.visibleChecks=evidence.slice(0,10).map(s=>s.slice(0,100));
    }
    const titles=result.observations.flatMap(o=>o.rows.map((title,i)=>({title,key:o.keys[i]})));
    result.differences=result.sourceChecks.filter(row=>{
      const matches=titles.filter(item=>item.key===row.check).map(item=>item.title);
      if(matches.length!==1)return true;
      if(row.hasFreshReceipt===false)return !/仅自报|Unverified self-report/.test(matches[0]);
      return row.status!=='PASS'||!/(通过|Passed|PASS)$/.test(matches[0]);
    }).map(row=>row.check);
    return result;
  } finally {await observer.close();}
}
// Independent oracle for the two checked-in page-cases.json scenarios.
// Never compute expectations with the production coverage algorithm.
async function inspectCoverage(page,artifacts) {
  const rows=[];
  for(const [key,value,label] of [['unique',2,'不同脚本'],['assertions',7,'值与状态断言'],
      ['negative',1,'异常用例'],['weak',0,'待补结果']]){
    const testId='tests.coverage.'+key;
    const target=page.getByTestId(testId);
    await target.waitFor({state:'visible',timeout:5000});
    const observed=(await target.innerText()).replace(/\s/g,'').slice(0,80);
    const expected=value+label;
    if(observed!==expected)throw Error(testId+' 预期 '+expected+'，实测 '+observed);
    rows.push({testId,visible:true,expected,observed});
  }
  return {fixture:'save-and-reopen + stale-save-protected',rows,
    screenshot:artifacts.put('image/png',await page.screenshot({scale:'css'}))};
}
function watch(page,test,log,artifacts) {
  if(!log)return;
  const ids=new Set(test.steps.map(s=>s.testId));
  const extra={};
  const snapshots=[];
  const offset=log.length;
  // Capture observable state transitions without adding clicks or altering the approved assertions.
  async function archiveState(after){
    const count=page.getByTestId('archive.fixture.count');
    const undo=page.getByTestId('archive.restore');
    if(after==='nav.archive')await page.getByTestId('archive.fixture.hide').waitFor({timeout:4500});
    else await undo.waitFor({state:after==='archive.restore'?'hidden':'visible',timeout:4500});
    const state=await count.evaluate(el=>({visibleCount:el.textContent,
      visibleIDs:[...document.querySelectorAll('.db-nav-card[data-key]')].filter(e=>e.getClientRects().length)
        .slice(0,12).map(e=>e.dataset.key)}));
    (extra.archiveChanges??=[]).push({after,...state,canUndo:await undo.isVisible()});
  }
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
      if(id==='tests.coverage.title' && ids.has('tests.assets') &&
          new URL(page.url()).searchParams.get('projectId')==='devbaton')
        extra.coverageInspection=await inspectCoverage(page,artifacts);
      if(ids.has('archive.fixture.hide') && ['nav.archive','archive.fixture.hide','archive.restore'].includes(id))
        await archiveState(id).catch(()=>{extra.archiveObservationIncomplete=true});
      if(id==='workspace.plan' && ids.has('workspace.tests') && !extra.stageInspection)
        extra.stageInspection=await inspectStages(page,artifacts).catch(error=>({unavailable:error.message.slice(0,200)}));
      if(id==='workspace.tests' && extra.stageInspection){
        const view=page.getByTestId(id);
        const gates=view.locator('.db-gate-bar');
        const cases=view.locator('.wb-case-item > summary');
        await cases.first().waitFor({timeout:5000,state:'visible'}).catch(()=>{});
        extra.testCenter={source:'isolated pilot draft (separate from historical run)',
          draft:await view.locator('.wb-card-head select').first().inputValue({timeout:1500}).catch(()=>null),
          visibleGate:await gates.innerText({timeout:1500}).catch(()=>null),
          visibleCases:await cases.allInnerTexts()};
      }
      if(['models.planner.options','release.owner','run.actualModel'].includes(id))await visible(id);
    },
    async end(){
      // Probe only the disposable pilot after the signed sequence. No click,
      // actual name, screenshot of entered values or network write is needed.
      if(ids.has('trash.fixture.cleanup')&&ids.has('trash.confirm')){
        const input=page.getByTestId('trash.projectName');
        const confirm=page.getByTestId('trash.confirm');
        try{
          const expected=await input.getAttribute('placeholder',{timeout:1500});
          if(!expected)throw Error('Missing project name');
          const initial=await input.inputValue();
          const samples=[];
          const read=async phase=>{
            const value=await input.inputValue();
            samples.push({phase,nonempty:!!value,exactMatch:value===expected,
              enabled:await confirm.isEnabled(),visible:await confirm.isVisible()});
          };
          await read('at final assertion');
          for(const [phase,value] of [['wrong',expected+'-x'],['exact',expected],['wrong again',expected+'-x']]){
            await input.fill(value,{timeout:1500});
            await read(phase);
          }
          await input.fill(initial,{timeout:1500});
          extra.nameConfirmation={control:'trash.confirm',samples};
        }catch{extra.nameConfirmation={unavailable:true}}
      }
      const calls=log.slice(offset).filter(item=>item.evidenceAction);
      if(calls.length)extra.isolatedService=calls;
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
