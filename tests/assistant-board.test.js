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
  request.candidateSha=commit('A'.repeat(60000));
  assert.equal((await reviewPacket(dir,request)).mode,'scoped');
});
