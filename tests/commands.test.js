const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {bridge}=require('../delivery/desktop.cjs');
const {destination}=require('../delivery/desktop/open.cjs');
const {registration}=require('../delivery/desktop/setup.cjs');
const {endpoint}=require('../delivery/desktop/endpoint.cjs');

test('each DevBaton shortcut has discoverable bilingual metadata and invokes its own skill',()=>{
  const fs=require('node:fs'),path=require('node:path');
  const {parse}=require('yaml');
  const root=path.join(__dirname,'../.agents/skills');
  assert.ok(!fs.existsSync(path.join(root,'uiforge/SKILL.md')));
  const names=new Set();
  for(const command of ['','full','task','brief','plan','factory','assets','test','read','help']){
    const name=['devbaton',command].filter(Boolean).join('-');
    const read=file=>fs.readFileSync(path.join(root,name,file),'utf8');
    const frontmatter=parse(read('SKILL.md').split(/^---\s*$/m)[1]);
    const meta=parse(read('agents/openai.yaml')).interface;
    assert.equal(frontmatter.name,name);
    assert.ok(!names.has(meta.display_name));
    names.add(meta.display_name);
    assert.equal(meta.default_prompt.match(/\$[a-z-]+/)[0],'$'+name);
    for(const value of [meta.short_description,meta.display_name,frontmatter.description]){
      assert.match(value,/\p{Script=Han}/u);
      assert.match(value,/[A-Za-z]/);
    }
  }
});

async function workspace(t,profile='local'){
  const project={id:'notes',label:'Notes',online:true,profile};
  const calls=[];
  const server=bridge({
    bindings:{match:()=>profile==='unbound'?null:{projectId:project.id,identity:'alpha'}},
    manage(){calls.push('manage');throw Error('no writes')},
    isInbox:()=>profile==='inbox',
    list:async()=>[project],
    resolve:async()=>({id:project.id,info:project,async call(name){
      calls.push(name);
      if(name==='list_runs')return {runs:[]};
      throw Error(name);
    }})
  },0);
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const base='http://127.0.0.1:'+server.address().port;
  return {base,calls,open:(...args)=>destination([...args,'--print'],base)};
}

test('DevBaton unbound commands accept bare and dashed variants without creating a project',async t=>{
  const {open,base,calls}=await workspace(t,'unbound');
  for(const [command,suffix] of Object.entries({full:'/?view=projects',plan:'/?view=projects',assets:'/?view=assets',help:'/?view=help',test:'/?view=tests',testui:'/?view=testui',demo:'/demo/'})){
    for(const prefix of ['', '-', '--']){
      if(command==='help'&&prefix==='--')continue;
      assert.deepEqual(await open(prefix+command),{url:base+suffix,print:true});
    }
  }
  assert.equal((await open('--print','-full')).url,base+'/?view=projects');
  for(const option of ['--help','-h']){
    const {help}=await destination([option],'invalid');
    assert.match(help,/Delivery workspace/);
    assert.match(help,/完整工作台/);
    assert.match(help,/Single task \/ 单任务/);
    assert.match(help,/Requirements \/ 需求规划/);
    assert.doesNotMatch(help,/^\s*(?:ui|bug|tech)\s/m);
  }
  for(const command of ['-web','--arkui','-start','-approve','-publish','-full -bug'])
    await assert.rejects(open(command));
  await assert.rejects(open('-full','-bug'));
  assert.deepEqual(calls,[]);
});

test('focused commands preserve the private handoff and filter values independent of invocation style',async t=>{
  const {open,base,calls}=await workspace(t);
  for(const args of [[],['panel'],['task'],['--task']]){
    const url=new URL((await open(...args)).url);
    assert.equal(url.searchParams.get('view'),'factory');
    assert.equal(url.searchParams.get('compose'),args[0]?.endsWith('task')?'task':null);
    assert.equal(url.hash,'');
  }
  for(const args of [['--collection','Notes'],['panel','--link',base+'/?collection=Notes']]){
    const url=new URL((await open(...args)).url);
    assert.equal(url.searchParams.get('collection'),'Notes');
    assert.equal(url.searchParams.has('mode'),false);
  }
  for(const command of ['task','brief','ui','bug','tech']){
    const url=new URL((await open('--collection=-full','-'+command)).url);
    assert.equal(url.searchParams.get('collection'),'-full');
    assert.equal(url.searchParams.get('mode'),command);
    assert.match(url.hash,/^#selection=[a-f0-9]{32}$/);
  }
  assert.equal((await open('-tasks')).url,base+'/?view=factory&projectId=notes');
  const history=new URL((await open('panel','--collection','Notes')).url);
  assert.match(history.hash,/^#selection=[a-f0-9]{32}$/);
  assert.deepEqual(await open('-read','--selection',history.hash.split('=')[1]),{handoff:{pending:true}});
  await assert.rejects(open('read','--selection','invalid'));
  await assert.rejects(open('panel','--selection',history.hash.split('=')[1]));
  const before=calls.length;
  for(const [command,view] of Object.entries({test:'tests',plan:'factory',factory:'factory',assets:'assets',full:'factory',testui:'testui'})){
    assert.equal((await open('-'+command)).url,base+'/?view='+view+'&projectId=notes');
  }
  assert.equal(calls.length,before);
  for(const command of ['review','pr','status']){
    const result=await open('--'+command);
    assert.equal(result.url,base+'/?view=factory&projectId=notes'+(command==='status'?'&history=1':''));
  }
  assert.equal((await open('-workflow','other')).url,base+'/?view=factory&projectId=other');
  assert.ok(calls.every(c=>c==='list_runs'));
});

test('inbox inspection falls back to the paired task history without starting or creating anything',async t=>{
  const {open,calls}=await workspace(t,'inbox');
  for(const command of ['-pr','-review','-status']){
    const url=new URL((await open(command)).url);
    assert.equal(url.searchParams.get('view'),'tasks');
    assert.match(url.hash,/^#selection=/);
  }
  assert.deepEqual(calls,[]);
  const unbound=await workspace(t,'unbound');
  for(const command of ['-tasks','-read','-pr','-review','-status'])
    await assert.rejects(unbound.open(command),/尚未绑定/);
  assert.deepEqual(unbound.calls,[]);
});

function fakeCLI(client,{oldUrl=endpoint,disabled=false,restricted=false,conflict=false,failed=false}={}){
  const changes=[];
  const row=(name,url,enabled)=>({name,enabled,transport:{type:'streamable_http',url}});
  const items=[row('uiforge-desk',oldUrl,!disabled)];
  if(conflict)items.push(row('devbaton','http://example.invalid/mcp',true));
  function run(args){
    switch(args[1]){
      case 'list':
        return client==='codex'?JSON.stringify(items):items.map(r=>[r.name,'http',r.enabled?'enabled':'disabled',r.transport.url].join('   ')).join('\r\n');
      case 'get':return JSON.stringify({...items[0],disabled_tools:restricted?['task']:null});
      case 'add':
        assert.deepEqual(args,client==='codex'?['mcp','add','devbaton','--url',endpoint]:['mcp','add','--type','http','devbaton',endpoint]);
        changes.push('add');
        if(!failed)items.push(row('devbaton',endpoint,true));
        return '';
      case 'remove':
        assert.deepEqual(args,['mcp','remove','uiforge-desk']);
        changes.push('remove');
        items.shift();
        return '';
      default:throw Error('unknown MCP command');
    }
  }
  return {changes,setup:install=>registration(client,install,run,()=>!restricted)};
}

for(const client of ['codex','agy']){
  test(client+' doctor accepts legacy registration and migration is verified and idempotent',()=>{
    const {changes,setup}=fakeCLI(client);
    assert.equal(setup(false),'uiforge-desk');
    assert.deepEqual(changes,[]);
    assert.equal(setup(true),'devbaton');
    assert.equal(setup(true),'devbaton');
    assert.equal(setup(false),'devbaton');
    assert.deepEqual(changes,['add','remove']);
  });
  test(client+' migration preserves unrelated and customized entries and keeps the old name on verification failure',()=>{
    for(const key of ['conflict','disabled','restricted']){
      const {changes,setup}=fakeCLI(client,{[key]:true});
      assert.throws(()=>setup(true));
      assert.deepEqual(changes,[]);
    }
    const unrelated=fakeCLI(client,{oldUrl:'http://example.invalid/other'});
    assert.equal(unrelated.setup(true),'devbaton');
    assert.deepEqual(unrelated.changes,['add']);
    const failed=fakeCLI(client,{failed:true});
    assert.throws(()=>failed.setup(true));
    assert.deepEqual(failed.changes,['add']);
    assert.equal(failed.setup(false),'uiforge-desk');
  });
}
