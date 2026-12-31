'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {git}=require('../delivery/git.cjs');
const {VERSION,artifacts,revisionFor}=require('../delivery/protocol.cjs');
const {independentGaps}=require('../delivery/agents.cjs');
const {plan}=require('../delivery/plan.cjs');
const {roleSettings}=require('../delivery/studio/roles.cjs');
const members=[{name:'Core',description:'Check correctness',provider:'claude',model:'claude-two'},
 {name:'Latency',description:'Check timings',provider:'codex',model:'codex-three'}];
const pass={status:'PASS',findings:[
  {severity:'note',path:'api.js',line:1,behavior:'B',summary:'[behavior] `exports.count = 1` provides C with an integer.'},
  ...['[standards] Constant exported consistently.','[performance] No loops added.','[memory] No unbounded allocation.'].map(summary=>({severity:'note',summary}))
]};
async function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'review-panel-'))),repo=path.join(root,'repo'),state=path.join(root,'state');
 fs.mkdirSync(repo);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const commit=async n=>{
   fs.writeFileSync(path.join(repo,'api.js'),'exports.count = '+n+';\n');
   await git(repo,['add','.']);await git(repo,['commit','-qm','set count '+n]);return git(repo,['rev-parse','HEAD']);
 };
 await git(repo,['init','-q']);
 const baseSha=await commit(0),candidateSha=await commit(1);
 const project='sample',platform='web',version=VERSION;
 const config={project,platform,state,repo,modelCenter:true,profile:'local',defaultAgent:'build',reviewAgent:'critic',
   agents:{build:{provider:'codex'},critic:{provider:'codex',readOnly:true}},
   checks:{scenarios:{mode:'command',command:['node','api.js']}},requiredChecks:['scenarios','review']};
 const ctx={project,state,repo,config,access:{canManage:true}};
 const save=enabled=>roleSettings(ctx,'roles.save',{version:roleSettings(ctx).version,roles:{review:{enabled,members}}});
 const baseline={project,platform,version,baseSha,tasks:[{id:'T',title:'Return typed count',paths:['api.js'],behaviors:['B']}],
   behaviors:[{id:'B',requirement:'Return count',flow:'Read count',api:{decision:'none'},ui:{kind:'none'},cases:['C']}],
   cases:[{id:'C',owner:'T',check:'scenarios',expected:'count equals one'}]};
 const compile=()=>plan(config,baseline,undefined,s=>s,stage=>({call:async()=>({version,stage,project,platform,checks:['scenarios'],contract:stage})}));
 return {config,compile,save,baseline,request:{version,project,platform,runId:'run-panel',jobKey:'audit',revision:revisionFor(baseline),baseSha,candidateSha,
   agent:'critic',cases:baseline.cases,behaviors:baseline.behaviors,requiredChecks:[],evidence:[],baselineEvidence:[]}};
}
test('review panel changes the approved plan and only the frozen job may invoke its members',async t=>{
 const {config,compile,save,request}=await fixture(t);
 const off=await compile();save(true);const on=await compile();
 assert.notEqual(off.planHash,on.planHash);
 assert.deepEqual(on.reviewPanel,members);
 save(false);
 assert.equal((await compile()).planHash,off.planHash);
 const panel=require('../delivery/review-panel.cjs');
 panel.issue(config,on.reviewPanel,request);
 assert.deepEqual(panel.authorized(config,request),members);
 assert.throws(()=>panel.authorized(config,{...request,reviewPanel:members}));
 assert.throws(()=>panel.authorized(config,{...request,candidateSha:request.baseSha}));
 assert.throws(()=>panel.authorized(config,{...request,reviewPanelId:'0'.repeat(64)}));
 assert.throws(()=>panel.authorized(config,{...request,jobKey:'different'}));
 const {grantFor}=require('../delivery/publish.cjs');
 assert.notEqual(grantFor('test',request),grantFor('test',{...request,reviewPanelId:undefined}));
});
test('review stage requires independent complete receipts for all enabled members, never a majority',async t=>{
 const {config,request}=await fixture(t);
 const stage=path.join(config.state,'review');
 const agent={readOnly:true,command:process.execPath,args:['-e','process.stdin.resume();console.log('+JSON.stringify(JSON.stringify(pass))+')']};
 const cfg={...config,agents:{critic:agent}};
 const calls=[];
 let outcome;
 const ask=async (member,prompt,{role,cwd,signal})=>{
   calls.push(member.name);
   assert.equal(role,'review');assert.equal(signal.aborted,false);
   assert.equal(await git(cwd,['rev-parse','HEAD']),request.candidateSha);
   assert.ok(prompt.includes('exports.count = 1')&&prompt.includes(member.description));
   const report=member.name==='Core'?pass:outcome;
   if(report instanceof Error)throw report;
   return {modelSource:'reported',text:JSON.stringify(report),model:report.mismatch?'unapproved':member.model,provider:member.provider};
 };
 const execute=require('../delivery/review.cjs').review(cfg,stage,artifacts(path.join(config.state,'artifacts')),ask);
 const run=()=>execute(request,{key:request.jobKey,signal:new AbortController().signal});
 const primary=await run();
 assert.equal(primary.status,'PASS');assert.deepEqual(calls,[]);
 assert.deepEqual(independentGaps(cfg,['review'],[primary.check],{reviewPanel:members}),['review']);
 const panel=require('../delivery/review-panel.cjs');
 panel.issue(config,members,request);
 const gaps=check=>independentGaps(cfg,['review'],[check],{reviewPanel:members});
 for(const report of [pass,{...pass,mismatch:true},{status:'PASS',findings:[]},{...pass,status:'REVIEW'},
   {status:'FAIL',findings:[{severity:'blocking',summary:'Incorrect response',path:'api.js',line:1}]},new Error('offline')]){
   calls.length=0;outcome=report;
   const {check,status}=await run();
   assert.deepEqual(calls,['Core','Latency']);
   assert.equal(status==='PASS',report===pass);
   assert.equal(check.context.reviewPanel.length,2);
   if(report===pass){
     assert.deepEqual(gaps(check),[]);
     assert.deepEqual(independentGaps(cfg,['review'],[check],request),[]);
     assert.deepEqual(independentGaps(cfg,['review'],[check],{...request,reviewPanelId:'0'.repeat(64)}),['review']);
     for(const rows of [undefined,check.context.reviewPanel.slice(0,1),check.context.reviewPanel.toReversed()]){
       assert.deepEqual(gaps({...check,context:{...check.context,reviewPanel:rows}}),['review']);
     }
     assert.deepEqual(gaps({...check,candidateSha:request.baseSha}),['review']);
   }else assert.deepEqual(gaps(check),['review']);
 }
 outcome=pass;
 cfg.agents.critic={...agent,args:['-e','process.stdin.resume();console.log(JSON.stringify({status:"PASS",findings:[]}))']};
 assert.equal((await run()).status,'REVIEW','secondary reviewers cannot replace the independent reviewer');
});
test('approval rejects a changed roster and the runner freezes extra reviews even after disabling the preference',async t=>{
 const {config,save,baseline,request:{candidateSha}}=await fixture(t);
 const {DatabaseSync}=require('node:sqlite');
 const {evidence}=require('../delivery/protocol.cjs');
 const {createRunner}=require('../delivery/runner.cjs');
 const {authorized}=require('../delivery/review-panel.cjs');
 const db=new DatabaseSync(':memory:');
 const store=artifacts(path.join(config.state,'artifacts'));
 const calls=[];
 const clients=new Map([['req',{call:async()=>({baseline,revision:revisionFor(baseline)})}]]);
 config.profile='candidate';config.stages={requirements:'req',test:'test',review:'review'};
 for(const stage of ['test','review'])clients.set(stage,{call:async(tool,{request}={})=>{
   if(tool==='describe_stage')return {stage,version:VERSION,project:config.project,platform:'web',checks:['scenarios'],contract:stage};
   if(stage==='test')return {state:'FINISHED',result:{status:'PASS',checks:[evidence(request,'scenarios','PASS',{cases:[{id:'C',status:'PASS'}]})]}};
   calls.push(authorized(config,JSON.parse(JSON.stringify(request))));
   const profile={readOnly:true,command:process.execPath,args:['-e','process.stdin.resume();console.log('+JSON.stringify(JSON.stringify(pass))+')']};
   const stageConfig={...config,agents:{critic:profile}};
   const execute=require('../delivery/review.cjs').review(stageConfig,path.join(config.state,'review'),store,
     async m=>({provider:m.provider,model:m.model,modelSource:'reported',text:JSON.stringify(pass)}));
   const result=await execute(request,{key:request.jobKey,signal:new AbortController().signal});
   return {state:'FINISHED',result};
 }});
 const runner=createRunner(db,config,store,clients);
 t.after(async()=>{await runner.close();db.close()});
 const validate=()=>runner.tools.validate_draft.call({draft:baseline,candidateSha});
 const start=({revision,planHash})=>runner.tools.approve_and_start.call({draftId:'P',version:1,approval:revision,planHash,candidateSha});
 const old=await validate();
 save(true);
 await assert.rejects(start(old),/Execution plan changed/);
 const {id}=await start(await validate());
 save(false);
 for(let i=0;i<10;i++){
  await runner.tick();
  const run=runner.tools.run_status.call({runId:id});
  if(run.paused||run.phase==='complete'){
   assert.deepEqual(calls,[members]);
   assert.equal(run.paused,false,JSON.stringify(run.hold));
   assert.deepEqual(run.evidence.find(e=>e.check==='review').context.reviewPanel.map(r=>r.status),['PASS','PASS']);
   return;
  }
 }
 assert.fail('Review was never completed');
});
test('scoped review permits read-only evidence access and propagates the primary schema to every member',async t=>{
 const {config,request}=await fixture(t);
 fs.appendFileSync(path.join(config.repo,'api.js'),'// '+'x'.repeat(69000)+'\n');
 await git(config.repo,['commit','-qam','long file']);
 request.candidateSha=await git(config.repo,['rev-parse','HEAD']);
 require('../delivery/review-panel.cjs').issue(config,members,request);
 const seen=[];
 const ask=async(member,prompt,opts)=>{
   seen.push({opts,prompt});
   return {...member,modelSource:'reported',text:JSON.stringify(pass)};
 };
 const agent={readOnly:true,command:process.execPath,args:['-e','process.stdin.resume();console.log('+JSON.stringify(JSON.stringify(pass))+')']};
 const execute=require('../delivery/review.cjs').review({...config,agents:{critic:agent}},
   path.join(config.state,'review'),artifacts(path.join(config.state,'artifacts')),ask);
 const result=await execute(request,{key:request.jobKey,signal:new AbortController().signal});
 assert.equal(result.context.reviewMode,'scoped');
 assert.equal(result.status,'PASS');
 assert.equal(seen.length,members.length);
 for(const {opts,prompt} of seen){
   assert.equal(opts.packetOnly,false);
   assert.equal(opts.schema,require.resolve('../delivery/review.schema.json'));
   assert.match(prompt,/Patch omitted/);
 }
});
test('DSH worksheets stay with the primary reviewer, each secondary CLI receives the standard review schema',async t=>{
 const {config,request}=await fixture(t);
 let primary;
 t.mock.method(require('../delivery/dsh-packet.cjs'),'packet',async prompt=>{
   primary=prompt;
   return {answer:JSON.stringify(pass),model:'deepseek-flash'};
 });
 require('../delivery/review-panel.cjs').issue(config,members,request);
 const seen=[];
 const ask=async(member,prompt,opts)=>{
   seen.push({opts,prompt});
   return {...member,modelSource:'reported',text:JSON.stringify(pass)};
 };
 const agent={readOnly:true,provider:'dsh',model:'deepseek-flash'};
 const execute=require('../delivery/review.cjs').review({...config,agents:{critic:agent}},
   path.join(config.state,'review'),artifacts(path.join(config.state,'artifacts')),ask);
 const result=await execute(request,{key:request.jobKey,signal:new AbortController().signal});
 assert.equal(result.status,'PASS');
 assert.match(primary,/End of evidence/);
 assert.equal(seen.length,members.length);
 for(const {opts,prompt} of seen){
   assert.doesNotMatch(prompt,/End of evidence/);
   assert.match(prompt,/Mandatory review receipt/);
   assert.equal(opts.packetOnly,true);
   assert.equal(opts.schema,require.resolve('../delivery/review.schema.json'));
 }
});
test('a primary receipt never narrows a panel re-audit, including supplemental evidence and prior repairs',async t=>{
 const {config,request}=await fixture(t);
 const {reviewHistory,reviewPacket,previousReview}=require('../delivery/review.cjs');
 const {candidateSha,revision}=request;
 const log=artifacts(path.join(config.state,'artifacts')),notes=[{severity:'blocking',summary:'missing coverage',path:'api.js'}];
 const check={agent:'critic',candidateSha,revision,check:'review',version:VERSION,platform:'web',status:'REVIEW',
   evidenceGaps:[],log:log.put('review/log',Buffer.from('recorded')),findings:notes,context:{role:'review',mode:'fresh',
   resumed:false,resumeRequested:false,promptBytes:20,reviewMode:'full',coverage:{complete:true,citations:[['api.js',1,'exports.count']]},
   reviewPanel:[{status:'REVIEW',coverage:{complete:false}}]}};
 const attempt={stage:'review',candidateSha,status:'REVIEW',result:{check,status:'REVIEW'}};
 const run={candidateSha,revision,platform:'web',reviewPanel:members,previousReviewNotes:notes,stageAttempts:[attempt]};
 const history=reviewHistory(null,run,config,log);
 assert.equal(history.reaudit,true);
 assert.equal(history.verifiedCitations,undefined);
 const packet=await reviewPacket(config.repo,{...request,reviewPanelId:revisionFor(members),
   deliveryHistory:{reaudit:false,previousNotes:notes,supplements:[{sha:candidateSha}],previousCandidateSha:request.baseSha}});
 assert.equal(packet.mode,'full');
 assert.match(packet.text,/exports.count = 1/);
 check.status=attempt.result.status=attempt.status='FAIL';
 const repair=previousReview(run,'critic');
 assert.deepEqual(repair.previousBlockers,notes);
 assert.equal(repair.previousCandidateSha,undefined);
});

test('C08-1 隔离顾问按预算分配，无法禁用文件读取的顾问不启动',async()=>{
 const {brainstorm}=require('../delivery/studio/panel-agent.cjs');
 const turn={text:'需要保留哪些权限？'};
 const team=[{...members[0],provider:'agy-cli',name:'restricted'},...members];
 let calls=0;
 const query=async m=>{calls++;return {...m,text:'建议只给只读权限'}};
 assert.equal((await brainstorm(turn,{members:team},{},query)).calls,0);
 const result=await brainstorm(turn,{enabled:true,members:team,budget:1},{},query);
 assert.equal(calls,1);
 assert.match(result.reports[0].reason,/文件读取/);
 assert.equal(result.reports[1].status,'OK');
 assert.match(result.reports[2].reason,/预算/);
 assert.match(result.turn.text,/采纳与不采纳/);
 await assert.rejects(brainstorm(turn,{enabled:true,members:[members[1],members[1]]},{},query),/重复/);
 assert.equal(calls,1);
});
test('C08-2/3 按候选、轮次、名单及证据去重，缺票、未实报及阻塞均不通过',async t=>{
 const {reviewCandidate}=require('../delivery/studio/panel-agent.cjs');
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'review-immutable-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const code='diff --git a/a b/a\n+foo()';
 const input={candidateSha:require('node:crypto').createHash('sha256').update(code).digest('hex'),
   project:'p',round:1,primary:members[0],enabled:true,members:[members[1]],code,evidence:'build #1'};
 let calls=0;
 const invoke=async m=>{calls++;return {...m,modelSource:'reported',text:JSON.stringify(pass)}};
 const run=(patch={},ask=invoke)=>reviewCandidate({...input,...patch},{state,cwd:state},ask);
 assert.equal((await run()).crossVerified,true);
 assert.equal((await run()).cached,true);
 assert.equal(calls,2);
 await assert.rejects(run({code:'unexpected'}),/摘要/);
 assert.equal((await run({budget:0})).status,'REVIEW');
 assert.equal((await run({round:2},async m=>({...await invoke(m),modelSource:'configured'}))).status,'REVIEW');
 assert.equal((await run({round:3},async m=>({...await invoke(m),model:'other'}))).status,'REVIEW');
 assert.equal((await run({round:4},async m=>({...await invoke(m),text:JSON.stringify({status:'PASS',findings:[{severity:'blocking',summary:'bug'}]})}))).status,'FAIL');
 assert.equal((await run({round:5,enabled:false})).calls,1);
});

test('P17 a round-bound review cannot accept a missing or earlier vote round',()=>{
 const {valid}=require('../delivery/review-panel.cjs');
 const member={provider:'codex',model:'test-b',name:'reviewer'};
 const identity={candidateSha:'a'.repeat(40),revision:'b'.repeat(64)};
 const vote={member,...identity,modelSource:'reported',status:'PASS',coverage:{complete:true,digest:revisionFor([])},findings:[{severity:'note',summary:'checked'}]};
 const row={...identity,context:{provider:'codex',model:'test-a',modelSource:'reported',reviewPanel:[vote]}};
 const expected={...identity,round:2,reviewPanel:[member]};
 assert.equal(valid(expected,row),false);
 vote.round=1;assert.equal(valid(expected,row),false);
 vote.round=2;assert.equal(valid(expected,row),true);
});
