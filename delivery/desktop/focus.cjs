// A connection can host many conversations. Only a panel pins a directory.
const path=require('node:path');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {requireThat}=require('../protocol.cjs');
const {object,string,tool}=require('../mcp.cjs');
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
  // A transport can outlive a conversation. Every operation captures one
  // immutable binding before its first await, including nested registry calls.
  function scopedTools(scope){
    return workspaceTools({
      tasks:registry.tasks, root:registry.root, managedDir:registry.managedDir,
      registerManaged:registry.registerManaged,registeredConfigs:registry.registeredConfigs,
      bindings:registry.bindings,isInbox:registry.isInbox,
      async list(){
        check(registry,scope);
        const result=await registry.list(scope.projectId);
        check(registry,scope);
        return result.filter(p=>p.id===scope.projectId);
      },
      async resolve(id){
        check(registry,scope,id);
        const project=await registry.resolve(id);
        check(registry,scope,id);
        return {...project,call:(...args)=>{
          check(registry,scope,id);
          return project.call(...args);
        }};
      }
    });
  }
  const byProject=new Map(),handles=new Map(),unboundProbes=new Set();
  let implicit, ambiguous=false;
  const directoryOf=folder=>fs.realpathSync.native(folder);
  function clearUnboundProbe(canonicalDir){
    for(const key of unboundProbes)if(key.endsWith(':'+canonicalDir))unboundProbes.delete(key);
  }
  function decorateBoundResult(scope,result){
    const project=result.projects[0];
    if(project?.online&&project.profile!=='inbox'){
      result.workflowUrl=new URL('/?view=factory&projectId='+encodeURIComponent(scope.projectId),origin).href;
      result.dispatchPolicy={
        bound:true,smallChange:'direct_edit_or_task',featureOrRefactor:'devbaton_dispatch_required',
        tracks:{cli:'approve_and_start',session:['start_session_run','record_session_task','submit_session_candidate']},
        note:'Small bug/style fixes may be edited directly. New features, capabilities, or multi-file refactors in this bound workflow project must be planned and dispatched via DevBaton (CLI or current-session track).'
      };
    }
    return project;
  }
  async function checkWorkspace(args={}){
    const {directory,projectId}=args;
    const host=options.sharedHost?.()||ambiguous?undefined:options.hostDirectory?.();
    const requested=options.requestDirectory?.();
    const folder=directory??requested??host;
    if(!folder&&implicit)ambiguous=true;
    if(host&&folder&&path.resolve(host)!==path.resolve(folder))ambiguous=true;
    observe(folder);
    if(requested===null&&!directory)ambiguous=true;
    requireThat(folder,missing);
    const match=registry.bindings.match(folder);
    requireThat(!projectId||match?.projectId===projectId,mismatch);
    const canonicalDir=directoryOf(folder);
    const probeKey=(options.requestThreadId?.()||'session')+':'+canonicalDir;
    if(!match){
      const sessionCached=unboundProbes.has(probeKey);
      if(!sessionCached){
        if(unboundProbes.size>=256)unboundProbes.delete(unboundProbes.keys().next().value);
        unboundProbes.add(probeKey);
      }
      return {
        bound:false,
        projectId:null,
        skipSession:true,
        ...(sessionCached&&{sessionCached:true}),
        note:sessionCached
          ?'Already confirmed unbound in this session. Do not probe this directory again or prompt the user to bind unless explicitly asked.'
          :'Unbound repository. Skip DevBaton silently for the rest of this conversation (no UI prompt, no re-probe) unless the user explicitly asks for DevBaton or changes directory.'
      };
    }
    clearUnboundProbe(canonicalDir);
    const scope=Object.freeze({directory:canonicalDir,projectId:match.projectId,identity:match.identity});
    if(implicit&&implicit.identity!==scope.identity)ambiguous=true;
    implicit??=scope;
    check(registry,scope,projectId);
    const opened=await scopedTools(scope).open_workspace.call({projectId:scope.projectId});
    const out={bound:true,focused:true,projectId:scope.projectId,projects:opened.projects};
    const project=decorateBoundResult(scope,out);
    if(project?.online&&project.profile!=='inbox'){
      try {out.review=await reviewQueue(registry,scope.projectId);}
      catch {out.reviewUnavailable=true;}
    }
    check(registry,scope);
    if(byProject.size>=128&&!byProject.has(scope.projectId))byProject.delete(byProject.keys().next().value);
    byProject.set(scope.projectId,scope);
    return out;
  }
  function observe(folder){
    if(!implicit||!folder)return;
    let same=false;
    try{same=path.isAbsolute(folder)&&directoryOf(folder)===implicit.directory;}catch{}
    if(!same)ambiguous=true;
  }
  function pinned(key){
    const scope=handles.get(key);
    requireThat(scope,'当前面板已失效，请重新选择项目');
    check(registry,scope);
    return scope;
  }
  async function picker(directory){
    const bound=await boundProjects();
    return {focused:false,chooseBound:true,needsDirectory:!bound.length,
      projects:bound.map(({project:{id,label,profile,platform,online}})=>({id,label,profile,platform,online})),
      settingsUrl:settingsUrl(origin,directory)};
  }
  async function launch(args){
    const {directory,panelKey,existingOnly,lookupOnly,chooseProject,workspaceId,...input}=args;
    const app=options.isApp?.();
    const host=options.sharedHost?.()||ambiguous?undefined:options.hostDirectory?.();
    const requested=options.requestDirectory?.();
    if(initial){
      requireThat(!chooseProject&&!workspaceId&&!directory,mismatch);
      check(registry,initial,input.projectId);
    }
    if(chooseProject){
      requireThat(app&&!directory&&!workspaceId&&!lookupOnly,mismatch);
      if(!input.projectId)return picker();
    }
    let scope=initial||(workspaceId!==undefined?pinned(workspaceId):null);
    if(scope)requireThat(!directory,mismatch);
    // An explicit menu choice is local to that panel. A manual App launch
    // without a workspace must not inherit the last opened folder.
    const folder=scope?.directory??directory??(chooseProject?undefined:requested??host);
    if(!folder&&implicit&&!scope)ambiguous=true;
    if(host&&folder&&path.resolve(host)!==path.resolve(folder))ambiguous=true;
    observe(folder);
    if(requested===null&&!directory&&!scope)ambiguous=true;
    if(lookupOnly){
      requireThat(folder,missing);
      const match=registry.bindings.match(folder);
      requireThat(!input.projectId||match?.projectId===input.projectId,mismatch);
      return {projectId:match?.projectId??null};
    }
    requireThat(input.mode===undefined||['task','ui','bug','tech','brief'].includes(input.mode),'请选择 task 或 brief');
    if(!scope){
      let target=folder;
      if(!target&&app&&input.projectId){
        target=(await boundProjects()).find(b=>b.projectId===input.projectId)?.directory;
        requireThat(target,'项目绑定已变化，请刷新项目列表');
      }
      if(!target){
        if(app)return picker();
        requireThat(!input.projectId||!implicit,mismatch);
        return {focused:true,projects:[],needsDirectory:true,settingsUrl:settingsUrl(origin)};
      }
      if(app&&!directory&&!input.projectId&&!existingOnly&&!registry.bindings.match(target))return picker(target);
      try{
        const resolved=locate(registry,target,input.projectId,existingOnly||!directory);
        scope=Object.freeze({...resolved,directory:directoryOf(resolved.directory)});
      }catch(e){throw Error(e.message+' · '+settingsUrl(origin,target));}
      if(implicit&&implicit.identity!==scope.identity)ambiguous=true;
      implicit??=scope;
    }
    check(registry,scope,input.projectId);
    clearUnboundProbe(scope.directory);
    const result=await scopedTools(scope).open_workspace.call({...input,projectId:scope.projectId});
    result.focused=true;
    const project=decorateBoundResult(scope,result);
    if(project?.online&&project.profile!=='inbox'){
      try {result.review=await reviewQueue(registry,scope.projectId);}
      catch {result.reviewUnavailable=true;}
    }
    check(registry,scope);
    if(shared&&!initial){
      const key=workspaceId??(panelKey&&createHash('sha256').update(JSON.stringify([panelKey,scope.directory,scope.identity])).digest('hex').slice(0,32));
      Object.assign(result,shared.panel(origin,result,key,scope));
      if(handles.size>=128&&!handles.has(result.selectionId))handles.delete(handles.keys().next().value);
      handles.set(result.selectionId,scope);
      if(app)result.workspaceId=result.selectionId;
    }
    if(byProject.size>=128&&!byProject.has(scope.projectId))byProject.delete(byProject.keys().next().value);
    byProject.set(scope.projectId,scope);
    return result;
  }

  const tools=scopedTools(initial);
  if(shared)tools.read_selection={...shared.read};
  for(const [name,tool] of Object.entries(tools)){
    const open=name==='open_workspace';
    const {inputSchema}=tool;
    const properties={...inputSchema.properties};
    if(name==='setup_project')continue;
    if(!initial)properties.workspaceId={...string,description:'Opaque workspace from open_workspace. Keep it local to this panel.'};
    if(name==='compose_brief')tool.description='Save notes, files and selected SVGs in this project. For a standalone inbox pass local:true to retain inputs without IR conversion, planning or execution. For connected projects omit local.';
    if(open){
      properties.directory={...string,description:'Absolute path of this conversation’s current project folder. Pass it on each launch or folder change.'};
      properties.mode={...string,enum:['task','ui','bug','tech','brief'],description:'Use task for one change or brief to plan requirements.'};
      properties.existingOnly={type:'boolean',description:'Do not create a new inbox when looking up a workflow or a handoff.'};
      properties.lookupOnly={type:'boolean',description:'Resolve this folder to a projectId or null without creating a project, binding, or handoff.'};
      if(!initial)properties.chooseProject={type:'boolean',description:'MCP App: show bound projects or open a manually selected projectId.'};
      if(shared)properties.panelKey={...string,description:'Optional opaque thread key supplied by the local CLI. Omit for a fresh panel.'};
      tool.description='Open the DevBaton UI panel for the current workspace when explicitly requested by the user (prefer check_workspace for silent once-per-session binding checks without opening a UI panel; lookupOnly:true remains supported for CLI scripts). Unbound repos skip DevBaton silently. Bound workflow projects: small bug/style fixes may edit directly; new features or multi-file refactors must go through DevBaton task dispatch (compose_brief/propose_plan/adopt_plan -> workflow approve_and_start or start_session_run).';
    }
    tool.inputSchema={...inputSchema,properties,required:inputSchema.required.filter(k=>k!=='projectId')};
    if(open){tool.call=launch;continue;}
    tool.call=async ({workspaceId,...args})=>{
      const requestDir=options.requestDirectory?.();
      observe(requestDir);
      requireThat(requestDir!==null||workspaceId!==undefined,missing);
      let scope=initial;
      const current=requestDir&&workspaceId===undefined?registry.bindings.match(requestDir):null;
      if(!scope){
        if(workspaceId!==undefined)scope=pinned(workspaceId);
        else if(name==='read_selection'&&handles.has(args.selectionId))scope=pinned(args.selectionId);
        else if(args.projectId||current)scope=byProject.get(args.projectId||current.projectId);
        else if(!requestDir&&!ambiguous&&!options.sharedHost?.())scope=implicit;
      }
      if(!scope&&implicit&&args.projectId)throw Error(mismatch);
      check(registry,scope,args.projectId,args.targetProjectId);
      if(requestDir&&workspaceId===undefined)requireThat(current?.identity===scope.identity,mismatch);
      if(name==='compose_brief'&&registry.isInbox(scope.projectId))
        requireThat(args.local===true,'请用 local:true 保存本地需求，或在完整版选择目标工作流。');
      if(name==='read_selection'){
        const owner=shared.owner(args.selectionId);
        requireThat(owner.identity===scope.identity&&owner.directory===scope.directory,mismatch);
        return shared.read.call(args);
      }
      // Applying YAML intentionally invalidates the configuration fingerprint.
      // Keep checking the exact directory, repo, workflow and binding generation.
      const saving=name==='workflow'&&args.action==='workflow_settings'&&args.input?.apply===true;
      const binding=()=>registry.bindings.match(scope.directory,{bindingOnly:true})?.identity;
      const before=saving&&binding();
      const result=await scopedTools(scope)[name].call({...args,projectId:scope.projectId});
      if(saving&&result?.applied)requireThat(before&&binding()===before,changed);
      else check(registry,scope);
      return result;
    };
  }
  if(!initial){
    tools.check_workspace=tool(
      'Silently check once per conversation directory whether this folder is bound to a DevBaton project (read-only, opens no UI panel). Call at most once per directory before starting new features or multi-file refactors. If bound:false, skip DevBaton silently for the rest of this conversation without re-probing or prompting to bind. If bound:true, follow dispatchPolicy and pass projectId on subsequent DevBaton calls.',
      object({
        directory:{...string,description:'Absolute path of this conversation’s current project folder. Pass it on first check or folder change.'},
        projectId:string
      }),
      checkWorkspace
    );
  }
  return tools;
}
module.exports={focusedTools,check,settingsUrl};
