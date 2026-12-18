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
async function serve(t,reply){
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:[{id:'local-test'}]}));
    assert.equal(req.url,'/v1/chat/completions');
    let body='';
    for await(const data of req)body+=data;
    const next=reply(JSON.parse(body));
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    if(!next)return res.flushHeaders();
    for(const content of next)res.write('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n');
    res.end('data: {"choices":[],"usage":{"prompt_tokens":30,"completion_tokens":6}}\n\ndata: [DONE]\n\n');
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  return server.address().port;
}

test('native lead only reads selected files, limits tool rounds and propagates cancellation',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lead-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'cases-1.json'),'case-body');
  let mode='allowed';
  const port=await serve(t,({messages})=>{
    if(mode==='hang')return null;
    if(mode==='escape')return ['{"read":"../secret"}'];
    if(mode==='repeat'||messages.length===2)return ['{"read":"cases-1.json"}'];
    assert.match(messages.at(-1).content,/case-body/);
    return ['{"message":"完成','核对","openQuestions":[]}'];
  });
  const events=[];
  const run=signal=>lead.run({port,model:'local-test'},'test',{dir,signal,onEvent:e=>events.push(e)});
  const result=await run();
  assert.equal(result.context.tokens.input,60);
  assert.equal(events.map(e=>e.text).join(''),'完成核对');
  assert.deepEqual(events.filter(e=>e.type==='tool').map(e=>e.status),['running','done']);
  mode='escape';await assert.rejects(run(),/已选资料/);
  mode='repeat';await assert.rejects(run(),/读取上限/);
  mode='hang';await assert.rejects(run(AbortSignal.timeout(100)));
  await assert.rejects(lead.catalog('11434@elsewhere'),/端口/);
});

test('project model settings, direct assistant follow-up and read-only planning work without an agent CLI',{timeout:150000},async t=>{
  const live=process.env.DEVBATON_TEST_LOCAL_PORT;
  const target=live?Number(live):await serve(t,({messages,response_format})=>{
    const content=messages.at(-1).content;
    if(content.includes('一个最需要澄清'))return ['请补充版本要求'];
    if(response_format)return ['{"message":"请补充版本要求"}'];
    if(content.includes('再确认')){
      assert.match(content,/recentConversation/);
      assert.equal(JSON.parse(content.split('\n').at(-1)).recentConversation.at(-1).length,2000);
    }else return ['回复'.repeat(1500)];
    return ['固定脚本','无需模型。'];
  });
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
  await ui('models.local.enable').check();
  await ui('models.local.port').fill(String(target));
  await ui('models.local.detect').click();
  await page.locator('#leadStatus').filter({hasText:'发现'}).waitFor();
  await capture('local-settings');
  await ui('models.save').click();
  await ui('models.status').filter({hasText:'已保存'}).waitFor();
  await ui('models.cancel').click();
  assert.deepEqual((await call('list_briefs')).planners,['devbaton-local']);
  await ui('assistant.open').click();
  for(const [n,prompt] of ['固定脚本复跑需要调用模型吗？','再确认一下，固定脚本需要模型吗？'].entries()){
    await ui('assistant.question').fill(prompt);
    await ui('assistant.ask').click();
    const row=ui('assistant.answer').nth(n);
    await row.waitFor({timeout:65000});
    assert.match(await row.innerText(),/本机直连/);
    if(live)console.log(await row.innerText());
  }
  await page.locator('.db-assistant-head label').filter({hasText:'本机直连'}).waitFor();
  await capture('local-assistant');
  await page.goto(url+'&view=plan');
  await page.getByRole('button',{name:/新需求讨论/}).click();
  await page.getByPlaceholder(/描述需要解决/).fill('需要补充设备告警功能，不同版本的设备支持不同类型。');
  await ui('planner.clarify').click();
  await ui('planner.send').waitFor({timeout:70000});
  const brief=await call('get_brief',{briefId:(await call('list_briefs')).briefs[0].id});
  if(live)console.log(brief.error,JSON.stringify(brief.messages.at(-1)??null).slice(0,350));
  await capture('local-brief');
  assert.equal(brief.messages.at(-1).usage.provider,'local');
  assert.equal(brief.proposed,false);
  if(!live){
    await ui('planner.send').click();
    await page.getByText('请补充版本要求',{exact:true}).waitFor();
    const updated=await call('get_brief',{briefId:brief.briefId});
    assert.equal(updated.messages.at(-1).usage.provider,'local');
    assert.equal(updated.proposed,false);
  }
  assert.equal((await call('list_runs')).runs.length,0);
});
