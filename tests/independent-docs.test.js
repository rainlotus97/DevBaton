const test=require('node:test');
const assert=require('node:assert/strict');
const {briefDocument}=require('../delivery/panel/documents.js');
const {applicable}=require('../delivery/applicability.cjs');
const {qaPrompt}=require('../delivery/context.cjs');
const {caseRecord}=require('../delivery/blackbox.cjs');
test('A05 local exports include pinned dependencies, user-visible outcomes and IDs without calling a model',()=>{
  const plan={title:'Example',tasks:[{id:'T1',title:'First',behaviors:['S1']},{id:'T2',title:'Next',dependsOn:['T1'],behaviors:[]}],
    behaviors:[{id:'S1',flow:'<unsafe>',cases:['C1'],requirement:'save'}],cases:[{id:'C1',owner:'T1',steps:[{action:'text',testId:'result',value:'saved'}]}]};
  const item={version:3,plan};
  assert.match(briefDocument(item,'Story'),/版本 3.*[\s\S]*&lt;unsafe&gt;/);
  assert.match(briefDocument(item,'用例'),/result · saved/);
  assert.match(briefDocument(item,'流程'),/T2 Next \| T1/);
});
test('C05 C06 page checks depend on selected scope, never browser availability',()=>{
  const checks=['api','functional','appearance','review'];
  const config={checks:{appearance:{mode:'visual'}}};
  const draft={behaviors:[{ui:{kind:'none'}}],cases:[{check:'api'}]};
  assert.deepEqual(applicable(config,draft,checks),['api','review']);
  draft.behaviors[0].ui.kind='modify_page';
  assert.deepEqual(applicable(config,draft,checks),['api','functional','review']);
  draft.cases.push({check:'appearance'});
  assert.deepEqual(applicable(config,draft,checks),checks);
});
test('QA can inspect all measured assertions after a reload, without form input or raw trace',()=>{
  let trace;
  const storage={put(type,data){trace=data;return {version:'delivery/v1',type,sha256:'1'.repeat(64)}},get(){return JSON.stringify(trace)}};
  const spec={id:'persist',check:'functional',steps:[{action:'fill',testId:'field',value:'do-not-copy'},{action:'text',testId:'state',value:'saved'},{action:'reload'},{action:'value',testId:'choice',value:'all'}]};
  const rec=caseRecord(spec,'web/steps',storage);
  rec.record({});rec.record({observed:'saved'});rec.record({});rec.record({observed:'all'});
  const report=rec.pass();
  const generate=()=>qaPrompt({platform:'web',cases:[spec]},[{check:'functional',cases:[report]}],storage);
  const text=generate();
  assert.doesNotMatch(text,/do-not-copy|web\/steps/);
  const data=JSON.parse(text.split('\n').at(-1));
  assert.deepEqual(data.checks[0].cases[0].observations.map(s=>s.observed),['saved','all']);
  trace[1].observed='other';
  assert.throws(generate,/断言不一致/);
});
test('QA includes measured values for medium batches without a truncated file read',()=>{
  const traces=[];
  const storage={root:'/tmp',put(type,data){traces.push(data);return {version:'delivery/v1',type,sha256:String(traces.length).padStart(64,'0')}},get(ref){return JSON.stringify(traces[Number(ref.sha256)-1])}};
  const cases=Array.from({length:23},(_,i)=>({id:'A'+i,check:'functional',expected:'saved',steps:[{action:'click',testId:'save'},{action:'text',testId:'result',value:'ok'}]}));
  const reports=cases.map(c=>{const r=caseRecord(c,'web/steps',storage);r.record({});r.record({observed:'ok'});return r.pass()});
  const report=qaPrompt({platform:'web',cases},[{check:'functional',cases:reports}],storage);
  assert.doesNotMatch(report,/"details":/);
  assert.equal(report.match(/visible DOM control text/g).length,23);
  assert.match(report,/\{"id":"A22","expected":"saved","check":"functional"\}\n  1 click "save"\n  2 visible DOM control text "result" expected="ok" actual="ok"/);
});

const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {reviewPacket}=require('../delivery/review.cjs');
test('[public] Incremental review uses a previous candidate and falls back to scoped review for oversized changes',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'db-regression-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8'}).trim();
  git('init','-q');
  const commit=content=>{
    fs.writeFileSync(path.join(dir,'file'),content);
    git('add','file');
    git('-c','user.name=Test','-c','user.email=test@localhost','-c','commit.gpgSign=false','commit','-qm','test');
    return git('rev-parse','HEAD');
  };
  const baseSha=commit('initial'),prev=commit('first'),candidateSha=commit('second');
  const request={baseSha,candidateSha};
  assert.match((await reviewPacket(dir,request)).text,/\+second/);
  const history={previousCandidateSha:prev};
  request.deliveryHistory=history;
  assert.equal((await reviewPacket(dir,request)).mode,'incremental');
  history.bridge={from:baseSha,to:prev};
  assert.equal((await reviewPacket(dir,request)).mode,'full');
  history.bridge.to=baseSha;
  assert.equal((await reviewPacket(dir,request)).mode,'incremental');
  delete history.bridge;
  fs.writeFileSync(path.join(dir,'control.js'),'const observed=123;');
  git('add','control.js');
  request.candidateSha=commit('third');
  history.cited=[{path:'control.js',line:1},{path:'../secret.js',line:2}];
  const cited=await reviewPacket(dir,request,undefined,'codex');
  assert.doesNotMatch(cited.text,/Current source excerpt control.js/);
  assert.match(cited.text,/observed=123/);
  assert.doesNotMatch(cited.text,/secret.js/);
  history.supplements=[{sha:request.candidateSha}];
  history.previousNotes=['proof missing'];
  assert.notEqual((await reviewPacket(dir,request)).mode,'evidence');
  history.reaudit=false;
  assert.equal((await reviewPacket(dir,request)).mode,'evidence');
  fs.writeFileSync(path.join(dir,'more'),'B'.repeat(36000));
  git('add','more');
  request.candidateSha=commit('A'.repeat(36000));
  const scoped=await reviewPacket(dir,request);
  assert.equal(scoped.mode,'scoped');
  assert.deepEqual(scoped.anchors.more,[1]);
  assert.equal(scoped.source.get('more').get(1),'B'.repeat(36000));
  assert.ok(!scoped.text.includes('B'.repeat(36000)));
  const multi=await reviewPacket(dir,request,undefined,'codex');
  assert.equal(multi.mode,'incremental');
  assert.ok(multi.text.includes('B'.repeat(36000))&&multi.text.includes('A'.repeat(36000)));
  request.candidateSha=commit('A'.repeat(70000));
  assert.equal((await reviewPacket(dir,request,undefined,'codex')).mode,'scoped');
  assert.equal((await reviewPacket(dir,request)).mode,'scoped');
});

test('[public] Task board rejects stale and cross-run releases and respects serial task dependencies',()=>{
  const {cards,release}=require('../delivery/workbench.cjs');
  const tasks=[{id:'a',title:'first'},{id:'b',title:'second',dependsOn:['a']}];
  const run={project:'p',id:'r',settings:'s',phase:'develop',baseline:{tasks},jobs:{},
    units:Object.fromEntries(tasks.map(t=>[t.id,{state:'READY',execution:{mode:'manual'}}])),
    pool:{groups:[{ids:['a','b']}]}};
  const [a,b]=cards(run,'s');
  assert.equal(b.ready,false);
  const key={revision:a.revision,unitId:'a'};
  assert.throws(()=>release(run,'different',key));
  assert.throws(()=>release({...run,sessionMode:true},'s',key));
  assert.throws(()=>release({...run,id:'other'},'s',key));
  assert.deepEqual(release(run,'s',key),['a','b']);
  assert.equal(run.units.b.execution.mode,'auto');
  assert.equal(require('../delivery/scheduling.cjs').eligible(run,tasks[1]),false);
});

test('[public] Project coverage distinguishes repeated scripts, missing results and checked values',()=>{
  const {coverage}=require('../delivery/verify/coverage.cjs');
  const steps=[{action:'text',testId:'state',value:'saved'}];
  const report=coverage([{id:'a',steps},{id:'b',steps},{id:'c',steps:[{action:'visible',testId:'save'}]}]);
  assert.equal(report.unique,2);
  assert.deepEqual(report.weak,['c']);
  assert.deepEqual(report.duplicates,[{id:'b',original:'a'}]);
});
test('only opt-in passing check names are public, never failures, skipped work or raw output',()=>{
  const {publicChecks}=require('../delivery/testing.cjs');
  const argv=['node','--test'];
  const stdout=['✔ [public] dependency (14.5ms)','ok 2 - [public] state','✔ private','ok 3 - [public] test # SKIP','secret'].join('\n');
  assert.deepEqual(publicChecks(argv,{stdout,code:0}),['dependency','state']);
  assert.deepEqual(publicChecks(argv,{stdout,code:1}),[]);
  assert.deepEqual(publicChecks(['node','api'],{stdout,code:0}),[]);
});

test('isolated pilot reads coverage results independently and rejects a wrong counter',async()=>{
  const {watch}=require('../delivery/pilot-evidence.cjs');
  const values={unique:'2不同脚本',assertions:'7 值与状态断言',negative:'1异常用例',weak:'0待补结果'};
  const page={url:()=>'http://localhost/?projectId=devbaton',screenshot:async()=>Buffer.from('frame'),
    getByTestId:id=>({waitFor:async options=>assert.equal(options.state,'visible'),innerText:async()=>values[id.split('.').at(-1)]})};
  const spec={steps:[{testId:'tests.assets'},{testId:'tests.coverage.title'}]};
  assert.equal(watch(page,spec,undefined,{}),undefined);
  const witness=watch(page,spec,[],{put:type=>type});
  await witness.step('tests.coverage.title');
  const result=(await witness.end()).coverageInspection;
  assert.equal(result.rows.length,4);
  assert.equal(result.screenshot,'image/png');
  values.weak='1待补结果';
  await assert.rejects(witness.step('tests.coverage.title'),/tests.coverage.weak/);
});

test('[public] Persistence requires field evidence after reentry, navigation and unrelated headings are insufficient',()=>{
  const {coverage,enforce}=require('../delivery/verify/coverage.cjs');
  const check=steps=>enforce(coverage([{id:'x',steps}],[{id:'s',cases:['x'],risks:['persistence']}]));
  const go={action:'go',path:'/'},click={action:'click',testId:'home'};
  const heading={action:'text',testId:'title',value:'Home'};
  const edit={action:'fill',testId:'name',value:'Alice'};
  const read={action:'value',testId:'name',value:'Alice'};
  assert.throws(()=>check([click,go,heading]),/持久化/);
  assert.throws(()=>check([edit,click,go,heading]),/持久化/);
  assert.throws(()=>check([edit,click,go,{...read,value:'Bob'}]),/持久化/);
  assert.throws(()=>check([edit,click,heading,go,heading,{...read,client:'secondary'}]),/持久化/);
  check([edit,click,go,read]);
  assert.throws(()=>check([go,{action:'text',testId:'current',value:'关闭'},{action:'select',testId:'mode',value:'all'},
    {action:'click',testId:'save'},{action:'reload'},{action:'text',testId:'current',value:'全部'}]),/持久化/);
  const toggle={action:'checked',testId:'alarm',value:'false'};
  check([toggle,{action:'click',testId:'alarm'},{action:'relaunch'},{...toggle,value:'true'}]);
});

test('[public] Coverage excludes repeated assertions and duplicate scripts but keeps fresh checks after reload',()=>{
  const {coverage}=require('../delivery/verify/coverage.cjs');
  const state={action:'text',testId:'message',value:'saved'};
  const report=coverage([{id:'a',steps:[state,state]},{id:'b',steps:[state,state]},{id:'c',steps:[state]}]);
  assert.equal(report.assertions,1);
  assert.equal(report.unique,1);
  assert.equal(coverage([{id:'a',steps:[state,{action:'reload'},state]}]).assertions,2);
});

test('[public] Recovery requires a failure before retry and success, visual QA retains image access',()=>{
  const {coverage,enforce}=require('../delivery/verify/coverage.cjs');
  const {qaFrames}=require('../delivery/testing.cjs');
  const status=value=>[{action:'click',testId:'save'},{action:'text',testId:'state',value}];
  const check=(...values)=>enforce(coverage([{id:'x',type:'异常',steps:values.flatMap(status)}],[{id:'s',cases:['x'],risks:['recovery']}]));
  assert.throws(()=>check('ok','saved','offline'),/失败恢复/);
  assert.throws(()=>check('失败','错误'),/失败恢复/);
  check('冲突','已保存');
  const sha256='3'.repeat(64);
  const frames=[{type:'image/png',sha256},{type:'image/png',sha256},{type:'image/png',sha256:'../secret'}];
  assert.deepEqual(qaFrames([{id:'x',expected:'与设计稿一致',frames}],'images'),[{id:'x',png:[sha256]}]);
  assert.deepEqual(qaFrames([{id:'x',frames:[]}],'images'),[]);
});

test('[public] Long assistant replies allow a follow-up without losing the current question and reported usage',async t=>{
  const db=new (require('node:sqlite').DatabaseSync)(':memory:');
  t.after(()=>db.close());
  const modelRoles=require('../delivery/model-policy.cjs').defaultRoles();
  const ask=require('../delivery/workbench.cjs').assistant({modelRoles},db);
  const calls=t.mock.method(require('../delivery/worker.cjs'),'invokeAgent',async()=>({
    code:0,message:'x'.repeat(3000),context:{provider:'codex',promptBytes:600,tokens:{input:1200,output:50}}
  }));
  const first=await ask({confirmed:true,question:'hello'},[]);
  assert.equal(first.answer.length,2000);
  assert.equal(first.usage.total,1250);
  const second=await ask({confirmed:true,question:'how to start?',history:['hello',first.answer]},[]);
  assert.equal(second.usage.total,2500);
  assert.match(calls.mock.calls[1].arguments[2],/how to start/);
});

test('[public] QA identifies unavailable screenshots and hands off an intact oversized index for inspection',()=>{
  const {qaScreenshots}=require('../delivery/testing.cjs');
  const root='/tmp/case-evidence';
  const missing=qaScreenshots([{id:'previous',frames:[]}],{root});
  assert.equal(missing.images,false);
  assert.match(missing.guidance,/missing evidence/);
  const frames=Array.from({length:160},(_,i)=>({type:'image/png',sha256:i.toString(16).padStart(64,'0')}));
  const small=qaScreenshots([{id:'visual',frames:frames.slice(0,1)}],{root});
  assert.equal(small.images,true);
  assert.equal(small.externalIndex,false);
  assert.ok(small.guidance.includes(frames[0].sha256));
  let saved;
  const index=qaScreenshots([{id:'visual',frames}],{root,put(type,rows){
    assert.equal(type,'qa/frames');
    saved=rows;
    return {sha256:'a'.repeat(64)};
  }});
  assert.equal(index.externalIndex,true);
  assert.ok(index.guidance.includes('a'.repeat(64)));
  assert.deepEqual(saved,[{id:'visual',directory:root,png:frames.map(f=>f.sha256)}]);
});

test('[public] Upgrading a loopback-only lead blocks implicit CLI dispatch until an explicit selection',async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const store=require('../delivery/model-store.cjs');
  const state=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lead-upgrade-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const config={state,modelCenter:true};
  const file=store.policyPath(config),roles=store.snapshot(config);
  const old=JSON.stringify({version:'old',roles,localLead:{port:11434,model:'private'}});
  fs.writeFileSync(file,old);
  const registry={resolve:async()=>({info:{modelPolicyFile:file}})};
  const args={projectId:'demo',version:'old',roles};
  assert.equal(store.read(file).needsLeadChoice,true);
  await assert.rejects(store.modelCenter(registry,args),/明确选择/);
  assert.equal(fs.readFileSync(file,'utf8'),old);
  const db=new (require('node:sqlite').DatabaseSync)(':memory:');
  t.after(()=>db.close());
  const cli=t.mock.method(require('../delivery/worker.cjs'),'invokeAgent',async()=>assert.fail());
  const ask=require('../delivery/workbench.cjs').assistant(config,db);
  await assert.rejects(ask({confirmed:true,question:'hello'},[]),/旧版主 Agent/);
  assert.equal(cli.mock.callCount(),0);
  await store.modelCenter(registry,{...args,piLead:null});
  assert.equal(store.piLead(config),undefined);
  assert.equal(store.read(file).needsLeadChoice,undefined);
});

test('[public] Project usage counts 1250 tokens once across legacy, fallback, interrupted and cached calls',t=>{
  const db=new (require('node:sqlite').DatabaseSync)(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE assistant_usage(at TEXT,provider TEXT,model TEXT,promptBytes INTEGER,input INTEGER,output INTEGER,cacheRead INTEGER);
    INSERT INTO assistant_usage VALUES(NULL,'claude','legacy',1,110,10,100);
    CREATE TABLE planning(owner TEXT,body TEXT);
    CREATE TABLE events(at TEXT,kind TEXT,data TEXT);
    CREATE TABLE runs(data TEXT)`);
  const billing=require('../delivery/project-usage.cjs');
  const config={project:'app',repo:'/app',platform:'web'};
  const at=new Date().toISOString();
  billing.init(db,config);
  billing.init(db,config);
  billing.record(db,config,'planner',{provider:'codex',tokens:{input:500,output:10},modelAttempts:[
    {provider:'pi',promptBytes:12},{provider:'codex',promptBytes:80,tokens:{input:500,output:10,cacheRead:80}}]});
  billing.record(db,{...config,repo:'/elsewhere'},'assistant',{tokens:{input:2000,output:100}});
  db.prepare('INSERT INTO planning VALUES(?,?)').run(billing.ownerFor(config),JSON.stringify({messages:[
    {at,role:'agent',usage:{logged:true,tokens:{input:500,output:10}}}]}));
  db.prepare('INSERT INTO events VALUES(?,?,?)').run(at,'ATTEMPT_FINISHED',JSON.stringify({key:'J'}));
  const review={role:'review',provider:'claude',tokens:{input:400,cacheRead:100,cacheWrite:20,output:100}};
  db.prepare('INSERT INTO runs VALUES(?)').run(JSON.stringify({project:'app',stageAttempts:[
    {stage:'review',jobId:'J',result:{context:review,check:{context:review}}}],evidence:[{context:review}]}));
  const report=billing.projectUsage(db,config);
  assert.equal(report.total.total,1250);
  assert.equal(report.total.cacheRead,280);
  assert.equal(report.total.cacheWrite,20);
  assert.equal(report.total.attempts,4);
  assert.equal(report.total.unknownAttempts,1);
  assert.equal(report.days.undated.total,120);
  assert.equal(report.stages.review.total,620);
  assert.equal(report.stages.planner.total,510);
  assert.ok(Object.values(report.days).some(day=>day.stages.review?.total===620));
});

test('[public] Pi memory is project scoped, revocable and can only propose ready manual groups',async t=>{
  const access=require('../delivery/project-memory.cjs'),store=require('../delivery/model-store.cjs');
  const db=new (require('node:sqlite').DatabaseSync)(':memory:');
  t.after(()=>db.close());
  const config={project:'app',repo:'/app',platform:'web'},lead={provider:'deepseek',model:'deepseek-flash'};
  t.mock.method(store,'piLead',()=>lead);
  const policy=access.memory(db,config);
  assert.equal(policy.dispatch,false);
  const cards=[{ready:true,runId:'run',id:'task',revision:'one',title:'save',units:['task','integration']},{ready:false}];
  assert.throws(()=>access.suggestion(cards,1,policy,lead));
  assert.throws(()=>access.memory(db,config,{...policy,note:'API_KEY=fake'}));
  const approved=access.memory(db,config,{...policy,dispatch:true,note:'verify after reload'});
  assert.deepEqual(access.memory(db,config),approved);
  assert.equal(access.memory(db,{...config,repo:'/other'}).note,'');
  assert.throws(()=>access.memory(db,config,policy),/变更/);
  for(const index of [0,2,13,1.5])assert.throws(()=>access.suggestion(cards,index,approved,lead));
  const proposed=access.suggestion(cards,1,approved,lead);
  assert.deepEqual(proposed.units,['task','integration']);
  assert.equal(cards[0].ready,true);
  access.verify(db,config,proposed);
  assert.throws(()=>access.verify(db,config,{...proposed,revision:'two'}));
  access.memory(db,config,{...approved,note:'',dispatch:false});
  assert.throws(()=>access.verify(db,config,proposed));
  await assert.rejects(require('../delivery/lead-agent.cjs').run(lead,'hello',{development:true,board:{items:[]}}));
});

test('[public] Pi developer uses a frozen isolated profile and preserves CLI choices and independent review',()=>{
  const store=require('../delivery/model-store.cjs');
  const policy=require('../delivery/model-policy.cjs');
  const roles=policy.defaultRoles();
  roles.developer.model='retained';
  const current=store.effective({roles,piDeveloper:true,piLead:{provider:'deepseek',model:'deepseek-flash'}});
  const raw={provider:'codex',role:'developer',command:'old'};
  const spec=policy.resolveAgent(raw,'developer',current);
  assert.equal(spec.provider,'pi');
  assert.equal(spec.command,undefined);
  const config={defaultAgent:'dev',agents:{dev:raw},modelRoles:current};
  const receipt={agent:'dev',status:'PASS',context:{role:'developer',mode:'initial',provider:'pi',model:spec.model,
    promptBytes:24,contextMode:'edit',resumed:false,resumeRequested:false}};
  const valid=()=>require('../delivery/agents.cjs').validAgentReceipt(config,'developer','dev',receipt);
  assert.equal(valid(),true);
  receipt.context.provider='codex';
  assert.equal(valid(),false);
  assert.equal(require('../delivery/agents.cjs').supportsResume(spec),false);
  assert.equal(policy.resolveAgent({provider:'codex'},'review',current).provider,'codex');
  assert.throws(()=>policy.validateRoles({...roles,review:current.developer}));
  assert.equal(store.effective({roles,piDeveloper:false}).developer.model,'retained');
});

test('[public] Review sends medium evidence inline only for a bounded complete Codex packet',()=>{
  const {inlineReview}=require('../delivery/review.cjs');
  const evidence='a'.repeat(40000);
  const packet={mode:'evidence',text:'previous observations'};
  assert.equal(inlineReview('codex',packet,evidence),true);
  const large={mode:'incremental',text:'x'.repeat(270*1024)};
  assert.equal(inlineReview('codex',large,'x'.repeat(18*1024)),true);
  assert.equal(inlineReview('codex',large,'x'.repeat(18*1024+1)),false);
  assert.equal(inlineReview('claude',packet,evidence),false);
  assert.equal(inlineReview('codex',{...packet,mode:'scoped'},evidence),false);
  assert.equal(inlineReview('codex',packet,'测'.repeat(40000)),false);
  assert.equal(inlineReview('codex',{...packet,text:'x'.repeat(260000)},evidence),false);
});

test('[public] Review reuse requires a matching accepted snapshot, original code review and available receipts',()=>{
  const {acceptedRange}=require('../delivery/review.cjs');
  const {acceptanceKey,VERSION}=require('../delivery/protocol.cjs');
  const config={reviewAgent:'critic',agents:{critic:{provider:'codex',role:'review'}}};
  const current={project:'a',platform:'web',settings:'settings',contracts:{review:'contract'},baseline:{baseSha:'1'.repeat(40)}};
  const candidateSha='2'.repeat(40);
  const check={check:'review',agent:'critic',version:VERSION,status:'PASS',candidateSha,platform:'web',revision:'r',
    log:{version:VERSION,type:'review/log',sha256:'3'.repeat(64)},evidenceGaps:[],findings:[{severity:'note',summary:'Accepted fixture review'}],
    context:{coverage:{complete:true},role:'review',mode:'fresh',reviewMode:'full',promptBytes:4000,resumed:false,resumeRequested:false}};
  const old={...current,id:'prior',candidateSha,phase:'complete',requiredChecks:['review'],evidence:[check],revision:'r',
    stageAttempts:[{candidateSha,stage:'review',status:'PASS',result:{check}}]};
  old.decision={action:'local',candidateSha,acceptanceKey:acceptanceKey(old)};
  const read=(patch,artifacts={get:()=>Buffer.from('log')})=>acceptedRange({...old,...patch},current,config,artifacts);
  assert.equal(read({}).previousCandidateSha,candidateSha);
  const {reviewHistory}=require('../delivery/review.cjs');
  const db={prepare:()=>({iterate:()=>[{data:JSON.stringify(old)}]})};
  const handoff={...current,sessionMode:false,sessionReport:{cases:[]},stageAttempts:[{stage:'test'}]};
  assert.equal(reviewHistory(db,handoff,config,{get:()=>Buffer.from('receipt')}).previousCandidateSha,candidateSha);
  const noReport={...handoff,sessionReport:undefined,candidateSha:"4".repeat(40),sessionCandidate:"4".repeat(40)};
  assert.equal(reviewHistory(db,noReport,config,{get:()=>Buffer.from('receipt')}).previousCandidateSha,candidateSha);
  const linked={...old,id:'newer',baseline:{baseSha:'8'.repeat(40)}};
  linked.decision={...old.decision,acceptanceKey:acceptanceKey(linked)};
  const chain=reviewHistory({prepare:()=>({iterate:()=>[linked,old].map(o=>({data:JSON.stringify(o)}))})},
    handoff,config,{get:()=>Buffer.from('receipt')});
  assert.deepEqual(chain.bridge,{from:candidateSha,to:linked.baseline.baseSha,run:old.id});
  assert.deepEqual(reviewHistory(db,{...noReport,sessionCandidate:'stale'},config,{}),{});
  const retry={...handoff,legacyLocalOnly:true,candidateSha:'5'.repeat(40),corrections:[{previous:'4'.repeat(40),candidate:'5'.repeat(40)}],
    stageAttempts:[{stage:'review',status:'FAIL',candidateSha:'4'.repeat(40),result:{check:{context:{reviewMode:'scoped'},
      findings:[{severity:'blocking',summary:'missing'}]}}}]};
  const next=reviewHistory(db,retry,config,{get:()=>Buffer.from('receipt')});
  assert.equal(next.previousCandidateSha,candidateSha);
  assert.equal(next.previousBlockers[0].summary,'missing');
  assert.equal(reviewHistory(db,{...retry,corrections:[]},config,{}).previousCandidateSha,undefined);
  handoff.stageAttempts.push({stage:'review',status:'REVIEW'});
  assert.deepEqual(reviewHistory(db,handoff,config,{}),{});
  assert.equal(read({decision:{...old.decision,action:'closed'}}),undefined);
  for(const patch of [{phase:'review'},{settings:'changed'},{project:'b'},{stageAttempts:[]},{decision:{}},
    {contracts:{review:'new'}},{decision:{...old.decision,waiveBlocks:true}}])assert.equal(read(patch),undefined);
  assert.equal(read({},{get(){throw Error('missing')}}),undefined);
});
