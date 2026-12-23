// Scripted demo only. Exercises the wire format. Never a model or a live proof.
function demoReview(input) {
  const packet=JSON.parse(input.trim().split('\n').at(-1));
  const files=JSON.parse(input.match(/Candidate anchors \[path,example line\] (.*)\.$/m)[1]);
  const rows=[];
  function add(summary,behavior=null,path=null,line=null){
    rows.push({severity:'note',path,line,behavior,summary:'Fixture '+summary});
  }
  const source=new Map();
  require('../../review-coverage.cjs').ranges(input,source);
  for(const [name,n] of files){
    const [line,text]=[...(source.get(name)||[])].find(([,s])=>s.trim().length>=6)||[n,''];
    add('[standards] '+name+' controlled demo change: `'+text+'`.',null,name,line);
  }
  const controls=packet.evidence?.find(c=>c.check==='functional')?.cases||[];
  for(const goal of packet.required||[])add('[behavior] Scripted goal '+goal.id+' with expected results '+goal.requirement,goal.id);
  for(const c of packet.cases||[])add('[behavior] '+c.id+' '+(controls.find(x=>x.id===c.id)?.lastAssertion?.testId||'')+' expected '+c.expected);
  add('[behavior] Demo adapter, no live model verdict.');
  add('[standards] Controlled candidate verified by test harness.');
  add('[performance] Fixture, does not measure latency.');
  add('[memory] Fixture, no leak measurement.');
  return {status:'PASS',findings:rows};
}
module.exports={demoReview};
