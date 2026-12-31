const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { bridge } = require('../delivery/desktop.cjs');
const { send } = require('../delivery/mcp.cjs');
const { launchBrowser } = require('../packages/verifier/playwright-collector');
const { chromium } = require('playwright-core');

async function temporary(t, server) {
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

async function setup(t,{preview=false,bound=false}={}) {
  const rows = {}, calls = [];
  let closed;
  const disconnected = new Promise(resolve => { closed = resolve; });
  for (const id of ['alpha','beta']) {
    const info = { project: id, platform: 'web', profile: 'local', workspaceKey: id[0].repeat(64) };
    const base = await temporary(t, http.createServer(async (req,res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const url = new URL(req.url, 'http://127.0.0.1');
      calls.push({id, method: req.method, url: req.url, headers: req.headers, body});
      if (req.headers['x-uiforge-project'] !== info.workspaceKey) return send(res,409,{error:'wrong project'});
      if (url.searchParams.has('redirect')) {
        res.writeHead(302,{Location: rows.beta.base + '/project'});
        return res.end();
      }
      if (url.searchParams.has('active')) {
        res.writeHead(200,{'Content-Type':url.searchParams.get('active')});
        return res.end('<svg></svg>');
      }
      if (url.pathname === '/project') return send(res,200,{
        name:id, platform:'web', profile:'local', checks:[], agents:[],
        linkedPilot:id === 'alpha' ? rows.beta.base + '/' : 'https://example.invalid/'
      });
      if (url.pathname === '/brief-events') {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        res.write('data: {"type":"snapshot"}\n\n');
        res.on('close',closed);
        return;
      }
      if (url.pathname === '/mcp') {
        const message = JSON.parse(body);
        if (message.method === 'notifications/initialized') return send(res,202,null);
        const result = {list_runs:{runs:[]}, list_drafts:{drafts:[]}, project_info:info}[message.params?.name];
        return send(res,200,{jsonrpc:'2.0',id:message.id,result:{structuredContent:result || {project:id}}});
      }
      return send(res,200,{bundles:[]});
    }).listen(0,'127.0.0.1'));
    rows[id] = {id, info, base};
  }
  const registry = {
    resolve(id) {
      if (!Object.hasOwn(rows,id)) throw Error('unregistered');
      return rows[id];
    },
    tasks:{call:()=>({items:[],total:0})},
    list: () => Object.keys(rows).map(id => ({id,label:id,online:true,profile:'local',platform:'web'}))
  };
  if(bound){
    registry.list=()=>[{id:'alpha',label:'Alpha',online:true,binding:rows.alpha.info.workspaceKey,profile:'local',platform:'web'}];
    rows.alpha.call=async name=>({list_runs:{runs:[]},list_drafts:{drafts:[]},list_briefs:{briefs:[]},project_info:rows.alpha.info})[name];
  }
  if(preview){
    const fs=require('node:fs');
    const root=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'db-trial-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    registry.root=root;
    registry.previewProject='alpha';
    const list=registry.list;
    registry.list=()=>list().map(p=>({...p,preview:true}));
    for(const row of Object.values(rows)){
      row.preview=true;
      row.call=async name=>{
        if(name==='list_runs')return {runs:[]};
        throw Error('No platform receipts in this fixture');
      };
    }
  }
  const origin = await temporary(t,bridge(registry,0));
  return { origin, rows, calls, disconnected, first:origin+'/workflows/alpha/', second:origin+'/workflows/beta/' };
}

const json = payload => ({method:'POST',body:JSON.stringify(payload),headers:{'Content-Type':'application/json'}});

test('registered panels use only the selected MCP and archive, without forwarding desktop credentials', async t => {
  const {first,second,origin,rows,calls} = await setup(t);
  for (const route of [first,first+'studio/']) {
    const response = await fetch(route.slice(0,-1)+'?view=home',{redirect:'manual'});
    assert.equal(response.status,route===first?307:308);
    assert.equal(new URL(response.headers.get('location'),origin).href,route===first?origin+'/?view=factory&projectId=alpha':route+'?view=home');
  }
  assert.equal(calls.length,0);
  const data = await (await fetch(first+'project')).json();
  assert.equal(data.binding,rows.alpha.info.workspaceKey);
  assert.equal(data.linkedPilot,origin+'/?view=factory&projectId=beta');
  assert.equal((await (await fetch(second+'project')).json()).linkedPilot,undefined);
  const results = await Promise.all([first,second].map(async url => {
    const req = json({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'project_info'}});
    Object.assign(req.headers,{'Mcp-Session-Id':'desktop',Cookie:'private=yes',Origin:origin});
    return (await (await fetch(url+'mcp',req)).json()).result.structuredContent.project;
  }));
  assert.deepEqual(results,['alpha','beta']);
  for (const {headers,id} of calls) {
    assert.equal(headers.origin,rows[id].base);
    assert.equal(headers.cookie,undefined);
    assert.equal(headers['mcp-session-id'],undefined);
    assert.equal(headers['x-uiforge-project'],rows[id].info.workspaceKey);
  }
  assert.equal((await fetch(first+'mcp',json({method:'notifications/initialized'}))).status,202);
  const archive = 'studio/api/mcp/bundles';
  const edit = json({bundleId:'demo',title:'临时测试'});
  assert.equal((await fetch(second+archive+'/meta',{...edit,method:'PATCH'})).status,200);
  assert.equal(calls.at(-1).body,edit.body);
  assert.equal(calls.at(-1).id,'beta');
  const remove = archive+'/item?bundleId=test&itemId=item';
  assert.equal((await fetch(first+remove,{method:'DELETE'})).status,200);
  assert.equal(calls.at(-1).url,'/'+remove);
  assert.equal(calls.at(-1).id,'alpha');
});

test('rejects unknown assets, crossed bindings, unsafe origins and unregistered destinations', async t => {
  const {first,origin,calls,rows} = await setup(t);
  for (const path of ['health','studio/package.json','studio/api/unknown','%2Fproject','/project','studio/api/mcp/bundles/any']) {
    assert.equal((await fetch(first+path)).status,404,path);
  }
  assert.equal((await fetch(first+'mcp')).status,405);
  assert.equal((await fetch(first+'mcp',{method:'POST',body:'{}'})).status,415);
  assert.equal((await fetch(first+'mcp',{...json({}),body:'invalid'})).status,400);
  assert.equal((await fetch(first+'mcp',{...json({}),headers:{Origin:'https://example.invalid'}})).status,403);
  assert.equal((await fetch(first+'project?binding='+rows.beta.info.workspaceKey)).status,409);
  assert.equal((await fetch(first+'project',{headers:{'X-UIForge-Project':rows.beta.info.workspaceKey}})).status,409);
  for (const [id,overrides] of Object.entries({wrong:{id:'alpha'},inbox:{info:{profile:'inbox'}},
    remote:{base:'https://example.invalid'},path:{base:rows.alpha.base+'/project'},loop:{base:origin}})) {
    rows[id] = {...rows.alpha,id,...overrides};
    assert.equal((await fetch(origin+'/workflows/'+id+'/project')).status,400,id);
  }
  assert.equal((await fetch(origin+'/workflows/missing/')).status,400);
  assert.equal(calls.length,0);
  for (const query of ['active=text/html','active=image/svg%2Bxml','redirect=1']) {
    const response = await fetch(first+'project?'+query);
    assert.equal(response.status,502);
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.match(response.headers.get('content-type'),/^application\/json/);
    assert.match(response.headers.get('content-security-policy'),/sandbox/);
  }
  assert.equal(calls.length,3);
});

test('brief events arrive before completion and closing a tab releases the upstream stream', {timeout:8000}, async t => {
  const {first,disconnected,calls} = await setup(t);
  const response = await fetch(first+'brief-events?briefId=item');
  assert.match(response.headers.get('content-type'),/^text\/event-stream/);
  const reader = response.body.getReader();
  assert.match(Buffer.from((await reader.read()).value).toString(),/snapshot/);
  assert.equal(calls[0].url,'/brief-events?briefId=item');
  await reader.cancel();
  await disconnected;
});

test('legacy pages redirect to the unified workbench with pinned project, selected run and no panel scripts',async t=>{
  const {first,origin,calls}=await setup(t);
  for(const [query,target] of [['','factory&projectId=alpha'],['?projectId=beta&run=R-1','factory&projectId=alpha&run=R-1'],['?draft=d','factory&projectId=alpha&draft=d'],['?view=test','tests&projectId=alpha']]){
    const result=await fetch(first+query,{redirect:'manual'});
    assert.equal(result.status,307);
    assert.equal(result.headers.get('location'),'/?view='+target);
  }
  assert.equal((await fetch(first+'panel.js')).status,404);
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:800}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(first+'?view=workbench');
  await page.waitForURL(origin+'/?view=assets&projectId=alpha');
  await page.reload();
  await page.getByTestId('workspace.more').waitFor();
  assert.equal(await page.locator('#studio,#tabs').count(),0);
  await page.goto(first+'studio/');
  await page.locator('#svgInput').fill('<svg/>');
  assert.equal(await page.locator('#mcpEndpointBadge code').textContent(),origin+'/mcp');
  assert.ok(calls.some(c=>c.url==='/studio/api/mcp/bundles'&&c.id==='alpha'));
  assert.deepEqual(errors,[]);
});

test('UI export transfers only selected saved page cases, without losing edits or starting a run', {timeout:45000}, async t => {
  const {first,origin} = await setup(t);
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:360,height:800}});
  page.setDefaultTimeout(8000);
  const draft = require('../delivery/examples/demo/draft.cjs').drafts('a'.repeat(40)).evolved;
  draft.tasks.push({ ...draft.tasks[0], id:'skip', execution:{mode:'skip'} });
  draft.cases[1].owner = 'skip';
  draft.cases.push({id:'machine',check:'quality',expected:'Pass',owner:'settings'});
  const baseSha = 'a'.repeat(40);
  const run = {id:'r1',draftId:'sample',draftVersion:1,candidateSha:baseSha,
    phase:'test',testOnly:true,paused:true,canRetest:true,updatedAt:'2026-01-01'};
  const methods = [];
  const requestedRuns = [];
  await page.route(first+'mcp', async route => {
    const {id,params:{name}} = route.request().postDataJSON();
    if(name==='run_status') requestedRuns.push(route.request().postDataJSON().params.arguments.runId);
    methods.push(name);
    const result = { project_info:{project:'alpha',baseSha,checkModes:{functional:'web'},
        testChecks:['functional'],caseChecks:['functional']},
      list_runs:{runs:[{...run,id:'archived',phase:'complete',closed:true,updatedAt:'2026-01-02'},run]},
      run_status:{...run,evidence:[{check:'functional',status:'FAIL',cases:[
        {id:draft.cases[0].id,status:'FAIL',step:2,action:'select',testId:'mode',observed:'off'}
      ]}]},
      list_drafts:{drafts:[{id:'sample',title:draft.title,version:1}]},
      get_draft:{draft,draftId:'sample',draftVersion:1} }[name];
    if (!result) return route.continue();
    await route.fulfill({json:{jsonrpc:'2.0',id,result:{structuredContent:result}}});
  });
  await page.goto(first+'?view=test');
  await page.waitForURL(origin+'/?view=tests&projectId=alpha');
  await page.getByTestId('cases.export-ui').click();
  assert.ok(requestedRuns.includes(run.id) && !requestedRuns.includes('archived'));
  const {id,expected,steps} = draft.cases[0];
  await page.locator('#uiKit[open]').waitFor();
  const received = JSON.parse(await page.locator('#caseInput').inputValue());
  assert.equal(await page.evaluate(() => sessionStorage.getItem('devbaton.ui.export')),null);
  assert.deepEqual(received,{cases:[{id,expected,steps}]});
  assert.ok(methods.every(name => ['project_info','list_runs','run_status','list_drafts','get_draft','list_components','list_briefs','get_page_cases'].includes(name)),methods.join(', '));
  methods.length=0;
  await page.goto(origin+'/?view=plan&projectId=alpha&run=r1');
  await page.getByText('仅自动检查',{exact:true}).waitFor();
  assert.equal(await page.getByText('CLI 运行',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Agent 会话'}).count(),0);
  await page.getByRole('button',{name:'补测当前提交'}).click();
  await page.getByTestId('run.confirm').getByText(/不会派发 AI/).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(methods.every(name => ['project_info','list_runs','run_status','list_drafts','list_briefs','run_delta'].includes(name)),methods.join(', '));
});

test('workbench permits decoding locally assembled evidence images under its real CSP',async t=>{
  const {origin}=await setup(t);
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(origin+'/?view=plan&projectId=alpha');
  const width=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=8;
    const url=URL.createObjectURL(await new Promise(resolve=>canvas.toBlob(resolve,'image/png')));
    const img=new Image();
    try { img.src=url; await img.decode(); return img.naturalWidth; }
    finally { URL.revokeObjectURL(url); }
  });
  assert.equal(width,8);
});

test('unbound manual verification does not mark missing review or tests as passed',async t=>{
  const {first,origin}=await setup(t);
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  const run={id:'r1',title:'本地核验',draftId:'d1',draftVersion:1,phase:'manual',sessionMode:true,
    paused:true,requiredChecks:['review','functional'],tasks:[],evidence:[],candidateSha:'a'.repeat(40),
    manual:{key:'v1',note:'',steps:[],checked:[]}};
  await page.route(first+'mcp',async route=>{
    const {id,params:{name}}=route.request().postDataJSON();
    const data={list_runs:{runs:[run]},list_drafts:{drafts:[{id:'d1',title:run.title,version:1}]},
      list_briefs:{briefs:[]},run_delta:{run,seq:1},run_status:run}[name];
    if(!data)return route.continue();
    await route.fulfill({json:{jsonrpc:'2.0',id,result:{structuredContent:data}}});
  });
  await page.goto(origin+'/?view=plan&projectId=alpha');
  const entry=page.locator('[data-run-id="r1"]');
  await entry.getByText('去验收 →',{exact:true}).waitFor();
  await entry.click();
  await page.getByTestId('local.verification').waitFor();
  for(const label of ['独立评审','功能测试'])await page.getByTitle(label+' · 未执行',{exact:true}).waitFor();
  await page.getByTitle('独立评审 · 未执行').click();
  assert.equal(await page.getByTestId('local.verification').count(),0);
  await page.getByText('本地人工核验',{exact:true}).click();
  await page.getByTestId('local.verification').waitFor();
});

test('C67 preview API control reads both responses and the persisted count from the local project service',async t=>{
  const {origin}=await setup(t,{preview:true});
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(6500);
  const q=k=>page.getByTestId(k);
  await page.goto(origin+'/?view=tests&projectId=alpha');
  async function step(action){
    const [response]=await Promise.all([page.waitForResponse(res=>res.url()===origin+'/studio/project'&&
      res.request().postDataJSON()?.action===action),q(action).click()]);
    assert.ok(response.ok(),await response.text());
    return response.json();
  }
  const start=await step('trial.api');
  assert.equal(start.requests,0);assert.equal(start.persisted,0);
  const one=await step('api.send'),two=await step('api.retry');
  assert.equal(one.key,start.key);assert.equal(two.key,start.key);
  assert.ok(one.id);assert.equal(one.id,two.id);assert.equal(two.sameId,true);
  assert.equal(two.requests,2);assert.equal(two.persisted,1);
  for(const [field,value] of [['api.requests','2'],['api.persisted','1'],['api.sameId','是'],['checks.visual','不适用']]){
    await page.waitForFunction(([k,v])=>document.querySelector('[data-testid="'+k+'"]')?.textContent===v,[field,value]);
  }
  await page.keyboard.press('Escape');
  await q('api.retry').waitFor({state:'hidden'});
});

test('C68 actual absent platform receipts and an isolated inconsistent single-platform fixture both block completion',async t=>{
  const {origin}=await setup(t,{preview:true});
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(6500);
  const q=k=>page.getByTestId(k);
  await page.goto(origin+'/?view=tests&projectId=alpha');
  await q('coverage.audit').click();
  await q('platform.windows').waitFor();
  assert.equal(await q('platform.mac').textContent(),'未验证');
  assert.equal(await q('platform.windows').textContent(),'未验证');
  assert.equal(await q('release.complete').isEnabled(),false);
  await page.keyboard.press('Escape');
  await page.route(origin+'/studio/project',route=>{
    if(route.request().postDataJSON().action!=='coverage.audit')return route.continue();
    // Deliberately inconsistent isolated response. Never a device receipt.
    return route.fulfill({json:{mac:true,windows:false,complete:true}});
  });
  await q('coverage.audit').click();
  await q('platform.windows').waitFor();
  assert.equal(await q('platform.mac').textContent(),'通过');
  assert.equal(await q('platform.windows').textContent(),'未验证');
  assert.equal(await q('release.complete').isEnabled(),false);
});

test('a bound desktop opens its board without painting legacy chrome or stacking dialogs',async t=>{
  const {origin}=await setup(t,{bound:true});
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:760}});
  page.setDefaultTimeout(6000);
  await page.addInitScript(()=>{
    window.legacyPaint=false;
    function sample(){
      if(document.querySelector('body > main #workspaceNav')?.getClientRects().length &&
        getComputedStyle(document.querySelector('#workspaceNav')).visibility==='visible')window.legacyPaint=true;
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  for(const path of ['/', '/?setup=1','/?view=home&projectId=alpha','/?view=tasks&projectId=alpha',
    '/?view=delivery&projectId=alpha','/?view=plan&projectId=alpha','/?mode=task&projectId=alpha']){
    await page.goto(origin+path);
    await page.getByTestId('board.lanes').waitFor();
    const url=new URL(page.url());
    assert.equal(url.searchParams.get('view'),'factory');
    assert.equal(url.searchParams.get('projectId'),'alpha');
    assert.equal(await page.evaluate(()=>window.legacyPaint),false,path);
    assert.equal(await page.locator('#setupPanel[open],#tasks[open],#projectBoard[open]').count(),0);
  }
  await page.goto(origin+'/?view=home&projectId=alpha#status');
  await page.locator('.fb-drawer').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(new URL(page.url()).searchParams.has('history'),false);
  await page.goto(origin+'/?view=factory&projectId=alpha&run=R-1&accept=T19');
  await page.getByTestId('accept.status').waitFor();
  await page.getByTestId('board.lanes').waitFor();
  await page.evaluate(()=>{
    const later=document.createElement('button');
    later.id='later-control';document.body.append(later);
  });
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#later-control').evaluate(n=>n.inert),true);
  assert.equal(await page.locator('.fb-root').evaluate(n=>n.inert),true);
  await page.keyboard.press('Escape');
  await page.getByTestId('accept.status').waitFor({state:'hidden'});
  assert.equal(await page.locator('#later-control').evaluate(n=>n.inert),false);
  assert.equal(new URL(page.url()).searchParams.has('accept'),false);
  await page.reload();
  await page.getByTestId('board.lanes').waitFor();
  assert.equal(await page.getByTestId('accept.status').count(),0);
});
