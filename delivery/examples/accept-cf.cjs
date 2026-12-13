// Isolated browser scenarios. Exercise the actual scheduler, approval gate and
// resumption API against injected service endpoints. Never dispatch a provider.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { createRunner } = require('../runner.cjs');
const { drafts } = require('./demo/draft.cjs');
const { revisionFor, evidence, artifacts } = require('../protocol.cjs');
const { policyPath, snapshot } = require('../model-store.cjs');
const { panel } = require('../panel.cjs');

async function inspectAPI(config) {
  const handler=panel(config);
  const server=createServer((req,res)=>handler(req,res,new URL(req.url,'http://localhost')));
  server.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/project');
    return response.ok && (await response.json()).name===config.project;
  } finally {server.close();server.closeAllConnections();}
}

async function scenario(state,key,backups,fail,clean) {
  const db=new DatabaseSync(':memory:');
  clean.push(()=>db.close());
  const {original:draft}=drafts('a'.repeat(40));
  draft.title='调度演练 · '+key;
  const api=key==='api-only';
  if(api){
    draft.behaviors[0].ui={kind:'none'};
    draft.cases[0]={id:draft.cases[0].id,owner:'settings',check:'api',expected:'Read project identity'};
  }
  if(key==='exhausted'){
    draft.tasks.unshift({id:'setup',title:'准备',agent:'setup',paths:['readme.md'],behaviors:['save-mode'],dependsOn:[]});
    draft.tasks[1].dependsOn=['setup'];
  }
  const config={project:draft.project,platform:draft.platform,state,profile:'local',modelCenter:key!=='unbound',
    defaultAgent:'dev',reviewAgent:'reviewer',requiredChecks:[...(api?['api']:[]),'functional','visual','review'],
    agents:{dev:key==='unbound'?{command:'desktop'}:{provider:'codex'},D:{provider:'codex',role:'developer',args:['--model','D']},
      setup:{command:'setup'},reviewer:{provider:'codex',role:'review'}},
    checks:{api:{command:['node','check.cjs'],report:'report.json'},functional:{mode:'web',origin:'http://127.0.0.1:49000',start:['node','app.cjs','{port}']},visual:{mode:'visual'}},
    stages:{requirements:'req',implement:'impl',test:'test',review:'review'}};
  const roles=snapshot(config), model=name=>({model:name,provider:'codex',effort:'low'});
  fs.mkdirSync(state,{recursive:true});
  if(roles){
    roles.developer={...model('A'),fallbacks:backups.map(model)};
    fs.writeFileSync(policyPath(config),JSON.stringify({version:'1',roles}));
  }
  const clients=new Map([['req',{call:async()=>({baseline:draft,revision:revisionFor(draft)})}]]);
  for(const stage of ['implement','test','review'])clients.set(config.stages[stage],{async call(method,{request}={}){
    if(method==='describe_stage')return {stage,project:draft.project,platform:'web',version:draft.version,contract:stage,checks:config.requiredChecks};
    if(method!=='start')throw Error('Unsupported fixture operation '+method);
    if(stage==='test'){
      // Simulate a missing browser at the service boundary. Never convert this
      // into a successful UI result. For API-only scope query the actual panel.
      const status=api?(await inspectAPI(config)?'PASS':'FAIL'):'UNAVAILABLE';
      const result=api?{cases:[{id:draft.cases[0].id,status}]}:{category:'BROWSER_UNAVAILABLE'};
      return {state:'FINISHED',result:{status,checks:[evidence(request,api?'api':'functional',status,result)]}};
    }
    if(stage!=='implement')throw Error('Scenario exceeds its stage boundary');
    const code=request.task && request.agent==='dev' && (key==='unbound'?'DESKTOP_OFFLINE':fail[request.modelRoles.developer.model]);
    if(code)return {state:'FINISHED',result:{status:'UNAVAILABLE',code,agent:request.agent,failure:{code,retryable:false}}};
    const context={role:'developer',mode:request.previous?'handoff':'initial',promptBytes:1,resumeRequested:false,resumed:false};
    return {state:'FINISHED',result:{status:'PASS',candidateSha:'b'.repeat(40), inputSha:draft.baseSha,
      ...(request.task && {agent:request.agent,context})}};
  }});
  const runner=createRunner(db,config,artifacts(path.join(state,'artifacts')),clients);
  clean.push(()=>runner.close());
  const tools=runner.tools;
  const plan=await tools.validate_draft.call({draft});
  const {id:runId}=await tools.approve_and_start.call({draftId:'scenario',version:1,approval:plan.revision,planHash:plan.planHash});
  const call=(name,args)=>tools[name].call({...args,runId});
  async function advance(){
    for(let i=0;i<24;i++){
      const run=call('run_status');
      if(run.paused||run.phase==='review'||(!api&&key!=='no-browser'&&run.units.settings.state==='PASS'))return {...run,id:key};
      await runner.tick();
    }
    throw Error('Scenario did not settle: '+key);
  }
  return {call,advance};
}

async function scenarios(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'db-run-scenarios-'));
  const clean=[()=>fs.rmSync(root,{recursive:true,force:true})];
  const close=()=>{while(clean.length)clean.pop()();};
  const runs={},controls={};
  try{
    for(const [id,backups,fail] of [
      ['fallback',['B','C','D'],{A:'QUOTA',B:'MODEL_UNAVAILABLE'}],
      ['no-backup',[],{A:'MODEL_UNAVAILABLE'}],
      ['exhausted',['B'],{A:'QUOTA',B:'AUTH'}],
      ['unbound',[],{}],['api-only',[],{}],['no-browser',[],{}]
    ]){
      controls[id]=await scenario(path.join(root,id),id,backups,fail,clean);
      runs[id]=await controls[id].advance();
    }
    // These are sanitized, read-only projections of two real runs. No test
    // fixture should be able to publish, approve or change the original runs.
    for(const [id,snapshot] of Object.entries(require('./cli-observation.json'))){
      runs[id]={...structuredClone(snapshot),id,stageAttempts:snapshot.stageAttempts.map(row=>({...row,result:{status:row.status}})),events:[],jobs:{},title:'历史记录 · '+snapshot.title};
    }
    return {runs,close,async action(name,args){
      const id=args.runId,driver=controls[id];
      if(!driver||!['reassign','resume_run'].includes(name))throw Error('This scenario is read-only');
      const updated=await driver.call(name,args);
      runs[id]=name==='resume_run'?await driver.advance():{...updated,id};
      return runs[id];
    }};
  }catch(error){close();throw error;}
}
module.exports={scenarios};
