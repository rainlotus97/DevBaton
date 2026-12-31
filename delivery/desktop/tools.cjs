const fs = require('node:fs');
const path = require('node:path');
const {object,string,integer,record,tool}=require('../mcp.cjs');
const {requireThat}=require('../protocol.cjs');
const {INBOX}=require('../inbox.cjs');
const array=items=>({type:'array',items});
const projectId=string;
const scope={projectId,briefId:string,version:integer};

function resolveWorkspaceFiles(repoRoot, filePaths = []) {
  if (!Array.isArray(filePaths) || !filePaths.length) return [];
  requireThat(repoRoot && fs.existsSync(repoRoot), '当前项目未绑定本地工作区目录，无法按路径读取文件');
  const rootReal = fs.realpathSync(repoRoot);
  const out = [];
  let total = 0;
  for (const raw of filePaths) {
    requireThat(typeof raw === 'string' && raw.trim(), '文件路径无效');
    const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootReal, raw);
    let real;
    try { real = fs.realpathSync(resolved); } catch { throw Error(`文件不存在或不可读: ${raw}`); }
    requireThat(real === rootReal || real.startsWith(rootReal + path.sep), `禁止读取工作区外的文件: ${raw}`);
    const stat = fs.statSync(real);
    requireThat(stat.isFile(), `目标不是文件: ${raw}`);
    total += stat.size;
    requireThat(total <= 15 * 1024 * 1024, '工作区附件合计不能超过 15 MiB');
    out.push({ name: path.basename(real), base64: fs.readFileSync(real).toString('base64') });
  }
  return out;
}
function summary(item,projectId){
  return {projectId,briefId:item.briefId,version:item.version,title:item.title,draftId:item.draftId,...(item.local?{local:true}:{}),
    proposed:!!item.proposed,decisions:item.decisions||[],openQuestions:item.openQuestions||[],
    ...(item.createdAt&&{createdAt:item.createdAt}),...(item.updatedAt&&{updatedAt:item.updatedAt})};
}
function workspaceTools(registry){
  const scoped=(description,fields,required,callback)=>tool(description,object({projectId,...fields},['projectId',...required]),
    async({projectId,...args})=>callback(await registry.resolve(projectId),args));
  const tools={
    task:require('./task-tool.cjs').taskTool(scoped,registry),
    open_workspace:tool('打开 DevBaton 工作台或列出可用项目 / Open DevBaton workspace or list available projects.',
      object({projectId,collection:string}),async args=>{
        const projects=(await registry.list()).map(({binding,...project})=>binding?{...project,boundWorkspace:true}:project);
        if(args.projectId)requireThat(projects.some(p=>p.id===args.projectId),'未知项目');
        return {projects,...(registry.scope&&{scope:registry.scope}),...args};
      }),
    design_catalog:scoped('列出设计稿 SVG/IR 编号或历史需求 / List SVG/IR IDs or resume a brief in this project (query, collection, briefQuery).',
      {query:string,collection:string,offset:integer,limit:integer,briefQuery:string},[],async(p,{briefQuery='',...args})=>{
        const [catalog,history]=await Promise.all([p.call('inbox_list',args),p.call('list_briefs')]);
        return {projectId:p.id,...catalog,briefs:history.briefs.filter(b=>(b.id+' '+b.title).toLowerCase().includes(briefQuery.toLowerCase())).slice(0,16)};
      }),
    design_preview:scoped('Card preview only. Do not send images to the language model.',{id:string},['id'],(p,args)=>p.call('inbox_preview',args)),
    design_manage:scoped('Organize selected SVGs. Move to collection, rename one item, or remove from the inbox only after explicit user confirmation. Stored briefs are preserved.',
      {ids:array(string),collection:string,name:string,remove:{type:'boolean'}},['ids'],(p,args)=>p.call('inbox_manage',args)),
    compose_brief:scoped('整理需求说明、文档与设计稿为新讨论 / Pin notes, documents and SVGs as a new brief (use local:true for standalone inbox). Pass filePaths for workspace files to avoid base64 in chat.',
      {local:{type:'boolean'},targetProjectId:string,note:string,files:array(record),filePaths:array(string),collection:string,designs:array(object({id:string,use:{type:'string',enum:['auto','page','component','existing']}},['id'])),references:array(record)},[],
      async(p,{local=false,targetProjectId,note='',files=[],filePaths=[],collection,designs,references=[]})=>{
        const mounted=resolveWorkspaceFiles(p.info?.repo||p.info?.root,filePaths);
        files=[...(files||[]),...mounted];
        requireThat(typeof local==='boolean'&&(!local||(p.info?.profile==='inbox'&&targetProjectId===undefined)),
          '仅独立项目可保存本地需求，请勿同时指定目标工作流');
        if(collection){
          requireThat(!designs,'按组收集时请省略 designs，或只传具体编号');
          const rows=await p.call('inbox_list',{collection,limit:64});
          requireThat(rows.total>0 && rows.total<=64,'收集组为空或超过 64 张，请选择具体编号');
          designs=rows.items;
        }
        requireThat((designs||[]).every(d=>!d.use||['auto','page','existing','component'].includes(d.use)),'请检查设计用途');
        guardRefs(references);
        requireThat(files.length+(designs?.length||0)<=64,'资料合计不能超过 64 份');
        let target=p;
        if(local){
          requireThat(!references.length,'本地需求请直接添加文档或选择本项目设计稿');
        }else if(p.info?.profile==='inbox'){
          requireThat(targetProjectId && designs?.length,'请选择设计和目标工作流 targetProjectId');
          requireThat(!references.length,'请在目标工作流中补充项目引用');
          target=await registry.resolve(targetProjectId);
          requireThat(target.info?.profile!=='inbox','目标需为已连接仓库的工作流项目');
          // Check every selected ID against the source first. Unselected artwork stays in the collection.
          const rows=[];
          for(const {id,use} of designs){
            const result=await p.call('inbox_list',{query:id,limit:64});
            const row=result.items.find(item=>item.id===id);
            requireThat(row,'选择的设计已移除，请刷新后重试');
            rows.push({...row,use});
          }
          designs=[];
          for(const {name,id,collection,use} of rows){
            const {svg}=await p.call('inbox_preview',{id});
            const imported=await target.call('inbox_add',{name,collection,svg});
            designs.push({id:imported.id,use});
          }
        } else requireThat(!targetProjectId||targetProjectId===p.id,'工作流项目不可跨仓库引用设计');
        const selected=(designs||[]).map(({id,use})=>({bundleId:INBOX,itemId:id,use}));
        const item=await target.call('create_brief',{input:{note,files,designs:selected,references}});
        return {...summary(item,target.id),sources:item.original.sources.map(({id,name,type})=>({id,name,type}))};
      }),
    design_context:scoped('Read the latest planning inputs, confirmed decisions, open questions, reference index, rules and plan. Pass version to reject stale reads.',
      {briefId:string,version:integer,overview:{type:'boolean'}},['briefId'],async(p,{overview,...args})=>{
        if(overview){
          const [item,{planners}]=await Promise.all([p.call('get_brief',{briefId:args.briefId,summaryOnly:true}),p.call('list_briefs')]);
          requireThat(args.version===undefined||args.version===item.version,'讨论内容已变化');
          const plan=item.plan;
          return {...summary(item,p.id),busy:!!item.busy,planners,error:item.error,adopted:item.adoptedVersion===item.version,
            draftVersion:item.draftVersion,note:item.original.note,reply:item.messages.at(-1)?.text,
            sources:item.original.sources.map(({name,type})=>({name,type})),
            plan:plan&&{title:plan.title,baseSha:plan.baseSha,behaviors:plan.behaviors,
              tasks:plan.tasks.map(({id,title,paths,dependsOn,execution,agent})=>({id,title,paths,dependsOn,execution,agent})),
              cases:plan.cases.map(({id,expected,owner,steps,precondition,title,projectCaseSource})=>({
                id,title,precondition,expected,owner,reused:!!projectCaseSource,steps:steps?.map(require('../export-xlsx.cjs').formatStep)
              }))}};
        }
        const version=args.version??(await p.call('get_brief',{briefId:args.briefId})).version;
        const context=await p.call('brief_context',{...args,version});
        for(const source of context.sources)if(source.more)source.more='read_reference';
        if(context.history)context.history={tool:'read_reference',name:'messages'};
        // Only rewrite server-generated pointers, never the user's original text.
        for(const row of [context.note,context.messages,context.pathsIndex,context.controlsIndex,...(context.library||[]),
          ...Object.values(context.plan?.index||{}),context.plan?.openapi,
          ...['tasks','behaviors','cases'].flatMap(name=>context.plan?.[name]||[])])
          if(row?.more?.tool==='read_brief_section')row.more.tool='read_reference';
        return {projectId:p.id,...context};
      }),
    find_reference:scoped('Search project assets, work, document, task, case or ir (parent is a design ref). Use returned ref in references.',
      {briefId:string,version:integer,query:string,kind:string,parent:record,limit:integer},[],(p,args)=>{
        if(args.parent)guardRefs([{...args.parent,kind:'design'}]);
        return p.call('search_brief_resources',{...args,projectOnly:true});
      }),
    read_reference:scoped('sourceId reads document or design rows. Optional design detail: image (PNG), summary, region/crop (+node), delta (+compareSourceId), metrics, ir/svg/starter. Otherwise name + rowId. Continue at next offset.',
      {briefId:string,version:integer,sourceId:string,name:string,rowId:string,offset:integer,detail:string,node:string,compareSourceId:string},['briefId','version'],
      (p,{sourceId,briefId,version,offset,...args})=>sourceId?p.call('read_brief_source',{briefId,version,sourceId,offset,...args}):p.call('read_brief_section',{briefId,version,offset,...args})),
    design_turn:scoped('Append a user turn. Pass answered with exact resolved questions from this version to remove only those. Pass decisions only to replace the complete confirmed list after explicit user confirmation. Use references, files, or workspace filePaths to supplement.',
      {...scope,message:string,agent:string,answered:array(string),decisions:array(string),references:array(record),files:array(record),filePaths:array(string)},['briefId','version','message'],
      async(p,args)=>{
        guardRefs(args.references||[]);
        const mounted=resolveWorkspaceFiles(p.info?.repo||p.info?.root,args.filePaths);
        const nextArgs={...args,files:[...(args.files||[]),...mounted]};
        delete nextArgs.filePaths;
        return summary(await p.call('brief_turn',nextArgs),p.id);
      }),
    propose_plan:scoped('Return {message,openQuestions?,plan?} or {message,openQuestions?,changes?} per design_context. Never auto-adopt. Optional usage only for this reply, never estimate or send session totals.',
      {...scope,reply:record,usage:require('../usage.cjs').desktopSchema},['briefId','version','reply'],(p,args)=>p.call('answer_brief',{...args,compact:true})),
    adopt_plan:scoped('Only after explicit human adoption. Saves editable draft. Does not start or publish.',
      scope,['briefId','version'],async(p,args)=>{
        const result=await p.call('adopt_plan',args);
        return {projectId:p.id,draftId:result.draftId,version:result.draftVersion,briefVersion:result.briefVersion,title:result.draft.title,
          ...(result.createdAt&&{createdAt:result.createdAt}),...(result.updatedAt&&{updatedAt:result.updatedAt})};
      }),
    workflow:scoped('执行当前项目的工作流操作（CLI 轨 approve_and_start 或当前会话轨 start_session_run / record_session_task / submit_session_candidate 等） / Run workflow actions in the same project (CLI track approve_and_start or session track start_session_run / record_session_task / submit_session_candidate; set describe=true for schema). On task completion supply usage only when known for this task, never chat totals.',
      {action:{type:'string',enum:actions},describe:{type:'boolean'},input:record},['action'],(p,{action,input={},describe})=>{
        requireThat(actions.includes(action),'未支持的工作流操作');
        requireThat(p.info?.profile!=='inbox','设计项目未连接工作流');
        if(action==='revoke_merge'&&!describe){
          const config=registry.registeredConfigs?.().find(c=>c.id===p.id);
          requireThat(!registry.previewProject&&!p.preview&&p.info?.profile==='delivery'&&
            !config?.readOnly&&!p.info.readOnly,'预览或只读项目不能撤回合入授权');
        }
        return describe?p.schema(action):p.call(action,input);
      }),
    setup_project:tool('预览本地 Git 接入。如返回 migration，用户确认后带 migrationDigest 和 apply:true 复制资产并保留原件 / Auto-detect a local Git repository and onboard into DevBaton without YAML.',
      object({
        directory:string,id:string,label:string,initializedInbox:{type:'boolean'},migrationDigest:string,prUrl:string,repository:string,target:string,
        profile:{type:'string',enum:['local','delivery']},apply:{type:'boolean'},start:{type:'boolean'}
      },['directory']),
      args=>require('../project-auto.cjs').onboardProject(registry,args.initializedInbox?
        {...args,sourceProjectId:registry.bindings.initializedInbox(args.directory)}:args)),
    handoff:scoped('跨设备任务与代码交接（文件导出导入 / 局域网点对点接力 / 回滚） / Cross-device task and code handoff (file export/import, LAN P2P transfer, rollback).',
      {
        action:{type:'string',enum:['inspect','export_file','import_file','share_lan','pull_lan','rollback','list']},
        mode:{type:'string',enum:['completed','in_progress']},
        taskId:string,
        directory:string,
        file:string,
        url:string,
        code:string,
        handoffId:string,
        note:string,
        backupAndOverwrite:{type:'boolean'},
        allowSensitive:{type:'boolean'}
      },['action'],async(p,args)=>{
        const handoff=require('./handoff.cjs');
        const lan=require('./handoff-lan.cjs');
        const store=registry.root?handoff.handoffStore(registry.root):null;
        const repoDir=args.directory||p.info?.repo;
        if(args.action==='list')return store?store.list():{imports:[],exports:[]};
        requireThat(typeof repoDir==='string'&&repoDir,'当前项目未关联本地仓库目录，请提供 directory');
        if(args.action==='inspect')return handoff.inspectRepoForHandoff(repoDir);
        if(args.action==='rollback')return handoff.rollbackHandoff(repoDir,args.handoffId);
        if(args.action==='export_file'){
          const taskItems=registry.tasks?.exportSnapshot?registry.tasks.exportSnapshot(p,args.taskId):[];
          const res=await handoff.createHandoffPackage({
            repoDir,outFile:args.file,mode:args.mode||'in_progress',
            taskState:{tasks:taskItems},allowSensitive:args.allowSensitive===true,note:args.note||''
          });
          if(store)store.recordExport({
            handoffId:res.handoffId,owner:res.manifest.originIdentity,taskId:args.taskId||null,
            originIdentity:res.manifest.originIdentity,branch:res.manifest.branch,
            headSha:res.manifest.headSha,mode:res.manifest.mode
          });
          return res;
        }
        if(args.action==='import_file'){
          const res=await handoff.applyHandoffPackage({
            repoDir,packageFile:args.file,backupAndOverwrite:args.backupAndOverwrite===true,handoffStore:store
          });
          const importedTasks=res.state?.taskState?.tasks?.length&&registry.tasks?.importSnapshot
            ?registry.tasks.importSnapshot(p,res.state.taskState.tasks,{handoffId:res.handoffId,mode:res.mode,sourceDevice:res.state.sourceDevice,note:res.state.note})
            :[];
          return {...res,importedTasks};
        }
        if(args.action==='share_lan'){
          const taskItems=registry.tasks?.exportSnapshot?registry.tasks.exportSnapshot(p,args.taskId):[];
          return lan.startLanHandoffServer({
            repoDir,mode:args.mode||'in_progress',taskState:{tasks:taskItems},
            allowSensitive:args.allowSensitive===true,note:args.note||'',handoffStore:store
          });
        }
        if(args.action==='pull_lan'){
          const res=await lan.pullFromLanPeer({
            url:args.url,code:args.code,repoDir,
            backupAndOverwrite:args.backupAndOverwrite===true,handoffStore:store
          });
          const importedTasks=res.state?.taskState?.tasks?.length&&registry.tasks?.importSnapshot
            ?registry.tasks.importSnapshot(p,res.state.taskState.tasks,{handoffId:res.handoffId,mode:res.mode,sourceDevice:res.state.sourceDevice,note:res.state.note})
            :[];
          return {...res,importedTasks};
        }
        throw new Error('不支持的交接操作');
      })
  };
  return tools;
}
const {actions}=require('../core/contract.cjs');
function guardRefs(refs) {
  for(const ref of refs) if(['design','ir'].includes(ref.kind) || ref.bundleId!=null) {
    requireThat(ref.sourceId || ref.bundleId===INBOX,'只能引用所选项目的设计');
  }
}
module.exports={workspaceTools};
