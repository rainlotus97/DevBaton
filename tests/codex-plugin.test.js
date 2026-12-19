const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bridge } = require('../delivery/desktop.cjs');
const { projects } = require('../delivery/desktop/projects.cjs');
const { Client } = require('../delivery/mcp.cjs');

const {execFileSync,spawnSync}=require('node:child_process');
const {launchBrowser}=require('../packages/verifier/playwright-collector');

async function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'codex-baton-')));
  const file=path.join(root,'registry.json');
  fs.writeFileSync(file,'{"projects":[]}');
  const registry=projects(file);
  const server=bridge(registry,0);
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    if(fs.existsSync(registry.managedDir))for(const id of fs.readdirSync(registry.managedDir)){
      const config=path.join(registry.managedDir,id,'project.json');
      if(fs.existsSync(config))spawnSync(process.execPath,[require.resolve('../delivery/cli.cjs'),'down','-c',config]);
    }
    fs.rmSync(root,{force:true,recursive:true});
  });
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const client=()=>new Client(origin+'/codex/mcp');
  const first=path.join(root,'sample-orders'),second=path.join(root,'other');
  fs.mkdirSync(first);fs.mkdirSync(second);
  return {origin,client,registry,first,second};
}

test('Codex pins requirements and annotations to one conversation and rejects stale bindings',async t=>{
  const {first,second,client,origin,registry}=await fixture(t);
  const owner=client(),other=client(),directory=first;
  const open=await owner.call('open_panel',{directory});
  assert.equal(open.unbound,true);
  const args={directory,panelId:open.panelId};
  const headers={'x-devbaton':'1','x-baton-view':new URL(open.url).hash.slice(1),origin};
  const get=async()=>fetch(origin+'/codex/session',{headers});
  const post=(extra,form={},base=headers)=>fetch(origin+'/codex/session',{method:'POST',headers:{...base,...extra},body:JSON.stringify(form)});
  assert.equal((await fetch(origin+'/codex/session')).status,403);
  assert.equal((await post({origin:'https://example.org'})).status,403);
  const {binding}=await (await get()).json();
  assert.ok(binding.ticket);
  const {bound}=await (await post({'x-baton-ticket':binding.ticket})).json();
  assert.ok(bound);
  assert.equal((await post({'x-baton-ticket':binding.ticket})).status,409);
  const note={projectId:bound,reference:'需求 · 订单',text:'区分空状态与请求异常'};
  const save=()=>post({'x-baton-note':'1'},note);
  assert.equal((await save()).status,200);
  const brief=await owner.call('panel_discuss',{...args,message:'订单列表支持按状态筛选'});
  const state=await owner.call('panel_context',args);
  assert.equal(state.material.briefId,brief.briefId);
  assert.equal(state.annotations[0].text,note.text);
  assert.deepEqual((await owner.call('panel_context',{...args,after:state.through})).annotations,[]);
  for(let i=0;i<6;i++)assert.equal((await save()).status,200);
  const page=await owner.call('panel_context',args);
  assert.equal(page.annotations.length,5);
  assert.equal(page.more,true);
  const tail=await owner.call('panel_context',{...args,after:page.through});
  assert.deepEqual(tail.annotations.map(n=>n.id),[7]);
  assert.equal(tail.more,false);
  await assert.rejects(other.call('panel_context',args));
  await assert.rejects(owner.call('panel_context',{...args,directory:second}));
  const tab=await owner.call('open_panel',{directory});
  assert.deepEqual((await owner.call('panel_context',{directory,panelId:tab.panelId})).annotations,[]);
  const b=await other.call('open_panel',{directory});
  const isolated=await other.call('panel_context',{directory,panelId:b.panelId});
  assert.deepEqual(isolated.annotations,[]);
  assert.equal(isolated.material,undefined);
  const c=await new Client(origin+'/mcp').call('open_workspace',{directory:second});
  assert.notEqual(c.projectId,bound);
  registry.bindings.set({directory,projectId:c.projectId});
  assert.equal((await save()).status,409);
  await assert.rejects(owner.call('panel_context',args));
  console.log('observation one pinned brief, seven annotations with acknowledgements, zero repeated or cross-session notes; rebind rejected');
});

test('Codex browser connects a nested workspace and exercises shared navigation settings and annotation handoff',async t=>{
  const {first,client,registry}=await fixture(t);
  const git=(...args)=>execFileSync('git',args,{cwd:first});
  git('init','-b','dev');
  git('-c','user.name=Test','-c','user.email=test@example.org','commit','--allow-empty','-m','init');
  const directory=path.join(first,'src');fs.mkdirSync(directory);
  const owner=client(),{panelId,url}=await owner.call('open_panel',{directory});
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:404,height:740}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(10000);
  const button=name=>page.getByRole('button',{name,exact:true}).first();
  const capture=async name=>{
    if(process.env.DEVBATON_TEST_OUT)await page.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,name+'.png')});
  };
  await page.goto(url);
  await button('接入本地项目').click();
  assert.ok(!registry.bindings.match(directory));
  await button('确认').click();
  await page.getByText('sample-orders',{exact:true}).waitFor({timeout:45000});
  assert.equal(registry.bindings.match(directory).projectId,'sample-orders');
  await page.reload();
  const args={panelId,directory};
  await button('＋ 新需求').click();
  await page.getByLabel('批注内容').fill('订单列表支持按状态筛选，保留筛选条件');
  await button('保存并关联').click();
  await page.getByText(/已保存并关联新需求/).waitFor();
  const brief=(await owner.call('panel_context',args)).material;
  assert.ok(brief.briefId);
  await button('需求与设计').click();
  await button('批注').click();
  await page.getByLabel('批注内容').fill('刷新后保留筛选，退出后清空。');
  assert.equal((await page.getByRole('dialog').innerText()).includes(brief.briefId),false);
  await capture('annotation');
  await button('关联到当前会话').click();
  await page.getByText(/已关联 1 条批注/).waitFor();
  const context=await owner.call('panel_context',args);
  assert.equal(context.annotations[0].text,'刷新后保留筛选，退出后清空。');
  assert.ok(context.annotations[0].reference.includes(brief.briefId));
  await button('关闭').click();
  await button('总览').click();
  await capture('overview');
  await button('项目设置').click();
  await page.getByLabel('最大并发').waitFor();
  await page.getByRole('dialog').getByRole('button',{name:'测试与评审'}).click();
  await page.getByLabel('项目规范').scrollIntoViewIfNeeded();
  await capture('settings');
  const bounds=await page.getByLabel('项目规范').boundingBox();
  const bar=await page.locator('.db-submit').boundingBox();
  assert.ok(bounds.y+bounds.height<=bar.y+1);
  await page.keyboard.press('Escape');
  for(const v of ['任务','测试与评审','用例库']){
    await button(v).click();
    assert.equal(await button(v).getAttribute('aria-pressed'),'true');
  }
  await page.getByTestId('baton.library').click();
  await page.locator('dialog [aria-busy=false]').waitFor();
  assert.match(await page.getByRole('dialog').innerText(),/验收用例|暂无用例/);
  assert.equal(await page.locator('iframe,a[href]').count(),0);
  assert.equal(page.url(),url);
  assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
  assert.equal((await client().call('open_panel',{directory:first})).projectId,context.projectId);
  git('init','-b','nested',directory);
  await assert.rejects(owner.call('panel_context',args));
  assert.equal((await client().call('open_panel',{directory})).unbound,true);
  assert.deepEqual(errors,[]);
  console.log('observation Chromium confirmed nested binding, pinned note and matching requirement, settings footer, five tabs, no navigation; nested repo invalidated old panel');
});

test('Codex keeps unacknowledged notes during retries and recovers both bounded queues after receipt',async t=>{
  const {first:directory,client,origin}=await fixture(t);
  const c=client();
  const {projectId}=await new Client(origin+'/mcp').call('open_workspace',{directory});
  const open=()=>c.call('open_panel',{directory});
  const note=({url},text)=>fetch(origin+'/codex/session',{method:'POST',headers:{
    'x-devbaton':'1','x-baton-view':new URL(url).hash.slice(1),origin,'x-baton-note':'1'
  },body:JSON.stringify({projectId,reference:'验收标准',text})});
  const panel=await open();
  const read=after=>c.call('panel_context',{directory,panelId:panel.panelId,after});
  for(let i=1;i<=32;i++)assert.equal((await note(panel,String(i))).status,200);
  assert.equal((await note(panel,'overflow')).status,409);
  const first=await read(0);
  assert.equal(first.through,5);
  assert.deepEqual((await read(0)).annotations,first.annotations);
  await assert.rejects(read(32));
  assert.equal((await note(panel,'still full')).status,409);
  const second=await read(first.through);
  assert.equal(second.annotations[0].text,'6');
  assert.equal((await note(panel,'33')).status,200);
  const seen=first.annotations.concat(second.annotations);
  let page=second;
  for(let i=0;i<8&&page.annotations.length;i++){
    page=await read(page.through);
    seen.push(...page.annotations);
  }
  assert.deepEqual(seen.map(n=>n.text),Array.from({length:33},(_,i)=>String(i+1)));
  assert.deepEqual(page.annotations,[]);
  assert.equal((await note(panel,'34')).status,200);
  const others=await Promise.all(Array.from({length:31},open));
  for(const other of others)assert.equal((await note(other,'unread')).status,200);
  await assert.rejects(open(),/批注/);
  assert.equal((await read(33)).annotations[0].text,'34');
  await assert.rejects(open(),/批注/);
  assert.deepEqual((await read(34)).annotations,[]);
  assert.equal((await open()).projectId,projectId);
  assert.equal((await c.call('panel_context',{directory,panelId:others[0].panelId})).annotations[0].text,'unread');
  console.log('observation recovered space after cursor acknowledgement at both limits, retained 33 ordered notes and other unread panels');
});
