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
