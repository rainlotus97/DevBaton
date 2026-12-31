'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {snapshot}=require('./local-snapshot.cjs');
const {safe,sha}=require('./task-routing.cjs');
const {atomic}=require('../desktop/local-project.cjs');

function integrate(p,t,changes,commit=()=>{}){
  if(t.state!=='returned'||!t.lease||t.lease.root!==p.directory||t.lease.round!==t.round)
    throw Error('请重新核对任务与项目');
  const after=snapshot(t.lease.dir,t.paths),before=snapshot(p.directory,t.paths);
  if(after.some((f,i)=>f.hash!==t.result.after[i].hash||before[i].hash!==t.lease.before[i].hash))
    throw Error('文件已更新，请重新比较');
  const expected=after.filter((f,i)=>f.hash!==before[i].hash);
  if(!expected.length||changes.length!==expected.length||expected.some((f,i)=>{
    const entry=changes[i],old=before.find(b=>b.file===f.file);
    return entry?.file!==f.file||typeof entry.after!=='string'||sha(entry.after)!==f.hash||
      (old.hash===null?entry.before!==null:typeof entry.before!=='string'||sha(entry.before)!==old.hash);
  }))throw Error('仅支持完整的 UTF-8 新增和修改，不会写入缺项、删除或重复文件');
  const record={task:t.id,project:p.id,round:t.round,head:p.repo?.head,after,before,changes,
    tree:sha(JSON.stringify(after)),parent:t.history.at(-1)?.result?.tree||null};
  const dest=path.join(path.dirname(t.lease.dir),t.lease.key+'.result.json');
  if(fs.existsSync(dest))throw Error('检测到已有写回记录，请核对后继续');
  const pending=[],applied=[],previous=t.result;
  let saved=false;
  try{
    for(const {file,before:old,after:next} of changes){
      const f=safe(p.directory,file);
      fs.mkdirSync(path.dirname(f),{recursive:true});
      const tmp=f+'.'+randomUUID(),mode=old===null?0o644:fs.statSync(f).mode;
      pending.push({tmp,f,file,old,next,mode});
      fs.writeFileSync(tmp,next,{flag:'wx',mode,flush:true});
    }
    for(const row of pending){
      const {tmp,f,file,old}=row;
      if(snapshot(p.directory,[file])[0].hash!==(old===null?null:sha(old)))throw Error('源文件已变化');
      if(old===null)fs.linkSync(tmp,f);
      else fs.renameSync(tmp,f);
      applied.push(row);
      if(old===null)fs.unlinkSync(tmp);
    }
    if(snapshot(p.directory,t.paths).some((f,i)=>f.hash!==after[i].hash))throw Error('文件写回后发生变化');
    atomic(dest,record);saved=true;
    t.result={...t.result,tree:record.tree,publication:'local'};
    commit(record.tree);
  }catch(e){
    t.result=previous;
    const failures=[];
    if(saved)try{fs.unlinkSync(dest)}catch{failures.push('成果记录')}
    for(const {f,file,old,next,mode} of applied.reverse()){
      try{
        if(snapshot(p.directory,[file])[0].hash!==sha(next)){failures.push(file);continue}
        if(old===null)fs.unlinkSync(f);
        else{
          const recovery=f+'.'+randomUUID();
          pending.push({tmp:recovery});
          fs.writeFileSync(recovery,old,{flag:'wx',mode,flush:true});
          fs.renameSync(recovery,f);
        }
      }catch{failures.push(file)}
    }
    if(failures.length)throw Error('以下文件需要核对，不会覆盖并发修改 '+failures.join('、'));
    throw e;
  }finally{
    for(const {tmp} of pending)try{fs.rmSync(tmp,{force:true})}catch{}
  }

}
module.exports={integrate};
