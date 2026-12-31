'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {git}=require('../delivery/git.cjs');
const {createRework}=require('../delivery/studio/rework.cjs');

async function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'rework-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const repo=path.join(root,'repo'),state=path.join(root,'state');
  fs.mkdirSync(repo);
  await git(repo,['init','-b','dev']);
  async function commit(name){
    await git(repo,['commit','--allow-empty','-m',name]);
    return git(repo,['rev-parse','HEAD']);
  }
  const prior=await commit('before'),merged=await commit('merged'),latest=await commit('latest');
  const developer={thread:'S28',engine:'codex',account:'account-1',cwd:repo};
  const run={id:'r1',project:'demo',round:1,units:{T02:{developer:{...developer,thread:'spoofed'}}},target:'dev',
    mergeResult:{status:'merged',sha:merged},pr:{number:86,candidateSha:prior},candidateSha:prior};
  const deployed={verified:true,project:'demo',runId:'r1',round:1,build:'441',pr:86,sourceSha:prior,
    commit:merged,environment:'test',digest:'a'.repeat(64),receipt:'b'.repeat(64),smoke:'通过'};
  const input={runId:'r1',taskId:'T02',decisionId:'D1',receipt:deployed.receipt,note:'未保留筛选'};
  const attempts=[],runs={r1:run};
  const options={project:'demo',repo,state,getRun:async id=>runs[id],deployment:async()=>deployed,
    resolveOwner:async({run,taskId})=>run.id&&taskId==='T02'?developer:null,
    refreshDev:async()=>git(repo,['rev-parse','refs/heads/dev']),
    resumeOwner:async args=>{attempts.push(args);return args}};
  const access={canRun:true};
  const call=(action,extra={},rights=access)=>createRework(options)('repair.'+action,{...input,...extra},rights);
  return {repo,prior,latest,run,developer,deployed,options,call,attempts,runs,commit};
}
test('C50 C52 同一决定并发、重启、部署切换后重放仅记一次，保留原 PR 与反馈',async t=>{
  const {call,deployed,run,repo,latest,attempts}=await fixture(t);
  const original=structuredClone(run);
  await assert.rejects(call('return',{},{}),/权限/);
  await assert.rejects(call('return',{receipt:'c'.repeat(64)}),/环境|部署/);
  const [a,b]=await Promise.all([call('return'),call('return')]);
  assert.deepEqual(a,b);assert.equal(a.owner,'T02');assert.equal(a.thread,'S28');
  assert.equal(a.round,2);assert.equal(a.originalPr,86);assert.equal(a.checks,'待重验');
  deployed.verified=false;
  assert.deepEqual(await call('return'),a);
  await assert.rejects(call('return',{note:'覆盖'}),/冲突/);
  const ready=await call('prepare');
  assert.equal(ready.baseSha,latest);assert.equal(ready.branchCount,1);
  const again=await call('prepare');
  assert.equal(again.branch,ready.branch);assert.equal(again.count,1);
  assert.equal(await git(repo,['branch','--show-current']),'dev');
  assert.equal(await git(repo,['rev-parse',ready.branch]),latest);
  const resumed=await call('resume');
  assert.equal(resumed.status,'已恢复');assert.equal((await call('resume')).status,'已恢复');
  assert.equal(attempts.length,1);assert.notEqual(attempts[0].cwd,repo);
  assert.equal(attempts[0].evidence.build,'441');assert.equal(attempts[0].note,'未保留筛选');
  assert.equal(attempts[0].regression.owner,'T02');assert.deepEqual(run,original);
});
test('C51 断线后手动恢复同一账号与线程，不以新线程替代',async t=>{
  const {call,options,attempts,developer}=await fixture(t);
  await call('return');
  const resume=options.resumeOwner;
  options.resumeOwner=async()=>{throw Error('断开')};
  const failed=await call('resume');assert.equal(failed.status,'恢复失败');assert.equal(failed.fresh,0);
  options.resumeOwner=async args=>({...args,thread:'other'});
  assert.equal((await call('resume')).status,'恢复失败');
  options.resumeOwner=resume;developer.account='other';
  assert.equal((await call('resume')).status,'恢复失败');assert.equal(attempts.length,0);
  developer.account='account-1';
  const ok=await call('resume');
  assert.equal(ok.thread,'S28');assert.equal(ok.status,'已恢复');assert.equal(ok.count,1);
});
test('C53 dev 回退时不创建工作树或分支，保留反馈待修复',async t=>{
  const {call,options,prior,repo}=await fixture(t);
  await call('return');
  options.refreshDev=async()=>prior;
  const result=await call('prepare');
  assert.equal(result.status,'基线不符');assert.equal(result.branchCount,0);
  assert.equal((await call('get')).feedback,'已保留');
  assert.equal(await git(repo,['branch','--list','repair/*']),'');
});
test('新 PR 必须绑定本轮基线、回归红灯及候选绿灯，旧 PR 或过期检查不放行',async t=>{
  const {call,runs,run,latest,commit,deployed}=await fixture(t);
  await call('return');const result=await call('resume');
  const candidateSha=await commit('new candidate');
  runs.r2={...run,id:'r2',candidateSha,mergeResult:{status:'merged',sha:await commit('new merge')},
    pr:{number:86,candidateSha},mergeChecks:{eligible:true,candidateSha,round:1,baseSha:latest,
      tdd:{status:'PASS',redIds:[]},visual:{status:'NOT_APPLICABLE',reason:'无 UI'}}};
  const verify=()=>call('verify',{repairRunId:'r2'});
  await assert.rejects(verify(),/PR/);
  runs.r2.pr.number=87;await assert.rejects(verify(),/回归/);
  runs.r2.mergeChecks.tdd.redIds=[result.regression.id];runs.r2.mergeChecks.eligible=false;
  await assert.rejects(verify(),/验收|检查/);
  runs.r2.mergeChecks.eligible=true;
  const done=await verify();assert.equal(done.checks,'通过');assert.equal(done.newPr,87);
  assert.equal(done.originalPr,86);
  assert.deepEqual(await verify(),done);
  Object.assign(deployed,{runId:'r2',pr:87,sourceSha:candidateSha,commit:done.newCommit,build:'442',receipt:'c'.repeat(64)});
  const next=await call('return',{runId:'r2',decisionId:'D2',note:'仍未保留筛选',receipt:deployed.receipt});
  assert.equal(next.round,3);assert.equal(next.previousDecisionId,'D1');
  assert.equal(next.originalPr,87);assert.equal(next.checks,'待重验');
  assert.notEqual(next.regression.id,result.regression.id);
  assert.deepEqual(await call('get'),done);
});

test('私有检查点不可用时，无论客户端或公开运行状态提供什么线程，都只保留反馈',async t=>{
  const {call,options,attempts,repo}=await fixture(t);
  const trusted=options.resolveOwner;
  delete options.resolveOwner;
  const saved=await call('return',{thread:'foreign',developer:{thread:'other'}});
  assert.equal(saved.status,'待恢复');assert.equal(saved.thread,undefined);
  assert.equal(saved.feedback,'已保留');
  assert.equal((await call('resume')).status,'待恢复');
  assert.equal(attempts.length,0);assert.equal(await git(repo,['branch','--list','repair/*']),'');
  options.resolveOwner=trusted;
  assert.equal((await call('resume')).thread,'S28');
  assert.equal(attempts.length,1);
  assert.equal(attempts[0].thread,'S28');
  assert.doesNotMatch(JSON.stringify(await call('get')),/spoofed|account-1|foreign/);
});

test('C51 本机工作台从私有开发检查点恢复，换号、旧记录、只读或伪造线程不能派发', {skip:process.platform==='win32'}, async t=>{
  const {repo,options,run,latest}=await fixture(t);
  const {state}=options;
  const {projectService}=require('../delivery/desktop/http.cjs');
  const {createService}=require('../delivery/studio/service.cjs');
  const {artifacts,revisionFor}=require('../delivery/protocol.cjs');
  const draft=require('../delivery/examples/demo/draft.cjs').drafts(latest).original;
  draft.project=run.project;
  const bin=path.dirname(repo),calls=path.join(bin,'calls'),login=path.join(bin,'login');
  const fake=path.join(bin,'claude');
  fs.writeFileSync(fake,`#!${process.execPath}
    const fs=require('node:fs'),args=process.argv.slice(2);
    if(args[0]==='auth'){
      console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',email:fs.readFileSync(${JSON.stringify(login)},'utf8')}));
    }else{
      fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({args,cwd:process.cwd()})+'\\n');
      if(args.includes('--resume'))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1700);
      console.log(JSON.stringify({session_id:'private-001',result:'ok'}));
    }`,{mode:0o755});
  fs.writeFileSync(login,'user@example.invalid');
  const old=process.env.PATH;
  process.env.PATH=bin+path.delimiter+old;
  t.after(()=>{process.env.PATH=old});
  const config={project:run.project,repo,state,platform:draft.platform,defaultAgent:'dev',agents:{dev:{provider:'claude'}}};
  const tree=path.join(state,'implement'),store=path.join(bin,'blobs');
  const worker=require('../delivery/worker.cjs').worker(config,tree,{...artifacts(store),root:store});
  run.revision=revisionFor(draft);
  const result=await worker({...draft,revision:run.revision,runId:run.id,jobKey:'one',task:draft.tasks[0]},
    {signal:new AbortController().signal});
  assert.equal(result.status,'PASS');
  const taskId=draft.tasks[0].id;
  run.units={[taskId]:{state:'PASS',attempts:[{result}],commit:result.candidateSha,sessionId:'spoofed'}};
  const client={info:{},call:async name=>{assert.equal(name,'run_status');return run}};
  const make=()=>projectService({...options,config,client,resolveOwner:undefined,resumeOwner:undefined},createService);
  const data={runId:run.id,taskId,decisionId:'D2'};
  const studio=make();
  let adapters;
  const capture=projectService({project:run.project,repo,state,config,client},host=>{adapters=host});
  t.after(()=>{capture.close();studio.close()});
  const repair=createRework({...options,resolveOwner:adapters.resolveOwner,resumeOwner:adapters.resumeOwner,privateOwner:true});
  const request={...data,receipt:'b'.repeat(64),note:'筛选丢失'};
  const saved=await repair('repair.return',request,{canRun:true});
  assert.equal(saved.status,'待准备');
  const rows=()=>fs.readFileSync(calls,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows().length,1);
  const resume=()=>studio.call('repair.resume',{...data,thread:'spoofed',cwd:repo});
  fs.writeFileSync(login,'other@example.invalid');
  const blocked=await resume();
  assert.match(blocked.reason,/账号/);
  assert.equal(blocked.branchCount,0);assert.equal(rows().length,1);
  fs.writeFileSync(login,'user@example.invalid');
  config.readOnly=true;
  const readOnly=make();
  await assert.rejects(readOnly.call('repair.resume',data),/权限/);readOnly.close();
  config.readOnly=false;
  assert.equal((await resume()).status,'恢复中');
  assert.equal((await resume()).status,'恢复中');
  let ok;
  for(let i=0;i<70;i++){
    ok=await studio.call('repair.get',data);
    if(ok.status!=='恢复中')break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(ok.status,'已恢复');
  assert.equal((await resume()).status,'已恢复');
  assert.equal(rows().length,2);
  const sent=rows()[1];
  assert.equal(sent.args[sent.args.indexOf('--resume')+1],'private-001');
  assert.match(sent.args.at(-1),/筛选丢失/);
  assert.equal(await git(sent.cwd,['branch','--show-current']),ok.branch);
  assert.notEqual(sent.cwd,repo);
  assert.doesNotMatch(JSON.stringify(ok),/private-001|example.invalid|spoofed/);
  const marker=path.join(tree,fs.readdirSync(tree).find(name=>/^unit-.*\.json$/.test(name)));
  const oldMarker=JSON.parse(fs.readFileSync(marker,'utf8'));
  assert.doesNotMatch(JSON.stringify(oldMarker),/example.invalid/);
  delete oldMarker.developer.recovery;
  fs.writeFileSync(marker,JSON.stringify(oldMarker));
  await assert.rejects(adapters.resolveOwner({run,taskId}),/检查点/);
});

test('C51 Codex 只核对本机账号及指定线程，不发送对话或建立会话',async()=>{
  const {nativeIdentity}=require('../delivery/studio/worker-recovery.cjs');
  const trace=[];
  let account={type:'chatgpt',email:'a@example.invalid'},thread='old';
  const probe=async(command,args,onLine)=>{
    assert.equal(command,'codex');assert.deepEqual(args,['app-server']);
    let code;
    const send=(method,params,id)=>{
      trace.push([method,params]);
      if(id)onLine(JSON.stringify({id,result:id===2?{account}:{thread:{id:thread}}}),send,finish);
    };
    const finish=value=>{code=value};
    onLine('{"id":1,"result":{}}',send,finish);
    return {code};
  };
  const inspect=()=>nativeIdentity({provider:'codex'},'old',probe);
  assert.match(await inspect(),/^[a-f0-9]{64}$/);
  assert.deepEqual(trace,[['initialized',undefined],['account/read',{refreshToken:false}],['thread/read',{threadId:'old',includeTurns:false}]]);
  thread='other';assert.equal(await inspect(),undefined);
  account={type:'apiKey'};assert.equal(await inspect(),undefined);
  assert.equal(await nativeIdentity({provider:'agy-cli'},'old',()=>assert.fail()),undefined);
});

test('Codex account lookup and clean exit alone cannot prove a requested thread was read',async()=>{
  const {nativeIdentity}=require('../delivery/studio/worker-recovery.cjs');
  const account={type:'chatgpt',email:'fixture@example.invalid'};
  for(const events of [
    [{id:1},{id:2,result:{account}}],
    [{id:1},{id:2,result:{account}},{id:3,result:{thread:{id:'other'}}}],
    [{id:3,result:{thread:{id:'old'}}},{id:1},{id:2,result:{account}}],
    [{id:1},{id:2,result:{account}},{id:3,error:{message:'unavailable'}}]
  ]){
    const inspect=async(_command,_args,onLine)=>{
      for(const event of events)onLine(JSON.stringify(event),()=>{},()=>{});
      return {code:0};
    };
    assert.equal(await nativeIdentity({provider:'codex'},'old',inspect),undefined);
  }
});
