const test=require('node:test'),assert=require('node:assert/strict');
const {desktopTrial}=require('../delivery/studio/deployment.cjs');
test('native action must match the live installed build, owner, round and task exactly once',()=>{
 let time=100;
 const identity={platform:'darwin',build:'2.2.0',digest:'a'.repeat(64)};
 const c=desktopTrial({...identity,clock:()=>time});
 const row={actor:'user',project:'project',task:'task',round:2,scene:'task.accept'};
 const n=c.begin(row),actual={...row,...identity,state:'done',completedAt:100};
 for(const field of Object.keys(actual))assert.throws(()=>c.observe(n,{...actual,[field]:null}));
 assert.throws(()=>c.observe('bad',actual));
 assert.equal(c.observe(n,actual).completed,true);
 assert.throws(()=>c.observe(n,actual));
 const m=c.begin(row);time+=900000;assert.throws(()=>c.observe(m,actual));
});

test('unfinished work never hides a completed receipt and cannot be counted toward it',()=>{
 const {validateGroup}=require('../macos/DevBaton/Trial/groups.cjs');
 const task={id:'ok',group:'A',state:'done',round:1,result:{tree:'a'.repeat(64)}};
 const rows=[task,{id:'later',group:'A',state:'queued'}];
 const entry={id:'ok',round:1,tree:task.result.tree};
 assert.deepEqual(validateGroup(rows,[entry]),[task]);
 assert.throws(()=>validateGroup(rows,[entry,{...entry,id:'later'}]));
 assert.throws(()=>validateGroup(rows,[{...entry,round:2}]));
});
