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
