'use strict';
// Input records for the isolated workbench. No rendered status, page state,
// expected labels or assertions are injected into the browser. Mutations are
// explicit so background polling, retries and extra clients cannot cause them.
const {createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');

function seedDiscussion(root,project){
  const {openSessions}=require('../delivery/studio/sessions.cjs');
  const sessions=openSessions({project,state:root,repo:root});
  sessions.close();
  // Import a historical session with its archived identifier, in the fresh
  // pilot database only. Normal sessions are assigned random IDs on creation.
  const hash=createHash('sha256').update(JSON.stringify([project,fs.realpathSync(root)])).digest('hex');
  const db=require('../delivery/jobs.cjs').database(path.join(root,'studio',hash),'sessions');
  try{
    const row={id:'S28',title:'列表选择与筛选',engine:'codex',version:1,status:'idle',refs:{},fileIds:[],seq:0,
      draft:'刷新后保留当前项目已选择的任务和筛选条件。',updatedAt:Date.now()};
    db.prepare('INSERT INTO sessions(id,body,updated) VALUES(?,?,?)').run(row.id,JSON.stringify(row),row.updatedAt);
  }finally{db.close()}
}
function factoryScene(name,project){
  const runs={},tickets=[],draftId='draft-selection';
  const ticket=(taskId,title,status='todo')=>({taskId,title,status,version:1,designs:[],history:[]});
  const second=[ticket('B','另一个项目的同步任务','doing')];
  const task=(id,title,dependsOn=[])=>({id,title,kind:'feature',dependsOn,agent:'dev',execution:{mode:'manual'},paths:[],behaviors:[]});
  const create=(id,tasks,states,extra={})=>{
    const run={id,title:'看板状态恢复',project,profile:'local',platform:'web',phase:'develop',round:1,draftId,draftVersion:1,
      jobs:{},events:[],evidence:[],order:tasks.map(t=>t.id),tasks,
      units:Object.fromEntries(tasks.map(t=>[t.id,{state:states[t.id]||'READY',attempts:[],agent:'dev'}])),...extra};
    runs[id]=run;
    return run;
  };
  let apply;
  switch(name){
    case 'C65':
    case 'C66':
      tickets.push(ticket('A','保存筛选条件','doing'),ticket('B','恢复当前选择','doing'));
      if(name==='C66')apply=()=>tickets.splice(tickets.findIndex(t=>t.taskId==='B'),1);
      break;
    case 'C01':
    case 'C62':
      for(const round of [2,1]){
        const sha=String(round).repeat(40);
        create('pass-'+round,[task('T02','恢复任务选择')],{T02:'PASS'},{round,phase:'complete',draftVersion:round,
          candidateSha:sha,pr:{number:85+round},deployment:{build:round===1?'441':'443',sourceSha:sha,commit:'a'.repeat(40)},
          updatedAt:'2026-01-0'+round+'T12:00:00Z'});
      }
      break;
    case 'C02':
      create('imported',[task('legacy','迁移旧任务')],{legacy:'RUNNING'});
      break;
    case 'C10':
    case 'C12':{
      const tasks=[task('A','持久化筛选器'),task('B','解析任务标识'),task('C','恢复工作区',['A','B'])];
      if(name==='C12')tasks.push(task('D','修复快捷键'),task('E','补充界面用例'),task('F','更新归档说明'));
      const run=create('join',tasks,{A:'PASS',...(name==='C10'?{B:'RUNNING'}:{B:'FAIL',D:'RUNNING'})});
      if(name==='C10')apply=()=>{run.units.B.state='PASS'};
      break;
    }
    case 'C17':{
      const run=create('pipeline',[task('B','读取任务列表'),task('A','恢复选择',['B'])],{B:'RUNNING'});
      apply=()=>{run.units.B.state='PASS';run.units.A.state='RUNNING'};
      break;
    }
    case 'C11':
    case 'C13':
    case 'C63':{
      const topics=['读取项目','恢复选择','打开任务','保存过滤','导入历史','同步会话','校验配置','切换主题','打开预览','检查环境','处理重试','关闭会话'];
      const total=name==='C11'?4:name==='C13'?12:6;
      tickets.push(ticket('K','修复列表回显','doing'),...topics.slice(0,total).map((title,i)=>ticket(name==='C13'?'P'+i:String.fromCharCode(65+i),title)));
      break;
    }
    default:throw Error('Unknown factory scene: '+name);
  }
  return {
    runs,
    seed(root){if(name==='C62'||name==='C01')seedDiscussion(root,project)},
    advance(){
      if(!apply)throw Error('No pending event for '+name);
      apply();apply=undefined;
    },
    handlers:{
      get_draft(args){
        const current=runs['pass-2'];
        if(!current||args.draftId!==draftId)throw Error('Unknown pilot draft');
        return {draftId,draftVersion:2,draft:{title:current.title,project,origin:{briefId:'R28'},tasks:current.tasks,behaviors:[],cases:[]}};
      },
      get_brief({briefId}){
        if(briefId!=='R28'||!runs['pass-2'])throw Error('Unknown pilot brief');
        return {briefId,version:1,draftId,original:{discussion:{id:'S28'}}};
      }
    },
    task(id,{action,taskId}){
      const items=id===project?tickets:second;
      if(action==='list')return {items,total:items.length};
      const item=items.find(t=>t.taskId===taskId);
      if(action==='get'&&item)return item;
      throw Error('Unknown pilot task or unsupported edit');
    }
  };
}
module.exports={factoryScene};
