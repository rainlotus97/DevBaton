'use strict';
// Opt-in only. Use a disposable registry and an isolated Desktop Host. No
// environment setting can override the installed plugin's trusted endpoint.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {once}=require('node:events');
const {Client}=require('../delivery/mcp.cjs');
const {execFileSync}=require('node:child_process');
const store=require('../delivery/model-store.cjs');

function stage(home,server){
    // Stage just the installed plugin and its two relative imports in the
    // disposable host. All host authentication and actual MCP calls stay on.
    const root=path.join(home,'stage');
    for(const name of ['extensions/dsh','delivery/core','scripts/dsh-web.cjs','scripts/dsh-desktop.cjs','scripts/check-update.cjs'])fs.cpSync(path.join(__dirname,'..',name),path.join(root,name),{recursive:true});
    fs.symlinkSync(path.resolve(__dirname,'../node_modules'),path.join(root,'node_modules'));
    fs.symlinkSync(require.resolve('../delivery/export-xlsx.cjs'),path.join(root,'delivery/export-xlsx.cjs'));
    fs.symlinkSync(require.resolve('../delivery/mcp.cjs'),path.join(root,'delivery/mcp.cjs'));
    for(const name of ['usage','context'])fs.symlinkSync(require.resolve('../delivery/'+name+'.cjs'),path.join(root,'delivery/'+name+'.cjs'));
    fs.mkdirSync(path.join(root,'delivery/desktop'));
    const endpoint=require.resolve('../delivery/desktop/endpoint.cjs');
    const source=fs.readFileSync(endpoint,'utf8');
    const base='const port = '+require(endpoint).port+';';
    assert.ok(source.includes(base),'未能隔离工作台地址');
    fs.writeFileSync(path.join(root,'delivery/desktop/endpoint.cjs'),source.replace(base,'const port = '+server.address().port+';'));
    return root;
}

async function prepare(home) {
  assert.ok(process.env.DEEPSEEK_API_KEY,'需要 DSH API 授权');
  const socket=require('node:net').createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const host=await require('../delivery/examples/local-pilot.cjs').pilot({port,agent:'codex',board:true,modelCenter:true,multiFile:true});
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
    const seed=process.argv.includes('--plan')?await require('../delivery/examples/board-brief.cjs')(call,draftId):null;
    const root=stage(home,server);
    if(seed){
      // Exercise the same workspace tool used by a native conversation. The
      // actual button flow below pins and checks the resulting exact version.
      const session=require(path.join(root,'delivery/core/session.cjs')).sessions();
      const screen=await session.read('brief',config.repo,{},true);
      const target=screen.briefs.find(b=>b.id===seed.briefId);
      await session.act('brief',config.repo,target.ticket);
      const next=await session.discuss('brief',config.repo,{briefId:seed.briefId,version:target.version,
        message:'确认客户端 page.cjs 和服务端 host.cjs 都需要修改。保留原计划，只关联上述两条项目用例。'});
      assert.equal(next.version,target.version+1);
      assert.equal((await session.read('brief',config.repo,{material:true})).material.version,next.version);
    }
    return {stop,projectId,cwd:config.repo,configure:require(path.join(root,'scripts/dsh-desktop.cjs')).configure,
      async exercise(data,post,inspect,view){
        async function click(ticket){
          assert.ok(ticket,'未取得会话操作凭据');
          const r=await post(ticket);
          const body=await r.json();
          assert.equal(r.status,200,body.error);
          assert.equal((await post(ticket)).status,409);
          return body;
        }
        let runId;
        if(seed){
          await click(data.briefs.find(b=>b.id===seed.briefId).ticket);
          const discussion=async()=>(await inspect('')).discussion;
          const current=await discussion();
          assert.ok(current?.generate?.length,'未取得规划器');
          await click(current.generate[0].ticket);
          let item;
          for(let i=0;i<180;i++){
            await new Promise(r=>setTimeout(r,1000));
            item=await discussion();
            if(!item?.busy)break;
          }
          assert.ok(item?.adopt,item?.error||'未取得可确认的计划');
          const actual=await call('get_brief',{briefId:seed.briefId});
          const usage=actual.messages.at(-1).usage;
          assert.equal(usage.provider,'dsh');
          assert.equal(actual.testCoverage.unique,4);
          assert.deepEqual(actual.plan.tasks,seed.initial.draft.tasks);
          assert.equal(item.plan.cases.filter(c=>c.reused).length,2);
          assert.deepEqual(actual.testCoverage.groups.flatMap(g=>g.required),[]);
          console.log('Verified planning',usage.provider,usage.tokens,'2 reused cases');
          assert.ok(item.plan.cases.every(c=>c.steps.length));
          for(const c of item.plan.cases){
            const original=actual.plan.cases.find(row=>row.id===c.id);
            assert.equal(c.expected,original.expected);
            for(const [i,step] of original.steps.entries()){
              for(const field of ['testId','value','method','path','status']){
                if(Object.hasOwn(step,field))assert.ok(c.steps[i].includes(String(step[field])));
              }
            }
          }
          console.log('Confirmed displayed steps and expected results');
          await click(item.adopt);
          const accepted=await discussion();
          assert.ok(accepted?.queue,accepted?.warning||'未取得入队凭据');
          runId=(await click(accepted.queue)).queued;
          data=await inspect('');
        }else{
          const {draft,draftVersion}=await call('get_draft',{draftId});
          const plan=await call('validate_draft',{draft});
          runId=(await call('approve_and_start',{draftId,version:draftVersion,approval:plan.revision,planHash:plan.planHash})).id;
        }
        const {draft}=await call('get_draft',{draftId});
        console.log('Isolated runner',host.config,runId,draft.cases.map(c=>[c.id,c.steps.length]));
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
          run.promptHistory.map(p=>[p.role,p.provider,p.model,p.promptBytes,p.tokens]),run.tokenSummary.total);
        console.log('Usage',receipt.detail?.usage,'Hold',run.hold?.message);
        const review=run.evidence.find(e=>e.check==='review');
        console.log('Review receipt',JSON.stringify({coverage:review?.context?.coverage,findings:review?.findings,hold:run.hold?.code}));
        assert.equal(receipt.detail?.phase,'awaiting_acceptance');
        assert.ok(review?.context?.coverage?.complete);
        assert.ok(!run.decision&&!run.paused&&draft.baseSha!==run.candidateSha);
        const files=execFileSync('git',['diff','--name-only',draft.baseSha,run.candidateSha],{cwd:config.repo,encoding:'utf8'}).trim().split('\n');
        assert.deepEqual(files,['host.cjs','page.cjs']);
        console.log('Changed',files);
        const results=receipt.detail.checks.find(c=>c.check==='functional').results;
        assert.equal(results.length,draft.cases.length);
        assert.ok(results.every(c=>c.status==='PASS'&&c.assertions>0));
        const actual=await view(receipt.runs.find(r=>r.id===runId).view);
        assert.equal(actual.sha,run.candidateSha);
        const functional=actual.checks.find(c=>c.check==='functional');
        assert.equal(functional.cases.length,4);
        const trace=await view(functional.cases[0].trace);
        const frame=await view(trace.steps.find(s=>s.image).image);
        assert.ok(frame.image.startsWith('data:image/png;base64,'));
        console.log('Native evidence PNG',frame.image.length,'candidate',actual.sha);
        console.log('Metered',JSON.stringify(run.promptHistory.map(p=>[p.role,p.tokens])));
        console.log('Observed',JSON.stringify(results.map(r=>[r.id,r.steps,r.assertions])));
        console.log('Verified actions and assertions',results);
        for(const role of ['developer','qa','review'])assert.ok(run.promptHistory.some(p=>p.role===role&&p.provider==='dsh'));
        for(const check of ['build','functional','qa','review'])assert.ok(run.evidence.some(e=>e.check===check&&e.status==='PASS'));
        if(process.argv.includes('--local-decision')){
          // The profile is a fresh disposable local project, never a delivery project.
          assert.equal(run.profile,'local');
          assert.ok(actual.decision.ticket);
          assert.equal((await post(actual.decision.ticket,{}, {action:'local'})).status,200);
          assert.equal((await post(actual.decision.ticket,{}, {action:'local'})).status,409);
          assert.equal((await call('run_status',{runId})).decision.action,'local');
          console.log('Verified isolated local acceptance and replay rejection');
          const settings=await view(receipt.settings);
          const response=await post(settings.settings.ticket,{}, {'workflow.concurrency':1});
          assert.equal(response.status,200);
          const preview=await response.json();
          assert.ok(preview.confirm);
          assert.equal((await post(preview.confirm)).status,200);
          assert.equal((await call('workflow_settings',{})).effective.workflow.concurrency,1);
          console.log('Verified project settings preview and explicit save');
        }
      }};
  }catch(err){stop();throw err}
}
module.exports={prepare,stage};
