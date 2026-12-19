'use strict';
const {randomUUID}=require('node:crypto');
const {version,boardRequest}=require('./contract.cjs');
const {Client}=require('../mcp.cjs');
const {endpoint,origin,workspacePath}=require('../desktop/endpoint.cjs');

// Only the host knows the real session root. Re-resolve even cached connections
// on every request. Never carry a pending action over a rebind.
function sessions(connect=()=>new Client(endpoint),clock=Date.now){
  const entries=new Map();
  async function resolve(id,cwd){
    if(!id||!cwd)throw Error('需要本地会话');
    let entry=entries.get(id);
    if(entry?.cwd!==cwd){
      if(entries.size>=32)entries.delete(entries.keys().next().value);
      entry={cwd,client:connect(),tickets:new Map()};
      entries.set(id,entry);
    }
    const {client}=entry;
    try{
      const {projectId}=await client.call('open_workspace',{directory:cwd,lookupOnly:true});
      if(entries.get(id)!==entry)throw Error('会话已切换');
      if(!projectId){entries.delete(id);return}
      if(entry.projectId!==projectId){
        entry.tickets.clear();
        entry.selected=entry.generating=undefined;
        const opened=await client.call('open_workspace',{directory:cwd,existingOnly:true,projectId});
        if(opened.projectId!==projectId)throw Error('目录已重新绑定');
        entry.projectId=projectId;
      }
      const call=async(name,args={})=>{
        if(entries.get(id)!==entry||entry.projectId!==projectId)throw Error('项目已切换');
        return client.call(name,{...args,projectId});
      };
      return {entry,call,projectId,wf:(action,input={})=>call('workflow',{action,input})};
    }catch(e){if(entries.get(id)===entry)entries.delete(id);throw e}
  }
  async function read(id,cwd,focus={},interactive=false){
    const project=await resolve(id,cwd);
    if(!project)return {version,unbound:true,...(interactive&&{url:origin+'/'})};
    const {entry,call,wf,projectId}=project;
    const link=params=>origin+workspacePath(projectId,new URLSearchParams(params));
    const {cards}=await wf('task_board',boardRequest({action:'list'}));
    const result={version,projectId,total:cards.length,ready:cards.filter(c=>c.ready).length,
      cards:cards.slice(0,12).map(({title,agent,reason,ready,units,runId,id})=>({title,agent,reason,ready,units,id,runId}))};
    if(interactive){
      result.url=link({view:'plan'});
      const {runs}=await wf('list_runs');
      result.runs=runs.filter(r=>!r.closed).slice(0,8).map(({id,title,phase,candidateSha,tokens})=>
        ({id,title,phase,candidate:candidateSha?.slice(0,10),tokens:tokens?.total,url:link({run:id})}));
      const {briefs,items}=await call('design_catalog',{limit:6});
      result.briefs=briefs.slice(0,6).map(({id,title,version})=>({id,title,version,url:link({brief:id})}));
      result.designs=items.slice(0,6).map(({id,name,title})=>({id,title:name||title||id,url:link({view:'assets',itemId:id})}));
      const library=await wf('test_assets',{action:'summary'});
      result.cases=library.total;
      result.tests=link({view:'tests'});
      for(const [ticket,row] of entry.tickets)if(row.until<=clock())entry.tickets.delete(ticket);
      function issue(action,input){
        if(entry.tickets.size>=128)entry.tickets.delete(entry.tickets.keys().next().value);
        const ticket=randomUUID();
        entry.tickets.set(ticket,{action,input,until:clock()+90000});
        return ticket;
      }
      result.checkUpdate=issue('updateCheck',{});
      if(entry.selected){
        const pinned=entry.selected;
        try{
          const item=await call('design_context',{briefId:pinned.briefId,overview:true});
          if(entry.selected!==pinned)throw Error('资料已切换');
          // A local planner saves pending and final versions. Never silently
          // attach edits from another session to this conversation.
          if(entry.generating===pinned&&item.version===pinned.version+1&&!item.busy&&(item.proposed||item.reply||item.error)){
            entry.selected={briefId:item.briefId,version:item.version};
            entry.generating=undefined;
          }
          if(item.version!==entry.selected.version)throw Error('版本已变化');
          result.discussion=item;
          const target=entry.selected;
          if(!item.busy){
            item.generate=(item.planners||[]).map(agent=>({agent,ticket:issue('generate',{...target,agent})}));
            if(item.proposed&&!item.openQuestions?.length)item.adopt=issue('adopt',target);
            if(item.adopted){
              const {draft,draftVersion}=await wf('get_draft',{draftId:item.draftId});
              if(draftVersion!==item.draftVersion)item.warning='草案已更新，请重新讨论';
              else if(!draft.tasks.length||draft.tasks.some(t=>t.execution?.mode!=='manual'))
                item.warning='有任务会自动启动，请先改为手动派发或到工作台复核调度策略';
              else try{
                const plan=await wf('validate_draft',{draft});
                if(plan.autoDraftPR)item.warning='此项目启用了自动提审，请到工作台复核发布权限';
                else if(plan.revision&&plan.planHash)item.queue=issue('queue',{target,start:{
                  draftId:item.draftId,version:draftVersion,approval:plan.revision,planHash:plan.planHash
                }});
              }catch{item.warning='草案校验未通过，请核对基线、依赖和用例'}
            }
          }
        }catch{result.notice='关联的需求已有变化或不可用，请重新关联最新版本'}
      }
      if(library.runnable&&library.items?.length){
        const {git,baseSha}=await wf('project_info');
        if(baseSha){
          result.branch=git?.branch;
          result.head=baseSha.slice(0,10);
          result.replays=library.items.slice(0,8).map(({id,steps})=>({
            id,steps,ticket:issue('test_assets',{action:'run',baseSha,ids:[id],revision:library.revision})
          }));
        }
      }
      for(const [index,row] of result.cards.entries()){
        if(row.ready)row.ticket=issue('task_board',boardRequest({action:'start',runId:row.runId,unitId:row.id,revision:cards[index].revision}));
      }
      for(const brief of result.briefs){
        brief.selected=entry.selected?.briefId===brief.id&&entry.selected.version===brief.version;
        brief.ticket=issue('pin',{briefId:brief.id,version:brief.version});
      }
    }
    if(focus.runId){
      const info=await wf('run_brief',{runId:focus.runId,...(interactive&&{details:true})});
      result.detail={phase:info.phase,tasks:info.tasks,dispatches:info.dispatches,next:info.next,checks:info.checks,hold:info.hold,tokens:info.tokenSummary?.total?.total,
        ...(interactive&&{usage:Object.entries(info.tokenSummary?.byStage||{}).map(([role,usage])=>({
          role,calls:usage.attempts,input:usage.input,output:usage.output,cache:usage.cacheRead,total:usage.hasUsage?usage.total:null,unknown:usage.unknownAttempts
        }))})};
    }
    if(focus.material&&entry.selected){
      const {note,openQuestions,sources,decisions}=await call('design_context',entry.selected);
      result.material={...entry.selected,note,openQuestions,decisions,sources:sources?.slice(0,8)};
    }
    return result;
  }
  async function act(id,cwd,ticket){
    const project=await resolve(id,cwd);
    const intent=project?.entry.tickets.get(ticket);
    if(!intent||intent.until<=clock())throw Error('请重新核对任务');
    const {entry,wf,call}=project;
    entry.tickets.clear();
    if(intent.action==='updateCheck')return {checkUpdate:true};
    if(intent.action==='pin'){
      await call('design_context',intent.input);
      entry.selected=intent.input;entry.generating=undefined;
      return {selected:true};
    }
    if(intent.action==='generate'||intent.action==='adopt'){
      const generate=intent.action==='generate';
      const next=await call(generate?'design_turn':'adopt_plan',generate?{...intent.input,message:''}:intent.input);
      const {briefId}=intent.input;
      const version=generate?next.version:next.briefVersion;
      if(!Number.isSafeInteger(version))throw Error('请重新关联最新需求');
      entry.selected={briefId,version};
      entry.generating=generate?entry.selected:undefined;
      return generate?{planning:true}:{adopted:next.draftId};
    }
    if(intent.action==='queue'){
      const {target,start}=intent.input;
      const item=await call('design_context',{...target,overview:true});
      if(!item.adopted||item.draftId!==start.draftId||item.draftVersion!==start.version)throw Error('请核对计划');
      const {id:run}=await wf('approve_and_start',start);
      entry.selected=undefined;
      return {queued:run};
    }
    if(intent.action==='test_assets'){
      if((await wf('project_info')).baseSha!==intent.input.baseSha)throw Error('候选提交已变化');
      const {id}=await wf(intent.action,intent.input);
      return {replay:id};
    }
    return wf(intent.action,intent.input);
  }
  async function discuss(id,cwd,{message,version,briefId,answered,designs}){
    const project=await resolve(id,cwd);
    if(!project||!message?.trim()||message.length>12000)throw Error('请检查项目和需求内容');
    const {call,entry}=project;
    if(briefId&&(!entry.selected||entry.selected.briefId!==briefId||version!==entry.selected.version))
      throw Error('请先在当前会话中关联需求并核对版本');
    const next=await (briefId?call('design_turn',{briefId,version,message,answered}):
      call('compose_brief',{note:message,designs}));
    entry.tickets.clear();
    entry.selected={briefId:next.briefId,version:next.version};
    entry.generating=undefined;
    return {...entry.selected,openQuestions:next.openQuestions};
  }
  return {read,act,discuss};
}
module.exports={sessions};
