const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bridge } = require('../delivery/desktop.cjs');
const { projects } = require('../delivery/desktop/projects.cjs');
const { Client } = require('../delivery/mcp.cjs');

// Deliberately empty registry. Even a project lookup must stay inside this fixture.
async function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-focus-')));
  let server;
  t.after(async () => {
    if(fs.existsSync(registry.managedDir))for(const dir of fs.readdirSync(registry.managedDir,{withFileTypes:true}).filter(d=>d.isDirectory())){
      const file=path.join(registry.managedDir,dir.name,"project.json");
      if(fs.existsSync(file))require("node:child_process").spawnSync(process.execPath,["delivery/cli.cjs","down","-c",file]);
    }
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const file = path.join(root, 'registry.json');
  fs.writeFileSync(file, JSON.stringify({ projects: [] }));
  const alpha = path.join(root, '订单 工作台');
  const beta = path.join(root, '资料库');
  fs.mkdirSync(alpha);
  fs.mkdirSync(beta);
  const registry = projects(file);
  server = bridge(registry, 0);
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const client = () => new Client(origin + '/mcp');
  return {file,alpha,beta,registry,session:require('../delivery/core/session.cjs').sessions(client)};
}
test('DSH connects once, inherits subdirectories and isolates nested repos and simultaneous tabs',async t=>{
  const {alpha,beta,registry,session}=await fixture(t);
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:alpha});
  git('init','-b','dev');
  fs.writeFileSync(path.join(alpha,'package.json'),'{"name":"orders"}');
  git('add','package.json');
  git('-c','user.name=Tester','-c','user.email=test@example.org','commit','-m','init');
  const dir=path.join(alpha,'src');
  fs.mkdirSync(dir);
  const read=(id,cwd)=>session.read(id,cwd,{},true);
  const first=await read('one',dir);
  assert.equal(first.binding.directory,alpha);
  assert.equal((await session.read('model',alpha)).binding,undefined);
  await assert.rejects(session.act('two',dir,first.binding.ticket));
  assert.equal((await read('one',dir)).unbound,true);
  const {bound}=await session.act('one',dir,first.binding.ticket);
  assert.ok(bound);
  const current=await read('two',dir);
  assert.equal(current.projectId,bound);
  assert.equal(current.inbox,false);
  const input={host:'dsh',role:'desktop',receipt:'a'.repeat(64),usage:{model:'deepseek-flash',input:1000,output:250,cacheRead:600}};
  assert.equal((await session.recordUsage('two',dir,bound,input)).recorded,true);
  assert.equal((await session.recordUsage('two',dir,bound,input)).recorded,false);
  assert.equal(await session.recordUsage('two',dir,'different',{...input,receipt:'b'.repeat(64)}),undefined);
  const usage=await (await registry.resolve(bound)).call('project_usage');
  assert.equal(usage.stages.desktop.models['dsh-desktop · deepseek-flash'].total,1250);
  assert.equal((await read('one',alpha)).projectId,bound);
  await assert.rejects(session.inspect('one',alpha,current.tests));
  const library=await session.inspect('two',dir,current.tests);
  assert.ok(Array.isArray(library.cases));
  const {settings}=await session.inspect('two',dir,current.settings);
  const configPreview=await session.act('two',dir,settings.ticket,{'workflow.concurrency':3});
  assert.ok(configPreview.confirm);
  await assert.rejects(session.act('one',alpha,configPreview.confirm));
  const saved=await session.act('two',dir,configPreview.confirm);
  assert.equal(saved.saved,true);
  await assert.rejects(session.act('two',dir,configPreview.confirm));
  const after=await session.inspect('two',dir,(await read('two',dir)).settings);
  assert.equal(after.settings.current['workflow.concurrency'],3);
  const loose=await read('one',beta);
  assert.equal(loose.binding.git,false);
  const second=await session.act('one',beta,loose.binding.ticket);
  assert.notEqual(second.bound,bound);
  const [one,two]=await Promise.all([read('one',beta),read('two',dir)]);
  assert.equal(one.projectId,second.bound);
  assert.equal(one.inbox,true);
  assert.equal(two.projectId,bound);
  const inbox=await registry.resolve(second.bound);
  const svg='<svg width="120" height="20" xmlns="http://www.w3.org/2000/svg"><text y="16">告警设置</text></svg>';
  await inbox.call('inbox_add',{name:'告警',collection:'验收',svg});
  const asset=(await read('one',beta)).designs[0];
  const preview=await session.inspect('one',beta,asset.view);
  assert.equal(Buffer.from(preview.image.split(',')[1],'base64').toString(),svg);
  await assert.rejects(session.inspect('two',dir,asset.view));
  const note=await session.discuss('one',beta,{message:'切换设备后的历史告警'});
  assert.ok(note.briefId);
  const gitBeta=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:beta});
  gitBeta('init','-b','dev');
  const empty=await read('new',beta);
  assert.equal(empty.binding.hasHead,false);
  assert.equal(empty.binding.ticket,undefined);
  gitBeta('-c','user.name=Tester','-c','user.email=test@example.org','commit','--allow-empty','-m','init');
  const migrate=await read('new',beta);
  assert.equal(migrate.binding.copy.briefs,1);
  assert.equal(migrate.binding.copy.designs,1);
  const migrated=await session.act('new',beta,migrate.binding.ticket);
  assert.notEqual(migrated.bound,second.bound);
  assert.equal((await read('one',beta)).projectId,migrated.bound);
  const next=await read('new',beta);
  assert.equal(next.briefs.length,1);
  assert.equal(next.designs.length,1);
  const original=await registry.resolve(second.bound);
  assert.equal((await original.call('inbox_list',{})).items.length,1);
  assert.equal((await original.call('list_briefs',{})).briefs.length,1);
  await assert.rejects(session.inspect('one',beta,asset.view));
  git('init','-b','nested',dir);
  const nested=await read('two',dir);
  assert.equal(nested.unbound,true);
  assert.equal(nested.binding.directory,dir);
  await assert.rejects(session.inspect('two',dir,current.tests));
  assert.equal((await read('two',alpha)).projectId,bound);
  console.log('observation Git binding, native SVG, library, concurrent inbox, retained original design and requirement after git init, expired view rejected and nested repo isolated');
});

test('onboarding skips another registry listener and preserves a registered port', async t => {
  const {alpha} = await fixture(t);
  const {detectProject} = require('../delivery/project-auto.cjs');
  const port = (await detectProject(alpha)).config.port;
  const other = require('node:net').createServer().listen(port, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => other.close());
  const free = (await detectProject(alpha)).config.port;
  assert.notEqual(free, port);
  assert.equal((await detectProject(alpha, [{id:'orders',repo:alpha,port}])).config.port, port);
  assert.notEqual((await detectProject(alpha, [{id:'other',port:free}])).config.port, free);
});

test('two processes onboarding the same checkout in independent registries both start distinct live runners', async t => {
  const a=await fixture(t), b=await fixture(t);
  const cp=require('node:child_process');
  const git=(...args)=>cp.execFileSync('git',args,{cwd:a.alpha});
  git('init','-b','dev');
  git('-c','user.name=Tester','-c','user.email=test@example.org','commit','--allow-empty','-m','init');
  const start=async file=>{
    const script=`
      const registry=require('./delivery/desktop/projects.cjs').projects(process.argv[1]);
      require('./delivery/project-auto.cjs').onboardProject(registry,{
        directory:process.argv[2],apply:true,start:true
      }).then(({port,started})=>console.log(JSON.stringify({port,started})));
    `;
    const {stdout}=await require('node:util').promisify(cp.execFile)(process.execPath,['-e',script,file,a.alpha],{timeout:60000});
    return JSON.parse(stdout);
  };
  const both=await Promise.allSettled([start(a.file),start(b.file)]);
  for(const result of both)if(result.status==='rejected')throw result.reason;
  const [first,second]=both.map(r=>r.value);
  assert.equal(first.started,true);
  assert.equal(second.started,true);
  assert.notEqual(first.port,second.port);
  for(const {port} of [first,second]){
    const info=await new Client('http://127.0.0.1:'+port+'/mcp').call('project_info',{});
    assert.ok(info.project);
    console.log('observation independent process connected to live project '+info.project+' on '+port);
  }
});
