'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {sessions}=require('../delivery/core/session.cjs');
function fixture(){
  let now=1,queued=0;
  const projects={a:'shop',b:'maps'};
  const connect=()=>({call:async(name,{directory,action,input,projectId})=>{
    if(name==='open_workspace')return {projectId:projects[directory]};
    if(name==='design_catalog')return {items:[],briefs:[{id:'alarm',title:'Alarm',version:1}]};
    if(name==='design_context')return {note:'资料 '+projectId};
    if(action==='list_runs')return {runs:[]};
    if(action==='test_assets')return {total:1};
    if(action!=='task_board')throw Error('no other actions');
    if(input.action==='list')return {cards:[{id:'edit',title:projectId,ready:true,revision:'v1',runId:'r'}]};
    assert.equal(input.action,'start');
    assert.equal(input.revision,'v1');
    queued++;
    return {queued:true};
  }});
  return {service:sessions(connect,()=>now),projects,queued:()=>queued,expire:()=>now+=90001};
}
test('DSH isolates tabs and roots, expires read pins and consumes one interactive operation at most once',async()=>{
  const {service,projects,expire,queued}=fixture();
  const a=await service.read('tab1','a',{},true);
  assert.equal((await service.read('tab2','b')).projectId,'maps');
  const ticket=a.cards[0].ticket;
  await assert.rejects(service.act('tab2','a',ticket));
  const same=await Promise.allSettled([service.act('tab1','a',ticket),service.act('tab1','a',ticket)]);
  assert.equal(same.filter(r=>r.status==='fulfilled').length,1);
  const screen=()=>service.read('tab1','a',{},true);
  await service.act('tab1','a',(await screen()).briefs[0].ticket);
  assert.equal((await service.read('tab1','a',{material:true})).material.note,'资料 shop');
  assert.equal((await service.read('tab2','a',{material:true})).material,undefined);
  const old=(await screen()).cards[0].ticket;
  projects.a='maps';
  await assert.rejects(service.act('tab1','a',old));
  assert.equal((await service.read('tab1','a',{material:true})).material,undefined);
  const stale=(await screen()).cards[0].ticket;
  expire();
  await assert.rejects(service.act('tab1','a',stale));
  assert.equal(queued(),1);
  assert.equal((await service.read('tab1','elsewhere')).unbound,true);
});
test('model reads cannot receive a click ticket, artifact or launch URL',async()=>{
  const {service}=fixture();
  const state=await service.read('tools','b');
  assert.doesNotMatch(JSON.stringify(state),/ticket|url|revision|127\.0\.0\.1/);
});
