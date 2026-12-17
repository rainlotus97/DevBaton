const fs=require('node:fs');
const path=require('node:path');
const {parseConfig}=require('../server.cjs');
const {workspaceKey}=require('../inbox.cjs');
const {requireThat,writeAtomic}=require('../protocol.cjs');
const {Client}=require('../mcp.cjs');

const defaultFile=path.resolve(__dirname,'../examples/desktop.projects.json');
function projects(filename=process.env.UIFORGE_PROJECTS || defaultFile){
  filename=path.resolve(filename);
  const rows=JSON.parse(fs.readFileSync(filename,'utf8')).projects;
  requireThat(Array.isArray(rows),'需要 projects 列表');
  // The optional self-hosted checkout lives outside the shared registry.
  const self=path.resolve(__dirname,'../../.delivery-state/self/project.json');
  if(filename===defaultFile&&fs.existsSync(self)&&!rows.some(row=>row.id==='devbaton'))rows.push({id:'devbaton',label:'DevBaton',config:self});
  const all=new Map(),configured=new Set();
  for(const row of rows){
    const {id,label}=row;
    requireThat(typeof id==='string' && /^[a-zA-Z][\w-]{0,31}$/.test(id) && !all.has(id),'项目代号必须唯一，使用英文开头，最长 32 位');
    requireThat(typeof label==='string' && label.trim() && label.length<=80,'请指定项目名称');
    const file=path.resolve(path.dirname(filename),row.config);
    requireThat(!configured.has(file),'同一项目配置不能重复注册');
    configured.add(file);
    all.set(id,{id,label,file,example:row.example===true});
  }
  // Separate storage per registry. The bridge and every stdio client see edits immediately.
  const root=filename===defaultFile ? path.resolve(__dirname,'../../.delivery-state/desktop/designs')
    : path.join(path.dirname(filename),'.uiforge-inbox',path.basename(filename));
  const managedFile=path.join(root,'managed-projects.json');
  const managedDir=path.join(root,'workflows');
  // Another desktop/CLI process can register a workflow while this one is running.
  let managedStamp;
  function refreshManaged(){
    const stat=fs.statSync(managedFile,{throwIfNoEntry:false,bigint:true});
    const stamp=stat&&[stat.ino,stat.mtimeNs,stat.size].join('/');
    if(stamp===managedStamp)return;
    const saved=stat?JSON.parse(fs.readFileSync(managedFile,'utf8')):{projects:[]};
    requireThat(Array.isArray(saved.projects),'托管项目清单无效，请检查配置');
    const next=new Map();
    const files=new Set();
    for(const row of saved.projects){
      if(!row||all.has(row.id)&&!all.get(row.id).managed)continue;
      const file=path.resolve(root,row.config);
      if(configured.has(file)||files.has(file)||!fs.existsSync(file))continue;
      requireThat(typeof row.id==='string'&&/^[a-zA-Z][\w-]{0,31}$/.test(row.id),'项目代号无效');
      requireThat(typeof row.label==='string'&&row.label.trim()&&row.label.length<=80,'项目名称无效');
      files.add(file);
      const prev=all.get(row.id);
      next.set(row.id,prev?.file===file&&prev.label===row.label?prev:
        {id:row.id,label:row.label,file,example:false,managed:true});
    }
    for(const [id,row] of all)if(row.managed&&!next.has(id))all.delete(id);
    for(const [id,row] of next)all.set(id,row);
    managedStamp=stamp;
  }
  refreshManaged();
  const designs=require('./collections.cjs').collections(root,all);
  // A closed-and-restored project reuses its data but invalidates old handles.
  // Re-check after asynchronous discovery and before subsequent tool calls.
  const handles=new WeakMap();
  function active(id){
    refreshManaged();
    requireThat(typeof id==='string','请明确指定已注册的 projectId');
    const state=designs.lifecycle(id).get(id);
    requireThat(!state?.removed,'项目已移除，请在回收站恢复后重新打开');
    return state?.generation;
  }
  function pin(project,generation){
    const check=()=>requireThat(active(project.id)===generation,'项目状态已改变，请重新打开');
    check();
    handles.set(project,check);
    for(const key of ['call','schema','setupGithub','setupGithubPush'])if(project[key]){
      const invoke=project[key];
      project[key]=async(...args)=>{ check(); return invoke(...args); };
    }
    return project;
  }
  // No active-project variable. A stale port or changed repository must never receive another project's data.
  async function resolve(id,{identityOnly=false}={}){
    const generation=active(id);
    const row=all.get(id);
    if(!row)return pin(designs.resolve(id),generation);
    requireThat(fs.existsSync(row.file),'尚未初始化项目 '+id);
    const config=parseConfig(row.file);
    const port=config.port??4180;
    requireThat(Number.isInteger(port)&&port>0&&port<=65535,'项目端口有误');
    const base='http://127.0.0.1:'+port;
    const client=new Client(base+'/mcp');
    client.workspaceKey=workspaceKey(config);
    requireThat(!row.key || row.key===client.workspaceKey,'项目绑定已改变，请重新连接桌面服务');
    let info;
    try { info=identityOnly?await client.call('project_info',{identityOnly:true}).catch(()=>client.call('project_info')):await client.call('project_info'); }
    catch {throw new Error(id+' 未启动或项目绑定已变化，请检查工作流和端口');}
    requireThat(info.workspaceKey===client.workspaceKey && info.project===config.project && info.platform===config.platform,'工作流与注册项目不匹配，请更新并重启对应项目');
    // Use paths from our trusted local manifest only, never an MCP response.
    delete info.modelPolicyFile;
    delete info.modelDefaults;
    if(config.modelCenter===true){
      const store=require('../model-store.cjs');
      info.modelPolicyFile=store.policyPath(config);
      info.modelDefaults=store.initialRoles(config);
    }
    row.key=client.workspaceKey;
    return pin({id,label:row.label,info,base,call:client.call.bind(client),
      setupGithub:clientId=>require('../github-auth.cjs').configureClient(config,clientId),
      setupGithubPush:input=>require('../github-auth.cjs').configurePush(config,input),
      async schema(action){
        const entry=(await client.request('tools/list',{})).tools.find(t=>t.name===action);
        requireThat(entry,'当前项目未提供此操作');
        return {action,description:entry.description,inputSchema:entry.inputSchema};
      }},generation);
  }
  async function list(only){
    refreshManaged();
    const workflows=await Promise.all([...all.values()].filter(row=>!only||row.id===only).map(async({id,label,example})=>{
      const meta=example?{id,label,example:true}:{id,label};
      try {
        const {info}=await resolve(id,{identityOnly:true});
        return {...meta,platform:info.platform,binding:info.workspaceKey,online:true,profile:info.profile};
      }catch {return {...meta,online:false};}
    }));
    const states=designs.lifecycle();
    const visible=workflows.filter(row=>!states.get(row.id)?.removed);
    if(only&&all.has(only))return visible;
    return [...visible,...designs.list().filter(row=>!only||row.id===only)];
  }
  const bindings=require('./bindings.cjs').bindings({root,all,designs,refreshManaged});
  const storage=require('./tasks.cjs').tasks(root);
  const tasks={
    call(project,args){
      const check=handles.get(project);
      if(check)check();else active(project.id);
      return storage.call(project,args);
    },
    exportSnapshot(project,taskId){
      const check=handles.get(project);
      if(check)check();else active(project.id);
      return storage.exportSnapshot(project,taskId);
    },
    importSnapshot(project,items,meta){
      const check=handles.get(project);
      if(check)check();else active(project.id);
      return storage.importSnapshot(project,items,meta);
    }
  };
  const isInbox=id=>!all.has(id)&&designs.list().some(item=>item.id===id);
  const aliasFor=file=>{
    refreshManaged();
    const id=[...all.values()].find(row=>row.file===path.resolve(file))?.id;
    return id&&!designs.lifecycle(id).get(id)?.removed?id:undefined;
  };
  function registerManaged({id,label,file}){
    refreshManaged();
    requireThat(typeof id==='string'&&/^[a-zA-Z][\w-]{0,31}$/.test(id),'项目代号必须唯一，使用英文开头，最长 32 位');
    requireThat(typeof label==='string'&&label.trim()&&label.length<=80,'请指定项目名称');
    const resolved=path.resolve(file);
    requireThat(fs.existsSync(resolved),'托管项目配置文件不存在');
    requireThat(!all.has(id)&&![...all.values()].some(row=>row.file===resolved),'项目代号或配置文件已存在');
    const current=fs.existsSync(managedFile)?JSON.parse(fs.readFileSync(managedFile,'utf8')):{projects:[]};
    const next={projects:[...(current.projects||[]).filter(p=>p.id!==id),{id,label:label.trim(),config:path.relative(root,resolved)||resolved}]};
    const cfg=parseConfig(resolved);
    writeAtomic(managedFile,JSON.stringify(next,null,2)+'\n');
    try {
      refreshManaged();
      if(cfg.repo)bindings.set({directory:cfg.repo,projectId:id});
    } catch(error) {
      writeAtomic(managedFile,JSON.stringify(current,null,2)+'\n');
      refreshManaged();
      throw error;
    }
    return {id,label:label.trim(),file:resolved,repo:cfg.repo};
  }
  function registeredConfigs(){
    refreshManaged();
    const list=[];
    for(const row of all.values()){
      try{list.push({id:row.id,...parseConfig(row.file)});}catch{}
    }
    return list;
  }
  const scope=require('node:crypto').createHash('sha256').update(filename).digest('hex').slice(0,16);
  return {scope,root,managedDir,list,resolve,manage:designs.manage,recycle:designs.recycle,bindings,isInbox,aliasFor,tasks,registerManaged,registeredConfigs};
}
module.exports={projects,defaultFile};
