const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { session, bridge, uri, mimeType } = require('../delivery/desktop.cjs');
const { projects } = require('../delivery/desktop/projects.cjs');
const { workspaceKey } = require('../delivery/inbox.cjs');
const { createRunner } = require('../delivery/runner.cjs');
const { artifacts } = require('../delivery/protocol.cjs');
const { database } = require('../delivery/jobs.cjs');
const { serve } = require('../delivery/mcp.cjs');

function client(registry) {
  const handle = session(registry);
  let id = 0;
  async function request(method, params = {}) {
    const response = await handle({ jsonrpc: '2.0', id: ++id, method, params });
    if (response.error) throw new Error(response.error.message);
    const { result } = response;
    if (result.isError) throw new Error(result.content[0].text);
    return result;
  }
  const raw = (name, args = {}) => request('tools/call', { name, arguments: args });
  const call = async (name, args) => (await raw(name, args)).structuredContent;
  return { request, raw, call };
}

const ui = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } };
test('desktop negotiates a UI per session and preserves useful plain-text tools', async t => {
  const { registry, base } = await workspace(t);
  const app = client(registry), terminal = client(registry);
  const init = await app.request('initialize', { capabilities: ui });
  assert.ok(init.capabilities.resources);
  const plain = await terminal.request('initialize', { capabilities: {} });
  assert.equal(plain.capabilities.resources, undefined);
  const tools = async c => (await c.request('tools/list')).tools;
  const listed = await tools(terminal);
  assert.ok(!listed.some(t => t.name === 'design_preview'));
  assert.equal(listed.find(t => t.name === 'open_workspace')._meta?.ui, undefined);
  const interactive = await tools(app);
  assert.equal(interactive.find(t => t.name === 'open_workspace')._meta.ui.resourceUri, uri);
  assert.deepEqual(interactive.find(t => t.name === 'design_preview')._meta.ui.visibility, ['app']);
  assert.equal((await app.request('resources/list')).resources[0].uri, uri);
  assert.deepEqual((await terminal.request('resources/list')).resources, []);
  await assert.rejects(terminal.request('resources/read', { uri }), /resource/i);
  await assert.rejects(app.request('resources/read', { uri: uri + '-absent' }), /resource/i);
  const [card] = (await app.request('resources/read', { uri })).contents;
  assert.equal(card.mimeType, 'text/html;profile=mcp-app');
  assert.equal(card.uri, uri);
  assert.match(card.text, /compose_brief/);
  assert.doesNotMatch(card.text, /\/\*CARD\*\//);
  assert.equal(await (await fetch(base)).text(), card.text);
  for (const c of [terminal, app]) {
    const result = await c.raw('open_workspace');
    assert.match(result.content[0].text, /alpha/);
    assert.match(result.content[0].text, /design_catalog/);
    assert.equal(result.structuredContent.projects[0].id, 'alpha');
  }
});

async function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-desktop-'));
  const servers = [], running = [];
  t.after(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    })));
    for (const { runner, db } of running) {
      await runner.close();
      db.close();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function listen(server) {
    servers.push(server);
    await once(server, 'listening');
    return server.address().port;
  }
  async function start(id) {
    // Deliberately share a project name and platform. Port checks must also bind the checkout and state.
    const config = { project: 'demo', platform: 'web', profile: 'candidate', caseLibrary: { path: 'cases.json' },
      repo: path.join(dir, id, 'repo'), state: path.join(dir, id, 'state') };
    fs.mkdirSync(config.repo, { recursive: true });
    const gitConfig = path.join(dir, '.gitconfig');
    if (!fs.existsSync(gitConfig)) fs.writeFileSync(gitConfig, '');
    const git = (...args) => execFileSync('git', args, { cwd: config.repo, env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: dir,
      GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file'
    } });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(config.repo, 'cases.json'), JSON.stringify({
      version: 'uiforge/page-cases/v1',
      cases: [{ id: 'saved', expected: '显示已保存 ' + id, steps: [{ action: 'visible', testId: id + '-receipt' }] }]
    }));
    git('add', 'cases.json');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', id);
    const db = database(config.state, 'workflow');
    config.stages = { requirements: 'local:requirements' };
    config.requiredChecks = ['functional'];
    const store = artifacts(path.join(config.state, 'artifacts'));
    const requirements = require('../delivery/requirements.cjs').requirementTools(db, store);
    const runner = createRunner(db, config, store, new Map([['local:requirements', {
      call: async (name, args) => requirements[name].call(args)
    }]]));
    running.push({ db, runner });
    config.port = await listen(serve('workflow-mcp', runner.tools, { port: 0, workspaceKey: workspaceKey(config) }));
    const file = path.join(dir, id + '.json');
    const save = port => fs.writeFileSync(file, JSON.stringify({ ...config, port }));
    save(config.port);
    return { row: { id, label: id, config: path.basename(file) }, port: config.port, save };
  }
  const a = await start('alpha'), b = await start('beta');
  const file = path.join(dir, 'projects.json');
  fs.writeFileSync(file, JSON.stringify({ projects: [a.row, b.row] }));
  const registry = projects(file);
  const port = await listen(bridge(registry, 0));
  const base = 'http://127.0.0.1:' + port;
  async function http(route, data) {
    const response = await fetch(base + route, {
      method: data ? 'POST' : 'GET', body: data && JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', 'X-UIForge-Inbox': '1' }
    });
    const answer = await response.json();
    if (!response.ok) throw new Error(answer.error);
    return answer;
  }
  const app = client(registry);
  const terminal = client(registry);
  await app.request('initialize', { capabilities: ui });
  await terminal.request('initialize', { capabilities: {} });
  return { a, b, http, app, terminal, registry, file, base };
}

test('stdio entrypoint reads the explicit registry and emits only JSON-RPC responses', async t => {
  const { file } = await workspace(t);
  const child = spawn(process.execPath, [require.resolve('../delivery/desktop.cjs'), 'stdio', '--registry', file],
    { cwd: path.dirname(file), timeout: 15000 });
  const closed = once(child, 'close');
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.end([
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/call', params: { name: 'design_catalog', arguments: { projectId: 'beta' } } }
  ].map(packet => JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n').join(''));
  const [code] = await closed;
  assert.equal(code, 0, stderr);
  const rows = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.id), [1, 2]);
  assert.equal(rows[1].result.structuredContent.projectId, 'beta');
});

const drawing = {
  collection: '订单', name: '详情',
  svg: '<svg width="140" height="60"><rect width="140" height="60" fill="#eee"/>' +
    '<text x="10" y="32" font-size="16">Save</text></svg>'
};

test('desktop refuses a port bound to a different checkout, even for identically named projects', async t => {
  const { a, b, http, terminal } = await workspace(t);
  a.save(b.port);
  const online = async () => (await http('/inbox/projects')).projects.map(row => row.online);
  assert.deepEqual(await online(), [false, true]);
  await assert.rejects(http('/inbox/svg', { projectId: 'alpha', ...drawing }), /项目|工作流/);
  await assert.rejects(terminal.call('design_catalog', { projectId: 'alpha' }), /项目|工作流/);
  assert.equal((await terminal.call('design_catalog', { projectId: 'beta' })).total, 0);
  a.save(a.port);
  assert.deepEqual(await online(), [true, true]);
});

test('workflow describe returns just the requested approval schema without starting a run', async t => {
  const { terminal } = await workspace(t);
  const projectId = 'alpha';
  const schema = await terminal.call('workflow', { projectId, action: 'approve_and_start', describe: true });
  assert.equal(schema.action, 'approve_and_start');
  assert.deepEqual(schema.inputSchema.required.toSorted(), ['approval', 'draftId', 'planHash', 'version']);
  assert.equal(schema.inputSchema.properties.version.type, 'integer');
  assert.equal(schema.inputSchema.properties.autoDraftPR.type, 'string');
  assert.equal(schema.tools, undefined);
  assert.deepEqual((await terminal.call('workflow', { projectId, action: 'list_runs' })).runs, []);
});

test('SVG capture, group selection and IR references stay in the chosen project across desktop clients', async t => {
  const { http, app, terminal } = await workspace(t);
  const add = (projectId, fields) => http('/inbox/svg', { projectId, ...drawing, ...fields });
  const [first, otherProject] = (await http('/inbox/projects')).projects;
  await assert.rejects(add('alpha',{binding: otherProject.binding}), /变更/);
  const pair = await Promise.all([add('alpha',{binding:first.binding}), add('alpha')]);
  assert.equal(pair[0].id, pair[1].id);
  assert.deepEqual(pair.map(row => row.duplicate).sort(), [false, true]);
  const id = pair[0].id;
  assert.match(id, /^S-[a-f0-9]+$/);
  const other = await add('beta');
  assert.notEqual(other.id, id);
  assert.equal(other.duplicate, false);
  await add('alpha', { name: '编辑', svg: drawing.svg.replace('Save', 'Edit') });
  await add('alpha', { name: '地址', collection: '用户', svg: drawing.svg.replace('Save', 'Address') });
  const alpha = { projectId: 'alpha' }, beta = { projectId: 'beta' };
  const catalog = await http('/card', { name: 'design_catalog', arguments: alpha });
  assert.equal(catalog.total, 3);
  assert.deepEqual((await terminal.call('design_catalog', beta)).items.map(row => row.id), [other.id]);
  await assert.rejects(terminal.call('compose_brief', { ...beta, designs: [{ id }] }), /项目|编号/);
  await assert.rejects(terminal.call('design_catalog'), /projectId/);
  const preview = await app.raw('design_preview', { ...alpha, id });
  assert.equal(preview._meta.svg, drawing.svg);
  assert.deepEqual(preview.structuredContent, { id });
  assert.doesNotMatch(preview.content[0].text, /iVBOR|<svg/);
  const parent = (await terminal.call('find_reference', { ...alpha, kind: 'design', query: id })).items[0].ref;
  assert.equal(parent.itemId, id);
  const ir = (await terminal.call('find_reference', { ...alpha, kind: 'ir', parent, query: 'Save' })).items[0].ref;
  await assert.rejects(app.call('find_reference', { ...beta, kind: 'ir', parent }), /项目|编号/);
  const caseRef = (await terminal.call('find_reference', { ...alpha, kind: 'case' })).items[0].ref;
  await assert.rejects(app.call('compose_brief', { ...beta, references: [caseRef] }), /用例/);
  const brief = await http('/card', { name: 'compose_brief', arguments: {
    ...alpha, collection: drawing.collection, references: [ir, caseRef], files: [{ name: 'scope.md', text: '保留订单编号。' }]
  } });
  assert.deepEqual(brief.sources.map(row => row.name).sort(), ['scope.md', '编辑', '详情'].sort());
  const { briefId, version } = brief;
  const key = { ...alpha, briefId, version };
  const context = await terminal.call('design_context', key);
  const ref = context.references[context.noteRefs[0]];
  assert.equal(context.references[context.noteRefs[1]].id, 'saved');
  const library = await terminal.call('read_reference', { ...key, name: 'library', rowId: 'saved' });
  assert.equal(JSON.parse(library.text).steps[0].testId, 'alpha-receipt');
  assert.equal(ref.node, ir.node);
  assert.equal(ref.sourceId, brief.sources.find(row => row.name === '详情').id);
  assert.match((await terminal.call('read_reference', { ...key, sourceId: ref.sourceId })).text, /Save/);
  const doc = (await terminal.call('find_reference', { ...alpha, kind: 'document' })).items[0].ref;
  assert.equal((await app.call('read_reference', { ...key, sourceId: doc.sourceId })).text, '保留订单编号。');
  assert.equal((await app.call('find_reference', { ...beta, kind: 'document' })).total, 0);
  await assert.rejects(app.call('design_context', { ...beta, briefId }), /找不到/);
  assert.deepEqual((await app.call('design_catalog', beta)).briefs, []);
  const plan = {
    title: '订单编辑',
    behaviors: [{id:'update', requirement:'保留订单编号',flow:'打开详情，保存编辑',edgeCases:'空值提示',api:{decision:'none'},
      ui:{kind:'modify_page',route:'/order',bindings:context.sources.filter(s=>s.root).map(s=>({instance:s.id,node:s.root,event:'打开'}))},
      sources:['doc1'],cases:['saved']}],
    cases:[{id:'saved',owner:'edit',libraryId:'saved'}],
    tasks:[{id:'edit',kind:'feature',title:'订单详情与编辑',paths:['src/Order.tsx'],behaviors:['update'],dependsOn:[]}]
  };
  const proposal = await app.call('propose_plan',{...key,reply:{message:'保留编号',plan}});
  const workflow = (action,input={})=>terminal.call('workflow',{...alpha,action,input});
  assert.equal((await workflow('list_drafts')).drafts.length,0);
  const saved = await terminal.call('adopt_plan',{...key,version:proposal.version});
  const {draft} = await workflow('get_draft',{draftId:saved.draftId});
  assert.equal(draft.cases[0].steps[0].testId, 'alpha-receipt');
  assert.equal(draft.components.length,2);
  assert.deepEqual((await workflow('list_runs')).runs,[]);
  assert.deepEqual((await terminal.call('workflow',{...beta,action:'list_drafts'})).drafts,[]);
  await assert.rejects(terminal.raw('design_preview', { ...alpha, id }), /tool|preview|UI|预览|卡片/i);
});

test('confirmed decisions and outstanding questions survive nine turns and reject stale edits', async t => {
  const { terminal, app } = await workspace(t);
  const projectId = 'alpha';
  const { briefId, version } = await terminal.call('compose_brief', { projectId, note: '讨论订单流程' });
  const key = { projectId, briefId, version };
  const decisions = ['保存后保留订单编号'];
  const openQuestions = ['是否需要撤销？'];
  for (let i = 1; i <= 9; i++) {
    const turn = await terminal.call('design_turn', { ...key, message: '第 ' + i + ' 轮', ...(i === 1 ? { decisions } : {}) });
    const reply = await app.call('propose_plan', { ...key, version: turn.version,
      reply: { message: '已记录第 ' + i + ' 轮', ...(i === 1 ? { openQuestions } : {}) } });
    key.version = reply.version;
  }
  await assert.rejects(app.call('design_turn', { ...key, version, message: '旧窗口', decisions: [] }), /已更新/);
  const context = await terminal.call('design_context', { projectId, briefId });
  assert.equal(context.version, key.version);
  assert.equal(context.messages.length, 8);
  assert.deepEqual(context.decisions, decisions);
  assert.deepEqual(context.openQuestions, openQuestions);
  assert.deepEqual(context.history, { tool: 'read_reference', name: 'messages' });
  const history = await app.call(context.history.tool, { ...key, name: context.history.name });
  assert.equal(JSON.parse(history.text).length, 18);
  await app.call('propose_plan', { ...key, reply: { message: '已确认', openQuestions: [] } });
  const updated = await terminal.call('design_context', { projectId, briefId });
  assert.deepEqual(updated.openQuestions, []);
  assert.deepEqual(updated.decisions, decisions);
  assert.deepEqual((await terminal.call('workflow', { projectId, action: 'list_runs' })).runs, []);
});


test('local CLI pins document bytes without sending the path or full text through agent output', async t=>{
  const {file, terminal} = await workspace(t);
  const doc = path.join(path.dirname(file),'用户需求.md');
  fs.writeFileSync(doc,'保留订单编号。'.repeat(1450));
  const child = spawn(process.execPath,[require.resolve('../delivery/desktop.cjs'),'call','compose_brief',
    JSON.stringify({projectId:'alpha'}),'--registry',file,'--document',doc]);
  let output='', errors='';
  child.stdout.setEncoding('utf8').on('data',chunk=>output+=chunk);
  child.stderr.setEncoding('utf8').on('data',chunk=>errors+=chunk);
  assert.equal((await once(child,'close'))[0],0,errors);
  const {briefId,projectId} = JSON.parse(output);
  assert.ok(!output.includes('保留订单编号')&&!output.includes(doc));
  const context = await terminal.call('design_context',{briefId,projectId});
  assert.equal(context.sources[0].more,'read_reference');
  assert.equal(context.sources[0].name,path.basename(doc));
  const catalog = await terminal.call('design_catalog',{projectId,briefQuery:'用户需求'});
  assert.equal(catalog.briefs[0].id,briefId);
});

test('collection projects can be created and organized without a workflow; membership is checked across live sessions', async t => {
  const { http, app, file, base } = await workspace(t);
  const other=client(projects(file));
  const project=values=>http('/inbox/project',values);
  assert.equal((await fetch(base+'/?projectId=shop&collection=orders')).status,200);
  await assert.rejects(project({action:'remove',projectId:'alpha'}),/工作流/);
  await assert.rejects(project({action:'create',label:'  '}),/项目名/);
  const {project:created}=await project({action:'create',label:'商城'});
  const key={projectId:created.id,binding:created.binding};
  const scope={projectId:created.id};
  assert.equal(created.profile,'inbox');
  await assert.rejects(project({...key,action:'rename',binding:'stale',label:'错误'}),/绑定/);
  await project({...key,action:'rename',label:'商城改版'});
  const open=await other.call('open_workspace');
  assert.equal(open.projects.find(p=>p.id===scope.projectId).label,'商城改版');
  await assert.rejects(http('/inbox/svg',{...scope,...drawing}),/变更/);
  const first=await http('/inbox/svg',{...key,...drawing});
  const second=await http('/inbox/svg',{...key,...drawing,name:'编辑',svg:drawing.svg.replace('Save','Update')});
  const update=args=>other.call('design_manage',{...scope,...args});
  await assert.rejects(update({ids:[first.id,'missing'],collection:'bad'}),/没有/);
  assert.equal((await app.call('design_catalog',{...scope,collection:'bad'})).total,0);
  assert.deepEqual(await update({ids:[first.id,second.id],collection:'设置'}),{updated:2});
  await update({ids:[second.id],name:'编辑页'});
  assert.equal((await app.call('design_catalog',{...scope,query:'编辑页'})).items[0].id,second.id);
  const preview=await app.raw('design_preview',{...scope,id:first.id});
  assert.equal(preview._meta.svg,drawing.svg);
  await assert.rejects(other.call('compose_brief',{...scope,collection:'设置'}),/目标工作流/);
  await assert.rejects(other.call('compose_brief',{...scope,targetProjectId:created.id,collection:'设置'}),/目标/);
  await assert.rejects(other.call('compose_brief',{projectId:'alpha',targetProjectId:'beta',note:'x'}),/跨仓库/);
  assert.equal((await other.call('design_catalog',{projectId:'alpha'})).total,0);
  const pinned=await other.call('compose_brief',{...scope,targetProjectId:'alpha',designs:[{id:first.id,use:'component'}]});
  assert.equal(pinned.projectId,'alpha');
  assert.equal(pinned.sources.length,1);
  assert.equal((await other.call('design_catalog',{projectId:'alpha'})).total,1);
  assert.equal((await other.call('design_catalog',{projectId:'beta'})).total,0);
  await update({ids:[first.id],remove:true});
  const existing=await projects(file).resolve(scope.projectId);
  assert.deepEqual(await project({...key,action:'remove'}),{removed:true});
  await assert.rejects(existing.call('inbox_list'),/移除/);
  await assert.rejects(other.call('design_catalog',scope),/移除/);
  assert.equal((await other.call('design_context',{projectId:'alpha',briefId:pinned.briefId})).sources.length,1);
  await project({...key,action:'restore'});
  assert.deepEqual((await app.call('design_catalog',scope)).items.map(r=>r.id),[second.id]);
});

test('large SVG passes the actual HTTP bridge and workflow before any IR conversion', async t=>{
  const {http,app}=await workspace(t);
  const projectId='alpha';
  const svg=drawing.svg.replace('Save','Save<!--'+'X'.repeat(3*1024*1024)+'-->');
  const {id}=await http('/inbox/svg',{projectId,...drawing,svg});
  const result=await app.raw('design_preview',{projectId,id});
  assert.equal(result._meta.svg.length,svg.length);
  assert.deepEqual(result.structuredContent,{id});
  await assert.rejects(http('/inbox/svg',{projectId,...drawing,svg:'x'.repeat(16*1024*1024+1)}),/16 MiB/);
});

test('standalone projects and saved browser bindings survive moving a registry with its state directory', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'uiforge-move-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const before=path.join(root,'before'), after=path.join(root,'path with spaces');
  fs.mkdirSync(before);
  const file='projects.json';
  fs.writeFileSync(path.join(before,file),'{"projects":[]}');
  const original=projects(path.join(before,file));
  const {project}=original.manage({action:'create',label:'可移动项目'});
  const sender=await original.resolve(project.id);
  const item=await sender.call('inbox_add',drawing);
  fs.renameSync(before,after);
  const moved=projects(path.join(after,file));
  assert.deepEqual(await moved.list(),[project]);
  const reader=await moved.resolve(project.id);
  assert.equal((await reader.call('inbox_preview',{id:item.id})).svg,drawing.svg);
});

test('directory opens only its configured workflow and can save a brief without project arguments', async t => {
  const { base, file, registry } = await workspace(t);
  const { online } = require('../delivery/desktop/online.cjs');
  const directory = path.join(path.dirname(file), 'alpha', 'repo');
  const call = (name, args) => online(name, { directory, ...args }, base + '/mcp', 'fixture');
  const data = await call('open_workspace');
  assert.equal(data.focused, true);
  assert.deepEqual(data.projects.map(p => p.id), ['alpha']);
  assert.deepEqual(data.review, []);
  assert.deepEqual(registry.bindings.list(), []);
  assert.equal(registry.bindings.automatic().length, 2);
  const saved = await call('compose_brief', { note: '目录隔离测试' });
  assert.equal(saved.projectId, 'alpha');
  assert.ok(saved.briefId);
  await assert.rejects(call('workflow', { projectId: 'beta', action: 'list_drafts' }), /仅限当前目录/);
  const other = await online('design_catalog', {directory:path.join(path.dirname(file),'beta','repo')},base+'/mcp','second');
  assert.equal(other.briefs.length,0);
});

test('a single trackable change links one executable draft and starts neither planning nor delivery',async t=>{
  const {app,http}=await workspace(t);
  const call=args=>app.call('task',{projectId:'alpha',...args});
  const {id}=await http('/inbox/svg',{projectId:'alpha',...drawing});
  const checks=[{id:'saved',check:'functional',expected:'显示保存结果',steps:[{action:'visible',testId:'alpha-receipt'}]}];
  for(const kind of ['bug','tech','ui']){
    const first=await call({action:'create',kind,note:'验证 '+kind,designs:kind==='ui'?[{id}]:[]});
    const plan={action:'draft',taskId:first.taskId,version:first.version,paths:['src/Settings.js'],cases:checks};
    await assert.rejects(call({...plan,paths:['../x']}),/scope/);
    const [a,b]=await Promise.allSettled([call(plan),call(plan)]);
    const saved=[a,b].find(r=>r.status==='fulfilled')?.value;
    assert.ok(saved?.draftId,(a.reason||b.reason)?.message);
    assert.equal([a,b].filter(r=>r.status==='fulfilled').length,1);
    const task=await call({action:'get',taskId:first.taskId});
    assert.deepEqual(task.runs,[]);
    assert.equal(task.draftId,saved.draftId);
    assert.equal(task.version,2);
    const {draft}=await app.call('workflow',{projectId:'alpha',action:'get_draft',input:{draftId:task.draftId}});
    assert.equal(draft.tasks.length,1);
    assert.equal(draft.tasks[0].id,task.taskId);
    assert.equal(draft.sourceTask.kind,kind);
    assert.equal(draft.cases[0].owner,task.taskId);
    assert.equal(draft.components.length,kind==='ui'?1:0);
    require('../delivery/requirements.cjs').validateBaseline(draft);
    await assert.rejects(call({...plan,version:task.version}),/已有交付草案/);
  }
  const {drafts}=await app.call('workflow',{projectId:'alpha',action:'list_drafts'});
  assert.equal(drafts.length,3);
  assert.equal((await app.call('design_catalog',{projectId:'alpha'})).briefs.length,0);
});
