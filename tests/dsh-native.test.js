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
test('card replays one approved case only on the displayed HEAD and library revision',async()=>{
  let head='a'.repeat(40),runs=0;
  const service=sessions(()=>({call:async(name,{action,input})=>{
    if(name==='open_workspace')return {projectId:'demo'};
    if(name==='design_catalog')return {briefs:[],items:[]};
    if(action==='list_runs')return {runs:[]};
    if(action==='task_board')return {cards:[]};
    if(action==='project_info')return {baseSha:head,git:{branch:'main'}};
    if(action==='test_assets'&&input.action==='summary')return {runnable:true,revision:3,total:1,items:[{id:'save',steps:5}]};
    assert.equal(action,'test_assets');
    assert.deepEqual(input,{action:'run',baseSha:head,revision:3,ids:['save']});
    runs++;
    return {id:'test-only'};
  }}));
  const ticket=async()=>(await service.read('session','cwd',{},true)).replays[0].ticket;
  const stale=await ticket();
  head='b'.repeat(40);
  await assert.rejects(service.act('session','cwd',stale),/提交/);
  assert.deepEqual(await service.act('session','cwd',await ticket()),{replay:'test-only'});
  assert.equal(runs,1);
});
test('Desktop overlay preserves profile text and other edits, refuses unmanaged names',t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const {configure}=require('../scripts/dsh-desktop.cjs');
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'baton-setup-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const file=path.join(home,'profiles/desktop/cordis.patch.yml');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const before='# existing\r\n- id: abc\r\n  disabled: false';
  fs.writeFileSync(file,before);
  configure(home,'install');
  configure(home,'install');
  assert.equal(configure(home),'已安装');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('false','true'));
  configure(home,'remove');
  assert.equal(fs.readFileSync(file,'utf8'),before.replace('false','true'));
  fs.writeFileSync(file,'- name: devbaton-dsh');
  assert.throws(()=>configure(home,'install'),/自定义/);
});
test('native discussion preserves the selected project and version, rejects silent cross-session amendments',async()=>{
  const calls=[];
  const s=sessions(()=>({call:async(name,args)=>{
    if(name==='open_workspace')return {projectId:'sample'};
    calls.push(name);
    assert.equal(args.projectId,'sample');
    if(name==='compose_brief'){
      assert.equal(args.note,'客户端修改模式');
      assert.deepEqual(args.designs,[{id:'ui'}]);
      return {briefId:'b',version:1};
    }
    assert.equal(name,'design_turn');
    assert.equal(args.version,1);
    assert.equal(args.agent,undefined);
    return {briefId:'b',version:2};
  }}));
  const first=await s.discuss('a','dir',{message:'客户端修改模式',designs:[{id:'ui'}]});
  const reply={...first,message:'并发冲突必须保留现有值'};
  await assert.rejects(s.discuss('b','dir',reply),/关联/);
  assert.equal((await s.discuss('a','dir',reply)).version,2);
  await assert.rejects(s.discuss('a','dir',reply),/版本/);
  assert.deepEqual(calls,['compose_brief','design_turn']);
});
test('native confirmation pins the adopted revision and identifies automatic tasks with no automatic publication',async()=>{
  let autoDraftPR=true,mode='manual',adopted=false,started=0;
  const s=sessions(()=>({call:async(name,args)=>{
    if(name==='open_workspace')return {projectId:'p'};
    if(name==='design_catalog')return {items:[],briefs:[{id:'b',version:adopted?4:2}]};
    if(name==='design_context')return {briefId:'b',version:adopted?4:2,proposed:!adopted,adopted,draftId:'d',draftVersion:3};
    if(name==='adopt_plan'){
      assert.equal(args.version,2);
      adopted=true;
      return {briefVersion:4,draftId:'d',version:3};
    }
    switch(args.action){
      case 'task_board': return {cards:[]};
      case 'list_runs':return {runs:[]};
      case 'test_assets':return {total:0};
      case 'get_draft':return {draftVersion:3,draft:{tasks:[{execution:{mode}}]}};
      case 'validate_draft':assert.equal(args.input.autoDraftPR,false);return {planHash:'hash',revision:'r',autoDraftPR};
      case 'approve_and_start':
        assert.deepEqual(args.input,{draftId:'d',version:3,approval:'r',planHash:'hash'});
        started++;return {id:'run'};
      default:throw Error(name);
    }
  }}));
  const view=()=>s.read('one','cwd',{},true);
  const click=t=>s.act('one','cwd',t);
  await click((await view()).briefs[0].ticket);
  await click((await view()).discussion.adopt);
  assert.equal((await view()).discussion.queue,undefined);
  autoDraftPR=false;
  mode='auto';
  const planned=(await view()).discussion;
  assert.equal(planned.immediate,1);
  assert.ok(planned.queue);
  assert.equal((await click(planned.queue)).queued,'run');
  assert.equal(started,1);
  await click((await view()).briefs[0].ticket);
  mode='manual';
  const ticket=(await view()).discussion.queue;
  assert.equal((await click(ticket)).queued,'run');
  await assert.rejects(click(ticket));
  assert.equal(started,2);
});
test('native decisions recheck the candidate, bind feedback to an approved case and enforce explicit waivers',async()=>{
  let key='first',blocked=false;
  const writes=[];
  const api=sessions(()=>({call:async(name,{action,input})=>{
    if(name==='open_workspace')return {projectId:'p'};
    if(name==='design_catalog')return {items:[],briefs:[]};
    switch(action){
      case 'task_board':return {cards:[]};
      case 'list_runs':return {runs:[{id:'one',candidateSha:'sha'}]};
      case 'run_status':return {phase:'awaiting_acceptance',candidateSha:'sha'};
      case 'test_assets':return {total:0};
      case 'acceptance_packet':return {runId:'one',candidateSha:'sha',acceptanceKey:key,
        cases:[{id:'save'}],actions:['local'],blocks:blocked?[{summary:'no camera'}]:[]};
      default:writes.push([action,input]);return {phase:'done'};
    }
  }}));
  const frame=await api.read('tab','dir',{},true);
  const open=async()=>(await api.inspect('tab','dir',frame.runs[0].view)).decision.ticket;
  const post=(k,form)=>api.act('tab','dir',k,form);
  const stale=await open();key='second';
  await assert.rejects(post(stale,{action:'local'}));
  await assert.rejects(post(await open(),{action:'return',caseId:'unknown',feedback:'bad'}));
  await assert.rejects(post(await open(),{action:'return',caseId:'save',feedback:'   '}));
  await assert.rejects(post(await open(),{action:'draft_pr'}));
  blocked=true;
  await assert.rejects(post(await open(),{action:'local'}));
  assert.equal(writes.length,0);
  const once=await open();
  await post(once,{action:'local',waive:true,candidateSha:'different'});
  await assert.rejects(post(once,{action:'local',waive:true}));
  assert.deepEqual(writes[0],['accept_candidate',{runId:'one',candidateSha:'sha',acceptanceKey:key,action:'local',waiveBlocks:true}]);
  await post(await open(),{action:'retest'});
  assert.equal(writes[1][0],'retest_candidate');
  await post(await open(),{action:'return',caseId:'save',feedback:'After reload the value is missing.'});
  assert.equal(writes[2][0],'request_changes');
  assert.equal(writes[2][1].caseId,'save');
  console.log('observation rejected stale candidate, unknown case, blank feedback, unsupported publish, unwaived BLOCK and replay. Retest and case return routed separately.');
});
test('native settings enforce field type, ranges, enums, scope and optimistic revision at write time',async t=>{
 const fs=require('node:fs'),path=require('node:path'),repo=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'settings-test-'));
 t.after(()=>fs.rmSync(repo,{recursive:true,force:true}));
 const action=require('../delivery/core/session-actions.cjs');
 const manage=args=>require('../delivery/workflow-config.cjs').manage({repo,profile:'local'},args);
 const wf=async(name,args)=>name==='workflow_settings'?manage(args):{profile:'local'};
 let token;
 const issue=(action,input)=>{token={action,input};return 'ticket'};
 await action.settings(wf,issue);
 const first=token;
 for(const fields of [{'workflow.concurrency':17},{'workflow.concurrency':'3'},{'workflow.execution':'invalid'},
   {'release.autoMerge':true},{'__proto__.polluted':true},{'review.enabled':0}])await assert.rejects(action.act(wf,first,fields,issue));
 const file=path.join(repo,'.devbaton/config.yaml');
 assert.equal(fs.existsSync(file),false);
 await action.act(wf,first,{'workflow.concurrency':3},issue);
 assert.equal(fs.existsSync(file),false);
 manage({revision:first.input.revision,apply:true,patch:{workflow:{concurrency:4}}});
 await assert.rejects(action.act(wf,token,{},issue),/配置已更新/);
 assert.equal(manage({}).effective.workflow.concurrency,4);
 console.log('observation rejected invalid type, range, enum, autoMerge on local, injected key and stale write; 4 retained');
});
