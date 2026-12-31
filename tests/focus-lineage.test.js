'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {taskHistory}=require('../delivery/status.cjs');
const row=(round,build,project='devbaton')=>({
  project,id:'run'+round,draftId:'D',draftVersion:3,round,candidateSha:String(round).repeat(40),
  pr:{number:85+round}, deployment:{build,sourceSha:String(round).repeat(40),commit:'a'.repeat(40)},
  units:{T02:{attempts:[{id:'a'+round,result:{context:{sessionId:'private'}}}]}},
  evidence:[{check:'functional',status:'PASS',candidateSha:String(round).repeat(40)}]
});
const scope={project:'devbaton',draftId:'D',taskId:'T02'};
test('C01 history isolates projects and reads previous builds without changing the current round',()=>{
 const b=row(2,'443'),a=row(1,'441');
 const h=taskHistory([b,a,row(4,'different','B'),b],scope);
 assert.equal(h.current,2);
 assert.deepEqual(h.rounds.map(r=>r.build),['441','443']);
 assert.equal(h.rounds[0].pr,86);
 assert.equal(h.rounds[1].verifiedSource,true);
 assert.equal(JSON.stringify(h).includes('private'),false);
 assert.equal(taskHistory([b],{...scope,draftId:'other'}).rounds.length,0);
});
test('C02 legacy and mismatched builds remain readable, never count as verified',()=>{
 const legacy=row(1,'441');delete legacy.deployment;
 const newer=row(2,'443');newer.deployment.sourceSha=legacy.candidateSha;
 const h=taskHistory([legacy,newer],scope);
 assert.deepEqual(h.rounds.map(r=>r.verifiedSource),[false,false]);
 assert.equal(h.rounds[0].build,null);
 assert.equal(h.rounds[1].build,'443');
});
