'use strict';
// Offline, read-only audit. This report cannot grant publishing permission.
const fs=require('node:fs'),path=require('node:path');
const {sha,digest}=require('../studio/task-routing.cjs');
const {strict:assert}=require('node:assert');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));

function handoffs(tasks,base){
  assert.deepEqual([...new Set(tasks.map(t=>t.engine))].sort(),['agy','codex','session']);
  assert.equal(new Set(tasks.map(t=>t.lease.key)).size,tasks.length);
  const roots=new Set(),assigned=new Set();
  const audit=tasks.map(t=>{
    const {lease,result}=t;
    assert.equal(t.state,'returned');
    assert.equal(lease.round,t.round);
    assert.equal(lease.engine,t.engine);
    assert.equal(lease.model,t.model);
    assert.equal(lease.candidate,sha(JSON.stringify([t.id,t.text,lease.before])));
    const root=fs.realpathSync(lease.dir);
    assert(root.startsWith(fs.realpathSync(base)+path.sep)&&path.basename(root)===lease.key);
    assert(!roots.has(root));roots.add(root);
    assert.deepEqual(digest(root,t.paths),result.after);
    assert.deepEqual(result.changed,result.after.filter((s,i)=>s.hash!==lease.before[i].hash).map(s=>s.file));
    assert(result.changed.length&&result.at>=lease.at);
    for(const f of result.changed){assert(!assigned.has(f));assigned.add(f)}
    if(t.engine!=='session'){
      assert(t.model&&result.sent===t.model);
      assert(!result.reported||result.reported===result.sent);
    }
    return {engine:t.engine,round:t.round,assignment:lease.candidate,requested:t.model||null,
      reported:result.reported||null,source:result.source,files:result.after};
  });
  const parallel=Math.max(...tasks.map(t=>t.lease.at))<=Math.min(...tasks.map(t=>t.result.at));
  assert(parallel,'工作分派的时间没有交集');
  return {parallel,audit};
}
function report({run,first,second,release}){
  const db=read(path.join(second,'workspace.json'));
  const rows=db.projectList.find(p=>p.id===db.active).tasks;
  const smoke=read(path.join(release,'installed.json')),local=read(path.join(release,'roundtrip.json'));
  assert(smoke.receipt&&smoke.archived===1&&smoke.git===false&&smoke.track===2);
  assert(local.restored&&local.dependencyReleased&&local.receipt.changed===2);
  return {run:run.id,completed:Object.values(run.units).filter(t=>t.state==='PASS').length,total:run.order.length,
    artifactSha256:sha(fs.readFileSync(path.join(release,'DevBaton.dmg'))),
    handoffs:[handoffs(read(path.join(first,'queue.json')),first),handoffs(rows,path.join(second,'runs'))],
    smoke,local,remote:{pr:run.pr?.number||null,merged:run.mergeResult?.sha||null,autoDraftPR:run.autoDraftPR},
    scope:'Local integration evidence only. Not a release gate or a human decision.'};
}
if(require.main===module){
  const [status,first,second,release]=process.argv.slice(2);
  console.log(JSON.stringify(report({run:read(status),first,second,release}),null,2));
}
module.exports={report,handoffs};
