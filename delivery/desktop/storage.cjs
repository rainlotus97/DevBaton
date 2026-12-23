'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {hash,revisionFor,requireThat}=require('../protocol.cjs');
const digest=/^[a-f0-9]{64}$/;
const grace=24*60*60*1000;

// Mark from all stage databases, then follow references inside manifests,
// including nested artifacts. Never infer ownership from the filename alone.
function inventory({root,files,owner,action='inspect',revision,shared=false},now=Date.now()){
  requireThat(['inspect','cache','orphans'].includes(action),'无效清理操作');
  const dbs=[], protectedIds=new Set(), indexes=[], pending=[];
  const add=value=>{
    if(value instanceof Uint8Array)value=Buffer.from(value).toString();
    if(typeof value!=='string')return;
    for(const match of value.matchAll(/[a-f0-9]{64}/g)){
      if(!protectedIds.has(match[0])){protectedIds.add(match[0]);pending.push(match[0]);}
    }
  };
  let busy=false,total=0,cacheCount=0,dbBytes=0;
  const items=new Map();
  const mutate=action!=='inspect';
  try{
    for(const f of files){
      requireThat(fs.lstatSync(f).isFile(),'数据库路径异常');
      for(const suffix of ['', '-wal', '-shm']){
        dbBytes+=fs.statSync(f+suffix,{throwIfNoEntry:false})?.size||0;
      }
      const db=new DatabaseSync(f,{readOnly:!mutate});dbs.push(db);
      db.exec('PRAGMA busy_timeout=1500; '+(mutate?'BEGIN IMMEDIATE':'BEGIN'));
      const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      for(const {name} of tables){
        if(name==='svg_compiled')indexes.push(db);
        const rows=db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"');
        for(const row of rows.iterate()){
          if(name==='runs' && JSON.parse(row.data).phase!=='complete')busy=true;
          if(name==='jobs' && ['RUNNING','QUEUED','STOPPING'].includes(row.state))busy=true;
          if(name==='svg_compiled'&&row.owner===owner){
            if(row.lease && row.expires>now)busy=true;
            if(row.ref)cacheCount++;
          }
          for(const value of Object.values(row))add(value);
        }
      }
    }
    requireThat(dbs.length,'未找到项目数据库');
    if(fs.existsSync(root)){
      requireThat(fs.lstatSync(root).isDirectory(),'存储目录不可为链接');
      for(const entry of fs.readdirSync(root,{withFileTypes:true})){
        if(!entry.isFile()||!digest.test(entry.name))continue;
        const file=path.join(root,entry.name),st=fs.lstatSync(file);
        if(!st.isFile())continue;
        items.set(entry.name,{file,size:st.size,time:st.mtimeMs});
        total+=st.size;
      }
    }
    // A single preview is valid for exactly this directory snapshot. Include
    // pin state, even when bytes and file counts did not change.
    while(pending.length){
      const id=pending.pop(),entry=items.get(id);
      if(!entry)continue;
      const fd=fs.openSync(entry.file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
      try{
        const prefix=Buffer.alloc(64);fs.readSync(fd,prefix,0,64,0);
        if(/^[\s]*[\[{]/.test(prefix.toString())){
          requireThat(entry.size<=64*1024*1024,'大型清单需人工核查，已停止清理');
          const data=Buffer.alloc(entry.size);
          requireThat(fs.readSync(fd,data,0,entry.size,0)===entry.size,'清单读取不完整，停止清理');
          requireThat(hash(data)===id,'清单校验失败，停止清理');
          add(data.toString());
        }
      }finally{fs.closeSync(fd);}
    }
    const candidates=[];
    for(const [id,entry] of items){
      if(!protectedIds.has(id)&&entry.time<now-grace&&entry.size<=64*1024*1024)candidates.push([id,entry]);
    }
    const next=revisionFor([owner,busy,shared,cacheCount,candidates.map(([id])=>id).sort(),...Array.from(items,([id,e])=>[id,e.time,e.size,protectedIds.has(id)])]);
    const report={bytes:total,dbBytes,files:items.size,cacheCount,busy,shared,revision:next,
      unused:candidates.length,reclaim:candidates.reduce((n,[,e])=>n+e.size,0)};
    if(!mutate)return report;
    requireThat(!busy&&!shared,'项目运行中或工件目录由外部管理，暂不可清理');
    requireThat(revision===next,'存储已变化，请重新预览');
    if(action==='cache'){
      for(const db of indexes)db.prepare('DELETE FROM svg_compiled WHERE owner=? AND ref IS NOT NULL').run(owner);
    }
    // Delete only the previously previewed orphan set. Another preview after
    // clearing derived indexes must show newly unpinned files before deletion.
    let removed=0,released=0;
    if(action==='orphans'){
      for(const [id,entry] of candidates){
        const st=fs.lstatSync(entry.file,{throwIfNoEntry:false});
        if(!st?.isFile()||st.nlink!==1||st.mtimeMs!==entry.time||st.size>64*1024*1024)continue;
        if(hash(fs.readFileSync(entry.file))!==id)continue;
        fs.unlinkSync(entry.file);removed++;released+=entry.size;
      }
    }
    for(const db of dbs)db.exec('COMMIT');
    return {removed,released,cleared:action==='orphans'?0:cacheCount};
  }finally{for(const db of dbs)db.close();}
}

const operations=new Map();
async function manage(registry,input){
  requireThat(input && Object.keys(input).every(k=>['projectId','action','revision'].includes(k)),'无效存储参数');
  const {projectId,action,revision}=input;
  const p=await registry.resolve(projectId,{identityOnly:true});
  const configs=typeof registry.registeredConfigs==='function'?registry.registeredConfigs():[];
  const cfg=configs.find(c=>c.id===projectId);
  let root,files,shared=false;
  if(cfg){
    root=cfg.artifacts||path.join(cfg.state,'artifacts');
    shared=!!cfg.artifacts||configs.some(c=>c!==cfg&&path.resolve(c.artifacts||path.join(c.state,'artifacts'))===path.resolve(root));
    files=['workflow','requirements','implement','test','review','publish'].map(s=>path.join(cfg.state,s,'delivery.sqlite')).filter(f=>fs.existsSync(f));
    requireThat(files.includes(path.join(cfg.state,'workflow','delivery.sqlite')),'未找到工作流存储');
  }else if(p.info.profile==='inbox'&&registry.root&&/^(?:svg|proj)-[a-f0-9]{16}$/.test(projectId)){
    root=path.join(registry.root,projectId,'artifacts');
    files=[path.join(registry.root,'projects.sqlite')];
  }else{
    // Embedded and preview registries may not own the project's files.
    // Never assume a filesystem location or show a fabricated zero balance.
    requireThat(action===undefined||action==='inspect','此项目未开放存储维护');
    return {available:false,reason:p.preview?'preview':'unmanaged'};
  }
  const args={root,files,owner:p.info.workspaceKey,shared,action,revision};
  // Collapse simultaneous scans from tabs and never queue competing deletes.
  const key=path.resolve(root);
  const running=operations.get(key);
  if(running){
    requireThat(running.owner===args.owner&&running.inspect&&(!action||action==='inspect'),'存储正在维护，请稍后重试');
    return running.promise;
  }
  const promise=new Promise((resolve,reject)=>{
    const w=new Worker(__filename,{workerData:args});
    w.once('message',resolve);
    w.once('error',e=>reject(Error(/SQLITE|ENOENT|EACCES/.test(e.message)?'存储暂不可用，请稍后重试':e.message)));
    w.once('exit',()=>reject(Error('存储检查未完成')));
  }).finally(()=>operations.delete(key));
  operations.set(key,{owner:args.owner,inspect:action===undefined||action==='inspect',promise});
  return promise;
}
if(!isMainThread&&require.main===module)parentPort.postMessage(inventory(workerData));
module.exports={manage,inventory};
