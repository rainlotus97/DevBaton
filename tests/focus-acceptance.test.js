'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createAcceptance}=require('../delivery/studio/acceptance.cjs');
const {revisionFor}=require('../delivery/protocol.cjs');
function fixture(t){
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'trial-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const run={id:'run1',draftId:'d',units:{T02:{}},project:'demo',round:1,revision:'a'.repeat(64),candidateSha:'b'.repeat(40),
    caseExpectations:[{id:'C1',expected:'可选择'}],mergeResult:{sha:'d'.repeat(40)},pr:{number:86}};
 const env={project:'demo',runId:run.id,round:1,build:'441',pr:86,sourceSha:run.candidateSha,commit:run.mergeResult.sha,
   environment:'test',digest:'a'.repeat(64),verified:true,smoke:'通过',url:'http://127.0.0.1:10001/'};
 const machine={trial:false,returns:0,env,run};
 const setup=()=>createAcceptance({state,repo:state,project:'demo',getRun:async()=>run,
   deployment:async()=>({...env,receipt:revisionFor(env)}),verifyTrial:async()=>machine.trial,
   rework:async()=>{machine.returns++;return {count:1,round:2,feedback:'已保留'}}});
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
