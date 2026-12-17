'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {revisionFor,requireThat,id}=require('../protocol.cjs');

// Hide completed records without deleting immutable run receipts or task edges.
async function archive(registry,{projectId,action,type,key,owner}) {
  const project=await registry.resolve(projectId,{identityOnly:true});
  const binding=revisionFor([projectId,project.info.workspaceKey]);
  requireThat(registry.root && project.info.workspaceKey,'无法核对本机项目');
  requireThat(['list','hide','restore'].includes(action),'未知归档操作');
  if(action!=='list'){
    requireThat(owner===binding,'项目绑定已改变，请刷新');
    id(key,'archive');
    requireThat(['run','ticket'].includes(type),'请核对记录类型');
    if(action==='hide'){
      if(type==='run'){
        const run=await project.call('run_status',{runId:key});
        requireThat(run?.id===key && run.phase==='complete' && !Object.keys(run.jobs||{}).length,'仅可移除已结束的运行');
      }else{
        const item=await registry.tasks.call(project,{action:'get',taskId:key});
        requireThat(item?.taskId===key && item.status==='done','仅可移除已完成的任务');
      }
    }
  }
  fs.mkdirSync(registry.root,{recursive:true});
  const db=new DatabaseSync(path.join(registry.root,'projects.sqlite'));
  try{
    db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS hidden_archive(owner TEXT, item TEXT, PRIMARY KEY(owner,item))');
    if(action==='hide')db.prepare('INSERT OR IGNORE INTO hidden_archive VALUES(?,?)').run(binding,type+':'+key);
    if(action==='restore')db.prepare('DELETE FROM hidden_archive WHERE owner=? AND item=?').run(binding,type+':'+key);
    return {owner:binding,hidden:db.prepare('SELECT item FROM hidden_archive WHERE owner=? ORDER BY rowid DESC').all(binding).map(r=>r.item)};
  }finally{db.close();}
}

// All databases are owned by the same registry. Never follow any project path,
// working directory, file path from a manifest, or symbolic link to delete data.
function attachStores(db,root,registered){
  for(const name of registered?['bindings']:['bindings','tasks']){
    const file=path.join(root,name+'.sqlite');
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat)continue;
    requireThat(stat.isFile()&&stat.nlink===1,'请检查本机存储文件');
    db.prepare('ATTACH DATABASE ? AS '+name).run(file);
  }
}
function purge(db,root,projectId,registered,binding){
  const has=(store,name)=>db.prepare('PRAGMA database_list').all().some(r=>r.name===store) &&
    db.prepare("SELECT 1 FROM "+store+".sqlite_master WHERE type='table' AND name=?").get(name);
  if(has('bindings','directory_bindings'))db.prepare('DELETE FROM bindings.directory_bindings WHERE projectId=?').run(projectId);
  if(registered){
    // User-supplied manifests and runner folders are external. Suppress the
    // registration persistently without removing source, evidence or services.
    db.prepare("UPDATE project_lifecycle SET removed='detached' WHERE id=? AND registered=1").run(projectId);
    db.exec('COMMIT');
    return {detached:true};
  }
  requireThat(/^(?:svg|proj)-[a-f0-9]{16}$/.test(projectId),'独立项目编号无效');
  const owner=revisionFor([projectId,binding]);
  const dir=path.join(root,projectId), files=path.join(dir,'artifacts');
  for(const folder of [dir,files]){
    const stat=fs.lstatSync(folder,{throwIfNoEntry:false});
    requireThat(!stat||stat.isDirectory(),'资料目录异常，已停止清理');
  }
  const names=fs.existsSync(files)?fs.readdirSync(files):[];
  requireThat(names.every(n=>/^[0-9a-f]{64}$/.test(n)&&fs.lstatSync(path.join(files,n)).isFile()),'存在未知资料，请核对后再清理');
  if(has('tasks','tasks'))requireThat(!db.prepare("SELECT 1 FROM tasks.tasks WHERE owner=? AND status='doing'").get(owner),'存在进行中的任务，请恢复项目并处理');
  for(const table of ['task_history','tasks'])if(has('tasks',table))db.prepare('DELETE FROM tasks.'+table+' WHERE owner=?').run(owner);
  for(const table of ['local_briefs','svg_inbox','svg_catalog','svg_compiled','hidden_archive']){
    if(has('main',table))db.prepare('DELETE FROM '+table+' WHERE owner=?').run(table==='hidden_archive'?owner:binding);
  }
  db.prepare('DELETE FROM design_projects WHERE id=?').run(projectId);
  db.prepare('DELETE FROM project_lifecycle WHERE id=? AND registered=0').run(projectId);
  db.exec('COMMIT');
  let remaining=0;
  for(const name of names){
    try{fs.unlinkSync(path.join(files,name));}catch{remaining++;}
  }
  for(const folder of [files,dir])try{fs.rmdirSync(folder);}catch{/* Never remove unrelated files. */}
  return {removed:names.length-remaining,remaining};
}
module.exports={archive,attachStores,purge};
