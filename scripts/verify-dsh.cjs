'use strict';
// Opt-in. The host fixture creates an empty session in a disposable DSH_HOME.
// The actual plugin, client, service and browser are unmodified.
const {execFileSync,spawnSync}=require('node:child_process');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {once}=require('node:events');
async function verify(){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'baton-dsh-'));
  const env={...process.env,DSH_HOME:home};
  for(const key of Object.keys(env))if(/API_KEY|AUTH_TOKEN/i.test(key))delete env[key];
  const overlay=path.join(home,'probe.yml');
  const dir=path.join(home,'profiles/web/node_modules/baton-fixture');
  let child,browser,registry,server;
  const bind=process.argv.includes('--bind');
  const repo=path.join(home,'sample-orders'),src=path.join(repo,'src');
  const git=(...args)=>execFileSync('git',args,{cwd:repo});
  function init(){
    git('init','-b','dev');
    git('-c','user.name=Tester','-c','user.email=test@example.org','commit','--allow-empty','-m','initial');
  }
  try{
    let web=require('./dsh-web.cjs');
    if(bind){
      const file=path.join(home,'projects.json');
      fs.writeFileSync(file,'{"projects":[]}');
      registry=require('../delivery/desktop/projects.cjs').projects(file);
      server=require('../delivery/desktop.cjs').bridge(registry,0);
      await once(server,'listening');
      const root=require('./dsh-live-pilot.cjs').stage(home,server);
      web=require(path.join(root,'scripts/dsh-web.cjs'));
      fs.mkdirSync(src,{recursive:true});
      init();
      env.DEVBATON_VERIFY_ROOT=src;
    }
    const {launch,link,plugin}=web;
    const prep=require('cross-spawn').sync('dsh',['--profile','web','--help'],{env,timeout:60000});
    assert.equal(prep.status,0);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:'baton-fixture',type:'module',main:'index.js'}));
    fs.writeFileSync(path.join(dir,'index.js'),`
      export const inject=['sessionController','workspaceRegistry'];
      export async function apply(ctx){
        const w=await ctx.workspaceRegistry.create(process.env.DEVBATON_VERIFY_ROOT||process.cwd());
        await ctx.sessionController.create({workspaceId:w.id});
      }`);
    fs.writeFileSync(overlay,fs.readFileSync(path.join(plugin,'cordis.patch.yml'),'utf8')+'    - id: fixture\n      name: baton-fixture\n');
    const original=process.cwd();
    try{
      if(bind)process.chdir(src);
      child=launch(env,overlay,0,'pipe');
    }finally{process.chdir(original)}
    let logs='';
    for(const pipe of [child.stdout,child.stderr])pipe.on('data',b=>logs=(logs+b).slice(-8000));
    for(let i=0;i<450&&!logs.includes('dsh web: http')&&child.exitCode===null;i++)await delay(200);
    const url=logs.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\S*)/)?.[1];
    assert.ok(url,'DSH Web 未启动，请检查 Profile 和插件版本');
    browser=await launchBrowser(require('playwright-core').chromium);
    const p=await browser.newPage({viewport:{width:1350,height:880}});
    p.setDefaultTimeout(30000);
    p.on('pageerror',e=>console.log(e.message.slice(0,180)));
    await p.goto(url);
    for(let i=0;i<2;i++){
      if(i)await p.reload();
      for(const label of [/^(继续|Continue)$/, /^(稍后配置|Set up later|Skip for now)$/i]){
      const next=p.getByText(label).first();
      if(await next.isVisible()||await next.waitFor({timeout:4500}).then(()=>true,()=>false))await next.click();
      }
      const button=p.getByText('DevBaton',{exact:true}).first();
      if(!await button.isVisible()){
        if(!await p.locator('[contenteditable=true],textarea').last().isVisible())
          await p.getByText(/^(新会话|New Session)$/i).last().click();
        const input=p.locator('[contenteditable=true],textarea').last();
        await input.click();
        await p.keyboard.type('DevBaton UI smoke test');
        await p.keyboard.press('Enter');
        await delay(1000);
        if(process.env.DEVBATON_TEST_OUT)await p.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,'before.png')});
      }
      await button.click().catch(async e=>{console.log((await p.locator("body").innerText()).slice(-210));throw e});
      const status=p.getByTestId('baton.status');
      if(bind){
        const connect=status.getByRole('button',{name:'接入本地项目',exact:true});
        const confirm=status.getByRole('button',{name:'确认',exact:true});
        if(!i){
          await connect.waitFor();
          assert.ok((await status.innerText()).includes('sample-orders'));
          if(process.env.DEVBATON_TEST_OUT)await p.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,'connect.png')});
          await connect.click();
          await confirm.waitFor();
          // Replace only this disposable repository while confirmation is open.
          fs.renameSync(path.join(repo,'.git'),path.join(home,'first-checkout'));
          init();
          await confirm.click();
          await status.getByText(/操作未确认/).waitFor();
          assert.ok(!registry.bindings.match(src));
          console.log('Stale confirmation rejected in DSH UI with visible error and no binding');
          const refreshed=p.waitForResponse(r=>r.url().includes('/api/devbaton?')&&r.request().method()==='GET');
          await status.getByRole('button',{name:'刷新',exact:true}).click();
          await (await refreshed).finished();
          await connect.click();
          await confirm.click();
        }
        await status.getByText('sample-orders',{exact:true}).waitFor({timeout:45000});
        assert.equal(registry.bindings.match(src).projectId,'sample-orders');
        assert.equal(await connect.count(),0);
        if(!i){
          await status.getByTestId('baton.settings').click();
          const form=status.getByRole('dialog',{name:'项目设置'});
          const parallel=form.getByLabel('最大并发');
          await parallel.waitFor();
          assert.equal(await form.locator('iframe, a[href]').count(),0);
          await parallel.fill('3');
          if(process.env.DEVBATON_TEST_OUT)await p.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,'settings.png')});
          assert.equal(await form.locator('textarea').count(),0);
          await p.setViewportSize({width:650,height:430});
          await form.getByRole('button',{name:'测试与评审'}).click();
          const rules=form.getByLabel('项目规范');
          await rules.scrollIntoViewIfNeeded();
          const footer=form.locator('.db-submit');
          const [bounds,bar]=await Promise.all([rules.boundingBox(),footer.boundingBox()]);
          assert.ok(bounds.y+bounds.height<=bar.y+1,'Settings footer overlaps rules');
          await form.getByRole('button',{name:/常用设置/}).click();
          assert.equal(await parallel.inputValue(),'3');
          await p.setViewportSize({width:1350,height:880});
          await form.getByRole('button',{name:'预览更改'}).click();
          await form.getByText('保存以下配置？').waitFor();
          const file=path.join(repo,'.devbaton/config.yaml');
          assert.ok(!fs.existsSync(file));
          const saved=p.waitForResponse(r=>r.url().includes('/api/devbaton?')&&r.request().method()==='POST');
          await form.getByRole('button',{name:'确认操作'}).click();
          console.log('Save response',(await saved).status(),fs.existsSync(file));
          await status.getByText(/已保存项目配置/).waitFor({timeout:5000}).catch(async e=>{console.log('Status',(await status.innerText()).slice(-250));throw e});
          assert.equal(require('yaml').parse(fs.readFileSync(file,'utf8')).workflow.concurrency,3);
          console.log('Native settings preview writes nothing until explicit save');
        }
        console.log(i?'Auto resolved on reload in nested folder':'Bound from native confirmation in nested folder');
        if(process.env.DEVBATON_TEST_OUT)await p.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,'connected.png')});
        continue;
      }
      await status.getByText('devbaton',{exact:true}).waitFor().catch(async error=>{
        console.log('Panel:',(await status.allTextContents()).join(' ').slice(0,200));
        if(process.env.DEVBATON_TEST_OUT)await p.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,'failed.png')});
        throw error;
      });
      assert.match(await status.innerText(),/任务/);
      const composer=p.locator('[contenteditable=true],textarea').last();
      await composer.click();
      await p.keyboard.type('keep this draft');
      await status.getByTestId('baton.quote').first().click();
      const draft=await composer.evaluate(el=>el.innerText||el.value);
      assert.match(draft,/keep this draft[\s\S]*devbaton_discuss/);
      await composer.fill('');
      if(!await status.isVisible())await button.click();
      await status.getByText('devbaton',{exact:true}).waitFor();
      if(process.env.DEVBATON_TEST_OUT&&!i)await p.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,'overview.png')});
      assert.equal(await p.evaluate(()=>fetch('/api/devbaton').then(r=>r.status)),403);
      assert.equal(await p.evaluate(()=>fetch('/api/devbaton?session=invalid',{headers:{'X-DevBaton':'1'}}).then(r=>r.status)),409);
      await status.getByRole('button',{name:'需求与设计',exact:true}).click();
      const pin=status.getByTestId('baton.pin').first();
      if(!i&&await pin.count()){
        await pin.click();
        await status.getByRole('button',{name:'确认',exact:true}).click();
        await status.getByText('已选',{exact:true}).waitFor().catch(async e=>{
          console.log('Pin result',await status.getByRole('status').allTextContents());
          throw e;
        });
        console.log('Pinned version in isolated session');
      }
      await status.getByRole('button',{name:'测试与评审'}).click();
      await status.getByTestId('baton.run').first().click();
      await status.locator('[data-testid="baton.detail"][aria-busy="false"]').waitFor();
      assert.equal(await p.evaluate(()=>fetch('/api/devbaton'+location.search,{method:'POST',headers:{'X-DevBaton':'1','X-Baton-Ticket':'fake'}}).then(r=>r.status)),409);
      const ready=status.locator('.db-box').filter({hasText:'已结束'}).filter({has:status.page().getByTestId('baton.runView')}).first();
      await ready.getByTestId('baton.runView').click();
      const sheet=status.locator('dialog[open]');
      await sheet.locator('[aria-busy="false"]').waitFor();
      assert.equal(await sheet.locator('iframe,a').count(),0);
      const locationBefore=p.url();
      console.log('Native panel',(await sheet.innerText()).slice(0,120));
      await sheet.getByTestId('baton.trace').first().click();
      const image=sheet.locator('.db-frame img');
      const next=sheet.getByRole('button',{name:'跳到下一张截图'});
      await next.or(image).first().waitFor();
      if(await next.isVisible())await next.click();
      await image.waitFor();
      assert.ok(await image.evaluate(img=>img.decode().then(()=>img.naturalWidth>0)));
      await image.scrollIntoViewIfNeeded();
      assert.equal(p.url(),locationBefore);
      console.log('Verified dialog PNG and trace without navigation');
      if(process.env.DEVBATON_TEST_OUT)await p.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,'evidence.png')});
      await p.keyboard.press('Escape');
      await sheet.waitFor({state:'hidden'});
      await status.getByRole('button',{name:'用例库',exact:true}).click();
      await status.getByTestId('baton.library').click();
      await sheet.locator('[aria-busy="false"]').waitFor();
      assert.match(await sheet.innerText(),/验收用例|暂无用例/);
      await sheet.getByRole('button',{name:'关闭详情'}).click();
      const panel=await status.boundingBox(),input=await composer.boundingBox();
      assert.ok(panel.y+panel.height<=input.y,'工作区遮挡输入框 '+JSON.stringify({panel,input}));
      console.log(i?'Reload':'Open',(await status.innerText()).slice(0,32));
    }
    if(!bind&&process.env.DEVBATON_TEST_OUT)await p.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,'native.png')});
    const target=link(home,true);
    assert.equal(fs.existsSync(target),false);
  }finally{
    await browser?.close();
    if(child?.exitCode===null){const exit=once(child,'exit');child.kill();const timer=setTimeout(()=>child.kill("SIGKILL"),3000);await exit;clearTimeout(timer)}
    server?.close();
    if(registry&&fs.existsSync(registry.managedDir)){
      for(const dir of fs.readdirSync(registry.managedDir)){
        const file=path.join(registry.managedDir,dir,'project.json');
        if(fs.existsSync(file))spawnSync(process.execPath,[require.resolve('../delivery/cli.cjs'),'down','-c',file]);
      }
    }
    fs.rmSync(home,{force:true,recursive:true});
  }
}
verify().catch(e=>{console.error(String(e).replace(/token=\S+/g,'[redacted]'));process.exitCode=1});
