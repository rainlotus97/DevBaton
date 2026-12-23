'use strict';
const {randomUUID}=require('node:crypto');
const {version,boardRequest}=require('./contract.cjs');
const {Client}=require('../mcp.cjs');
const {endpoint}=require('../desktop/endpoint.cjs');
const fs=require('node:fs'),path=require('node:path');

function bindingTarget(cwd){
  if(!path.isAbsolute(cwd))return;
  const dir=fs.realpathSync.native(cwd);
  for(let at=dir;path.dirname(at)!==at;at=path.dirname(at)){
    const checkout=fs.lstatSync(path.join(at,'.git'),{throwIfNoEntry:false});
    if(checkout||path.dirname(at)===path.parse(at).root){
      const directory=checkout?at:dir;
      const stat=fs.statSync(directory);
      return {directory,git:!!checkout,identity:[stat.dev,stat.ino,checkout?.dev,checkout?.ino].join(':')};
    }
  }
}
function ticket(store,value,until,max=128){
  if(store.size>=max)store.delete(store.keys().next().value);
  const key=randomUUID();
  store.set(key,{...value,until});
  return key;
}

// Only the host knows the real session root. Re-resolve even cached connections
// on every request. Never carry a pending action over a rebind.
function sessions(connect=()=>new Client(endpoint),clock=Date.now,verifyBinding=()=>{}){
  const entries=new Map();
  async function resolve(id,cwd){
    if(!id||!cwd)throw Error('需要本地会话');
    let entry=entries.get(id);
    if(entry?.cwd!==cwd){
      if(entries.size>=32)entries.delete(entries.keys().next().value);
      entry={cwd,client:connect(),tickets:new Map(),views:new Map()};
      entries.set(id,entry);
    }
    const {client}=entry;
    try{
      let match;
      try{match=await client.call('open_workspace',{directory:cwd,lookupOnly:true})}
      catch(error){
        if(!error.message.includes('目录绑定已失效'))throw error;
        verifyBinding(id,undefined);
        if(entry.projectId){entries.delete(id);return resolve(id,cwd)}
        return {entry,changed:true};
      }
      const {projectId}=match;
      verifyBinding(id,projectId);
      if(entries.get(id)!==entry)throw Error('会话已切换');
      if(!projectId){
        if(entry.projectId){entries.delete(id);return resolve(id,cwd)}
        return {entry};
      }
      if(entry.projectId!==projectId){
        entry.tickets.clear();entry.views.clear();
        entry.selected=entry.generating=undefined;
        const opened=await client.call('open_workspace',{directory:cwd,existingOnly:true,projectId});
        if(opened.projectId!==projectId)throw Error('目录已重新绑定');
        entry.selectionId=opened.selectionId;
        const meta=opened.projects?.find(p=>p.id===projectId);
        entry.inbox=meta?.profile==='inbox';
        entry.label=meta?.label;
        entry.projectId=projectId;
      }
      const call=async(name,args={})=>{
        if(entries.get(id)!==entry||entry.projectId!==projectId)throw Error('项目已切换');
        return client.call(name,{...args,projectId});
      };
      return {entry,call,projectId,wf:(action,input={})=>call('workflow',{action,input})};
    }catch(e){if(entries.get(id)===entry)entries.delete(id);throw e}
  }
  function viewer(entry){
    for(const [key,v] of entry.views)if(v.until<=clock())entry.views.delete(key);
    return (kind,input)=>ticket(entry.views,{kind,...input},clock()+600000,800);
  }
  async function inspect(id,cwd,key){
    const project=await resolve(id,cwd);
    const target=project.entry.views.get(key);
    if(!project.projectId||!target||target.until<=clock())throw Error('详情已失效');
    const data=await require('./session-detail.cjs').inspect(project,target,viewer(project.entry),(action,input)=>
      ticket(project.entry.tickets,{action,input},clock()+600000));
    const current=await resolve(id,cwd);
    if(current.entry!==project.entry||current.projectId!==project.projectId)throw Error('项目已切换');
    return data;
  }
  async function read(id,cwd,focus={},interactive=false){
    const project=await resolve(id,cwd);
    const {entry,call,wf,projectId}=project;
    if(!projectId){
      const result={version,unbound:true};
      const target=interactive&&bindingTarget(cwd);
      if(target){
        const {directory,git}=target;
        if(project.changed&&!git)throw Error('请核对失效绑定');
        let migration,hasHead;
        if(git){
          const preview=await entry.client.call('setup_project',{directory,profile:'local',apply:false,
            ...(project.changed&&{initializedInbox:true})});
          migration=preview.migration;
          hasHead=preview.detected.git.hasHead;
          if(project.changed&&!migration)throw Error('不允许继承已失效的绑定');
        }
        result.binding={directory,git,hasHead,...(migration&&{copy:{label:migration.sourceLabel,
          briefs:migration.briefs,designs:migration.designs,tasks:migration.tasks}}),
          ...(!git||hasHead?{ticket:ticket(entry.tickets,{action:'bind',input:{...target,
            initializedInbox:!!project.changed,migrationDigest:migration?.digest}},clock()+90000)}:{})};
      }
      return result;
    }
    const {cards}=entry.inbox?{cards:[]}:await wf('task_board',boardRequest({action:'list'}));
    const result={version,projectId,total:cards.length,ready:cards.filter(c=>c.ready).length,
      cards:cards.slice(0,12).map(({title,agent,reason,ready,units,runId,id})=>({title,agent,reason,ready,units,id,runId}))};
    if(interactive){
      const view=viewer(entry);
      result.inbox=entry.inbox;
      result.label=entry.label;
      const [{runs},{briefs,items},library]=await Promise.all([
        entry.inbox?{runs:[]}:wf('list_runs'),call('design_catalog',{limit:6}),
        entry.inbox?{total:0}:wf('test_assets',{action:'summary'})
      ]);
      if(entries.get(id)!==entry||entry.projectId!==projectId)throw Error('项目已切换');
      result.runs=runs.filter(r=>!r.closed).slice(0,8).map(({id,title,phase,candidateSha,tokens,testOnly,profile,modelCalls})=>
        ({id,title,phase,candidate:candidateSha?.slice(0,10),tokens:tokens?.total,modelCalls,automatic:testOnly||profile==='candidate',view:view('run',{runId:id,candidate:candidateSha})}));
      result.briefs=briefs.slice(0,6).map(({id,title,version})=>({id,title,version,view:view('brief',{id,version})}));
      result.designs=items.slice(0,6).map(({id,name,title})=>({id,title:name||title||id,view:view('design',{id})}));
      result.cases=library.total;
      if(!entry.inbox){result.tests=view('cases',{}); result.settings=view('settings',{})}
      for(const [ticket,row] of entry.tickets)if(row.until<=clock())entry.tickets.delete(ticket);
      function issue(action,input){
        return ticket(entry.tickets,{action,input},clock()+90000);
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
              else if(!draft.tasks.length)item.warning='请先补充开发任务';
              else try{
                const plan=await wf('validate_draft',{draft,autoDraftPR:false});
                item.immediate=draft.tasks.filter(t=>t.execution?.mode!=='manual').length;
                if(plan.autoDraftPR)item.warning='请在项目设置关闭自动提审后重新校验';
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
    if(focus.runId&&!entry.inbox&&(!interactive||result.runs.some(r=>r.id===focus.runId))){
      const info=await wf('run_brief',{runId:focus.runId,...(interactive&&{details:true})});
      result.detail={phase:info.phase,tasks:info.tasks,dispatches:info.dispatches,next:info.next,checks:info.checks,hold:info.hold,tokens:info.tokenSummary?.total?.hasUsage?info.tokenSummary.total.total:undefined,
        ...(interactive&&{usage:Object.entries(info.tokenSummary?.byStage||{}).map(([role,usage])=>({
          role,calls:usage.attempts,input:usage.input,output:usage.output,cache:usage.cacheRead,total:usage.hasUsage?usage.total:null,unknown:usage.unknownAttempts
        }))})};
    }
    if(focus.material&&entry.selected){
      const pinned=entry.selected;
      try{
        const {note,openQuestions,sources,decisions}=await call('design_context',pinned);
        if(entry.selected===pinned)result.material={...pinned,note,openQuestions,decisions,sources:sources?.slice(0,8)};
        else result.notice='关联已切换，请重新读取';
      }catch(error){
        // A stale version must not make pending notes impossible to retrieve.
        if(!error.message.includes('需求对话已更新'))throw error;
        result.notice='关联的需求已更新，请核对并重新关联。批注仍指向原版本。';
      }
    }
    return result;
  }
  async function act(id,cwd,key,form={}){
    const project=await resolve(id,cwd);
    const intent=project?.entry.tickets.get(key);
    if(!intent||intent.until<=clock())throw Error('请重新核对任务');
    const {entry,wf,call}=project;
    entry.tickets.clear();
    if(['decide','settings','saveSettings'].includes(intent.action)){
      const guard=(action,input)=>{
        if(entries.get(id)!==entry||entry.projectId!==project.projectId)throw Error('项目已切换');
        return wf(action,input);
      };
      const result=await require('./session-actions.cjs').act(guard,intent,form,(action,input)=>
        ticket(entry.tickets,{action,input},clock()+90000));
      if(result.saved)entry.projectId=undefined;
      return result;
    }
    if(intent.action==='bind'){
      const now=bindingTarget(cwd);
      if(project.projectId||!now||now.identity!==intent.input.identity||now.directory!==intent.input.directory)
        throw Error('目录已变化');
      const {directory}=now;
      if(now.git){
        const {initializedInbox,migrationDigest}=intent.input;
        if(initializedInbox!==!!project.changed)throw Error('目录已变化');
        const result=await entry.client.call('setup_project',{directory,profile:'local',apply:true,start:true,
          ...(initializedInbox&&{initializedInbox}),...(migrationDigest&&{migrationDigest})});
        if(!result.projectId)throw Error('接入未完成');
      }else await entry.client.call('open_workspace',{directory});
      const bound=await resolve(id,cwd);
      if(!bound.projectId||bound.entry!==entry)throw Error('请刷新后核对目录');
      return {bound:bound.projectId};
    }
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
    if(!project?.projectId||!message?.trim()||message.length>12000)throw Error('请检查项目和需求内容');
    const {call,entry}=project;
    if(briefId&&(!entry.selected||entry.selected.briefId!==briefId||version!==entry.selected.version))
      throw Error('请先在当前会话中关联需求并核对版本');
    const next=await (briefId?call('design_turn',{briefId,version,message,answered}):
      call('compose_brief',{note:message,designs,...(entry.inbox&&{local:true})}));
    entry.tickets.clear();
    entry.selected={briefId:next.briefId,version:next.version};
    entry.generating=undefined;
    return {...entry.selected,projectId:project.projectId,openQuestions:next.openQuestions};
  }
  // Opening a panel and scoping a note need identity, not a task-board query.
  async function locate(id,cwd){
    const {projectId}=await resolve(id,cwd);
    return projectId?{projectId}:{unbound:true};
  }
  async function recordUsage(id,cwd,projectId,input){
    const project=await resolve(id,cwd);
    if(!projectId||project.projectId!==projectId||project.entry.inbox)return;
    return project.wf('desktop_receipt',input);
  }
  return {read,act,discuss,inspect,locate,recordUsage,release:id=>entries.delete(id)};
}
module.exports={sessions};
