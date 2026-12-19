'use strict';
// Opt-in only. Use a disposable registry and an isolated Desktop Host. No
// environment setting can override the installed plugin's trusted endpoint.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {once}=require('node:events');
const {Client}=require('../delivery/mcp.cjs');
const {execFileSync}=require('node:child_process');
const store=require('../delivery/model-store.cjs');

async function prepare(home) {
  assert.ok(process.env.DEEPSEEK_API_KEY,'需要 DSH API 授权');
  const socket=require('node:net').createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const host=await require('../delivery/examples/local-pilot.cjs').pilot({port,agent:'codex',board:true,modelCenter:true});
  let server;
  function stop(){
    server?.close();
    execFileSync(process.execPath,[require.resolve('../delivery/cli.cjs'),'down','-c',host.config]);
  }
  try{
    const client=new Client(host.mcp,host.instance),call=(name,args={})=>client.call(name,args);
    const info=await call('project_info'),config=JSON.parse(fs.readFileSync(host.config,'utf8'));
    info.modelPolicyFile=store.policyPath(config);
    const roles=store.snapshot(config);
    for(const role of ['planner','developer','qa','review'])roles[role]={provider:'dsh',model:'deepseek-flash',effort:'off'};
    await store.modelCenter({resolve:async()=>({info})},{projectId:info.project,roles,version:'initial'});
    const filename=path.join(home,'registry.json');
    const projectId='pilot';
    fs.writeFileSync(filename,JSON.stringify({projects:[{id:projectId,label:'告警设置',config:host.config}]}));
    const registry=require('../delivery/desktop/projects.cjs').projects(filename);
    server=require('../delivery/desktop.cjs').bridge(registry,0);
    await once(server,'listening');
    const {draftId}=host;
    if(process.argv.includes('--plan')){
      const {initial,briefId}=await require('../delivery/examples/board-brief.cjs')(call,draftId);
      const {planners}=await call('list_briefs');
      const {version}=await call('get_brief',{briefId});
      let item=await call('brief_turn',{briefId,version,agent:planners[0]});
      for(let i=0;item.busy&&i<180;i++){
        await new Promise(r=>setTimeout(r,1000));
        item=await call('get_brief',{briefId});
      }
      assert.ok(!item.busy&&!item.error&&item.proposed,item.error||'未生成有效修订');
      const usage=item.messages.at(-1).usage;
      assert.equal(usage.provider,'dsh');
      assert.equal(item.testCoverage.unique,4);
      assert.deepEqual(item.plan.tasks,initial.draft.tasks);
      assert.equal(item.plan.cases.filter(c=>c.projectCaseSource).length,2);
      assert.deepEqual(item.testCoverage.groups.flatMap(g=>g.required),[]);
      console.log('Verified planning',usage.provider,usage.tokens,'2 reused cases');
      await call('adopt_plan',{briefId,version:item.version});
    }
    const {draft,draftVersion}=await call('get_draft',{draftId});
    if(process.argv.includes('--plan'))assert.equal(draft.cases.length,4);
    const plan=await call('validate_draft',{draft});
    // Test fixture only. No real project or real acceptance decision.
    const {id:runId}=await call('approve_and_start',{draftId,version:draftVersion,approval:plan.revision,planHash:plan.planHash});
    console.log('Isolated runner',host.config,runId,draft.cases.map(c=>[c.id,c.steps.length]));
    // Stage just the installed plugin and its two relative imports in the
    // disposable host. All host authentication and actual MCP calls stay on.
    const root=path.join(home,'stage');
    for(const name of ['extensions/dsh','delivery/core','scripts/dsh-web.cjs','scripts/dsh-desktop.cjs'])fs.cpSync(path.join(__dirname,'..',name),path.join(root,name),{recursive:true});
    fs.symlinkSync(path.resolve(__dirname,'../node_modules'),path.join(root,'node_modules'));
    fs.symlinkSync(require.resolve('../delivery/mcp.cjs'),path.join(root,'delivery/mcp.cjs'));
    fs.mkdirSync(path.join(root,'delivery/desktop'));
    const endpoint=require.resolve('../delivery/desktop/endpoint.cjs');
    const source=fs.readFileSync(endpoint,'utf8');
    const base='const port = '+require(endpoint).port+';';
    assert.ok(source.includes(base),'未能隔离工作台地址');
    fs.writeFileSync(path.join(root,'delivery/desktop/endpoint.cjs'),source.replace(base,'const port = '+server.address().port+';'));
    return {stop,projectId,cwd:config.repo,configure:require(path.join(root,'scripts/dsh-desktop.cjs')).configure,
      async exercise(data,post,inspect){
        const card=data.cards.find(c=>c.runId===runId);
        assert.ok(card?.ready&&card.ticket);
        assert.equal((await post(card.ticket)).status,200);
        assert.equal((await post(card.ticket)).status,409);
        let run,phase;
        for(let i=0;i<210;i++){
          run=await call('run_status',{runId});
          if(phase!==run.phase){phase=run.phase;console.log('Phase',phase)}
          if(run.paused||phase==='awaiting_acceptance')break;
          await new Promise(resolve=>setTimeout(resolve,1000));
        }
        const receipt=await inspect(runId);
        console.log('Host',receipt.detail?.phase,run.candidateSha,run.evidence.map(e=>[e.check,e.status]),
          run.promptHistory.map(p=>[p.role,p.provider,p.model]),run.tokenSummary.total);
        assert.equal(receipt.detail?.phase,'awaiting_acceptance');
        assert.ok(!run.decision&&!run.paused&&draft.baseSha!==run.candidateSha);
        for(const role of ['developer','qa','review'])assert.ok(run.promptHistory.some(p=>p.role===role&&p.provider==='dsh'));
        for(const check of ['build','functional','qa','review'])assert.ok(run.evidence.some(e=>e.check===check&&e.status==='PASS'));
      }};
  }catch(err){stop();throw err}
}
module.exports={prepare};
