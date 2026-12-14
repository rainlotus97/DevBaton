// One MCP connection and each of its browser panels pin a directory. No global
// "current project". Check the mapping again before resolving any project.
const path=require('node:path');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {requireThat}=require('../protocol.cjs');
const {string}=require('../mcp.cjs');
const {workspaceTools}=require('./tools.cjs');

const mismatch='仅限当前目录绑定的项目，请在完整版设置中调整目录绑定';
const changed='目录绑定已变化，请重新打开工作台';
const missing='请先调用 open_workspace，directory 使用当前 Agent 选中的绝对工作目录';
function settingsUrl(origin,directory){
  const url=new URL('/',origin);
  url.searchParams.set('settings','bindings');
  if(directory)url.searchParams.set('directory',directory);
  return url.href;
}
function locate(registry,directory,requested,existingOnly){
  const {bindings}=registry;
  let match=bindings.match(directory);
  if(!match){
    requireThat(!existingOnly,'当前目录尚未绑定，请先打开项目面板');
    // A first launch from an existing collector link adopts that explicit
    // project. Never infer an existing repository from its display name.
    if(requested){
      requireThat(registry.isInbox(requested),mismatch);
    }else{
      const label=path.basename(directory).trim().slice(0,80);
      requireThat(label,'请选择具体项目目录');
      requested=registry.manage({action:'create',label}).project.id;
    }
    bindings.set({directory,projectId:requested});
    match=bindings.match(directory);
  }
  requireThat(match,missing);
  requireThat(!requested||requested===match.projectId,mismatch);
  return {directory,projectId:match.projectId,identity:match.identity};
}

function check(registry,focus,projectId,targetProjectId){
  requireThat(focus,missing);
  const current=registry.bindings.match(focus.directory);
  requireThat(current?.projectId===focus.projectId&&current.identity===focus.identity,changed);
  requireThat((projectId===undefined||projectId===focus.projectId)&&
    (targetProjectId===undefined||targetProjectId===focus.projectId),mismatch);
}

async function reviewQueue(registry,id){
  const project=await registry.resolve(id);
  const {runs}=await project.call('list_runs');
  return runs.filter(run=>run.phase==='awaiting_acceptance'||run.paused||run.reason)
    .slice(0,3).map(({id,title,phase,paused,reason})=>({id,title,phase,paused,reason}));
}

function focusedTools(registry,shared,origin,initial,options={}){
  let focus=initial,autoFocused=false;
  async function boundProjects(){
    const all=await registry.list();
    const byId=new Map(all.map(p=>[p.id,p]));
    const seen=new Map();
    for(const row of [...registry.bindings.list(),...registry.bindings.automatic()]){
      if(seen.has(row.projectId))continue;
      const proj=byId.get(row.projectId);
      if(!proj||proj.example)continue;
      try{
        const matched=registry.bindings.match(row.directory);
        if(matched?.projectId===row.projectId)seen.set(row.projectId,{projectId:row.projectId,directory:matched.directory,project:proj});
      }catch{}
    }
    return [...seen.values()];
  }
  const tools=workspaceTools({
    tasks:registry.tasks,
    root:registry.root,
    managedDir:registry.managedDir,
    registerManaged:registry.registerManaged,
    registeredConfigs:registry.registeredConfigs,
    bindings:registry.bindings,
    async list(){
      check(registry,focus);
      return registry.list(focus.projectId);
    },
    async resolve(id){
      check(registry,focus,id);
      return registry.resolve(id);
    }
  });
  if(shared)tools.read_selection={...shared.read};
  for(const [name,tool] of Object.entries(tools)){
    const open=name==='open_workspace';
    const {inputSchema,call}=tool;
    const properties={...inputSchema.properties};
    if(name==='compose_brief')tool.description='Save notes, files and selected SVGs in this project. For a standalone inbox pass local:true to retain inputs without IR conversion, planning or execution. For connected projects omit local.';
    if(open){
      properties.directory={...string,description:'Absolute path of the folder selected in the current Agent window. Use the actual workspace root, never the server directory.'};
      properties.mode={...string,enum:['task','ui','bug','tech','brief'],description:'Use task for one change or brief to plan requirements.'};
      properties.existingOnly={type:'boolean',description:'Do not create a new inbox when looking up a workflow or a handoff.'};
      properties.lookupOnly={type:'boolean',description:'For full, plan, assets and tests: resolve this folder to a projectId or null without creating a project, binding, or handoff.'};
      if(shared)properties.panelKey={...string,description:'Optional opaque thread key supplied by the local CLI. Omit for a fresh panel.'};
      tool.description='Open current workspace. Before starting new features, capabilities, or multi-file refactors, check binding with lookupOnly:true (no side effects on unbound repos). Unbound repos skip DevBaton. Bound workflow projects: small bug/style fixes may edit directly; new features or multi-file refactors must go through DevBaton task dispatch (compose_brief/propose_plan/adopt_plan -> workflow approve_and_start or start_session_run).';
    }
    tool.inputSchema={...inputSchema,properties,required:inputSchema.required.filter(k=>k!=='projectId')};
    if(name==='setup_project')continue;
    tool.call=async args=>{
      if(open){
        const {directory,panelKey,existingOnly,lookupOnly,...input}=args;
        if(lookupOnly){
          const folder=directory||focus?.directory;
          requireThat(folder,missing);
          if(focus){
            check(registry,focus,input.projectId);
            requireThat(path.isAbsolute(folder)&&fs.realpathSync(folder)===fs.realpathSync(focus.directory),mismatch);
          }
          const match=registry.bindings.match(folder);
          requireThat(!input.projectId||match?.projectId===input.projectId,mismatch);
          return {projectId:match?.projectId??null};
        }
        requireThat(input.mode===undefined||['task','ui','bug','tech','brief'].includes(input.mode),'请选择 task 或 brief');
        let effectiveDir=directory||(!focus?options.hostDirectory?.():undefined);
        if(!focus&&!effectiveDir){
          if(!options.isApp?.())return {focused:true,projects:[],needsDirectory:true,settingsUrl:settingsUrl(origin)};
          const bound=await boundProjects();
          if(input.projectId){
            const picked=bound.find(b=>b.projectId===input.projectId);
            if(picked)effectiveDir=picked.directory;
          }else if(bound.length===1){
            effectiveDir=bound[0].directory;
            autoFocused=true;
          }else if(bound.length>1){
            return {focused:false,chooseBound:true,projects:bound.map(({project:{binding,...proj}})=>proj),settingsUrl:settingsUrl(origin)};
          }
          if(!effectiveDir)return {focused:true,projects:[],needsDirectory:true,settingsUrl:settingsUrl(origin)};
        }
        if(!focus){
          try {focus=locate(registry,effectiveDir,input.projectId,existingOnly);}
          catch(e){throw Error(e.message+' · '+settingsUrl(origin,effectiveDir));}
        }
        else if(directory){
          const same=path.isAbsolute(directory)&&fs.realpathSync(directory)===fs.realpathSync(focus.directory);
          if(autoFocused&&!same){
            try {focus=locate(registry,directory,input.projectId,existingOnly);autoFocused=false;}
            catch(e){throw Error(e.message+' · '+settingsUrl(origin,directory));}
          }else{
            requireThat(same,'一个 MCP 会话只对应一个工作目录，请在新目录重新连接');
            autoFocused=false;
          }
        }
        check(registry,focus,input.projectId);
        const result=await call({...input,projectId:focus.projectId});
        result.focused=true;
        const project=result.projects[0];
        if(project?.online&&project.profile!=='inbox'){
          const connected=(await registry.list()).filter(p=>!p.example&&p.online&&p.profile!=='inbox');
          result.workflowUrl=connected.length<=1?new URL('/',origin).href:new URL('/?projectId='+encodeURIComponent(focus.projectId),origin).href;
          result.dispatchPolicy={
            bound:true,
            smallChange:'direct_edit_or_task',
            featureOrRefactor:'devbaton_dispatch_required',
            tracks:{
              cli:'approve_and_start',
              session:['start_session_run','record_session_task','submit_session_candidate']
            },
            note:'Small bug/style fixes may be edited directly. New features, capabilities, or multi-file refactors in this bound workflow project must be planned and dispatched via DevBaton (CLI or current-session track).'
          };
          try {result.review=await reviewQueue(registry,focus.projectId);}
          catch {result.reviewUnavailable=true;}
        }
        check(registry,focus);
        if(shared&&!initial){
          const key=panelKey&&createHash('sha256').update(JSON.stringify([panelKey,focus.directory,focus.identity])).digest('hex').slice(0,32);
          Object.assign(result,shared.panel(origin,result,key,focus));
        }
        return result;
      }
      check(registry,focus,args.projectId,args.targetProjectId);
      if(name==='compose_brief'&&registry.isInbox(focus.projectId))
        requireThat(args.local===true,'请用 local:true 保存本地需求，或在完整版选择目标工作流。');
      if(name==='read_selection'){
        const owner=shared.owner(args.selectionId);
        requireThat(owner.projectId===focus.projectId&&owner.directory===focus.directory,mismatch);
        return call(args);
      }
      return call({...args,projectId:focus.projectId});
    };
  }
  return tools;
}
module.exports={focusedTools,check,settingsUrl};
