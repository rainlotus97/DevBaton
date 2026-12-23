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

  async function request(route, data, { header = true, extension = false, denied = false } = {}) {
    const res = await fetch(origin + route, {
      signal: AbortSignal.timeout(5000),
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        Origin: extension ? 'chrome-extension://' + 'a'.repeat(32) : origin,
        'Content-Type': 'application/json',
        ...(header ? { 'X-UIForge-Inbox': '1' } : {})
      },
      body: JSON.stringify(data),
      redirect: 'error'
    });
    const body = await res.json();
    if (denied) {
      assert.ok(res.status >= 400 && res.status < 500 && body.error,
        route + ' should reject the request, got ' + res.status + ' ' + JSON.stringify(body));
    } else {
      assert.equal(res.status, 200, route + ' ' + JSON.stringify(body));
    }
    return body;
  }
  async function capture(projectId) {
    const { binding } = (await registry.list()).find(p => p.id === projectId);
    return request('/inbox/svg', {
      projectId, binding, collection: '首页', name: '订单列表',
      svg: '<svg width="30" height="20"><rect width="20" height="10"/></svg>'
    }, { extension: true });
  }
  return { file, alpha, beta, registry, origin, client, request, capture };
}

test('a directory opens exactly one design project, persisted across MCP sessions', async t => {
  const { file, alpha, registry, origin, client } = await fixture(t);
  const mcp = client();
  await assert.rejects(mcp.call('open_workspace', { directory: 'relative-directory' }));
  assert.deepEqual(await registry.list(), []);
  const launch = await mcp.call('open_workspace', { directory: alpha });
  assert.equal(launch.focused, true);
  const { projectId, url, selectionId } = launch;
  assert.ok(projectId && selectionId);
  assert.deepEqual(launch.projects.map(p => [p.id, p.label, p.profile]),
    [[projectId, path.basename(alpha), 'inbox']]);
  const panel = new URL(url);
  assert.equal(panel.origin, origin);
  assert.equal(panel.searchParams.get('projectId'), projectId);
  assert.equal(new URLSearchParams(panel.hash.slice(1)).get('selection'), selectionId);

  const { tools } = await mcp.request('tools/list', {});
  const schema = name => tools.find(tool => tool.name === name).inputSchema;
  assert.equal(schema('open_workspace').properties.directory.type, 'string');
  assert.ok(!schema('design_catalog').required?.includes('projectId'));
  assert.equal((await mcp.call('open_workspace')).needsDirectory, true);
  assert.equal((await mcp.call('open_workspace', { directory: alpha })).projectId, projectId);
  assert.equal((await client().call('open_workspace', { directory: alpha })).projectId, projectId);
  const reopened = projects(file);
  assert.deepEqual((await reopened.list()).map(p => p.id), [projectId]);
  assert.equal(reopened.bindings.match(alpha).projectId, projectId);
  const unbound = client();
  const prompt = await unbound.call('open_workspace');
  assert.equal(prompt.needsDirectory, true);
  assert.deepEqual(prompt.projects, []);
  await assert.rejects(unbound.call('design_catalog', { projectId }));
});

test('simultaneous first opens share one directory binding, never another folder with the same name', async t => {
  const { alpha, beta, client, registry } = await fixture(t);
  const sameName = path.join(beta, path.basename(alpha));
  fs.mkdirSync(sameName);
  const open = directory => client().call('open_workspace', { directory });
  const [first, again, other] = await Promise.all([open(alpha), open(alpha), open(sameName)]);
  assert.equal(first.projectId, again.projectId);
  assert.notEqual(first.projectId, other.projectId);
  assert.equal((await registry.list()).length, 2);
  await assert.rejects(client().call('open_workspace', { directory: alpha, projectId: other.projectId }));
  assert.equal((await open(alpha)).projectId, first.projectId);
});

test('parallel conversations keep their own directory and cannot switch project or workflow target', async t => {
  const { alpha, beta, client, capture } = await fixture(t);
  const a = client(), b = client();
  const [first, second] = await Promise.all([
    a.call('open_workspace', { directory: alpha }),
    b.call('open_workspace', { directory: beta })
  ]);
  assert.notEqual(a.session, b.session);
  assert.notEqual(first.projectId, second.projectId);
  assert.notEqual(first.selectionId, second.selectionId);
  for (const launch of [first, second]) {
    assert.deepEqual(launch.projects.map(p => p.id), [launch.projectId]);
  }
  const design = await capture(first.projectId);
  const other = { projectId: second.projectId };
  await assert.rejects(a.call('open_workspace', { directory: beta, projectId:first.projectId }));
  await assert.rejects(a.call('open_workspace', other));
  await assert.rejects(a.call('design_catalog', other));
  await assert.rejects(a.call('compose_brief', {
    projectId:first.projectId, targetProjectId: second.projectId, designs: [{ id: design.id }]
  }), /仅限当前目录绑定的项目/);
  const [orders, library] = await Promise.all([a.call('design_catalog',{projectId:first.projectId}), b.call('design_catalog')]);
  assert.equal(orders.projectId, first.projectId);
  assert.deepEqual(orders.items.map(d => d.id), [design.id]);
  assert.equal(library.projectId, second.projectId);
  assert.deepEqual(library.items, []);
});

test('paired browser card uses the top-level selectionId for project access and handoff', async t => {
  const { alpha, beta, client, request, capture } = await fixture(t);
  const mcp = client(), second = client();
  const { projectId, selectionId } = await mcp.call('open_workspace', { directory: alpha });
  const other = await second.call('open_workspace', { directory: beta });
  const design = await capture(projectId);
  const otherDesign = await capture(other.projectId);
  const card = (name, args, options) => request('/card', { selectionId, name, arguments: args }, options);
  const opened = await card('open_workspace', { projectId });
  assert.deepEqual(opened.projects.map(p => p.id), [projectId]);
  assert.equal((await card('design_catalog', { projectId })).projectId, projectId);
  await card('design_catalog', { projectId: other.projectId }, { denied: true });
  const otherSubmission = { projectId: other.projectId, designs: [{ id: otherDesign.id }] };
  await request('/selection', { selectionId, ...otherSubmission }, { denied: true });
  assert.deepEqual(await mcp.call('read_selection', { selectionId }), { pending: true });
  await request('/selection', { selectionId, projectId, designs: [{ id: design.id }] });
  await request('/selection', { selectionId: other.selectionId, ...otherSubmission });
  await assert.rejects(second.call('read_selection', { selectionId }));
  assert.equal((await mcp.call('read_selection', { selectionId })).projectId, projectId);
  assert.equal((await second.call('read_selection', { selectionId: other.selectionId })).projectId, other.projectId);
});

test('only the full local UI may rebind a directory, invalidating prior clients and cards', async t => {
  const { alpha, client, registry, request } = await fixture(t);
  const mcp = client();
  const { projectId, selectionId } = await mcp.call('open_workspace', { directory: alpha });
  const { project } = registry.manage({ action: 'create', label: '已整理设计' });
  const update = { directory: alpha, projectId: project.id };
  for (const options of [{ header: false }, { extension: true }]) {
    await request('/bindings', undefined, { ...options, denied: true });
    await request('/bindings', update, { ...options, denied: true });
  }
  const before = await request('/bindings');
  assert.deepEqual(before.projects.map(p => p.id).sort(), [projectId, project.id].sort());
  assert.deepEqual(before.bindings.map(b => [b.directory, b.projectId]), [[alpha, projectId]]);
  assert.equal((await mcp.call('design_catalog')).projectId, projectId);
  await request('/bindings', update);
  const after = await request('/bindings');
  assert.deepEqual(after.bindings.map(b => [b.directory, b.projectId]), [[alpha, project.id]]);
  await assert.rejects(mcp.call('design_catalog'));
  await request('/card', { selectionId, name: 'design_catalog', arguments: { projectId } }, { denied: true });
  const reopened = await client().call('open_workspace', { directory: alpha });
  assert.equal(reopened.projectId, project.id);
  assert.deepEqual(reopened.projects.map(p => p.id), [project.id]);
});

test('a tracked change can be resumed from a ticket without a brief or project switch', async t=>{
  const {alpha,beta,client,request,capture}=await fixture(t);
  const a=client(),b=client();
  const {selectionId,projectId}=await a.call('open_workspace',{directory:alpha,mode:'tech'});
  const other=await b.call('open_workspace',{directory:beta,mode:'bug'});
  const {id}=await capture(projectId);
  await assert.rejects(b.call('task',{action:'create',kind:'ui',designs:[{id}]}),/设计稿/);
  const design=await a.call('task',{action:'create',kind:'ui',designs:[{id}]});
  assert.equal(design.designs[0].name,'订单列表');
  await assert.rejects(a.call('task',{action:'draft',taskId:design.taskId,version:1}),/独立设计/);
  const args={action:'create',kind:'tech',note:'将构建逻辑移入独立模块',expected:'构建结果不变',requestId:'create-1'};
  const task=await a.call('task',args);
  assert.equal(task.version,1);
  assert.equal((await a.call('task',args)).taskId,task.taskId);
  const handoff={selectionId,projectId,taskId:task.taskId,version:task.version,mode:'tech'};
  await request('/selection',handoff);
  const chosen=await a.call('read_selection',{selectionId});
  assert.equal(chosen.taskId,task.taskId);
  assert.equal(chosen.note,undefined);
  assert.equal(chosen.mode,'tech');
  const outsider={selectionId:other.selectionId,projectId:other.projectId};
  await request('/selection',{...handoff,...outsider},{denied:true});
  await assert.rejects(b.call('task',{action:'get',taskId:task.taskId}));
  const reconnected=client();
  await reconnected.call('open_workspace',{directory:alpha});
  const result=await reconnected.call('task',{action:'update',taskId:task.taskId,version:1,status:'verify',message:'构建完成'});
  assert.equal(result.version,2);
  await request('/selection',handoff,{denied:true});
  assert.equal((await a.call('task',{action:'list',status:'verify'})).items[0].taskId,task.taskId);
  assert.equal((await b.call('task',{action:'list'})).total,0);
  await assert.rejects(a.call('task',{action:'link',taskId:task.taskId,version:2}));
  await request('/card',{selectionId,name:'task',arguments:{action:'draft',taskId:task.taskId,version:2}},{denied:true});
});

test('a bug can be filed, shared, updated and reopened by ID from a narrow browser panel',async t=>{
  const {alpha,client}=await fixture(t);
  const mcp=client();
  const {url,selectionId}=await mcp.call('open_workspace',{directory:alpha,mode:'bug'});
  const browser=await require('../packages/verifier/playwright-collector').launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:740}});
  page.setDefaultTimeout(5500);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  await page.fill('#note','第二次点保存后按钮一直处于加载中');
  assert.equal(await page.locator('#library').isVisible(),false);
  await page.click('#taskDesigns');
  await page.locator('#query').waitFor();
  await page.click('#taskDesigns');
  assert.equal(await page.locator('#library').isVisible(),false);
  assert.equal(await page.locator('#note').inputValue(),'第二次点保存后按钮一直处于加载中');
  await page.fill('#expected','保存完成后按钮恢复可用');
  assert.equal(await page.locator('#taskKind').count(),0);
  assert.equal(await page.locator('[data-mode=task]').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await mcp.call('read_selection',{selectionId}),{pending:true});
  await page.click('#saveTask');
  await page.locator('#state').filter({hasText:'读取右侧选择'}).waitFor();
  const chosen=await mcp.call('read_selection',{selectionId});
  assert.ok(chosen.taskId);
  assert.equal(chosen.mode,'bug');
  await page.click('#viewTask');
  await page.locator('#taskInfo').filter({hasText:chosen.taskId}).waitFor();
  await page.click('button[data-select=taskStatus]');
  await page.click('.uf-options [data-value=done]');
  await page.click('#updateTask');
  assert.match(await page.locator('#taskResult').innerText(),/验收结果/);
  await page.fill('#taskMessage','在窄屏重复保存两次，两个响应返回后都恢复可用');
  await page.click('#updateTask');
  await page.locator('#taskInfo').filter({hasText:'已完成'}).waitFor();
  await page.reload();
  await page.click('#taskRecords');
  await page.click('[data-task-id="'+chosen.taskId+'"]');
  await page.locator('#taskHistory').filter({hasText:'两个响应'}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const saved=await mcp.call('task',{action:'get',taskId:chosen.taskId});
  assert.equal(saved.status,'done');
  assert.equal(saved.version,2);
  assert.equal(saved.expected,'保存完成后按钮恢复可用');
  assert.deepEqual(errors,[]);
});

test('local briefs persist a versioned handoff, files and raw designs with no repository or compilation', async t => {
  const {file, alpha, beta, client, capture, request} = await fixture(t);
  const a=client(), b=client();
  const {projectId, selectionId}=await a.call('open_workspace',{directory:alpha, mode:'brief'});
  const other=await b.call('open_workspace',{directory:beta});
  const {id}=await capture(projectId);
  const text='第一版'.repeat(3000);
  const creation={local:true, note:'保留输入', files:[{name:'需求.md',text}], designs:[{id,use:'component'}]};
  const saved=await request('/card',{selectionId,name:'compose_brief',arguments:creation});
  assert.ok(saved.local);
  assert.equal(saved.version,1);
  assert.equal(saved.sources[1].type,'svg');
  const key={briefId:saved.briefId,version:saved.version};
  const share={selectionId,projectId,...key,mode:'brief'};
  await request('/selection',share);
  const handoff=await a.call('read_selection',{selectionId});
  assert.equal(handoff.local,true);
  assert.equal(handoff.briefId,key.briefId);
  assert.ok(!JSON.stringify(handoff).includes('第一版'));
  await request('/selection',{...share,selectionId:other.selectionId,projectId:other.projectId},{denied:true});
  await assert.rejects(b.call('design_context',key),/找不到/);
  await assert.rejects(b.call('compose_brief',creation),/找不到/);
  await assert.rejects(a.call('compose_brief',{note:'默认不保存'}),/local:true/);
  await assert.rejects(a.call('compose_brief',{...creation,targetProjectId:projectId}),/目标/);
  await assert.rejects(a.call('adopt_plan',key),/接入/);
  await assert.rejects(a.call('propose_plan',{...key,reply:{message:'draft'}}),/接入/);
  await a.call('design_manage',{ids:[id],remove:true});
  const context=await a.call('design_context',key);
  assert.equal(context.local,true);
  assert.ok(!('baseSha' in context));
  assert.equal(context.sources[1].preview,undefined);
  const svg=await a.call('read_reference',{...key,sourceId:id});
  assert.match(svg.text,/^<svg /);
  const doc=context.sources[0];
  const rest=await a.call('read_reference',{...key,sourceId:doc.id,offset:doc.offset});
  assert.equal(doc.preview+rest.text,text);
  const turn={...key,message:'确认仅设置页',decisions:['限设置页'],files:[{name:'追加.txt',text:'补充'}]};
  const result=await Promise.allSettled([a.call('design_turn',turn),a.call('design_turn',turn)]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  await assert.rejects(a.call('design_context',key),/已更新/);
  await request('/selection',share,{denied:true});
  const current=await a.call('read_selection',{selectionId});
  assert.equal(current.sharedVersion,1);
  assert.equal(current.version,2);
  const history=await a.call('design_catalog',{briefQuery:'保留'});
  assert.equal(history.briefs[0].id,key.briefId);
  const persisted=await (await projects(file).resolve(projectId)).call('brief_context',{...key,version:2});
  assert.equal(persisted.note,creation.note);
  assert.equal(persisted.messages.length,1);
  assert.equal(persisted.sources[2].preview,'补充');
  assert.deepEqual(persisted.decisions,turn.decisions);
});

test('discussion can begin from a note or document alone',async t=>{
  const {alpha,client}=await fixture(t);
  const a=client();
  await a.call('open_workspace',{directory:alpha});
  for(const input of [{note:'纯文字'},{files:[{name:'概述.txt',base64:Buffer.from('原始说明').toString('base64')}]}]){
    const saved=await a.call('compose_brief',{local:true,...input});
    assert.equal(saved.title,input.note||input.files[0].name);
  }
  assert.equal((await a.call('design_catalog')).briefs.length,2);
  await assert.rejects(a.call('compose_brief',{local:true}),/添加资料/);
});

test('folder lookup is read-only and saved brief tasks retain dependencies across conversations',async t=>{
  const {alpha,beta,client}=await fixture(t);
  const first=client();
  assert.deepEqual(await first.call('open_workspace',{directory:alpha,lookupOnly:true}),{projectId:null});
  const {projectId}=await first.call('open_workspace',{directory:alpha});
  const next=client();
  assert.deepEqual(await next.call('open_workspace',{directory:alpha,lookupOnly:true}),{projectId});
  await next.call('open_workspace',{directory:alpha,existingOnly:true});
  const brief=await first.call('compose_brief',{local:true,note:'Add favorites'});
  const create={action:'create',briefId:brief.briefId,briefVersion:brief.version,note:'Favorites'};
  const task=await next.call('task',create);
  await assert.rejects(next.call('task',{...create,briefVersion:999}),/版本/);
  const second=await first.call('task',{...create,note:'Integrate',dependsOn:[task.taskId]});
  const list=await next.call('task',{action:'list'});
  assert.deepEqual(list.items[0].dependsOn,[task.taskId]);
  assert.equal(list.items[0].taskId,second.taskId);
  assert.equal(list.items[0].briefId,brief.briefId);
  await assert.rejects(next.call('task',{action:'create',note:'Unrelated',dependsOn:[task.taskId]}),/前置/);
  const other=client();
  await other.call('open_workspace',{directory:beta});
  await assert.rejects(other.call('task',create),/需求/);
});

test('MCP App open_workspace({}) requires intentional selection and isolates shared hosts and per-call directories',async t=>{
  const {alpha,beta,origin,client,capture}=await fixture(t);
  const {mimeType}=require('../delivery/desktop.cjs');
  const {pathToFileURL}=require('node:url');
  async function rawMcp(initParams){
    const headers={'Content-Type':'application/json',Accept:'application/json'};
    const init=await fetch(origin+'/mcp',{method:'POST',headers,body:JSON.stringify({
      jsonrpc:'2.0',id:1,method:'initialize',
      params:{protocolVersion:'2025-11-25',clientInfo:{name:'test',version:'1'},...initParams}
    })});
    const sid=init.headers.get('mcp-session-id');
    assert.ok(sid);
    await init.json();
    return async (name,args={},_meta)=>{
      const res=await fetch(origin+'/mcp',{method:'POST',headers:{...headers,'Mcp-Session-Id':sid},body:JSON.stringify({
        jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args,_meta}
      })});
      const j=await res.json();
      if(j.error||j.result?.isError)throw new Error(j.error?.message||j.result?.content?.[0]?.text||'MCP error');
      return j.result.structuredContent;
    };
  }
  const uiCaps={capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:[mimeType]}}}};

  // 1. Non-App plain client still gets needsDirectory:true when no binding or dir
  const plain=await rawMcp({capabilities:{}});
  const plainEmpty=await plain('open_workspace',{});
  assert.equal(plainEmpty.needsDirectory,true);

  // 2. Bind alpha once; an MCP App session calling open_workspace({}) offers alpha without opening it
  const binder=client();
  const boundAlpha=await binder.call('open_workspace',{directory:alpha});
  const appSingle=await rawMcp(uiCaps);
  const auto=await appSingle('open_workspace',{});
  assert.equal(auto.chooseBound,true);
  assert.equal(auto.projectId,undefined);
  assert.equal(auto.projects[0].id,boundAlpha.projectId);
  // Explicit directory opens work repeatedly on one transport.
  const switched=await appSingle('open_workspace',{directory:beta});
  assert.notEqual(switched.projects[0].id,boundAlpha.projectId);
  const back=await appSingle('open_workspace',{directory:alpha});
  assert.equal(back.projectId,boundAlpha.projectId);
  await assert.rejects(appSingle('design_catalog'));
  assert.equal((await appSingle('design_catalog',{workspaceId:switched.workspaceId})).projectId,switched.projectId);
  await assert.rejects(appSingle('design_catalog',{workspaceId:switched.workspaceId,projectId:back.projectId}));
  assert.equal((await appSingle('read_selection',{selectionId:back.selectionId})).pending,true);
  assert.equal((await appSingle('open_workspace',{})).chooseBound,true);
  const agy=await rawMcp({...uiCaps,clientInfo:{name:'Antigravity',version:'1'},rootUri:pathToFileURL(alpha).href});
  assert.equal((await agy('open_workspace')).chooseBound,true);
  const pair=await Promise.all([alpha,beta].map(cwd=>agy('open_workspace',{},{cwd})));
  assert.deepEqual(pair.map(p=>p.projectId),[back.projectId,switched.projectId]);
  assert.equal((await agy('design_catalog',{},{cwd:beta})).projectId,switched.projectId);
  await assert.rejects(agy('design_catalog',{projectId:back.projectId},{cwd:beta}));
  await assert.rejects(agy('design_catalog',{workspaceId:back.workspaceId}));
  await assert.rejects(agy('open_workspace',{projectId:back.projectId},{cwd:beta}));
  const manual=await agy('open_workspace',{chooseProject:true,projectId:back.projectId},{cwd:beta});
  assert.equal(manual.projectId,back.projectId);
  const source=await capture(back.projectId);
  await Promise.all(pair.map(({workspaceId},i)=>agy('compose_brief',{workspaceId,local:true,note:'private-'+i})));
  const results=await Promise.all(pair.map(({workspaceId})=>agy('design_catalog',{workspaceId})));
  assert.deepEqual(results.map(row=>row.items.map(item=>item.id)),[[source.id],[]]);
  assert.deepEqual(results.map(row=>row.briefs.map(item=>item.title)),[['private-0'],['private-1']]);
  const newDir=path.join(path.dirname(beta),'new-folder');
  fs.mkdirSync(newDir);
  const unbound=await agy('open_workspace',{},{cwd:newDir});
  assert.equal(unbound.chooseBound,true);
  assert.equal(new URL(unbound.settingsUrl).searchParams.get('directory'),newDir);
  assert.equal((await agy('open_workspace',{directory:newDir,lookupOnly:true})).projectId,null);
  assert.equal((await agy('open_workspace',{},{cwd:'relative'})).chooseBound,true);
  assert.equal((await agy('open_workspace')).chooseBound,true);
  const multiRoot=await rawMcp({capabilities:{},workspaceFolders:[alpha,beta].map(p=>({uri:pathToFileURL(p).href}))});
  assert.equal((await multiRoot('open_workspace')).needsDirectory,true);

  // 3. With 2 bound projects, MCP App open_workspace({}) returns chooseBound:true and projectId picks one
  const appMulti=await rawMcp(uiCaps);
  const multi=await appMulti('open_workspace',{});
  assert.equal(multi.focused,false);
  assert.equal(multi.chooseBound,true);
  assert.equal(multi.projects.length,2);
  const picked=await appMulti('open_workspace',{projectId:boundAlpha.projectId});
  assert.equal(picked.focused,true);
  assert.equal(picked.projects[0].id,boundAlpha.projectId);

  // 4. Client passing rootUri in initialize resolves that directory automatically on open_workspace({})
  const rootClient=await rawMcp({capabilities:{},rootUri:pathToFileURL(beta).href});
  const fromRoot=await rootClient('open_workspace',{});
  assert.equal(fromRoot.focused,true);
  assert.equal(fromRoot.projects[0].id,switched.projects[0].id);
});

test('Antigravity-style reused MCP App switches projects, clears previous drafts and refreshes a re-bound directory',async t=>{
  const {alpha,beta,origin,registry,client,capture}=await fixture(t);
  const binder=client();
  const a=await binder.call('open_workspace',{directory:alpha});
  const b=await binder.call('open_workspace',{directory:beta});
  const design=await capture(a.projectId);
  const {mimeType,uri}=require('../delivery/desktop.cjs');
  const headers={'Content-Type':'application/json',Accept:'application/json'};
  let id=0;
  async function rpc(method,params){
    const response=await fetch(origin+'/mcp',{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});
    if(method==='initialize')headers['Mcp-Session-Id']=response.headers.get('mcp-session-id');
    const data=await response.json();
    assert.ok(data.result,JSON.stringify(data.error));
    return data.result;
  }
  await rpc('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'Antigravity',version:'1'},
    capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:[mimeType]}}}});
  const {contents}=await rpc('resources/read',{uri});
  const {launchBrowser}=require('../packages/verifier/playwright-collector');
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:420,height:820}});
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.exposeFunction('__mcpCall',(name,args)=>rpc('tools/call',{name,arguments:args}));
  await page.goto(origin+'/');
  await page.evaluate(html=>{
    const frame=document.createElement('iframe');
    frame.id='mcpHost';
    frame.style='position:fixed;inset:0;background:white;border:none;width:100%;height:100%;z-index:999999';
    document.body.append(frame);
    const post=msg=>frame.contentWindow.postMessage({jsonrpc:'2.0',...msg},'*');
    window.publish=async args=>post({method:'ui/notifications/tool-result',params:await window.__mcpCall('open_workspace',args)});
    window.addEventListener('message',async event=>{
      if(event.source!==frame.contentWindow)return;
      const {id,method,params}=event.data;
      if(method==='ui/initialize')post({id,result:{protocolVersion:'2026-01-26',hostInfo:{name:'Antigravity',version:'1'},
        hostCapabilities:{serverTools:{},openLinks:{},message:{}},hostContext:{theme:'light'}}});
      if(method==='ui/notifications/initialized')await window.publish({});
      if(method==='tools/call'){
        const result=await window.__mcpCall(params.name,params.arguments);
        if(window.delayRefresh&&params.name==='open_workspace'&&params.arguments.workspaceId){
          window.deliverOld=()=>post({id,result});
        }else post({id,result});
      }
    });
    frame.srcdoc=html;
  },contents[0].text);
  const frame=page.frameLocator('#mcpHost');
  const pick=p=>frame.locator('[data-bound-project="'+p.projectId+'"]');
  const showing=dir=>frame.locator('#currentProject').filter({hasText:path.basename(dir)}).waitFor();
  const save=async name=>{
    if(process.env.DEVBATON_TEST_SCREENSHOTS)await page.screenshot({path:path.join(process.env.DEVBATON_TEST_SCREENSHOTS,name+'.png')});
  };
  await pick(a).waitFor();
  await save('picker');
  await pick(a).click();
  await showing(alpha);
  await frame.locator('[data-mode=task]').click();
  await frame.locator('#note').fill('only-alpha');
  await frame.locator('#switchBound').click();
  await pick(b).click();
  await showing(beta);
  assert.equal(await frame.locator('#note').inputValue(),'');
  await frame.locator('#refresh').click();
  await showing(beta);
  await page.evaluate(dir=>window.publish({directory:dir,mode:'task'}),alpha);
  await showing(alpha);
  await frame.locator('#note').fill('keep-this-on-refresh');
  await frame.locator('#refresh').click();
  await frame.locator('#switchBound').waitFor();
  await save('alpha');
  await page.evaluate(()=>{window.delayRefresh=true;});
  await frame.locator('#refresh').click();
  await page.waitForFunction(()=>!!window.deliverOld);
  await page.evaluate(dir=>window.publish({directory:dir,mode:'task'}),beta);
  await showing(beta);
  await page.evaluate(()=>{window.delayRefresh=false;window.deliverOld();});
  await frame.locator('#note').fill('only-beta');
  await showing(beta);
  assert.ok(!(await frame.locator('body').innerText()).includes(design.id));
  await save('beta');
  registry.bindings.set({directory:beta,projectId:a.projectId});
  await frame.locator('#refresh').click();
  await pick(a).waitFor();
  assert.equal(await pick(b).count(),0);
  assert.equal(await frame.locator('#note').inputValue(),'');
  await page.evaluate(dir=>window.publish({directory:dir}),beta);
  await showing(alpha);
  await page.evaluate(()=>window.publish({}));
  await pick(a).waitFor();
  assert.deepEqual(errors,[]);
});

test('check_workspace probes silently without MCP App UI, caches unbound status per thread/session, and activates bound projects directly',async t=>{
  const {alpha,beta,origin,registry,client,capture}=await fixture(t);
  const {mimeType,uri}=require('../delivery/desktop.cjs');
  const headers={'Content-Type':'application/json',Accept:'application/json'};
  let id=0;
  async function rpc(method,params){
    const response=await fetch(origin+'/mcp',{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});
    if(method==='initialize')headers['Mcp-Session-Id']=response.headers.get('mcp-session-id');
    const data=await response.json();
    assert.ok(data.result,JSON.stringify(data.error));
    return data.result;
  }
  const init=await rpc('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'Antigravity',version:'1'},
    capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:[mimeType]}}}});
  assert.match(init.instructions,/check_workspace/);
  assert.match(init.instructions,/bound:false/);

  const {tools}=await rpc('tools/list',{});
  const checkTool=tools.find(row=>row.name==='check_workspace');
  const openTool=tools.find(row=>row.name==='open_workspace');
  assert.ok(checkTool);
  assert.equal(checkTool._meta?.ui,undefined);
  assert.equal(checkTool.annotations?.readOnlyHint,true);
  assert.equal(openTool._meta?.ui?.resourceUri,uri);

  // Codex MCP client never receives inline MCP App iframe metadata on open_workspace
  // (even when UI capability is advertised), preventing popups in resumed legacy threads.
  const codexHeaders={'Content-Type':'application/json',Accept:'application/json'};
  async function codexRpc(method,params){
    const response=await fetch(origin+'/mcp',{method:'POST',headers:codexHeaders,body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});
    if(method==='initialize')codexHeaders['Mcp-Session-Id']=response.headers.get('mcp-session-id');
    const data=await response.json();
    assert.ok(data.result,JSON.stringify(data.error));
    return data.result;
  }
  const codexInit=await codexRpc('initialize',{protocolVersion:'2025-11-25',
    clientInfo:{name:'codex-mcp-client',title:'Codex',version:'0.179.0'},
    capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:[mimeType]}}}});
  assert.equal(codexInit.capabilities.resources,undefined);
  const {tools:codexTools}=await codexRpc('tools/list',{});
  assert.equal(codexTools.find(row=>row.name==='open_workspace')._meta?.ui,undefined);
  assert.equal(codexTools.find(row=>row.name==='check_workspace')._meta?.ui,undefined);
  const legacyLookup=await codexRpc('tools/call',{name:'open_workspace',arguments:{directory:alpha,lookupOnly:true}});
  assert.deepEqual(legacyLookup.structuredContent,{projectId:null});
  assert.match(legacyLookup.content[0].text,/skipSession/);

  // Unbound folder: silent probe creates no project/binding and remembers per threadId.
  const first=await rpc('tools/call',{name:'check_workspace',arguments:{directory:alpha},_meta:{threadId:'thread-1'}});
  assert.equal(first.structuredContent.bound,false);
  assert.equal(first.structuredContent.projectId,null);
  assert.equal(first.structuredContent.skipSession,true);
  assert.equal(first.structuredContent.sessionCached,undefined);
  assert.equal(registry.bindings.match(alpha),null);
  assert.deepEqual(await registry.list(),[]);

  const repeat=await rpc('tools/call',{name:'check_workspace',arguments:{directory:alpha},_meta:{threadId:'thread-1'}});
  assert.equal(repeat.structuredContent.bound,false);
  assert.equal(repeat.structuredContent.sessionCached,true);

  const otherThread=await rpc('tools/call',{name:'check_workspace',arguments:{directory:alpha},_meta:{threadId:'thread-2'}});
  assert.equal(otherThread.structuredContent.bound,false);
  assert.equal(otherThread.structuredContent.sessionCached,undefined);

  // Once bound externally, check_workspace immediately clears unbound cache and activates project scope without open_workspace UI.
  const bound=await client().call('open_workspace',{directory:alpha});
  const design=await capture(bound.projectId);
  const activated=await rpc('tools/call',{name:'check_workspace',arguments:{directory:alpha},_meta:{threadId:'thread-1'}});
  assert.equal(activated.structuredContent.bound,true);
  assert.equal(activated.structuredContent.projectId,bound.projectId);
  const catalog=await rpc('tools/call',{name:'design_catalog',arguments:{projectId:bound.projectId}});
  assert.deepEqual(catalog.structuredContent.items.map(i=>i.id),[design.id]);

  // Unbound beta remains unbound and isolated from alpha.
  const betaProbe=await rpc('tools/call',{name:'check_workspace',arguments:{directory:beta},_meta:{threadId:'thread-1'}});
  assert.equal(betaProbe.structuredContent.bound,false);
  assert.equal(betaProbe.structuredContent.projectId,null);
});
