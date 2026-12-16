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
function watch(page,test,log) {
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
