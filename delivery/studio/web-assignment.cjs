'use strict';
const fs=require('node:fs'),path=require('node:path');
const {requireThat,revisionFor}=require('../protocol.cjs');
const {modelId}=require('./invocation.cjs');
const {MixedRun}=require('./task-routing.cjs');
const {atomic}=require('../desktop/local-project.cjs');
const {publicText}=require('./sessions.cjs');

// Project draft assignments are previews in separate working copies. Never
// alter an approved runner, accept a browser path, or drain unrelated jobs.
function assignments(ctx){
  const {client,project,state,repo,config,access}=ctx;
  const root=path.join(state,'studio','task-copies',revisionFor([project,repo]));
  const file=path.join(root,'routes.json');
  const items=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[];
  let closed=false;
  const save=()=>atomic(file,items);
  const queue=new MixedRun({root:repo,directory:root,mode:'mixed',items,save});
  async function call(name,args){
    requireThat(access.canRun&&!ctx.preview&&!config?.readOnly&&['get','save','start','stop','collect'].includes(name),'此项目不允许副本分工');
    const {draftId,version,taskId}=args;
    const pack=await client.call('get_draft',{draftId});
    requireThat(pack.draftId===draftId&&pack.draftVersion===version&&pack.draft.project===config.project,'草案版本已变化，请刷新');
    requireThat(!closed,'项目已断开');
    const task=pack.draft.tasks.find(t=>t.id===taskId);
    requireThat(task,'任务不存在');
    const key=id=>revisionFor([project,draftId,version,id]);
    const id=key(taskId);
    const lead=require('./roles.cjs').roleSettings(ctx).roles.developer;
    const defaultEngine=lead.provider==='agy-cli'?'agy':lead.provider==='codex'?'codex':'session';
    const find=()=>items.find(t=>t.id===id);
    const get=()=>{
      const t=find();
      const engine=t?.follow||!t?'project':t.engine;
      const frozen=t&&t.state!=='queued';
      const resolved=frozen?t.engine:engine==='project'?defaultEngine:engine;
      const model=resolved==='session'?'':frozen?t.model:engine==='project'?lead.model:t.model;
      return {engine,resolved,model,state:t?.state||'draft',round:t?.round||0,
        revision:revisionFor([id,engine,model,resolved,t?.state,t?.round]),
        paths:task.paths,folder:t?.lease?.dir,reason:t?.error,
        receipt:t?.result&&{requestedModel:t.result.requested,sentModel:t.result.sent,reportedModel:t.result.reported,
          modelSource:t.result.source,tokens:t.result.tokens},message:publicText(t?.result?.message||'').slice(0,3000)};
    };
    if(name==='get')return get();
    requireThat(args.revision===get().revision,'任务分配已变化，请重新核对');
    if(name==='collect'){
      const t=find();
      requireThat(t&&(t.state==='returned'||t.state==='running'&&t.engine==='session'),'没有可收回的副本');
      if(t.state==='running')queue.finish(id,t.lease.key,{message:'当前会话已交回，尚未评审',source:'session'});
      t.state='done';save();return get();
    }
    if(name==='stop'){
      queue.stop(id);return get();
    }
    const runs=await client.call('list_runs',{});
    requireThat(!runs.runs.some(r=>r.draftId===draftId&&r.draftVersion===version&&!r.testOnly),'此版本已开工，保留原分配');
    requireThat(!closed,'项目已断开');
    const prior=find();
    requireThat(args.revision===get().revision&&(!prior||prior.state==='queued'),'已开工或任务分配有变化');
    if(name==='save'){
      requireThat(['session','codex','agy','project'].includes(args.engine),'执行方式无效');
      const follow=args.engine==='project';
      const engine=follow?defaultEngine:args.engine;
      const model=engine==='session'?'':modelId(follow?lead.model:args.model);
      const text=JSON.stringify({title:task.title,requirements:pack.draft.behaviors.filter(b=>task.behaviors.includes(b.id)).map(b=>b.requirement),
        acceptance:pack.draft.cases.filter(c=>c.owner===task.id).map(c=>c.expected)});
      requireThat(publicText(text)===text,'任务内容可能含有敏感信息');
      const job=prior||queue.add({id,engine,model,text,paths:task.paths,group:draftId});
      Object.assign(job,{engine,model,follow});save();
    }else{
      requireThat(prior&&args.confirmed===true,'请先保存分工并确认执行');
      const route=get();
      const execution=config.v3?.workflow?.execution;
      requireThat(route.resolved==='session'?execution!=='cli':execution!=='session','执行方式不符合项目策略');
      requireThat(!task.dependsOn?.length,'该任务有前序依赖，请按正式计划执行');
      requireThat(task.execution?.mode!=='skip'&&(!task.execution?.notBefore||Date.parse(task.execution.notBefore)<=Date.now()),'任务未到可执行时间');
      Object.assign(prior,{engine:route.resolved,model:route.model});
      const reason=queue.blocked(prior);
      requireThat(!reason,reason);
      if(prior.engine==='session')queue.claim(id);
      else {
        const pending=queue.execute(id);
        if(prior.state==='queued')await pending;
        else void pending.catch(()=>{if(prior.state==='running')queue.stop(id,'执行器启动失败')});
      }
    }
    return get();
  }
  return {call,close:()=>{closed=true;for(const t of items)if(t.state==='running')queue.stop(t.id,'项目已断开')}};
}
module.exports={assignments};
