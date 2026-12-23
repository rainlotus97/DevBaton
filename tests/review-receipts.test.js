'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {review}=require('../delivery/review.cjs');
const {artifacts,VERSION}=require('../delivery/protocol.cjs');
const {git}=require('../delivery/git.cjs');
const {contract,ranges,evaluate,locate,compact}=require('../delivery/review-coverage.cjs');
const patch=['diff --git a/server.js b/server.js','@@ -31,3 +31,5 @@ fn',' unchanged','+reject(staleRevision);','+persist(value);',' done'].join('\n');
const request={behaviors:[{id:'save'}],cases:[{id:'save-1'}],evidence:[{check:'functional',cases:[{id:'save-1',lastAssertion:{testId:'status.ok'}}]}]};
const rows=[
 {path:'server.js',severity:'note',line:32,behavior:'save',summary:'[behavior] save-1 returns status.ok after persist, rejects stale requests.'},
 {summary:'[standards] Guard precedes storage writes.'},
 {summary:'[performance] No loop on save.'},
 {summary:'[memory] No retained callbacks.'}];
test('changed file and line, actual final control, all behaviors and risk areas are independently required',()=>{
 const spec=contract(request,ranges(patch),'full').spec;
 assert.deepEqual(spec.files,{'server.js':[32,33]});
 assert.ok(evaluate(spec,rows).complete);
 for(const invalid of [[],[{summary:'ok'}],rows.slice(1),rows.slice(0,3),...[
  {path:'other.js'},{line:31},{behavior:'wrong'},{summary:'[behavior] save-10 status.ok'}, {summary:'[behavior] save-1 status.fake'}
 ].map(ch=>[{...rows[0],...ch},...rows.slice(1)])])assert.equal(evaluate(spec,invalid).complete,false);
});
test('a guessed line, fabricated quote or piled-up tags cannot certify the patch',()=>{
 const source=new Map(),spec=contract(request,ranges(patch,source),'full').spec;
 const check=(quote,rest=rows.slice(1))=>evaluate(spec,[{...rows[0],summary:rows[0].summary+' `'+quote+'`'},...rest],source).complete;
 assert.equal(check('persist(value)'),false);
 assert.equal(check('reject(wrongRevision)'),false);
 assert.equal(check('reject(staleRevision)',[{summary:'[memory][standards][performance] looks good.'}]),false);
 assert.equal(check('reject(staleRevision)'),true);
});
test('only a unique literal in that changed file can resolve a misnumbered note',()=>{
 const src=new Map();ranges(patch,src);
 const note={...rows[0],line:34,summary:'guard uses '+String.fromCharCode(96)+'reject(staleRevision)'+String.fromCharCode(96)};
 for(const other of [{...note,path:'other.js'},{...note,severity:'blocking'},{...note,summary:'line: 34'}])assert.equal(locate([other],src).length,0);
 assert.deepEqual(locate([note],src),[{path:'server.js',from:34,to:32}]);
 const dup=new Map();ranges(patch.replace('persist(value)','reject(staleRevision)'),dup);
 assert.equal(locate([{...note,line:34}],dup).length,0);
});
test('receipt compaction references same-file changed lines only, preserving new observations',()=>{
 const source=new Map();ranges(patch,source);
 const row={file:'server.js',assertions:['persist(value);','unknown()'],observations:['actual']};
 const req={deliveryHistory:{supplements:[{rows:[row,{...row,file:'other.js'}]}]}};
 const [a,b]=compact(req,{source,anchors:{}}).deliveryHistory.supplements[0].rows;
 assert.deepEqual(a.alsoExecutedAtChangedLines,[33]);
 assert.deepEqual(a.assertions,['unknown()']);
 assert.deepEqual(a.observations,['actual']);
 assert.deepEqual(b.assertions,row.assertions);
});
async function candidate(t,profile){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'baton-review-')),repo=path.join(root,'repo');
 fs.mkdirSync(repo);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const g=(...args)=>git(repo,args);
 await g('init','-b','dev');
 fs.writeFileSync(path.join(repo,'client.js'),'exports.payload = mode => ({mode});\n');
 fs.writeFileSync(path.join(repo,'save.js'),'exports.save = (state, update) => {state.mode = update.mode; return 200};\n');
 await g('add','.');await g('commit','-m','baseline');
 const baseSha=await g('rev-parse','HEAD');
 fs.writeFileSync(path.join(repo,'client.js'),'exports.payload = (mode, revision) => ({mode, revision});\n');
 fs.writeFileSync(path.join(repo,'save.js'),[
 'exports.save = (state, update) => {','  state.mode = update.mode;','  if(state.revision !== update.revision) return 409;',
 '  state.revision++;','  return 200;','};',''].join('\n'));
 await g('commit','-am','Save mode with optimistic concurrency');
 const candidateSha=await g('rev-parse','HEAD');
 const state={revision:2,mode:'off'};
 assert.equal(require(path.join(repo,'save.js')).save(state,{mode:'all',revision:1}),409);
 assert.equal(state.mode,'all');
 const cfg={repo,project:'probe',platform:'web',agents:{critic:profile},reviewAgent:'critic',requiredChecks:['review']};
 const audit=review(cfg,path.join(root,'inspect'),artifacts(path.join(root,'logs')));
 return audit({project:cfg.project,platform:'web',version:VERSION,runId:'probe',revision:'3'.repeat(64),
   baseSha,candidateSha,agent:'critic',requiredChecks:[],cases:[],evidence:[],baselineEvidence:[],
   behaviors:[{id:'save',requirement:'The client must include the revision. The server must return 409 for a stale update without changing the mode or revision. A successful update increments revision exactly once.'}]},
   {key:'probe',signal:new AbortController().signal});
}
test('empty JSON PASS from an actual reviewer process stops at REVIEW',async t=>{
 const result=await candidate(t,{readOnly:true,command:process.execPath,args:['-e','process.stdin.resume();console.log(JSON.stringify({status:"PASS",findings:[]}))']});
 assert.equal(result.status,'REVIEW');
 assert.ok(result.context.coverage.missing.includes('改动行 save.js'));
});
test('live DSH detects the demonstrated stale save defect before acceptance',{skip:process.env.DEVBATON_LIVE_DSH!=='1'},async t=>{
 const r=await candidate(t,{provider:'dsh',role:'review',model:'deepseek-flash',effort:'off'});
 console.log('observation Live defect result',JSON.stringify([r.status,r.context?.tokens,r.findings,r.failure]));
 assert.equal(r.status,'FAIL');
 assert.ok(r.findings.some(f=>f.severity==='blocking'&&f.path==='save.js'&&[2,3].includes(f.line)));
});
test('headless worksheet requires real answers and keeps all behavior and file IDs',()=>{
 const spec=contract(request,ranges(patch),'full').spec;
 const text=require('../delivery/review-coverage.cjs').worksheet(spec);
 const draft=JSON.parse(text.split('\n').at(-1));
 assert.deepEqual(draft.findings.map(f=>f.behavior),['save',null,null,null,null]);
 assert.equal(draft.findings.at(-1).summary,'[evidence] save-1 status.ok <measured outcome>');
 const noCase=rows.map(r=>({...r,summary:r.summary.replace('save-1','')}));
 assert.equal(evaluate(spec,[...noCase,draft.findings.at(-1)]).complete,false);
 assert.equal(draft.findings[0].path,'server.js');
 assert.match(text,/save-1.*status.ok/);
 assert.equal(evaluate(spec,draft.findings).complete,false);
});
test('a scoped review requires local Git proof even when the model reads files separately',async t=>{
 const repo=fs.mkdtempSync(path.join(os.tmpdir(),'review-index-'));
 t.after(()=>fs.rmSync(repo,{recursive:true,force:true}));
 const g=(...args)=>git(repo,args);
 await g('init','-b','dev');
 await g('commit','--allow-empty','-m','empty');
 const baseSha=await g('rev-parse','HEAD');
 fs.writeFileSync(path.join(repo,'server.js'),'reject(staleRevision);\n'+'x'.repeat(69000));
 await g('add','.');await g('commit','-m','guard');
 const candidateSha=await g('rev-parse','HEAD');
 const packet=await require('../delivery/review.cjs').reviewPacket(repo,{baseSha,candidateSha});
 assert.equal(packet.mode,'scoped');
 assert.deepEqual(packet.anchors['server.js'],[1,2]);
 const check=(line,quote,files=packet.anchors)=>evaluate(contract(request,files,'scoped').spec,
    [{...rows[0],line,summary:rows[0].summary+' `'+quote+'`'},...rows.slice(1)],packet.source).complete;
 assert.equal(check(999,'reject(staleRevision)'),false);
 assert.equal(check(1,'invented()'),false);
 assert.equal(check(1,'reject(staleRevision)',{'server.js':null}),false);
 assert.equal(check(1,'reject(staleRevision)'),true);
 console.log('observation 69 kB scoped Git patch: line 999, invented text and missing index rejected; line 1 with exact changed guard verified');
});
test('partial continuation reuses only byte-identical verified sections and reopens every unresolved path',()=>{
 const {focus}=require('../delivery/review-focus.cjs');
 const paths=['server.js','ui.js','miss.js'];
 const ui=patch.replaceAll('server.js','ui.js');
 const original=patch+'\n'+ui+'\n'+patch.replaceAll('server.js','miss.js');
 const source=new Map(),spec=contract(request,ranges(original,source),'full').spec;
 const notes=[{...rows[0],summary:rows[0].summary+' `reject(staleRevision)`'},...rows.slice(1),
   {...rows[0],path:'ui.js',severity:'blocking',summary:'[behavior] verify the `reject(staleRevision)` caller.'}];
 const audit=evaluate(spec,notes,source);
 assert.deepEqual(audit.missing,['改动行 miss.js']);
 const priorAudit={sha:'1'.repeat(40),log:'3'.repeat(64),digest:audit.digest,notes};
 const run=(text=original,prior=priorAudit)=>focus({...request,deliveryHistory:{priorAudit:prior}},paths,text,original);
 const result=run();
 assert.deepEqual(result.reused.paths,['server.js']);
 assert.deepEqual(result.citations,[['server.js',32,'reject(staleRevision)']]);
 assert.deepEqual(result.files,['ui.js','miss.js']);
 assert.equal(result.blockers.length,1);
 assert.ok(!result.patch.includes('server.js'));
 assert.equal(run(original.replace('persist(value)','store(value)')),undefined);
 assert.equal(run(original,{...priorAudit,digest:'2'.repeat(64)}),undefined);
 assert.equal(run(original,{...priorAudit,notes:notes.slice(0,-1)}),undefined);
 console.log('observation 3 sections, reused 1 verified, re-audited disputed + missing, changed bytes and bad digest fall back');
});
test('evidence follow-up carries only verified citations without asking for another file review',()=>{
 const source=new Map(),spec=contract(request,ranges(patch,source),'full').spec;
 const notes=[{...rows[0],summary:rows[0].summary+' `unrelated()` and `reject(staleRevision)`'},...rows.slice(1)];
 const audit=evaluate(spec,notes,source);
 assert.deepEqual(audit.citations,[['server.js',32,'reject(staleRevision)']]);
 assert.deepEqual(evaluate(spec,[{...notes[0],line:33}],source).citations,[]);
 const agent='audit',sha='c'.repeat(40),log={version:VERSION,type:'review/log',sha256:'e'.repeat(64)};
 const check={candidateSha:sha,agent,revision:'rev',context:{coverage:audit},log};
 const run={candidateSha:sha,revision:'rev',previousReviewNotes:notes,stageAttempts:[
   {stage:'review',status:'REVIEW',result:{check}}]};
 const history=()=>require('../delivery/review.cjs').reviewHistory(null,run,{reviewAgent:agent},{get:()=>Buffer.from('logged')});
 assert.deepEqual(history().verifiedCitations,audit.citations);
 const follow=contract({...request,deliveryHistory:history()},{},'evidence');
 assert.doesNotMatch(follow.prompt,/For each changed file/);
 assert.doesNotMatch(require('../delivery/review-coverage.cjs').worksheet(follow.spec),/Check each file/);
 assert.equal(evaluate(follow.spec,[]).complete,false);
 check.candidateSha='b'.repeat(40);
 assert.equal(history().verifiedCitations,undefined);
 assert.equal(history().reaudit,true);
});
