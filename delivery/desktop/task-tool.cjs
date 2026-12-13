// A standalone ticket is useful even without a repository or a requirements
// discussion. Only an explicit draft request crosses into a registered runner.
const {string,integer,record,object}=require('../mcp.cjs');
const {VERSION,requireThat}=require('../protocol.cjs');
const {validateBaseline}=require('../requirements.cjs');
const {INBOX}=require('../inbox.cjs');

const array=items=>({type:'array',items});
const choice=(...values)=>({type:'string',enum:values});
const fields={
  action:choice('create','list','get','update','draft'),
  kind:choice('task','ui','bug','tech'),note:string,expected:string,
  briefId:string,briefVersion:integer,dependsOn:array(string),
  designs:array(object({id:string,use:choice('auto','page','component','existing')},['id'])),
  taskId:string,version:integer,status:choice('open','doing','verify','done'),
  message:string,requestId:string,query:string,limit:integer,
  paths:array(string),cases:array(record),ui:record,api:record,openapi:record
};
const linking=new Set();

async function createDraft(project,task,args){
  const {taskId,version,title,note,expected,kind,designs}=task;
  const {paths,cases,api,openapi}=args;
  requireThat(Object.keys(args).every(key=>['action','taskId','version','paths','cases','ui','api','openapi'].includes(key)),
    '生成草案只需指定任务版本、写入范围、验收用例及可选的 UI 和 API 约定');
  requireThat(version===args.version,'任务已更新，请先读取最新版本');
  requireThat(!task.draftId,'已有交付草案，请继续使用 '+task.draftId);
  requireThat(!task.dependsOn?.length,'有前置任务，请在同一份需求草案中编排依赖后再执行');
  requireThat(task.status!=='done','任务已完成，请先明确重新打开任务');
  const {project:name,platform,baseSha,profile}=project.info;
  requireThat(profile!=='inbox','独立设计项目可跟踪任务，自动交付需在已接入仓库的项目中创建任务');
  requireThat(paths?.length&&cases?.length,'请指定允许修改的 paths 和可验证的 cases');
  const ui=args.ui ? {...args.ui} : {kind:kind==='ui'||designs.length?'component':'none'};
  requireThat(!designs.length || ui.kind!=='none','选用了设计稿，请确认组件或页面范围');
  const baseline={
    version:VERSION,project:name,platform,baseSha,title:taskId+' · '+title,
    sourceTask:{taskId,version,kind},
    tasks:[{id:taskId,title,paths,behaviors:['change'],dependsOn:[]}],
    behaviors:[{id:'change',requirement:note.trim()||title,flow:expected.trim()||cases.map(c=>c.expected).join(' / '),
      ui,api:api||{decision:'none'},cases:cases.map(c=>c.id)}],
    cases:cases.map(c=>({...c,owner:taskId})),
    ...(openapi?{openapi}:{}),components:[]
  };
  // Recover a completed remote write if the bridge was interrupted before
  // recording the link locally. Never bind by title alone.
  const index=await project.call('list_drafts');
  for(const row of index.drafts.filter(r=>r.title===baseline.title)){
    const first=await project.call('get_draft',{draftId:row.id,version:1});
    if(first.draft.sourceTask?.taskId===taskId){
      requireThat(first.draft.sourceTask.version===version,'该任务已有其他版本的草案，请核对 '+row.id);
      return first.draftId;
    }
  }
  const bindings=[];
  for(const design of designs){
    const part=await project.call('import_component',{bundleId:INBOX,itemId:design.id});
    const id='ui'+(bindings.length+1);
    baseline.components.push({id,name:part.manifest.name,ref:part.ref,use:design.use});
    bindings.push({instance:id,node:part.rootId,event:'render'});
  }
  if(bindings.length)ui.bindings=bindings;
  validateBaseline(baseline);
  const saved=await project.call('create_draft',{draft:baseline});
  return saved.draftId;
}

function taskTool(scoped,registry){
  return scoped('Track one change with action create, note or design IDs. When splitting a requirement, include briefId and briefVersion, then dependsOn with earlier task IDs in that brief. list or get by taskId. update requires version, include evidence in message for done. Only on request, draft with version, paths and executable cases creates one linked draft, without approval or execution.',
    fields,['action'],async(project,args)=>{
      const store=registry.tasks;
      requireThat(store&&fields.action.enum.includes(args.action),'请检查任务操作');
      const {action,taskId}=args;
      let meta;
      if(action==='create'&&args.briefId!==undefined){
        const {briefs}=await project.call('list_briefs');
        const brief=briefs.find(b=>b.id===args.briefId&&b.version===args.briefVersion);
        requireThat(brief,'需求不在当前项目或版本已更新，请重新核对');
        let briefCreatedAt=brief.createdAt;
        if(!briefCreatedAt){
          try{briefCreatedAt=(await project.call('get_brief',{briefId:args.briefId})).createdAt;}catch{}
        }
        if(briefCreatedAt)meta={briefCreatedAt};
      }
      if(action==='create'&&args.designs?.length){
        requireThat(args.designs.length<=64,'最多选择 64 张设计稿');
        for(const design of args.designs){
          requireThat(/^S-[a-f0-9]{10}$/.test(design.id),'设计稿编号无效');
          const {items}=await project.call('inbox_list',{query:design.id,limit:64});
          const row=items.find(item=>item.id===design.id);
          requireThat(row,'当前项目中找不到设计稿 '+design.id);
          design.name=row.name;
        }
      }
      const key=JSON.stringify([project.id,project.info.workspaceKey,taskId]);
      if(action==='update'||action==='draft')requireThat(!linking.has(key),'正在关联交付草案，请稍后刷新');
      if(action==='draft'){
        linking.add(key);
        try{
          const task=store.call(project,{action:'get',taskId});
          const draftId=await createDraft(project,task,args);
          return store.call(project,{action:'link',taskId,version:task.version,draftId});
        }finally{linking.delete(key)}
      }
      const result=store.call(project,args,meta);
      if(action==='get'&&result.draftId){
        try{
          const {runs}=await project.call('list_runs');
          result.runs=runs.filter(r=>r.draftId===result.draftId).slice(0,5)
            .map(({id,phase,draftVersion,candidateSha})=>({id,phase,draftVersion,candidateSha}));
        }catch{result.runsUnavailable=true}
      }
      return result;
    });
}
module.exports={taskTool};
