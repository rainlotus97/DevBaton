'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {once}=require('node:events');
const http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {Client}=require('../delivery/mcp.cjs');
const {pilot}=require('../delivery/examples/local-pilot.cjs');
const {bridge}=require('../delivery/desktop.cjs');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const lead=require('../delivery/lead-agent.cjs');
test('Pi can read only selected material and cannot specify its own service endpoint',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lead-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'cases-1.json'),'case-body');
  const read=lead.materials(dir);
  assert.equal(read({file:'cases-1.json'}).part,'case-body');
  assert.throws(()=>read({file:'../secret'}),/已选资料/);
  assert.throws(()=>read({file:'cases-1.json'}),/读取上限/);
  assert.throws(()=>lead.validate({provider:'localhost',model:'xyz'}),/Pi/);
  const expected={provider:'deepseek',model:'deepseek-flash'};
  assert.deepEqual(lead.validate({...expected,apiKey:'fake',baseUrl:'http://elsewhere'}),expected);
});

test('Pi settings stay project scoped, no silent CLI fallback or saved keys',async t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'lead-policy-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const api=require('../delivery/model-store.cjs');
  const config={state,modelCenter:true};
  const file=api.policyPath(config);
  const registry={resolve:async()=>({info:{modelPolicyFile:file}})};
  const connection={provider:'deepseek',model:'deepseek-flash'};
  const saved=await api.modelCenter(registry,{projectId:'demo',version:'initial',
    roles:api.snapshot(config),piLead:{...connection,apiKey:'fake-secret'}});
  assert.deepEqual(api.piLead(config),connection);
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/fake-secret/);
  assert.equal(api.piLead({...config,state:path.join(state,'other')}),undefined);
  const key=process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  try{await assert.rejects(lead.run(connection,'sample'),/DEEPSEEK_API_KEY/)}
  finally{if(key!==undefined)process.env.DEEPSEEK_API_KEY=key}
  await api.modelCenter(registry,{projectId:'demo',version:saved.version,roles:saved.roles,piLead:null});
  assert.equal(api.piLead(config),undefined);
});

async function migrationPage(t,live=false){
  if(!live)t.mock.method(lead,'catalog',async()=>({providers:[{
    id:'deepseek',variable:'DEEPSEEK_API_KEY',ready:true,models:['deepseek-flash']
  }]}));
  const socket=http.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const host=await pilot({port,modelCenter:true});
  const root=path.dirname(host.config);
  let server,browser;
  t.after(async()=>{
    await browser?.close();server?.closeAllConnections();server?.close();
    execFileSync(process.execPath,[require.resolve('../delivery/cli.cjs'),'down','-c',host.config]);
    fs.rmSync(root,{recursive:true,force:true});
  });
  const client=new Client(host.mcp,host.instance);
  const call=(name,args={})=>client.call(name,args);
  const info=await call('project_info');
  info.modelPolicyFile=path.join(root,'state','role-models.json');
  const legacy=JSON.stringify({version:'existing',roles:require('../delivery/model-policy.cjs').defaultRoles(),
    localLead:{model:'old',port:11434}});
  fs.writeFileSync(info.modelPolicyFile,legacy);
  assert.deepEqual((await call('list_briefs')).planners,[]);
  const entry={id:info.project,label:'告警设置',profile:'local',online:true};
  server=bridge({list:async()=>[entry],resolve:async()=>({...entry,base:host.panel,info,call}),
    tasks:{call:()=>({items:[],total:0})}},0);
  await once(server,'listening');
  browser=await launchBrowser(require('playwright-core').chromium);
  const page=await browser.newPage({viewport:{width:1400,height:990}});
  const capture=async name=>{if(live&&process.env.DEVBATON_TEST_OUT)
    await page.screenshot({path:path.join(process.env.DEVBATON_TEST_OUT,name+'.png')})};
  const ui=id=>page.getByTestId(id);
  const url='http://127.0.0.1:'+server.address().port+'/?projectId='+entry.id;
  await page.goto(url+'&view=home');
  await ui('workspace.more').click();
  await ui('models.open').click();
  await ui('models.lead.project').waitFor();
  assert.ok(await ui('models.save').isDisabled());
  assert.equal(fs.readFileSync(info.modelPolicyFile,'utf8'),legacy);
  await capture('pi-upgrade');
  return {page,ui,call,capture,url};
}

test('Browser migration requires explicit selection and supports both Pi and project executor',async t=>{
  const {page,ui,call}=await migrationPage(t);
  await ui('models.pi.enable').check();
  await page.locator('#leadConnection').waitFor();
  await page.locator('#leadStatus').filter({hasText:'已检测到'}).waitFor();
  assert.ok(await ui('models.save').isEnabled());
  await ui('models.lead.project').check();
  assert.equal(await ui('models.pi.enable').isChecked(),false);
  assert.equal(await page.locator('#leadConnection').isVisible(),false);
  await ui('models.save').click();
  await ui('models.status').filter({hasText:'已保存'}).waitFor();
  assert.deepEqual((await call('list_briefs')).planners,['codex']);
});

test('User can clear saved project memory in the workbench and reload with no note',async t=>{
  const {page,ui,call}=await migrationPage(t);
  await ui('models.pi.enable').check();
  await page.locator('#leadStatus').filter({hasText:'已检测到'}).waitFor();
  await ui('models.save').click();
  await ui('models.status').filter({hasText:'已保存'}).waitFor();
  await ui('models.cancel').click();
  const open=async()=>{
    await ui('assistant.open').click();
    await ui('assistant.access').click();
    await ui('assistant.note').waitFor();
  };
  const save=async()=>{
    await ui('assistant.remember').click();
    await page.getByText('已保存，下次提问生效').waitFor();
  };
  await open();
  await ui('assistant.note').fill('reload verification');
  await save();
  const original=await call('project_memory');
  assert.equal(original.note,'reload verification');
  await page.reload();
  await open();
  assert.equal(await ui('assistant.note').inputValue(),original.note);
  await page.getByRole('button',{name:'清空内容'}).click();
  assert.equal((await call('project_memory')).note,original.note);
  await save();
  const cleared=await call('project_memory');
  assert.equal(cleared.note,'');
  assert.notEqual(cleared.version,original.version);
  await page.reload();
  await open();
  assert.equal(await ui('assistant.note').inputValue(),'');
  assert.equal((await call('project_memory')).note,'');
  assert.ok(await page.getByRole('button',{name:'清空内容'}).isDisabled());
});

test('Pi reads board, answers follow-up and clarifies in browser without an agent CLI',
  {timeout:210000,skip:process.env.DEVBATON_TEST_PI!=='1'},async t=>{
  const {page,ui,call,capture,url}=await migrationPage(t,true);
  await ui('models.pi.enable').check();
  await page.locator('#leadStatus').filter({hasText:'已检测到 DEEPSEEK_API_KEY'}).waitFor({timeout:10000});
  assert.equal(await page.locator('#leadModel').inputValue(),'deepseek-flash');

  await ui('models.save').click();
  await ui('models.status').filter({hasText:'已保存'}).waitFor();
  await ui('models.lead.project').waitFor({state:'hidden'});
  await capture('pi-settings');
  await ui('models.cancel').click();
  assert.deepEqual((await call('list_briefs')).planners,['devbaton-pi']);
  await ui('assistant.open').click();
  for(const [n,prompt] of ['请查询任务看板，当前有能直接启动的任务吗？','那固定脚本复跑需要调用模型吗？'].entries()){
    await ui('assistant.question').fill(prompt);
    await ui('assistant.ask').click();
    const row=ui('assistant.answer').nth(n);
    const problem=page.locator('.db-ask [role="alert"]');
    await row.or(problem).first().waitFor({timeout:65000});
    if(await problem.isVisible())assert.fail(await problem.innerText());
    assert.match(await row.innerText(),/内置 Pi/);
    if(!n)assert.match(await row.textContent(),/查询任务看板/);
    console.log(await row.innerText());
  }
  await page.locator('.db-assistant-head label').filter({hasText:'内置 Pi'}).waitFor();
  await capture('pi-assistant');
  await page.goto(url+'&view=plan');
  await page.getByRole('button',{name:/新需求讨论/}).click();
  await page.getByPlaceholder(/描述需要解决/).fill('需要补充设备告警功能，不同版本的设备支持不同类型。');
  await ui('planner.clarify').click();
  await ui('planner.send').waitFor({timeout:70000});
  const brief=await call('get_brief',{briefId:(await call('list_briefs')).briefs[0].id});
  console.log(brief.error,JSON.stringify(brief.messages.at(-1)??null).slice(0,350));
  await capture('pi-brief');
  assert.equal(brief.messages.at(-1).usage.provider,'pi');
  assert.equal(brief.proposed,false);
  assert.equal((await call('list_runs')).runs.length,0);
});

// Intercept only the provider transport. Pi itself parses the stream and
// drives the agent loop. No real API key or external request is required.
test('embedded Pi streams planning text, aborts and redacts provider failures',
  {skip:!fs.existsSync(path.join(__dirname,'../delivery/pi/node_modules/@earendil-works/pi-agent-core'))},async t=>{
  const sdk=await import('../delivery/pi/runtime.mjs');
  let mode='success';
  const events=[];
  const ctrl=new AbortController();
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    if(mode==='fail')return new Response('sensitive provider body',{status:403});
    if(mode==='cancel'){
      const signal=init?.signal||input.signal;
      queueMicrotask(()=>ctrl.abort());
      return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    }
    const parts=['{"message":"规划','已完成","changes":{}}',null];
    const body=parts.map(content=>'data: '+JSON.stringify({id:'response',model:'deepseek-flash',object:'chat.completion.chunk',
      choices:[{index:0,delta:content?{content}:{},finish_reason:content?null:'stop'}]})).join('\n\n');
    return new Response(body+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  });
  const run=()=>sdk.run({provider:'deepseek',model:'deepseek-flash',apiKey:'synthetic',read:()=>{},
    signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(5000)]),prompt:'synthetic',onEvent:e=>events.push(e)});
  const answer=await run();
  assert.equal(JSON.parse(answer.message).message,'规划已完成');
  assert.equal(events.map(e=>e.text).join(''),'规划已完成');
  mode='fail';
  await assert.rejects(run(),error=>/没有返回完整/.test(error.message)&&!error.message.includes('sensitive'));
  mode='cancel';
  await assert.rejects(run(),/停止/);
  assert.equal(ctrl.signal.aborted,true);
});

test('Pi task_board returns exact totals and scoped items to the next provider turn',
  {skip:!fs.existsSync(path.join(__dirname,'../delivery/pi/node_modules/@earendil-works/pi-agent-core'))},async t=>{
  const sdk=await import('../delivery/pi/runtime.mjs');
  const board={total:15,ready:3,items:[{task:'migration',status:'waiting',dependencies:['init']}]};
  const events=[];
  let received,turns=0;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const {messages}=JSON.parse(init?.body||await input.text());
    const call=++turns===1;
    if(!call)received=messages.find(m=>m.role==='tool')?.content;
    const delta=call?{tool_calls:[{index:0,id:'board-1',type:'function',function:{name:'task_board',arguments:'{}'}}]}:{content:'3 ready'};
    const parts=[{delta,finish_reason:null},{delta:{},finish_reason:call?'tool_calls':'stop'}];
    const body=parts.map(row=>'data: '+JSON.stringify({id:'stream',model:'deepseek-flash',object:'chat.completion.chunk',
      choices:[{index:0,...row}]})).join('\n\n');
    return new Response(body+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  });
  const result=await sdk.run({provider:'deepseek',model:'deepseek-flash',apiKey:'synthetic',board,
    signal:AbortSignal.timeout(5000),prompt:'read board',onEvent:e=>events.push(e)});
  assert.deepEqual(JSON.parse(received),board);
  assert.equal(result.message,'3 ready');
  assert.deepEqual(events.filter(e=>e.type==='tool').map(e=>e.status),['running','done']);
});

test('Pi cannot suggest a dispatch before reading the board or invoke lead tools as developer',
  {skip:!fs.existsSync(path.join(__dirname,'../delivery/pi/node_modules/@earendil-works/pi-agent-core'))},async t=>{
  const sdk=await import('../delivery/pi/runtime.mjs');
  const events=[],suggestions=[];
  const sequence=['propose_dispatch','project_memory','task_board','propose_dispatch'];
  const options={provider:'deepseek',model:'deepseek-flash',apiKey:'synthetic',signal:AbortSignal.timeout(12000),prompt:'propose'};
  let turns=0;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const {tools}=JSON.parse(init?.body||await input.text());
    if(turns===5)assert.equal(tools?.length||0,0);
    const name=sequence[turns++];
    const delta=name?{tool_calls:[{index:0,id:'step-'+turns,type:'function',function:{name,
      arguments:name==='propose_dispatch'?'{"index":1}':'{}'}}]}:{content:'done'};
    const body=[{delta,finish_reason:null},{delta:{},finish_reason:name?'tool_calls':'stop'}]
      .map(row=>'data: '+JSON.stringify({id:'stream',model:options.model,object:'chat.completion.chunk',
        choices:[{index:0,...row}]})).join('\n\n');
    return new Response(body+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  });
  await sdk.run({...options,memory:'remember',board:{total:1,ready:1,items:[{task:'test'}]},
    propose:index=>{suggestions.push(index);return {pending:true}},onEvent:e=>events.push(e)});
  assert.deepEqual(suggestions,[1]);
  assert.deepEqual(events.filter(e=>e.type==='tool'&&e.name==='propose_dispatch').map(e=>e.status),['running','failed','running','done']);
  const result=await sdk.run({...options,development:true});
  assert.equal(result.context.role,'developer');
  assert.equal(turns,6);
});
