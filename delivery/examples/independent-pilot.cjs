'use strict';
// Local acceptance target. The actual panel and desktop talk to isolated projects.
// Historical evidence is read-only. This host has no access to a publishing account.
const {once}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {serve,tool,record}=require('../mcp.cjs');
const {panel}=require('../panel.cjs');
const {bridge}=require('../desktop.cjs');
const workspaceKey='1'.repeat(64);
const project='devbaton';
function roundHistory(){
  const {round,draftVersion,stageAttempts,checks,events}=require('./round-history.json');
  const previousFailures=stageAttempts.filter(s=>s.status==='FAIL').length;
  return {id:'round2',revision:'history-v1',title:'历史回放 · 验收前',project,platform:'web',profile:'local',
    draftVersion,round,phase:'awaiting_acceptance',events,stageAttempts:stageAttempts.map(s=>({...s,result:s.result||{}})),units:{},tasks:[],order:[],jobs:{},
    policy:{concurrency:1,maxAttempts:32,maxRepairs:3},attempts:stageAttempts.length,
    requiredChecks:checks.map(x=>x.check),evidence:checks,
    acceptance:{round,requirementVersion:draftVersion,actions:[],previousFailures,checks,cases:[],behaviors:[]}};
}
// Optional named scenes use their own project pair. Advance a pending event
// before the operator refreshes via close.advance() or SIGUSR2 on the CLI.
// The seed capability is passed only by a trusted in-process test driver.
async function start(port,selection='ab,cf,e',scene=process.env.DEVBATON_PILOT_SCENE,seed){
  const focus=scene?require('../../tests/focus-fixtures.cjs').factoryScene(scene,project):null;
  const loaded={}, runs=focus?.runs||{round2:roundHistory()};
  const config={project,platform:'web',profile:'local',agents:{dev:{},D:{},qa:{},review:{}},requiredChecks:['build','functional','qa','review']};
  const info={...config,workspaceKey,hasPlanning:true,baseSha:'2'.repeat(40),hasTestIds:false,agents:Object.keys(config.agents),
    testChecks:['build','functional'],caseChecks:['functional'],checkModes:{build:'command',functional:'web'},
    defaultAgent:'dev',developmentAgents:['dev','D'],reviewAgent:'review',qaAgent:'qa',qaAgents:['qa'],reviewAgents:['review'],
    policy:{concurrency:2,maxAttempts:32,maxRepairs:3,maxMinutes:90,fallbackAgents:[]}};
  // Use the production eligibility and release rules, keeping the pilot queue
  // in memory. No real worker, repository or credentials in a browser fixture.
  const board=require('../workbench.cjs');
  const example={project,id:'preview',phase:'develop',settings:'preview',jobs:{},baseline:{
    title:'示例 · 组件交付',tasks:[{id:'demo',title:'实现告警卡片'},{id:'dependent',title:'接入告警数据',dependsOn:['demo']}]},
    units:Object.fromEntries(['demo','dependent'].map(id=>[id,{state:'READY',execution:{mode:'manual'}}]))};
  const handlers={
    project_usage:()=>{
      const data=require('../project-usage.cjs').ledger();
      for(const run of Object.values(runs)){
        for(const row of require('../context.cjs').promptHistory(run))data.add(row,row.at);
      }
      return {...data.report(),preview:true};
    },
    task_board:args=>{
      if(args.action==='list')return {cards:board.cards(example,'preview'),preview:true};
      if(args.action!=='start'||args.runId!==example.id)throw Error('无效的演示任务');
      const units=board.release(example,'preview',args);
      return {queued:true,units,preview:true};
    },
    project_info:()=>info, list_runs:()=>({runs:Object.values(runs)}),
    run_status:({runId})=>{if(!Object.hasOwn(runs,runId))throw Error('未知场景');return Object.values(loaded).find(f=>Object.hasOwn(f.runs||{},runId))?.runs[runId] || runs[runId]},
    list_components:()=>({bundles:[]}), list_drafts:()=>({drafts:[]}),list_briefs:()=>({briefs:[],planners:[]}),
    reassign:args=>loaded.cf.action('reassign',args),resume_run:args=>loaded.cf.action('resume_run',args)
  };
  if(focus)Object.assign(handlers,focus.handlers);
  else{
    for(const key of ['ab','cf','e']){
      if(!selection.split(',').includes(key))continue;
      const fixture=loaded[key]=await require('./accept-'+key+'.cjs').scenarios();
      Object.assign(runs,fixture.runs);Object.assign(handlers,fixture.handlers);
    }
    // The CLI observation already supplies a completed delivery. Seed a fallback
    // only for scenario sets without one. Never hide or rewrite captured runs.
    if(!Object.values(runs).some(r=>r.phase==='complete'&&!r.testOnly&&r.profile!=='candidate')){
      runs.archived={id:'archived',title:'历史归档 · 已完成',phase:'complete',project,profile:'local',
        platform:'web',jobs:{},units:{},evidence:[]};
    }
    // Isolated demonstration data, never submitted to the workflow runner.
    const scenario={project,platform:'web',jobs:{},units:{},evidence:[],candidateSha:info.baseSha};
    runs.proof={...scenario,id:'proof',profile:'local',phase:'review',paused:true,reason:'REVIEW',
      title:'补证演练 · 版本与去重',canSupplement:true,caseExpectations:[{id:'demo',expected:'查看功能检查结果'}]};
    for(const [id,sha] of [['current',info.baseSha],['older','1'.repeat(40)]]){
      runs[id]={...scenario,id,testOnly:true,phase:'complete',profile:'candidate',title:'演练 · 功能复测',candidateSha:sha};
    }
    handlers.review_evidence=({action,runId,candidateSha,caseId,sourceId})=>{
      const {validateSource,attach}=require('../review-evidence.cjs');
      const {revisionFor,requireThat}=require('../protocol.cjs');
      requireThat(runId==='proof' && action==='attach' && caseId==='demo' && candidateSha===info.baseSha &&
        ['current','older'].includes(sourceId),'模拟预览只支持关联演练记录');
      const run=runs.proof;
      const trace=phase=>require('node:diagnostics_channel').channel('devbaton.pilot.evidence').publish({
        action,phase,links:run.reviewSupplements?.length||0,queued:Object.keys(run.jobs).length});
      trace('before');
      try {
        validateSource(run,runs[sourceId]);
        const rows=[{expected:'模拟检查结果',steps:2}];
        const added=attach(run,{caseId,sourceId,rows,digest:revisionFor([caseId,candidateSha,rows])});
        return {added,count:run.reviewSupplements.length};
      } finally {trace('after')}
    };
  }
  const snapshot = run => ({...run,simulation:true});
  const drafts=handlers.list_drafts;
  handlers.list_drafts=async args=>{
    const list=await drafts(args);
    return {...list,drafts:list.drafts.map(snapshot)};
  };
  handlers.list_runs=()=>({runs:Object.values(runs).map(snapshot)});
  const status=handlers.run_status;
  handlers.run_status=async args=>snapshot(await status(args));
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-pilot-'));
  // Use the real config reader against the temporary project. Never expose
  // the user's registration, credentials or settings to a candidate frame.
  handlers.workflow_settings=()=>require('../workflow-config.cjs').manage({repo:temp});
  const library = new (require('node:sqlite').DatabaseSync)(':memory:');
  handlers.test_assets=args=>require('../verify/assets.cjs').manage(library,config,args);
  // Exercise the same import and analysis paths as a real project. Keep
  // the second project empty so cross-project leaks remain observable.
  handlers.test_assets({action:'save',revision:0,suite:require('./demo/page-cases.json')});
  const tools=Object.fromEntries(Object.entries(handlers).map(([name,fn])=>[name,tool(name,record,fn)]));
  const server=serve('isolated-devbaton',tools,{port:0,workspaceKey,panel:panel(config,loaded.ab?.listenBrief)});
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const projects=[project,focus?'B':'order'].map(id=>({id,label:id,profile:'local',online:true,defaultPreview:id===project}));
  // Preview-created projects have their own lifetime and cannot see the
  // user's registry. The two fixture projects remain read-only for storage.
  const file=path.join(temp,'projects.json');
  fs.writeFileSync(file,'{"projects":[]}');
  const local=require('../desktop/projects.cjs').projects(file);
  const trash=local.manage({action:'create',label:'回收确认示例'}).project;
  local.recycle({action:'remove',projectId:trash.id,confirm:trash.label});
  await seed?.prepare?.({state:local.root,project});
  focus?.seed(local.root);
  let peer,peerServer;
  if(focus){
    const id='B';
    const other={...info,project:id,workspaceKey:'9'.repeat(64)};
    const read={project_info:()=>other,list_runs:()=>({runs:[]}),list_components:handlers.list_components,
      list_briefs:handlers.list_briefs,list_drafts:handlers.list_drafts};
    const peerTools=Object.fromEntries(Object.entries(read).map(([name,fn])=>[name,tool(name,record,fn)]));
    peerServer=serve('isolated-peer',peerTools,{port:0,workspaceKey:other.workspaceKey,panel:panel({...config,project:id})});
    await once(peerServer,'listening');
    peer={info:other,base:'http://127.0.0.1:'+peerServer.address().port,call:async name=>{
      if(!Object.hasOwn(read,name))throw Error('No data for this isolated project');
      return read[name]();
    }};
  }
  const desktop=bridge({
    previewProject:project,previewBaselines:seed?.manageBaselines,
    bindings:{list:()=>[],automatic:()=>[],set(){throw Error('模拟预览不修改本机目录绑定');}},
    root:local.root,scope:local.scope,manage:local.manage,recycle:local.recycle,isInbox:local.isInbox,
    list:async only=>[...projects.filter(p=>!only||p.id===only),...await local.list(only)].map(p=>({...p,preview:true})),
    async resolve(id){
      const item=projects.find(p=>p.id===id);
      if(!item)return local.resolve(id);
      if(peer&&id!==project)return {...item,preview:true,...peer};
      return {...item,preview:true,base,info:{...info,modelPolicyFile:loaded.ab?.modelPolicyFile(id)},call:async(name,args)=>name==='test_assets' ? require('../verify/assets.cjs').manage(library,{...config,project:id},args||{}) : handlers[name](args||{})};
    },
    tasks:{call:(p,args)=>p.info.profile==='inbox'?local.tasks.call(p,args):focus?focus.task(p.id,args):{items:[],total:0}}
  },port);
  await once(desktop,'listening');
  const close=async()=>{library.close();for(const s of [desktop,server,peerServer].filter(Boolean)){s.close();s.closeAllConnections()}
    for(const f of Object.values(loaded))await f.close?.();
    fs.rmSync(temp,{recursive:true,force:true});};
  return Object.assign(close,{port:desktop.address().port,advance:focus?.advance});
}
if(require.main===module)start(Number(process.argv[2]),process.env.DB_SCENARIOS,process.argv[3]).then(close=>{
  if(close.advance){
    console.log('Factory fixture: http://127.0.0.1:'+close.port+'/?view=factory&projectId=devbaton');
    process.on('SIGUSR2',()=>{try{close.advance()}catch(e){console.error(e.message)}});
  }
  process.once('SIGINT',close);process.once('SIGTERM',close);
}).catch(e=>{console.error(e);process.exit(1)});
module.exports={start};
