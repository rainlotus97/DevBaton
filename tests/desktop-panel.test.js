const test = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {chromium} = require('playwright-core');
const {launchBrowser} = require('../packages/verifier/playwright-collector');
const {bridge} = require('../delivery/desktop.cjs');
const {online,parseTarget,threadKey} = require('../delivery/desktop/online.cjs');

test('old collector links preselect a group; only an explicit handoff reaches its associated MCP conversation', async t=>{
  const projectId='svg-0123456789abcdef';
  const args=parseTarget('http://127.0.0.1:4191/?projectId='+projectId+'&collection='+encodeURIComponent('未分组')+'#selection=wrong');
  assert.deepEqual(args,{projectId,collection:'未分组'});
  assert.deepEqual(parseTarget('http://127.0.0.1:4191/?projectId='+projectId+'\\&collection=未分组'),args);
  assert.throws(()=>parseTarget('https://example.org/'),/本机/);
  const project={id:projectId,label:'窗口测试',online:true,profile:'inbox',platform:'svg'};
  const design={id:'S-abcdef1234',name:'目录',collection:'未分组'};
  const server=bridge({
    async list(){return [project];},
    async resolve(id){
      assert.equal(id,projectId);
      return {id,info:{...project,workspaceKey:'sentinel'},async call(method,input){
        if(method==='inbox_list'){
          assert.equal(input.collection,'未分组');
          return {items:[design],total:1,collections:['未分组']};
        }
        if(method==='list_briefs')return {briefs:[]};
        if(method==='inbox_preview')return {id:design.id,svg:'<svg width="50" height="22"><rect width="10" height="20"/></svg>'};
        throw Error('unexpected '+method);
      }};
    }
  },0);
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port, url=origin+'/mcp';
  const key=threadKey('local-1'), other=threadKey('local-2');
  const launch=await online('panel',args,url,key);
  assert.equal(launch.selectionId,key);
  assert.equal(new URL(launch.url).origin,origin);
  const primary=()=>online('read_selection',{},url,key);
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:380,height:700}});
  page.setDefaultTimeout(10000);
  await page.goto(launch.url);
  await page.locator('button[data-design]').click();
  await page.locator('#note').fill('仅归纳');
  assert.deepEqual(await primary(),{pending:true});
  assert.match(await page.locator('#handoff').innerText(),/交给当前对话/);
  await page.locator('#handoff').click();
  await page.locator('#state').filter({hasText:'读取右侧选择'}).waitFor();
  const chosen=await primary();
  assert.equal(chosen.projectId,projectId);
  assert.equal(chosen.note,'仅归纳');
  assert.deepEqual(chosen.designs,[{id:design.id,use:'auto'}]);
  assert.doesNotMatch(JSON.stringify(chosen),/<svg|sentinel/);
  assert.deepEqual(await online('read_selection',{},url,other),{pending:true});
  const denied=await fetch(origin+'/selection',{method:'POST',headers:{
    Origin:'chrome-extension://'+'a'.repeat(32),'Content-Type':'application/json','X-UIForge-Inbox':'1'
  },body:JSON.stringify({selectionId:other,projectId,designs:[design]})});
  assert.equal(denied.status,404);
  assert.deepEqual(await online('read_selection',{},url,other),{pending:true});
});

test('focused browser hands off over HTTP, legacy settings leads to project setup, a reassignment invalidates the selection, and the old panel cannot follow', async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const {projects}=require('../delivery/desktop/projects.cjs');
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'uiforge-directory-')));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const file=path.join(directory,'registry.json');
  fs.writeFileSync(file,'{"projects":[]}');
  const registry=projects(file);
  const server=bridge(registry,0);
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const invoke=(name,thread='first')=>online(name,{directory},origin+'/mcp',threadKey(thread));
  const start=await invoke('open_workspace');
  assert.equal(start.focused,true);
  const project=await registry.resolve(start.projectId);
  await project.call('inbox_add',{collection:'详情',name:'卡片',svg:'<svg width="20" height="20"><rect width="10" height="10"/></svg>'});
  const other=registry.manage({action:'create',label:'新项目'}).project;
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:695}});
  page.setDefaultTimeout(5500);
  await page.goto(start.url);
  await page.locator('body.focused button[data-design]').click();
  for(const selector of ['#openBindings','button[data-select="project"]','#targetArea'])
    assert.equal(await page.locator(selector).isVisible(),false,selector);
  await page.locator('#handoff').click();
  await page.locator('#state').filter({hasText:'读取右侧选择'}).waitFor();
  assert.equal((await invoke('read_selection')).projectId,start.projectId);
  assert.deepEqual(await invoke('read_selection','second'),{pending:true});
  const full=await browser.newPage({viewport:{width:700,height:760}});
  full.setDefaultTimeout(5500);
  await full.goto(origin+'/?settings=bindings&directory='+encodeURIComponent(directory));
  await full.getByTestId('project.setup').waitFor();
  assert.equal(new URL(full.url()).searchParams.has('directory'),false);
  assert.equal(await full.locator('#bindings[open]').count(),0);
  // A desktop integration can still reassign the directory. Exercise that
  // actual HTTP boundary without exposing an obsolete binding editor.
  const changed=await full.request.post(origin+'/bindings',{
    headers:{Origin:origin,'X-UIForge-Inbox':'1'},data:{directory,projectId:other.id}
  });
  assert.equal(changed.status(),200);
  assert.equal((await changed.json()).bindings.find(row=>row.directory===directory)?.projectId,other.id);
  await page.reload();
  await page.locator('#status').filter({hasText:'绑定已变化'}).waitFor();
  const next=await invoke('open_workspace');
  assert.equal(next.projectId,other.id);
  assert.notEqual(next.selectionId,start.selectionId);
  assert.deepEqual(await invoke('read_selection'),{pending:true});
});
