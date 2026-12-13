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

async function setup(t) {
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
    list: () => Object.keys(rows).map(id => ({id,online:true}))
  };
  const origin = await temporary(t,bridge(registry,0));
  return { origin, rows, calls, disconnected, first:origin+'/workflows/alpha/', second:origin+'/workflows/beta/' };
}

const json = payload => ({method:'POST',body:JSON.stringify(payload),headers:{'Content-Type':'application/json'}});

test('registered panels use only the selected MCP and archive, without forwarding desktop credentials', async t => {
  const {first,second,origin,rows,calls} = await setup(t);
  for (const route of [first,first+'studio/']) {
    const response = await fetch(route.slice(0,-1)+'?view=home',{redirect:'manual'});
    assert.equal(response.status,308);
    assert.equal(new URL(response.headers.get('location'),origin).href,route+'?view=home');
  }
  assert.equal(calls.length,0);
  const data = await (await fetch(first+'project')).json();
  assert.equal(data.binding,rows.alpha.info.workspaceKey);
  assert.equal(data.linkedPilot,second);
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

test('browser opens the complete project panel and embedded studio on one origin', {timeout:45000}, async t => {
  const {first,calls,origin} = await setup(t);
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [], requests = [];
  page.on('pageerror',e => errors.push(e.message));
  page.on('request',req => requests.push(req.url()));
  await page.goto(first+'?view=workbench');
  const frame = page.frameLocator('#studio');
  await frame.locator('#svgInput').fill('<svg/>');
  assert.equal(await page.locator('#endpoint').textContent(),origin+'/mcp');
  assert.equal(await page.locator('.brand').getAttribute('href'),'/?view=home&projectId=alpha');
  assert.match(await page.locator('.brand').textContent(),/DevBaton\s*交付工作台/);
  assert.equal(await page.locator('#peer a,#ohos-entry').count(),0);
  assert.equal(await page.locator('#quick-task').getAttribute('href'),'/?projectId=alpha&mode=task');
  assert.equal(await page.locator('#test-center').getAttribute('href'),'/?view=tests&projectId=alpha');
  assert.equal(await page.locator('#project-tickets').getAttribute('href'),'/?projectId=alpha&view=tasks');
  assert.equal(await frame.locator('#openDelivery').getAttribute('href'),first);
  assert.equal(await frame.locator('#mcpEndpointBadge code').textContent(),origin+'/mcp');
  await page.locator('#tabs [data-view="requirements"]').click();
  await frame.locator('#pageRequirements').waitFor();
  await page.locator('#tabs [data-view="workbench"]').click();
  assert.equal(await frame.locator('#svgInput').inputValue(),'<svg/>');
  assert.ok(calls.some(c => c.url === '/studio/api/mcp/bundles' && c.id === 'alpha'));
  assert.ok(calls.some(c => c.url === '/mcp' && c.id === 'alpha'));
  await page.setViewportSize({width:360,height:800});
  await page.locator('.setup-link').click();
  await page.locator('#copy-endpoint').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  for (const [route, target] of [
    ['status','#show-history[aria-pressed=true]'], ['tasks','#show-tasks[aria-pressed=true]'],
    ['test','#test-source'], ['pr','#entry-hint'], ['review','#entry-hint']
  ]) {
    await page.goto(first+'#'+route);
    await page.locator(target).waitFor();
    if (route === 'pr' || route === 'review') {
      assert.match(await page.locator(target).innerText(),route === 'pr' ? /PR/ : /评审/);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  }
  const methods = calls.filter(c => c.url === '/mcp').map(c => JSON.parse(c.body).params.name);
  assert.ok(methods.every(name => ['project_info','list_runs','list_drafts','list_components'].includes(name)), methods.join(', '));
  assert.deepEqual(requests.filter(url => !url.startsWith(first)),[]);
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
    phase:'test',testOnly:true,paused:true,canRetest:true};
  const methods = [];
  await page.route(first+'mcp', async route => {
    const {id,params:{name}} = route.request().postDataJSON();
    methods.push(name);
    const result = { project_info:{project:'alpha',baseSha,checkModes:{functional:'web'},
        testChecks:['functional'],caseChecks:['functional']},
      list_runs:{runs:[run]},
      run_status:{...run,evidence:[{check:'functional',status:'FAIL',cases:[
        {id:draft.cases[0].id,status:'FAIL',step:2,action:'select',testId:'mode',observed:'off'}
      ]}]},
      list_drafts:{drafts:[{id:'sample',title:draft.title,version:1}]},
      get_draft:{draft,draftId:'sample',draftVersion:1} }[name];
    if (!result) return route.continue();
    await route.fulfill({json:{jsonrpc:'2.0',id,result:{structuredContent:result}}});
  });
  const target = origin+'/?view=testui&projectId=alpha';
  await page.goto(first+'#test');
  const launch = page.locator('#export-ui:enabled');
  await launch.waitFor();
  assert.match(await page.locator('#test-runtime').innerText(), /Playwright.*1 条页面用例/);
  await page.locator('#test-brief .badge.FAIL').waitFor();
  assert.match(await page.locator('#test-brief').innerText(), /第 2 步.*mode.*off/);
  assert.equal(await page.locator('#test-brief details[open] .test-steps li').count(),draft.cases[0].steps.length);
  assert.match(await page.locator('#last-test').innerText(), /查看证据与复测/);
  await page.locator('#test-brief details[open] button').click();
  await page.locator('#fields[open]').waitFor();
  run.candidateSha = 'b'.repeat(40);
  await page.locator('#tabs [data-view=tests]').click();
  await page.locator('#last-test').filter({hasText:'其他提交'}).waitFor();
  assert.equal(await page.locator('#test-brief .badge.FAIL:visible').count(),0);
  assert.match(await launch.innerText(), /· 1$/);
  const textarea = page.locator('#draft-json');
  const saved = await textarea.inputValue();
  await textarea.evaluate(el => { el.value += ' '; });
  await launch.click();
  await page.locator('#entry-hint').filter({hasText:'请先保存'}).waitFor();
  assert.equal(await textarea.inputValue(),saved+' ');
  await textarea.evaluate((el,value) => { el.value=value; },saved);
  await launch.click();
  await page.waitForURL(target);
  const {id,expected,steps} = draft.cases[0];
  await page.locator('#uiKit[open]').waitFor();
  const received = JSON.parse(await page.locator('#caseInput').inputValue());
  assert.equal(await page.evaluate(() => sessionStorage.getItem('devbaton.ui.export')),null);
  assert.deepEqual(received,{cases:[{id,expected,steps}]});
  assert.ok(methods.every(name => ['project_info','list_runs','run_status','list_drafts','get_draft','list_components'].includes(name)),methods.join(', '));
});
