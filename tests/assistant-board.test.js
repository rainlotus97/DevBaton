const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {execFileSync}=require('node:child_process');
const {readProof}=require('../delivery/local-proof.cjs');
const {reviewPacket}=require('../delivery/review.cjs');
const {hash}=require('../delivery/protocol.cjs');

function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'db-workbench-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('local receipts are bound to an immutable run, case, SHA and project',t=>{
  const state=temp(t),sha='a'.repeat(40);
  const run={project:'test',platform:'web',id:'run1',candidateSha:sha,baseline:{cases:[{id:'feature'}]}};
  const proof={project:'test',platform:'web',sha,runId:'run1',caseId:'feature',
    rows:[{id:'sample',file:'test.js',status:'PASS',assertions:['assert.ok(value)']}]};
  const bytes=Buffer.from(JSON.stringify(proof)),key='local-'+hash(bytes);
  const folder=path.join(state,'review-receipts');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder,key),bytes);
  assert.equal(readProof({state},run,key,'feature').sha,sha);
  for(const change of [{project:'other'},{id:'other'},{candidateSha:'b'.repeat(40)}])
    assert.throws(()=>readProof({state},{...run,...change},key,'feature'));
  assert.throws(()=>readProof({state},run,key,'other'));
  fs.appendFileSync(path.join(folder,key),' ');
  assert.throws(()=>readProof({state},run,key,'feature'),/损坏/);
});
test('review supplies complete small patches and never presents truncated or unrelated evidence as complete',async t=>{
  const dir=temp(t);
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
  history.supplements=[{sha:candidateSha}];
  history.previousNotes=['proof missing'];
  assert.equal((await reviewPacket(dir,request)).mode,'evidence');
  request.candidateSha=commit('A'.repeat(70000));
  assert.equal((await reviewPacket(dir,request)).mode,'scoped');
});

test('assistant requires explicit invocation, snapshots the planner and accounts once without storing the question',async t=>{
  const db=new (require('node:sqlite').DatabaseSync)(':memory:');
  t.after(()=>db.close());
  const config={project:'sample',platform:'web',modelRoles:require('../delivery/model-policy.cjs').defaultRoles()};
  const ask=require('../delivery/workbench.cjs').assistant(config,db);
  const calls=[];
  let finish;
  t.mock.method(require('../delivery/worker.cjs'),'invokeAgent',async (turn,name,prompt,opts)=>{
    calls.push({turn,name,prompt,opts});
    await new Promise(resolve=>{finish=resolve});
    return {code:0,message:'answer',context:{provider:'codex',model:'example',promptBytes:600,tokens:{input:1200,output:50,cacheRead:300}}};
  });
  const args={question:'private question',confirmed:true};
  await assert.rejects(ask({...args,confirmed:false},[]),/确认/);
  await assert.rejects(ask({...args,question:'x'.repeat(801)},[]),/800/);
  const pending=ask(args,[{title:'task',reason:'waiting',raw:'never include this'}]);
  await assert.rejects(ask(args,[]),/正在回答/);
  finish();
  const result=await pending;
  assert.equal(result.usage.total,1250);
  assert.equal(calls.length,1);
  assert.equal(calls[0].opts.readOnly,true);
  assert.equal(calls[0].opts.role,'planner');
  assert.equal(calls[0].name,config.modelRoles.planner.provider);
  assert.equal(fs.existsSync(calls[0].opts.cwd),false);
  assert.doesNotMatch(calls[0].prompt,/never include this/);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM assistant_usage').all()),/private question/);
});

test('board protects frozen settings, session ownership and serial task groups',()=>{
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

test('proof requires the named passing test and accepts only unrelated filtered skips',()=>{
  const {requirePassingTest}=require('../delivery/local-proof.cjs');
  const output=['TAP version 13','ok 1 - another # SKIP filtered','ok 2 - live proof','1..2',
    '# pass 1','# fail 0','# cancelled 0','# skipped 1','# todo 0'].join('\n');
  requirePassingTest(output,'live proof');
  assert.throws(()=>requirePassingTest(output,'another'));
  assert.throws(()=>requirePassingTest(output.replace('ok 2','not ok 2'),'live proof'));
  assert.throws(()=>requirePassingTest(output.replace('live proof','live proof # SKIP'),'live proof'));
  assert.throws(()=>requirePassingTest(output.replace('pass 1','pass 0'),'live proof'));
});
