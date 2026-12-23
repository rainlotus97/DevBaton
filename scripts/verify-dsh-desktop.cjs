'use strict';
// Exercise the shipped macOS Desktop Host in a disposable profile. The Electron
// window, real desktop settings and real authentication channel stay untouched.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const assert=require('node:assert/strict');

async function verify(){
  const app='/Applications/DeepSeek Harness.app/Contents';
  const runtime=path.join(app,'Resources/app.asar/dsh');
  const bin=path.join(app,'MacOS/DeepSeek Harness');
  assert.ok(fs.existsSync(bin),'需要 macOS 版 DeepSeek Harness');
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'baton-dsh-desktop-')));
  const profile=path.join(home,'profiles/desktop');
  const modules=path.join(profile,'node_modules');
  const fixture=path.join(modules,'baton-fixture');
  const secret=randomBytes(32).toString('base64url');
  const env={DSH_HOME:home,HOME:home,TMPDIR:home,ELECTRON_RUN_AS_NODE:'1',PATH:process.env.PATH};
  let child,timer,live;
  let {configure}=require('./dsh-desktop.cjs');
  try{
    if(process.argv.includes('--live')){
      live=await require('./dsh-live-pilot.cjs').prepare(home);
      configure=live.configure;
    }
    fs.mkdirSync(fixture,{recursive:true});
    fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({name:'dsh-profile-desktop',private:true,dependencies:{},
      dsh:{profile:{bundles:['dsh-base','dsh-web-app','dsh-desktop-host'].map(x=>'@deepseek-ai/'+x)}}}));
    fs.writeFileSync(path.join(profile,'cordis.yml'),'[]\n');
    const patch=path.join(profile,'cordis.patch.yml');
    const before='- insert:\n    - id: fixture\n      name: baton-fixture\n';
    fs.writeFileSync(patch,before);
    configure(home,'install');
    fs.writeFileSync(path.join(fixture,'package.json'),JSON.stringify({name:'baton-fixture',type:'module',main:'index.js'}));
    fs.writeFileSync(path.join(fixture,'index.js'),`
      import fs from 'node:fs';
      export const inject=['sessionController','workspaceRegistry'];
      export async function apply(ctx){
        const w=await ctx.workspaceRegistry.create(${JSON.stringify(live?.cwd||process.cwd())});
        await ctx.sessionController.create({workspaceId:w.id});
        await ctx.sessionController.create({workspaceId:w.id});
        const {items}=await ctx.sessionController.list({},AbortSignal.timeout(3000));
        fs.writeFileSync('other',items[1].sessionId);
        fs.writeFileSync('session',items[0].sessionId);
      }`);
    child=spawn(bin,['--expose-internals',path.join(runtime,'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'),
      runtime,profile,path.join(app,'Resources/runtime/primary-runtime')],{cwd:profile,env,stdio:['ignore','pipe','pipe','ipc']});
    const logs=[];
    for(const pipe of [child.stdout,child.stderr])pipe.on('data',b=>{
      for(const line of String(b).split('\n'))if(/TypeError|ReferenceError|at .*extensions\/dsh|Invalid route|devbaton-dsh/.test(line))logs.push(line.replaceAll(secret,'[redacted]').slice(-186));
    });
    const url=await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('Desktop Host 未就绪')),45000);
      child.on('message',m=>{
        if(m.type==='starting')child.send({type:'desktop-auth',secret});
        if(m.type==='ready'){
          if(!JSON.stringify(m.injections).includes('devbaton-dsh'))return reject(Error('缺少客户端插件'));
          resolve(m.url);
        }
        if(m.type==='fatal')reject(Error(m.message.replaceAll(secret,'[redacted]').slice(0,200)));
      });
      child.once('error',reject);
      child.once('exit',code=>reject(Error('Desktop Host 退出 '+code)));
    });
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
    const id=fs.readFileSync(path.join(profile,'session'),'utf8');
    const endpoint=url+'api/devbaton?session='+encodeURIComponent(id);
    const request=headers=>fetch(endpoint,{headers,signal:AbortSignal.timeout(12000),redirect:'error'});
    assert.ok(!(await request({'X-DevBaton':'1'})).ok);
    const headers={'X-DevBaton':'1',cookie:'dsh-desktop-session='+secret};
    const response=await request(headers);
    if(!response.ok)console.log('Response',response.status,(await response.text()).replaceAll(secret,'[redacted]').slice(0,120));
    if(!response.ok)console.log(logs.slice(-6));
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.projectId,live?.projectId||'devbaton');
    const post=(ticket,other={},form)=>fetch(endpoint,{method:'POST',body:form&&JSON.stringify(form),headers:{...headers,'X-Baton-Ticket':ticket,...(form&&{'X-Baton-Form':'1','Content-Type':'application/json'}),...other},redirect:'error',signal:AbortSignal.timeout(12000)});
    assert.equal((await post('invalid')).status,409);
    if(data.briefs.length){
      const other=url+'api/devbaton?session='+encodeURIComponent(fs.readFileSync(path.join(profile,'other'),'utf8'));
      assert.notEqual(other,endpoint);
      assert.equal((await fetch(other,{headers})).status,200);
      const misuse=await fetch(other,{method:'POST',headers:{...headers,'X-Baton-Ticket':data.briefs[0].ticket}});
      assert.equal(misuse.status,409);
      console.log('Cross-session ticket rejected');
    }
    const view=async key=>{
      assert.ok(key);
      const result=await fetch(endpoint,{headers:{...headers,'X-Baton-Inspect':key}});
      assert.equal(result.status,200);
      return result.json();
    };
    if(live)await live.exercise(data,post,async id=>(await fetch(endpoint+'&run='+encodeURIComponent(id),{headers})).json(),view);
    if(data.briefs.length){
      // Dispatch revokes ALL tickets, including unrelated pre-run pins.
      if(live)assert.equal((await post(data.briefs[0].ticket)).status,409);
      const fresh=await (await request(headers)).json();
      const ticket=fresh.briefs.find(b=>b.id===data.briefs[0].id).ticket;
      assert.equal((await post(ticket,{origin:'https://example.org'})).status,403);
      assert.equal((await post(ticket)).status,200);
      assert.equal((await post(ticket)).status,409);
      console.log('Pinned and rejected reuse');
    }
    if(live){
      // Only modify the disposable copy after all ordinary checks.
      fs.appendFileSync(path.join(home,'stage/extensions/dsh/client.js'),'\n// simulated update\n');
      const changed=await request(headers);
      assert.equal(changed.status,409);
      assert.equal((await changed.json()).restart,true);
      assert.equal((await (await post('stale')).json()).restart,true);
      console.log('Mixed-version reads and writes blocked');
    }
    console.log('Desktop Host · session, authenticated read and anonymous denial passed',data.version);
  }finally{
    clearTimeout(timer);
    if(child?.pid&&child.exitCode===null){
      const exit=once(child,'exit');
      if(child.connected)child.send({type:'shutdown'});
      const fallback=setTimeout(()=>child.kill('SIGKILL'),4000);
      await exit;
      clearTimeout(fallback);
    }
    try{
      if(fs.existsSync(path.join(modules,'devbaton-dsh'))){
        configure(home,'remove');
        assert.ok(!fs.existsSync(path.join(modules,'devbaton-dsh')));
      }
    }finally{live?.stop();fs.rmSync(home,{recursive:true,force:true})}
  }
}
verify().catch(error=>{console.error(error.message);process.exitCode=1});
