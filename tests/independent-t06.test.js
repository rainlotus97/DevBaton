'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { once } = require('node:events');
const http = require('node:http');
const { bridge } = require('../delivery/desktop.cjs');

function projection(run) {
  const rows = [];
  function node(tag, text) {
    return { tag, text, children: [], append(...items) { this.children.push(...items); }, prepend(...items) { this.children.unshift(...items); },
      get childElementCount() { return this.children.length; } };
  }
  const header = node('header');
  const advanced = node('details');
  const detail = { querySelectorAll() { return []; }, querySelector(selector) {
    return selector === '.header-card' ? header : selector.includes('evidence.toggle') ? { parentElement: advanced } : null;
  }};
  const context = vm.createContext({ node, traceId(element, id) { element.id = id; return element; } });
  vm.runInContext(fs.readFileSync(require.resolve('../delivery/panel/run-evidence.js'), 'utf8'), context);
  context.renderRunEvidence(run, detail);
  for (const row of [...header.children, ...advanced.children])
    for (const field of row.children || []) for (const value of field.children || []) rows.push([value.id, value.text]);
  return Object.fromEntries(rows);
}

test('acceptance evidence distinguishes a UI without visual reference and a recovered review', () => {
  const base = { modelAttempts:[{role:'developer',unit:'task',model:'local-cli'}],
    units:{task:{state:'PASS',attempts:[{result:{context:{resumed:true}}}]}}, events:[], tasks:[],
    requiredChecks:['functional','qa','review'], evidence:[
      {check:'functional',status:'PASS'}, {check:'qa',status:'PASS'}, {check:'review',status:'PASS'}],
    stageAttempts:[{stage:'review',status:'FAIL'},{stage:'review',status:'PASS'}], decision:{action:'local'} };
  const result = projection(base);
  assert.equal(result['run.execution'], 'CLI');
  assert.equal(result['checks.functional'], '通过');
  assert.equal(result['checks.visual'], '不适用');
  assert.equal(result['checks.qa'], '通过');
  assert.equal(result['checks.review'], '通过');
  assert.equal(result['evidence.returnCount'], '1');
  assert.equal(result['evidence.resume'], '原开发已恢复');
  assert.equal(result['release.pushCount'], '0');
  assert.equal(projection({...base, decision:undefined})['release.pushCount'], undefined);
  assert.equal(projection({...base, evidence:[{check:'functional',status:'UNAVAILABLE',category:'BROWSER_UNAVAILABLE'}]})['checks.functional'], '环境缺失');
});

test('recorded independent and repair fixtures project the requested evidence', () => {
  const fixtures = require('../delivery/examples/cli-observation.json');
  const independent = {...fixtures.independent, events:[], jobs:{}};
  const repair = {...fixtures.repair, events:[], jobs:{}};
  assert.equal(independent.phase, 'awaiting_acceptance');
  const first = projection(independent);
  assert.equal(first['run.execution'], 'CLI');
  assert.equal(first['checks.functional'], '通过');
  assert.equal(first['checks.visual'], '不适用');
  const second = projection(repair);
  assert.equal(second['evidence.returnCount'], '1');
  assert.equal(second['evidence.resume'], '原开发已恢复');
  assert.equal(second['checks.qa'], '通过');
  assert.equal(second['checks.review'], '通过');
  assert.equal(second['release.pushCount'], '0');
});

test('desktop bridge forwards selected fixture run IDs after separate page requests', async t => {
  const key = '1'.repeat(64);
  const requests = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const packet = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    requests.push({path:req.url, binding:req.headers['x-uiforge-project'], packet});
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/project') return res.end(JSON.stringify({project:'devbaton'}));
    if (req.url === '/mcp' && packet?.params?.name === 'run_status') {
      return res.end(JSON.stringify({jsonrpc:'2.0', id:packet.id,
        result:{structuredContent:{id:packet.params.arguments.runId, phase:'awaiting_acceptance'}}}));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({error:'unexpected request'}));
  });
  upstream.listen(0, '127.0.0.1');
  try { await once(upstream, 'listening'); }
  catch (error) { if (error.code === 'EPERM') return t.skip('Local listening is blocked in this environment'); throw error; }
  t.after(() => { upstream.close(); upstream.closeAllConnections(); });
  const project = {id:'devbaton', label:'Local', online:true, profile:'local'};
  const registry = {list:async () => [project], async resolve(id) {
    assert.equal(id, project.id);
    return {...project, base:`http://127.0.0.1:${upstream.address().port}`, info:{profile:'local', workspaceKey:key}};
  }, tasks:{call:()=>({items:[],total:0})}};
  const server = bridge(registry, 0);
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = `http://127.0.0.1:${server.address().port}/workflows/devbaton/`;
  const first = await fetch(base + '?run=independent', {headers:{Connection:'close'}});
  assert.equal(first.status, 200);
  await first.text();
  const observer = await fetch(base + '?run=independent', {headers:{Connection:'close'}});
  assert.equal(observer.status, 200);
  assert.match(await observer.text(), /workbench/i);
  const info = await fetch(base + 'project');
  assert.equal(info.status, 200);
  assert.equal((await info.json()).binding, key);
  const status = await fetch(base + 'mcp', {method:'POST', headers:{'Content-Type':'application/json', 'X-UIForge-Project':key},
    body:JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'run_status', arguments:{runId:'independent'}}})});
  assert.equal(status.status, 200);
  assert.equal((await status.json()).result.structuredContent.phase, 'awaiting_acceptance');
  const repairPage = await fetch(base + '?run=repair', {headers:{Connection:'close'}});
  assert.equal(repairPage.status, 200);
  await repairPage.text();
  const repairStatus = await fetch(base + 'mcp', {method:'POST', headers:{'Content-Type':'application/json', 'X-UIForge-Project':key},
    body:JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'run_status', arguments:{runId:'repair'}}})});
  assert.equal((await repairStatus.json()).result.structuredContent.id, 'repair');
  assert.deepEqual(requests.map(r => r.path), ['/project', '/mcp', '/mcp']);
  assert.ok(requests.every(r => r.binding === key));
  assert.equal(requests[1].packet.params.arguments.runId, 'independent');
  assert.equal(requests[2].packet.params.arguments.runId, 'repair');
});

test('runner repairs a rejected candidate after the initiating MCP connection closes', {timeout:60000}, async t => {
  const path = require('node:path');
  const os = require('node:os');
  const { DatabaseSync } = require('node:sqlite');
  const { createRunner } = require('../delivery/runner.cjs');
  const { worker } = require('../delivery/worker.cjs');
  const { artifacts, revisionFor, evidence } = require('../delivery/protocol.cjs');
  const { drafts } = require('../delivery/examples/demo/draft.cjs');
  const { git } = require('../delivery/git.cjs');
  const { serve } = require('../delivery/mcp.cjs');
  const { passingCase } = require('./delivery-trace-fixture.cjs');
  const { receipt } = require('./delivery-agent-fixture.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't06-runner-'));
  const db = new DatabaseSync(':memory:');
  t.after(() => { db.close(); fs.rmSync(root, {recursive:true, force:true}); });
  const repo = path.join(root, 'repo');
  await git(root, ['init', '-b', 'main', repo]);
  await git(repo, ['commit', '--allow-empty', '-m', 'seed']);
  const { original: draft } = drafts(await git(repo, ['rev-parse', 'HEAD']));
  const script = path.join(root, 'agent.cjs');
  const log = path.join(root, 'agent.log');
  fs.writeFileSync(script, `const fs=require('node:fs'); const input=fs.readFileSync(0,'utf8');
const data=JSON.parse(input.slice(input.indexOf('\\n{')+1));
fs.appendFileSync(process.argv[2],JSON.stringify(process.argv.slice(3))+'\\n');
fs.appendFileSync(data.task.paths[0],'change\\n');
console.log(JSON.stringify({session_id:'dev-settings',result:'changed'}));`);
  const config = {profile:'local', project:draft.project, platform:'web', repo,
    defaultAgent:'dev', qaAgent:'qa', reviewAgent:'reviewer', requiredChecks:['functional','qa','review'],
    agents:{dev:{command:process.execPath,args:[script,log],resumeArgs:['resume','{session}']},
      qa:{provider:'codex'},reviewer:{provider:'codex'}},
    checks:{functional:{mode:'web',start:['node','host.cjs','{port}'],origin:'http://127.0.0.1:49000'}},
    stages:{requirements:'req',implement:'impl',test:'test',review:'review'}};
  const store = {...artifacts(path.join(root,'blobs')),root:path.join(root,'blobs')};
  const perform = worker(config,path.join(root,'worker'),store);
  const calls = [];
  let reviews = 0;
  const clients = new Map([['req',{call:async()=>({baseline:draft,revision:revisionFor(draft)})}]]);
  for (const stage of ['implement','test','review']) clients.set(config.stages[stage], {async call(name,{request}={}) {
    if(name==='describe_stage') return {version:draft.version,stage,platform:'web',project:draft.project,checks:['functional','qa','review'],contract:stage};
    calls.push(stage);
    if(stage==='implement') return {state:'FINISHED',result:await perform(request,{signal:new AbortController().signal})};
    if(stage==='test') return {state:'FINISHED',result:{status:'PASS',checks:[
      evidence(request,'functional','PASS',{cases:request.cases.map(row=>passingCase(row,store,'/'))}),
      evidence(request,'qa','PASS',receipt('qa','qa'))]}};
    const failed = ++reviews===1;
    const findings = failed ? [{severity:'blocking',path:'delivery-options.json',summary:'Repair the candidate'}]
      : [{severity:'note',path:'delivery-options.json',summary:'The second candidate includes the requested repair.'}];
    return {state:'FINISHED',result:{status:failed?'FAIL':'PASS',findings,
      check:evidence(request,'review',failed?'FAIL':'PASS',{...receipt('reviewer','review'),findings})}};
  }});
  const runner = createRunner(db,config,store,clients);
  t.after(()=>runner.close());
  const server = serve('t06',runner.tools,{port:0});
  try { await once(server,'listening'); } catch(error) { if(error.code==='EPERM') return t.skip('Local listening is blocked'); throw error; }
  t.after(()=>{server.close();server.closeAllConnections();});
  const url=`http://127.0.0.1:${server.address().port}/mcp`;
  async function call(name,args) {
    const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json','connection':'close'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const packet=await response.json();
    assert.ok(!packet.result.isError,JSON.stringify(packet));
    return packet.result.structuredContent;
  }
  const plan=await call('validate_draft',{draft});
  const started=await call('approve_and_start',{draftId:'pilot',version:1,planHash:plan.planHash,approval:plan.revision});
  for(let i=0;i<30;i++) {
    await runner.tick();
    const state=runner.tools.run_status.call({runId:started.id});
    if(state.paused || state.phase==='awaiting_acceptance') break;
  }
  const state=await call('run_status',{runId:started.id});
  assert.equal(state.phase,'awaiting_acceptance',JSON.stringify(state.hold));
  assert.deepEqual(state.stageAttempts.filter(x=>x.stage==='review').map(x=>x.status),['FAIL','PASS']);
  assert.equal(state.units.settings.repairs,1);
  assert.equal(state.units.settings.attempts.at(-1).result.context.resumed,true);
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse),[[],['resume','dev-settings']]);
  assert.equal(calls.filter(x=>x==='test').length,2);
  assert.equal(state.evidence.find(x=>x.check==='qa').status,'PASS');
  assert.equal(state.evidence.find(x=>x.check==='review').status,'PASS');
  assert.equal(state.evidence.find(x=>x.check==='review').findings[0].severity,'note');
  assert.equal(state.decision,undefined);
  assert.ok(!calls.includes('publish'));
});

// Read-only post-run check. Never dispatch an agent from inside a candidate test.
test('F01/F02 live CLI delivery and independent re-review', {skip:!process.env.DEVBATON_LIVE_RUN}, async () => {
  const { Client } = require('../delivery/mcp.cjs');
  const { createHash } = require('node:crypto');
  const { DEVBATON_LIVE_URL:url, DEVBATON_LIVE_RUN:runId, DEVBATON_LIVE_JOURNAL:journal } = process.env;
  const client = new Client(url);
  async function thread(row) {
    const ref = row.log;
    const chunks = [];
    let offset = 0;
    do {
      const part = await client.call('read_run_artifact', {runId,ref,offset});
      assert.equal(part.offset,offset);
      chunks.push(Buffer.from(part.base64,'base64'));
      offset = part.nextOffset;
    } while (offset !== null);
    const bytes = Buffer.concat(chunks);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),ref.sha256);
    const lines = bytes.toString().split('\n').flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    assert(lines.some(x=>x.type==='turn.completed'));
    const id = lines.find(x=>x.type==='thread.started')?.thread_id;
    assert(id);
    return id;
  }

  const r = await client.call('run_status',{runId});
  assert.equal(r.id,runId);
  assert.equal(r.profile,'local');
  assert(!r.pr && !r.autoDraftPR && !r.stageAttempts.some(x=>x.stage==='publish'));
  const points = fs.readFileSync(journal,'utf8').trim().split('\n').map(line=>JSON.parse(line))
    .filter(p=>p.runId===runId && p.observer!==process.pid && r.events.some(e=>e.kind==='OBSERVED' &&
      e.seq===p.lastEvent && e.data.id===p.receipt.id && e.data.attempts===p.attempts && e.data.phase===p.phase));
  const disconnected = points.some(a=>points.some(b=>a.observer!==b.observer && a.lastEvent<b.lastEvent &&
    a.attempts<b.attempts && r.events.some(e=>e.seq>a.lastEvent && e.seq<b.lastEvent &&
      e.kind==='ATTEMPT_FINISHED' && e.data.status==='PASS')));
  assert(disconnected,'No independent observations spanning a successful job');
  const repair = r.events.findLast(e=>e.kind==='REVIEW_REPAIR' ||
    (e.kind==='ATTEMPT_FINISHED' && e.data.stage==='review' && e.data.status==='FAIL' && e.data.repair));
  assert(repair,'Missing review return');
  const resumed = r.events.find(e=>e.seq>repair.seq && e.kind==='ATTEMPT_FINISHED' && e.data.unit &&
    (repair.data.repair?.units || repair.data.units)?.includes(e.data.unit) &&
    e.data.status==='PASS' && r.units[e.data.unit].attempts.some(a=>a.jobId===e.data.key && a.result.context?.resumed));
  assert(resumed,'No resumed developer after return');
  const attempts = r.units[resumed.data.unit].attempts;
  const i = attempts.findIndex(a=>a.jobId===resumed.data.key);
  assert(i>0);
  const dev = await thread(attempts[i].result);
  assert.equal(dev,await thread(attempts[i-1].result));
  const rejection = r.stageAttempts.find(x=>x.stage==='review' && x.status==='FAIL' &&
    (x.jobId===repair.data.key || x.candidateSha===repair.data.candidateSha || repair.data.outstanding?.some(f=>f.round===x.round)));
  assert(rejection,'Return is not linked to a rejected review');
  assert.notEqual(dev,await thread(rejection.result.check));
  const after = stage => r.stageAttempts.find(x=>x.stage===stage && x.candidateSha===r.candidateSha && x.round===r.round);
  const qa = after('test'), review = after('review');
  assert.equal(qa.status,'PASS');
  assert(r.events.some(e=>e.seq>resumed.seq && e.kind==='ATTEMPT_FINISHED' && e.data.key===qa.jobId));
  assert(r.events.some(e=>e.seq>resumed.seq && e.kind==='ATTEMPT_FINISHED' && e.data.key===review.jobId));
  const functional = qa.result.checks.find(x=>x.check==='functional');
  assert.equal(functional.status,'PASS');
  const assessment = qa.result.checks.find(x=>x.check==='qa');
  assert.equal(assessment.status,'PASS');
  for (const row of [functional,assessment,review.result.check]) assert.equal(row.candidateSha,r.candidateSha);
  assert.equal(new Set([dev,await thread(assessment),await thread(review.result.check)]).size,3);
  console.log({runId,round:r.round,candidate:r.candidateSha,observers:new Set(points.map(p=>p.observer)).size,
    resumed:resumed.data.unit,independentThreads:true,qa:qa.status,review:review.status,phase:r.phase});
  assert.equal(review.status,'PASS','Re-review still blocked');
  assert.equal(r.phase,'awaiting_acceptance','Human acceptance is not ready');
});
