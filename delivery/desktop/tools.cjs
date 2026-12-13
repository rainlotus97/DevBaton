const {object,string,integer,record,tool}=require('../mcp.cjs');
const {requireThat}=require('../protocol.cjs');
const {INBOX}=require('../inbox.cjs');
const array=items=>({type:'array',items});
const projectId=string;
const scope={projectId,briefId:string,version:integer};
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
    open_workspace:tool('Open the DevBaton selection card or list available project aliases. Each window chooses its own project.',
      object({projectId,collection:string}),async args=>{
        const projects=(await registry.list()).map(({binding,...project})=>project);
        if(args.projectId)requireThat(projects.some(p=>p.id===args.projectId),'未知项目');
        return {projects,...(registry.scope&&{scope:registry.scope}),...args};
      }),
    design_catalog:scoped('List SVG/IR IDs or resume a brief in this project. Query by design name, collection or S- ID. Use briefQuery to search all past discussions.',
      {query:string,collection:string,offset:integer,limit:integer,briefQuery:string},[],async(p,{briefQuery='',...args})=>{
        const [catalog,history]=await Promise.all([p.call('inbox_list',args),p.call('list_briefs')]);
        return {projectId:p.id,...catalog,briefs:history.briefs.filter(b=>(b.id+' '+b.title).toLowerCase().includes(briefQuery.toLowerCase())).slice(0,16)};
      }),
    design_preview:scoped('Card preview only. Do not send images to the language model.',{id:string},['id'],(p,args)=>p.call('inbox_preview',args)),
    design_manage:scoped('Organize selected SVGs. Move to collection, rename one item, or remove from the inbox only after explicit user confirmation. Stored briefs are preserved.',
      {ids:array(string),collection:string,name:string,remove:{type:'boolean'}},['ids'],(p,args)=>p.call('inbox_manage',args)),
    compose_brief:scoped('Pin notes, documents and selected SVGs as a new discussion. In a standalone project use local:true for inputs only, or targetProjectId to import selected SVGs into a connected workflow and build IR. No model or delivery starts. For later edits use design_turn.',
      {local:{type:'boolean'},targetProjectId:string,note:string,files:array(record),collection:string,designs:array(object({id:string,use:{type:'string',enum:['auto','page','component','existing']}},['id'])),references:array(record)},[],
      async(p,{local=false,targetProjectId,note='',files=[],collection,designs,references=[]})=>{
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
      {briefId:string,version:integer},['briefId'],async(p,args)=>{
        const version=args.version??(await p.call('get_brief',{briefId:args.briefId})).version;
        const context=await p.call('brief_context',{...args,version});
        for(const source of context.sources)if(source.more)source.more='read_reference';
        if(context.history)context.history={tool:'read_reference',name:'messages'};
        // Only rewrite server-generated pointers, never the user's original text.
        for(const row of [context.note,context.messages,...(context.library||[]),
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
    read_reference:scoped('Follow more pointers in design_context. Use sourceId for design or document, otherwise name + rowId for read_brief_section. Optional offset.',
      {briefId:string,version:integer,sourceId:string,name:string,rowId:string,offset:integer},['briefId','version'],
      (p,{sourceId,briefId,version,offset,...args})=>sourceId?p.call('read_brief_source',{briefId,version,sourceId,offset}):p.call('read_brief_section',{briefId,version,offset,...args})),
    design_turn:scoped('Append a user turn. Pass answered with exact resolved questions from this version to remove only those. Pass decisions only to replace the complete confirmed list after explicit user confirmation. Use references or files to supplement. No nested model.',
      {...scope,message:string,answered:array(string),decisions:array(string),references:array(record),files:array(record)},['briefId','version','message'],
      async(p,args)=>{
        guardRefs(args.references||[]);
        return summary(await p.call('brief_turn',args),p.id);
      }),
    propose_plan:scoped('Return {message,openQuestions?,plan?} or {message,openQuestions?,changes?} per design_context. Never auto-adopt.',
      {...scope,reply:record},['briefId','version','reply'],(p,args)=>p.call('answer_brief',{...args,compact:true})),
    adopt_plan:scoped('Only after explicit human adoption. Saves editable draft. Does not start or publish.',
      scope,['briefId','version'],async(p,args)=>{
        const result=await p.call('adopt_plan',args);
        return {projectId:p.id,draftId:result.draftId,version:result.draftVersion,title:result.draft.title,
          ...(result.createdAt&&{createdAt:result.createdAt}),...(result.updatedAt&&{updatedAt:result.updatedAt})};
      }),
    workflow:scoped('Continue in the same project. Set describe=true to fetch just one action schema before using input. Always validate before requesting human approval. Never approve or publish for the user.',
      {action:{type:'string',enum:actions},describe:{type:'boolean'},input:record},['action'],(p,{action,input={},describe})=>{
        requireThat(actions.includes(action),'未支持的工作流操作');
        requireThat(p.info?.profile!=='inbox','设计项目未连接工作流');
        return describe?p.schema(action):p.call(action,input);
      }),
    setup_project:tool('Auto-detect a local Git repository and onboard it into DevBaton without manually writing YAML. Omit apply or set apply:false to preview detection first; set apply:true (and optional start:true) to register and bind the directory.',
      object({
        directory:string,id:string,label:string,prUrl:string,repository:string,target:string,
        profile:{type:'string',enum:['local','delivery']},apply:{type:'boolean'},start:{type:'boolean'}
      },['directory']),
      args=>require('../project-auto.cjs').onboardProject(registry,args))
  };
  return tools;
}
const actions=['pending_work','close_run','configure_git_pr','merge_pr','github_merge','verify_local_repair','observe_run','repair_review','release_preview','project_info','get_page_cases','get_test_ids','extend_budget','read_run_artifact','retest_candidate','list_drafts','get_draft','validate_draft','test_draft','approve_and_start','run_brief','run_status','list_runs','pause_run','resume_run','schedule_task','reassign','stop_attempt','acceptance_packet','request_changes','start_preview','stop_preview','accept_candidate'];
function guardRefs(refs) {
  for(const ref of refs) if(['design','ir'].includes(ref.kind) || ref.bundleId!=null) {
    requireThat(ref.sourceId || ref.bundleId===INBOX,'只能引用所选项目的设计');
  }
}
module.exports={workspaceTools};
