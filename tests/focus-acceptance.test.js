'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createAcceptance}=require('../delivery/studio/acceptance.cjs');
const {revisionFor,VERSION}=require('../delivery/protocol.cjs');
function fixture(t){
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'trial-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const run={id:'run1',draftId:'d',units:{T02:{}},project:'demo',round:1,revision:'a'.repeat(64),candidateSha:'b'.repeat(40),
    caseExpectations:[{id:'C1',expected:'可选择'}],mergeResult:{sha:'d'.repeat(40)},pr:{number:86}};
 const env={project:'demo',runId:run.id,round:1,build:'441',pr:86,sourceSha:run.candidateSha,commit:run.mergeResult.sha,
   environment:'test',digest:'a'.repeat(64),verified:true,smoke:'通过',url:'http://127.0.0.1:10001/'};
 const machine={trial:false,returns:0,env,run,state};
 const setup=()=>createAcceptance({state,repo:state,project:'demo',getRun:async()=>run,
   deployment:async()=>({...env,receipt:revisionFor(env)}),verifyTrial:async()=>machine.trial,
   rework:async(action,args)=>{machine.note=args.note;machine.returns++;return {count:1,round:2,feedback:'已保留'}}});
 machine.call=(action,row={},note)=>setup()('accept.'+action,{runId:run.id,taskId:'T02',receipt:row.receipt,version:row.version,note},{actor:'local',canRun:true});
 return machine;
}
test('C54/C58 exit has no effect, archive requires an observed trial on this exact build',async t=>{
 const s=fixture(t),row=await s.call('open');
 assert.equal((await s.call('open')).status,'待体验');
 await assert.rejects(s.call('trial',row),/体验/);
 await assert.rejects(s.call('confirm',row),/体验/);
 s.trial=true; const trial=await s.call('trial',row);
 assert.equal(trial.status,'已体验');
 const done=await s.call('confirm',trial);
 assert.equal(done.status,'已归档');assert.equal(done.archive.build,'441');
 s.env.verified=false;
 const {archive}=await s.call('archive');
 assert.equal(archive.evidence.digest,s.env.digest);assert.equal(archive.actor,'local');
 assert.equal(archive.cases[0].id,'C1');assert.equal(s.returns,0);
 const history=await s.call('history');assert.equal(history[0].receipt,row.receipt);assert.equal(history[0].taskId,'T02');
});
test('C55 one decision wins across independent clients',async t=>{
 const s=fixture(t);s.trial=true;
 const row=await s.call('trial',await s.call('open'));
 const other=await s.call('open');
 await s.call('confirm',row);
 await assert.rejects(s.call('return',other,'仍有问题'),/决定冲突/);
 assert.equal(s.returns,0);
});
test('C56/C57/C69 early feedback survives a rebuild but signed experience cannot transfer',async t=>{
 const s=fixture(t),row=await s.call('open');
 const sent=await s.call('return',row,'环境白屏');
 assert.equal(sent.repair.count,1);
 assert.equal(s.note,'环境白屏');
 assert.equal(row.trial,false);
 assert.deepEqual(await s.call('history'),[]);
 await s.call('return',row,'环境白屏');assert.equal(s.returns,1);
 s.env.build='443';s.env.round=s.run.round=2;
 const fresh=await s.call('open');
 assert.equal(fresh.previous,'环境白屏');assert.equal(fresh.trial,false);
 await assert.rejects(s.call('confirm',row),/版本/);
 s.trial=true;
 const done=await s.call('confirm',await s.call('trial',fresh));
 assert.equal(done.archive.rounds,2);assert.equal(done.archive.originalPr,86);
});
test('same run and round cannot promote a swapped build',async t=>{
 const s=fixture(t);await s.call('open');
 s.env.build='442';
 await assert.rejects(s.call('open'),/版本冲突/);
});

test('localhost acceptance provider must confirm a completed exercise for the observed artifact',async t=>{
 const {once}=require('node:events');
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'trial-web-'));
 const run={id:'r',project:'p',round:1,draftId:'one',units:{T02:{}},candidateSha:'a'.repeat(40),
  mergeResult:{status:'merged',sha:'b'.repeat(40)},pr:{number:9,candidateSha:'a'.repeat(40)}};
 const data={build:'342',sourceSha:run.candidateSha,project:'p',runId:'r',round:1,
   pr:9,commit:run.mergeResult.sha,environment:'preview',digest:require('node:crypto').createHash('sha256').update('build').digest('hex')};
 let completed=false;
 const server=require('node:http').createServer((req,res)=>{
   if(req.url==='/artifact')return res.end('build');
   if(req.url.startsWith('/trial?'))return res.end(JSON.stringify({build:data.build,receipt:revisionFor(data),completed}));
   res.end(JSON.stringify({...data,healthy:true}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.close();fs.rmSync(state,{recursive:true,force:true})});
 const base={state,repo:state,project:'p',getRun:async()=>run,
   environment:{name:'preview',origin:'http://127.0.0.1:'+server.address().port}};
 const deployment=require('../delivery/studio/deployment.cjs').createDeployment(base);
 const call=createAcceptance({...base,deployment});
 const access={actor:'local',canRun:true};
 const open=await call('accept.open',{runId:'r'},access);
 await assert.rejects(call('accept.trial',open,access),/体验/);
 completed=true;
 const trial=await call('accept.trial',open,access);
 assert.equal((await call('accept.open',{runId:'r'},{...access,actor:'guest'})).trial,false);
 const done=await call('accept.confirm',trial,access);
 assert.equal(done.archive.build,'342');
});

function manyTasks(t){
 const s=fixture(t);
 const tasks=Array.from({length:19},(_,i)=>({id:'T'+String(i+1).padStart(2,'0'),title:i===10?'面板管理深浅视觉基准':'交付任务 '+(i+1)}));
 Object.assign(s.run,{tasks,title:'项目工作台与交付验收',phase:'review',paused:true,hold:{message:'评审缺少回归记录'},
   units:Object.fromEntries(tasks.map((task,i)=>[task.id,{state:i<17?'PASS':'RUNNING'}])),
   caseExpectations:[{id:'C34',owner:'T11',check:'functional',expected:'确认后重新打开能看到基准图'}],
   evidence:[{version:VERSION,check:'functional',status:'PASS',candidateSha:s.run.candidateSha,platform:'web',revision:s.run.revision,
     cases:[{id:'C34',status:'PASS',trace:{sha256:'c'.repeat(64)}}]},{check:'review',status:'PASS',candidateSha:'e'.repeat(40)}],platform:'web'});
 const options={state:s.state,repo:s.state,project:'demo',getRun:async()=>s.run,
   deployment:async()=>({...s.env,receipt:revisionFor(s.env)})};
 return {...s,read:args=>createAcceptance(options)('accept.open',{runId:s.run.id,...args},{actor:'local',canRun:true})};
}
test('the readiness view lists current proof before task choice and never exposes stale passes',async t=>{
 const s=manyTasks(t);
 s.env.verified=false;s.env.status='未配置验收环境';
 const before=fs.readdirSync(s.state);
 const overview=await s.read();
 assert.equal(overview.verified,false);
 assert.equal(overview.tasks,undefined);
 assert.equal(overview.status,'未配置验收环境');
 assert.equal(overview.summary.total,19);
 assert.equal(overview.summary.done,17);
 assert.equal(overview.summary.blocker,s.run.hold.message);
 assert.deepEqual(overview.summary.cases,[{id:'C34',expected:'确认后重新打开能看到基准图',status:'PASS'}]);
 assert.equal(overview.summary.checks.find(c=>c.name==='review').status,'STALE');
 assert.equal((await s.read({taskId:'T11'})).summary.title,'面板管理深浅视觉基准');
 const evidence=s.run.evidence[0];
 delete evidence.cases[0].trace;
 const missingTrace=(await s.read()).summary;
 assert.equal(missingTrace.checks.find(c=>c.name==='functional').status,'INVALID');
 assert.equal(missingTrace.cases[0].status,'INVALID');
 s.run.evidence.push(evidence);
 assert.equal((await s.read()).summary.cases[0].status,'CONFLICT');
 s.run.evidence.pop();evidence.cases[0].trace={sha256:'c'.repeat(64)};

 assert.deepEqual(fs.readdirSync(s.state),before);
 await assert.rejects(s.read({taskId:'T20'}),/未知任务/);
 s.env.verified=true;s.env.status='已部署';
 const prepared=await s.read();
 assert.equal(prepared.tasks.length,19);
 assert.equal(prepared.receipt,undefined);
 assert.equal((await s.read({taskId:'T11'})).taskId,'T11');
});

test('an empty archive never presents a task list and a lone archive opens directly',async t=>{
 const s=fixture(t);
 s.run.units.T01={};
 const read=()=>createAcceptance({state:s.state,repo:s.state,project:'demo',getRun:async()=>s.run})('accept.archive',{runId:'run1'});
 const absent=await read();
 assert.equal(absent.status,'暂无归档');
 assert.equal(absent.tasks,undefined);
 const row=await s.call('open');
 s.trial=true;
 await s.call('confirm',await s.call('trial',row));
 const result=await read();
 assert.equal(result.taskId,'T02');
 assert.equal(result.archive.build,'441');
 assert.equal(result.tasks,undefined);
});

test('blocked acceptance stays compact and readable in both themes, task search opens only for a verified build', async t=>{
 const s=manyTasks(t);
 s.env.status='未配置验收环境';s.env.verified=false;
 const {launchBrowser}=require('../packages/verifier/playwright-collector');
 const browser=await launchBrowser(require('playwright-core').chromium);
 t.after(()=>browser.close());
 const assets=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:path.resolve(__dirname,'..'),contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';
   import {EnvironmentAcceptance} from './web/src/components/EnvironmentAcceptance';
   import './web/src/styles/tokens.css';
   const root=createRoot(document.getElementById('app'));
   window.display=()=>root.render(<EnvironmentAcceptance projectId="demo" runId="run1" close={()=>root.render(null)}/>);
   display();`},write:false,bundle:true,outfile:'preview.js',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles;
 const page=await browser.newPage({viewport:{width:1280,height:720}});
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 const calls=[];
 let repair,attempts=0;
 await page.route('**/*',async route=>{
   const req=route.request();
   if(req.url()==='http://localhost/studio/project'){
     const {args,action}=req.postDataJSON();
     calls.push([action,args.taskId]);
     if(repair){
       if(action==='accept.open')return route.fulfill({json:{verified:true,runId:'run1',taskId:'T11',
         receipt:'receipt',version:3,status:'已打回',decisionId:'D3',repair:{count:1,status:'待准备'}}});
       assert.deepEqual(args,{runId:'run1',taskId:'T11',decisionId:'D3'});
       if(action==='repair.resume'){
         attempts++;
         repair={...repair,status:'已恢复',reason:undefined};
         return route.fulfill({json:{...repair,status:'恢复中'}});
       }else assert.equal(action,'repair.get');
       return route.fulfill({json:repair});
     }
     return route.fulfill({json:await s.read(args)});
   }
   if(req.url()==='http://localhost/'){
     return route.fulfill({contentType:'text/html;charset=UTF-8',body:'<!doctype html><html lang="zh"><style>body{margin:0;background:#172236}header{height:38px}#deck{padding:40px;color:white;font:22px system-ui}</style><body><header>DevBaton</header><div id="deck">交付看板</div><div id="app"></div></body></html>'});
   }
   return route.abort();
 });
 page.setDefaultTimeout(12000);
 const node=id=>page.getByTestId(id);
 const loadApp=async(theme='dark')=>{
   await page.goto('http://localhost/');
   await page.evaluate(key=>localStorage.setItem('devbaton.factory.theme',key),theme);
   for(const file of assets)if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
   await page.addScriptTag({content:assets.find(a=>a.path.endsWith('.js')).text});
 };
 for(const [theme,width,height] of [['light',1280,720],['dark',1040,620]]){
   await page.setViewportSize({width,height});
   await loadApp(theme);
   await node('accept.overview').waitFor();
   await page.getByText('评审缺少回归记录',{exact:false}).first().waitFor();
   assert.match(await node('accept.progress').textContent(),/17\s*\/\s*19/);
   assert.equal(await page.locator('iframe').count(),0);
   assert.equal(await page.locator('.ea-root').getAttribute('data-appearance'),theme);
   assert.equal(await page.locator('header').isVisible(),true);
   assert.equal(await node('accept.taskFilter').count(),0);
   assert.equal(await node('accept.confirm').count(),0);
   assert.equal(await page.getByText('已过期',{exact:true}).count(),1);
   await node('accept.cases').click();
   await page.getByText('确认后重新打开能看到基准图').waitFor();
   const size=await node('accept.overview').boundingBox();
   assert.ok(size.height<height-35&&size.width<width-80,JSON.stringify(size));
   assert.equal(await page.evaluate(()=>document.body.scrollHeight>innerHeight),false);
   await page.keyboard.press('Escape');
   await node('accept.overview').waitFor({state:'detached'});
 }
 assert.ok(calls.every(([action,id])=>action==='accept.open'&&!id));
 s.env.verified=true;s.env.status='已部署';
 await page.evaluate(()=>window.display());
 await node('accept.taskFilter').fill('深浅');
 assert.equal(await page.getByText('面板管理深浅视觉基准').count(),1);
 await page.getByText('面板管理深浅视觉基准').click();
 await node('trial.frame').waitFor();
 assert.equal(await page.locator('header').isVisible(),false);
 await node('accept.evidence').click();
 await page.getByText('确认后重新打开能看到基准图',{exact:false}).waitFor();
 await node('accept.trial').click();
 assert.equal(await node('accept.confirm').isDisabled(),true);
 assert.deepEqual(calls.at(-1),['accept.open','T11']);
 repair={count:1,status:'恢复失败',reason:'请登录原开发账号',feedback:'已保留',canResume:true};
 await loadApp();
 await page.getByText('请登录原开发账号',{exact:true}).waitFor();
 assert.equal(attempts,0);
 await node('repair.resume').evaluate(button=>{button.click();button.click()});
 await page.getByText('已恢复',{exact:true}).waitFor();
 assert.equal(attempts,1);
 await loadApp();
 await page.getByText('已恢复',{exact:true}).waitFor();
 assert.equal(await node('repair.resume').count(),0);
 assert.equal(attempts,1);
 assert.deepEqual(errors,[]);
});

test('board reflects decisions only for matching run, round and merge, without exposing feedback',async t=>{
 const s=fixture(t);
 const snapshot=()=>require('../delivery/studio/board-decisions.cjs').decisionsFor({state:s.state,repo:s.state,project:'demo'})(s.run);
 s.run.mergeResult.status='merged';
 s.run.units.T03={};
 const row=await s.call('open');
 s.trial=true;
 await s.call('confirm',await s.call('trial',row));
 assert.deepEqual(snapshot(),{total:2,archived:1,returned:[],replaced:0});
 delete s.run.units.T03;
 assert.equal(snapshot().total,1);
 s.run.round++;
 assert.equal(snapshot(),undefined);
 s.env.round++;s.env.build='442';
 await s.call('return',await s.call('open'),'私密反馈');
 assert.deepEqual(snapshot(),{total:1,archived:0,returned:['T02'],replaced:0});
 s.run.mergeResult.sha='e'.repeat(40);
 assert.equal(snapshot(),undefined);
});

test('task progress is scoped to the verified build and person, external presentation grants no trial',async t=>{
 const s=fixture(t);
 s.run.units.T03={};
 const api=createAcceptance({state:s.state,repo:s.state,project:'demo',getRun:async()=>s.run,
   config:{acceptanceEnvironment:{presentation:'external',trialTaskId:'T02',trialCommit:s.env.commit,trialHint:'核对看板筛选'}},
   deployment:async()=>({...s.env,receipt:revisionFor(s.env)})});
 const read=(actor,taskId)=>api('accept.open',{runId:s.run.id,taskId},{actor});
 const first=await read('local','T02');
 assert.equal(first.presentation,'external');
 assert.equal(first.trialHint,'核对看板筛选');
 assert.equal(first.trial,false);
 assert.equal((await read('local')).suggestedTask,'T02');
 assert.equal((await read('local','T03')).trialHint,undefined);
 s.trial=true;
 const trial=await s.call('trial',first);
 assert.deepEqual((await read('local')).tasks.map(r=>r.status),['已体验','待体验']);
 assert.equal((await read('other')).tasks[0].status,'待体验');
 await s.call('confirm',trial);
 assert.equal((await read('local')).tasks[0].status,'已归档');
 assert.equal((await read('local')).suggestedTask,undefined);
 s.env.build='next';
 assert.equal((await read('local')).tasks[0].status,'待体验');
});

test('continuous acceptance skips decisions, wraps around and never credits another task or actor',async t=>{
 const s=fixture(t);s.run.units={T01:{},T02:{},T03:{}};
 const read=actor=>createAcceptance({state:s.state,repo:s.state,project:'demo',getRun:async()=>s.run,
   deployment:async()=>({...s.env,receipt:revisionFor(s.env)})})('accept.open',{runId:s.run.id,taskId:'T03'},{actor});
 const first=await s.call('open');
 assert.deepEqual(first.progress,{total:3,remaining:3,nextTaskId:'T03',experienced:false});
 s.trial=true;
 const done=await s.call('confirm',await s.call('trial',first));
 assert.equal(done.progress.remaining,2);
 assert.equal(done.progress.nextTaskId,'T03');
 const next=await read('local');
 assert.equal(next.progress.experienced,true);
 assert.equal(next.trial,false);
 assert.equal(next.progress.nextTaskId,'T01');
 assert.equal((await read('guest')).progress.experienced,false);
 assert.equal((await s.call('history')).length,1);
});

test('desktop acceptance requires matching native build, platform, and a provider-confirmed application session',async t=>{
 const s=fixture(t);
 const run=s.run;run.mergeResult.status='merged';run.pr.candidateSha=run.candidateSha;
 const env={presentation:'desktop',desktopPlatform:'darwin',name:'staging'};
 const data={project:'demo',runId:run.id,round:run.round,pr:run.pr.number,sourceSha:run.candidateSha,
   commit:run.mergeResult.sha,environment:'staging',build:'app-441',desktopPlatform:'darwin',
   digest:require('node:crypto').createHash('sha256').update('app package').digest('hex')};
 let receipt={receipt:revisionFor(data),build:data.build,completed:true};
 const server=require('node:http').createServer((req,res)=>{
   if(req.url==='/artifact')return res.end('app package');
   res.end(JSON.stringify(req.url.startsWith('/trial?')?receipt:{...data,healthy:true}));
 });
 server.listen(0,'127.0.0.1');await require('node:events').once(server,'listening');
 t.after(()=>server.close());
 env.origin='http://127.0.0.1:'+server.address().port;
 const ctx={state:s.state,repo:s.state,project:'demo',getRun:async()=>run,environment:env,config:{acceptanceEnvironment:env}};
 const deployment=require('../delivery/studio/deployment.cjs').createDeployment(ctx);
 const call=createAcceptance({...ctx,deployment}),access={actor:'tester',canRun:true};
 const row=await call('accept.open',{runId:run.id,taskId:'T02'},access);
 assert.equal(row.presentation,'desktop');
 assert.equal(row.desktopPlatform,'darwin');
 await assert.rejects(call('accept.trial',row,access),/体验/);
 receipt={...receipt,kind:'desktop',desktopPlatform:'win32',digest:data.digest,commit:data.commit,sessionId:'app-1'};
 await assert.rejects(call('accept.trial',row,access),/体验/);
 receipt.desktopPlatform='darwin';receipt.digest='a'.repeat(64);
 await assert.rejects(call('accept.trial',row,access),/体验/);
 receipt.digest=data.digest;
 const trial=await call('accept.trial',row,access);
 const done=await call('accept.confirm',trial,access);
 assert.equal(done.archive.evidence.desktopPlatform,'darwin');
});

test('P12 one feature, two paths, atomic decisions and per-task proof on the current build',async t=>{
 const s=fixture(t),{run,env}=s;
 const ids=['T01','T02','T03','T04','T05','T06'];
 env.desktopPlatform='darwin';
 run.platform='web';
 run.units=Object.fromEntries(ids.map(id=>[id,{state:'PASS'}]));
 run.caseExpectations=ids.map((owner,i)=>({owner,id:'C'+i,check:i<4?'functional':'cmd',expected:'ready'}));
 const common={version:VERSION,platform:run.platform,project:run.project,round:run.round,revision:run.revision,candidateSha:run.candidateSha,status:'PASS'};
 run.evidence=[{...common,check:'functional',cases:ids.slice(0,4).map((_,i)=>({id:'C'+i,status:'PASS',trace:{sha256:'c'.repeat(64)}}))},
   {...common,check:'cmd',exitCode:0,cases:[4,5].map(i=>({id:'C'+i,status:'PASS',input:'tool -v',observed:'1.0'}))}];
 const groups=[{feature:'Inspect',path:'preview',platform:'darwin',tasks:ids.slice(0,4)},
   {feature:'Inspect',path:'version',platform:'cli',tasks:ids.slice(4)}];
 const host=createAcceptance({state:s.state,repo:s.state,project:run.project,getRun:async()=>run,
   deployment:async()=>({...env,receipt:revisionFor(env)}),verifyTrial:async(e,g,actor)=>g.path==='preview'&&actor==='local',
   config:{acceptanceEnvironment:{groups}}});
 const call=(action,args={},actor='local')=>host('accept.'+action,{runId:run.id,...args},{actor,canRun:true});
 const page=await call('groups');
 const [desk,cli]=page.groups;
 assert.equal(desk.members.length,4);assert.equal(cli.members.length,2);
 assert.deepEqual(cli.members[0].cases[0].cli,{input:'tool -v',actual:'1.0',exitCode:0});
 const request=(group,operation)=>({groupId:group.id,operation,receipt:page.receipt,members:group.members.map(({id,version})=>({id,version}))});
 const start=request(desk,'trial');
 await assert.rejects(call('batch',start,'someone'));
 await assert.rejects(call('batch',{...start,members:[start.members[0],{id:'T06',version:0}]}));
 assert.equal((await call('groups')).groups[0].members[0].version,0);
 const trial=await call('batch',start);
 assert.equal(trial.groups[0].status,'已体验');
 const done=request(trial.groups[0],'confirm');
 await assert.rejects(call('batch',{...done,members:[done.members[0],{id:'T02',version:0}]}));
 assert.equal((await call('groups')).groups[0].status,'已体验');
 done.members.pop();
 const first=await call('batch',done);
 assert.equal(first.groups[0].status,'部分完成');
 assert.deepEqual(await call('batch',done),first);
 assert.equal((await call('history')).length,3);
 const record=await call('archive',{taskId:'T02'});
 assert.deepEqual(record.archive.cases.map(c=>c.id),['C1']);
 assert.deepEqual(record.archive.checks[0].cases.map(c=>c.id),['C1']);
 s.env.round=run.round=2;s.env.build='442';
 await assert.rejects(call('batch',done));
 const after=await call('groups');
 assert.equal(after.groups[0].status,'待体验');
 assert.equal(after.groups[0].canBatch,false);
});

test('P17 same route and build cannot transfer an exercise between two features or users',async t=>{
 const {run,state,env}=fixture(t);
 const ids=['A','B'];
 run.units={A:{},B:{}};run.platform='web';
 run.caseExpectations=ids.map(owner=>({owner,id:'C'+owner,check:'functional',expected:owner}));
 run.evidence=[{check:'functional',platform:'web',version:VERSION,status:'PASS',runId:run.id,round:1,
   candidateSha:run.candidateSha,revision:run.revision,project:run.project,
   cases:ids.map(owner=>({id:'C'+owner,status:'PASS',trace:{sha256:'8'.repeat(64)}}))}];
 const groups=ids.map(id=>({feature:id,platform:'web',path:'/board',tasks:[id]}));
 const receipt=revisionFor(env);
 let trial;
 t.mock.method(globalThis,'fetch',async()=>Response.json(trial));
 const host=createAcceptance({state,repo:state,project:run.project,getRun:async()=>run,
   deployment:async()=>({...env,receipt}),config:{acceptanceEnvironment:{groups}}});
 const call=(method,data={})=>host('accept.'+method,{runId:run.id,...data},{actor:'me',canRun:true});
 const [a,b]=(await call('groups')).groups;
 const batch={receipt,groupId:b.id,operation:'trial',members:[{id:'B',version:0}]};
 trial={...env,receipt,completed:true,actor:'me',path:'/board',platform:'web',task:'A',feature:'A',groupId:a.id};
 await assert.rejects(call('batch',batch),/体验/);
 const row=await call('open',{taskId:'B'});
 await assert.rejects(call('trial',row),/体验/);
 delete trial.groupId;delete trial.task;delete trial.feature;
 await assert.rejects(call('batch',batch),/体验/);
 trial.actor='other';await assert.rejects(call('trial',row),/体验/);
 trial={...trial,actor:'me',task:'B',feature:'B',groupId:b.id};
 assert.equal((await call('trial',row)).trial,true);
});
