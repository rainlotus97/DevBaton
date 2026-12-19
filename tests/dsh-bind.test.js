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
  return {alpha,beta,registry,session:require('../delivery/core/session.cjs').sessions(client)};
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
  assert.equal((await read('one',alpha)).projectId,bound);
  await assert.rejects(session.inspect('one',alpha,current.tests));
  const library=await session.inspect('two',dir,current.tests);
  assert.ok(Array.isArray(library.cases));
  const loose=await read('one',beta);
  assert.equal(loose.binding.git,false);
  const second=await session.act('one',beta,loose.binding.ticket);
  assert.notEqual(second.bound,bound);
  const [one,two]=await Promise.all([read('one',beta),read('two',dir)]);
  assert.equal(one.projectId,second.bound);
  assert.equal(one.inbox,true);
  assert.equal(two.projectId,bound);
  git('init','-b','nested',dir);
  const nested=await read('two',dir);
  assert.equal(nested.unbound,true);
  assert.equal(nested.binding.directory,dir);
  await assert.rejects(session.inspect('two',dir,current.tests));
  assert.equal((await read('two',alpha)).projectId,bound);
  console.log('observation Git auto-binding, library, separate inbox and nested Git isolation verified for '+bound+' / '+one.projectId);
});
