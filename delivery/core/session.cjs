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
        entry.selected=undefined;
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
      const info=await wf('run_brief',{runId:focus.runId});
      result.detail={phase:info.phase,next:info.next,checks:info.checks,hold:info.hold,tokens:info.tokenSummary?.total?.total,
        ...(interactive&&{usage:Object.entries(info.tokenSummary?.byStage||{}).map(([role,usage])=>({
          role,calls:usage.attempts,total:usage.hasUsage?usage.total:null,unknown:usage.unknownAttempts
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
    if(intent.action==='pin'){
      await call('design_context',intent.input);
      entry.selected=intent.input;
      return {selected:true};
    }
    if(intent.action==='test_assets'){
      if((await wf('project_info')).baseSha!==intent.input.baseSha)throw Error('候选提交已变化');
      const {id}=await wf(intent.action,intent.input);
      return {replay:id};
    }
    return wf(intent.action,intent.input);
  }
  return {read,act};
}
module.exports={sessions};
