'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validate,evaluate}=require('../scripts/focus-matrix.cjs');
const {revisionFor}=require('../delivery/protocol.cjs');
const file='tests/focus-display.test.js',ref=[file,'exact title'];

test('mixed regression rejects missing coverage, aliases, empty assertions and a changed plan',()=>{
 const draft={cases:[{id:'A'},{id:'B'}]},revision=revisionFor(draft);
 const matrix={revision,browser:['A'],routes:{B:[ref]},supplemental:[ref]};
 assert.doesNotThrow(()=>validate(draft,matrix));
 for(const patch of [{revision:'stale'},{browser:[]},{browser:['A','B']},{routes:{A:[ref]}},{routes:{B:[]}}]){
   assert.throws(()=>validate(draft,{...matrix,...patch}));
 }
});
test('exact test provenance is mandatory even for a clean process exit',()=>{
 const pass={file,name:ref[1],status:'PASS'};
 for(const events of [[],[pass,pass],[{...pass,status:'SKIP'}],[{...pass,status:'FAIL'}],[{...pass,file:'another.test.js'}],[{...pass,name:ref[1]+'2'}]]){
   assert.notEqual(evaluate([ref],events)[0].status,'PASS');
 }
 assert.equal(evaluate([ref],[pass])[0].status,'PASS');
});

test('a release can pin individual workflow and skill files without opening hidden directories',()=>{
 const {validateBaseline}=require('../delivery/requirements.cjs');
 const d={project:'studio',version:require('../delivery/protocol.cjs').VERSION,platform:'web',baseSha:'a'.repeat(40),
   behaviors:[{id:'B',requirement:'pin',flow:'verify',api:{decision:'none'},ui:{kind:'none'},cases:['C']}],
   cases:[{id:'C',owner:'T',check:'build',expected:'checked workflow'}],
   tasks:[{id:'T',title:'pin',behaviors:['B'],paths:[]}]};
 for(const p of ['.git/config','.github','.github/workflows','.github/workflows/../x.yml','.agents/skills/x/.env','.agents/skills/x/agents/../../SKILL.md']){
   d.tasks[0].paths=[p];assert.throws(()=>validateBaseline(d),/invalid write scope/);
 }
 d.tasks[0].paths=['.github/workflows/desktop-project.yml','.agents/skills/devbaton/SKILL.md','.agents/skills/devbaton-factory/agents/openai.yaml'];
 assert.doesNotThrow(()=>validateBaseline(d));
});

test('rebuilt delivery commits require byte-identical source trees and pinned history',async t=>{
 const fs=require('node:fs'),path=require('node:path');
 const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'theme-history-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const {git}=require('../delivery/git.cjs');
 const invoke=(...args)=>git(cwd,args);
 await invoke('init','-q');
 const commit=async value=>{
   fs.writeFileSync(path.join(cwd,'file'),value);
   await invoke('add','file');await invoke('commit','-qm',value);
   return invoke('rev-parse','HEAD');
 };
 const base=await commit('initial'),ref=await commit('ref'),src=await commit('actual');
 await invoke('checkout','--detach',base);
 const candidate=await commit('actual');
 const verify=require('../delivery/verify/theme-baselines.cjs').verifyThemeHistory;
 await assert.rejects(verify(cwd,ref,candidate));
 await verify(cwd,ref,candidate,src);
 await assert.rejects(verify(cwd,ref,await commit('unreviewed'),src));
 await assert.rejects(verify(cwd,src,candidate,candidate));
});
