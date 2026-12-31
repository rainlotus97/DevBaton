'use strict';

const fs=require('node:fs'),path=require('node:path');
const {database}=require('../jobs.cjs');
const {id,requireThat,revisionFor,SHA,HASH}=require('../protocol.cjs');
const {git,worktree}=require('../git.cjs');
const {publicText}=require('./sessions.cjs');

const {RecoveryError}=require('./worker-recovery.cjs');
const safeReason=(error,fallback)=>error instanceof RecoveryError?error.message:fallback;
const missing='缺少可信开发检查点，反馈已保留，不会新建会话';
const pending=new Map();
const merged=run=>['merged','already-merged'].includes(run?.mergeResult?.status)&&
  SHA.test(run.mergeResult.sha)&&Number.isSafeInteger(run.pr?.number)&&run.pr.number>0&&
  SHA.test(run.candidateSha)&&run.pr.candidateSha===run.candidateSha;
const validId=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,255}$/.test(value);
const binding=({engine,thread,account})=>revisionFor({engine,thread,account});
const sameCheckout=async(a,b)=>{
  const common=async cwd=>fs.realpathSync(await git(cwd,['rev-parse','--path-format=absolute','--git-common-dir']));
  return await common(a)===await common(b);
};

// Browser data identifies a decision. Account, thread, commit, build and
// writable locations are resolved exclusively through trusted local providers.
function createRework({project,repo,state,getRun,deployment,resolveOwner,
  resumeOwner,privateOwner=false,refreshDev,devRef='refs/remotes/origin/dev'}){
  const root=fs.realpathSync(repo);
  const directory=path.join(state,'studio',revisionFor([project,root]));
  const trees=path.join(directory,'repairs');
  function store(fn){
    const db=database(directory,'rework');
    try{
      db.exec('CREATE TABLE IF NOT EXISTS repairs (k TEXT PRIMARY KEY, build TEXT UNIQUE, body TEXT NOT NULL)');
      return fn(db);
    }finally{db.close()}
  }
  function read(key){
    const data=store(db=>db.prepare('SELECT body FROM repairs WHERE k=?').get(key));
    return data&&JSON.parse(data.body);
  }
  function save(row,patch){
    const next={...row,...patch};
    const result=store(db=>db.prepare('UPDATE repairs SET body=? WHERE k=? AND body=?')
      .run(JSON.stringify(next),row.key,JSON.stringify(row)));
    requireThat(result.changes===1,'返修记录已更新，请刷新');
    return next;
  }
  function view(row){
    const {key,identity,sourceDirectory,pid,...visible}=row;
    if(privateOwner)delete visible.thread;
    if(visible.status==='恢复中'&&pid){
      try{process.kill(pid,0)}catch(error){
        if(error.code==='ESRCH'){visible.status='恢复失败';visible.reason='原执行服务已中断，请检查工作目录后重试'}
      }
    }
    return {...visible,owner:row.taskId,count:1,branchCount:row.branch?1:0,originalStatus:'已合入',fresh:0,feedback:'已保留'};
  }
  async function owner(run,taskId,verify=false){
    // A public run, a chat thread, and the browser are never proof of the
    // developer identity. Only a private worker checkpoint can establish it.
    if(typeof resolveOwner!=='function')return;
    const value=await resolveOwner({run,taskId,verify});
    if(!value||!validId(value.thread)||!validId(value.engine)||typeof value.account!=='string'||
      !value.account.trim()||!path.isAbsolute(value.cwd||''))return;
    const {engine,thread,account,cwd}=value;
    return {engine,thread,account,cwd};
  }
  async function record(key,args,access){
    const {taskId,runId,decisionId,receipt}=args;
    const note=typeof args.note==='string'?args.note.trim():'';
    requireThat(note&&note.length<=8192&&publicText(note)===note,'反馈为空、过长或含受保护内容');
    const run=await getRun(runId);
    requireThat(run?.id===runId&&run.project===project&&merged(run)&&Object.hasOwn(run.units||{},taskId)&&
      Number.isSafeInteger(run.round)&&run.round>0,'需要已合入的原任务与 PR');
    const env=await deployment('deploy.verify',{runId},access);
    requireThat(env?.verified===true&&env.project===project&&env.runId===runId&&env.round===run.round&&
      env.sourceSha===run.candidateSha&&env.commit===run.mergeResult.sha&&env.pr===run.pr.number&&
      env.smoke==='通过'&&HASH.test(receipt)&&env.receipt===receipt&&HASH.test(env.digest)&&
      typeof env.build==='string'&&env.build,'部署环境或证据已变化，请刷新验收');
    const evidence={build:env.build,commit:env.commit,receipt,digest:env.digest,sourceSha:env.sourceSha,environment:env.environment};
    let dev,reason;
    try{dev=await owner(run,taskId)}catch(error){reason=safeReason(error,missing)}
    // A new Runner starts at round 1. Preserve the feedback chain across
    // independent Runner IDs without mutating any earlier merge receipt.
    const previous=store(db=>db.prepare(`SELECT body FROM repairs WHERE
      json_extract(body,'$.repairRunId')=? AND json_extract(body,'$.taskId')=? AND
      json_extract(body,'$.newCommit')=? AND json_extract(body,'$.newPr')=?`)
      .get(runId,taskId,env.commit,env.pr));
    const parent=previous&&JSON.parse(previous.body);
    const row={key,runId,taskId,decisionId,note,evidence,originalPr:env.pr,
      round:Math.max(run.round,parent?.round||0)+1,previousDecisionId:parent?.decisionId,
      thread:dev?.thread,identity:dev&&binding(dev),sourceDirectory:dev?.cwd,
      status:dev?'待准备':'待恢复',reason:dev?undefined:reason||missing,checks:'待重验',createdAt:new Date().toISOString(),
      regression:{id:'R-'+key.slice(0,20),owner:taskId,check:'functional',title:'环境返修回归',feedback:note}};
    const build=revisionFor([runId,taskId,env.build,env.commit]);
    store(db=>db.prepare('INSERT OR IGNORE INTO repairs VALUES (?,?,?)').run(key,build,JSON.stringify(row)));
    const stored=read(key);
    requireThat(stored,'该构建已有返修决定，请刷新');
    return stored;
  }
  async function prepare(row){
    if(row.branch)return row;
    if(!row.identity)return row;
    let baseSha;
    try{
      if(refreshDev)baseSha=await refreshDev();
      else {
        requireThat(devRef==='refs/remotes/origin/dev','不支持的目标分支');
        await git(root,['fetch','--no-tags','origin','+refs/heads/dev:'+devRef]);
        baseSha=await git(root,['rev-parse','--verify',devRef+'^{commit}']);
      }
      requireThat(SHA.test(baseSha),'缺少 dev');
      await git(root,['merge-base','--is-ancestor',row.evidence.commit,baseSha]);
    }catch{return save(row,{status:'基线不符',reason:'无法核对最新 dev 与原合入提交，请检查远端后重试'})}
    const suffix=row.key.slice(0,24),branch='repair/'+suffix;
    try{
      const cwd=await worktree(root,trees,suffix,baseSha);
      requireThat(await git(cwd,['rev-parse','HEAD'])===baseSha,'工作目录基线不符');
      const current=await git(cwd,['branch','--show-current']);
      if(!current)await git(cwd,['switch','-c',branch]);
      else requireThat(current===branch,'返修目录已切换');
    }catch{return save(row,{status:'待恢复',reason:'无法创建独立返修分支，请检查工作目录'})}
    return save(row,{baseSha,branch,status:'待恢复',reason:undefined});
  }
  async function resume(row){
    if(row.status==='已恢复'||row.newPr)return row;
    if(row.status==='恢复中'&&row.pid){
      try{process.kill(row.pid,0);return row}
      catch(error){if(error.code!=='ESRCH')return row}
    }
    let dev,cwd;
    try{
      const original=await getRun(row.runId);
      requireThat(original?.id===row.runId&&original.project===project&&merged(original)&&
        row.evidence.commit===original.mergeResult.sha&&original.pr.number===row.originalPr,'原合入记录不符');
      dev=await owner(original,row.taskId,true);
      if(!dev)return save(row,{status:'待恢复',reason:missing});
      requireThat(await sameCheckout(root,dev.cwd),'原工作目录不符');
      if(!row.identity)row=save(row,{thread:dev.thread,identity:binding(dev),sourceDirectory:dev.cwd});
      requireThat(binding(dev)===row.identity&&dev.cwd===row.sourceDirectory,'原开发者身份不符');
    }catch(error){return save(row,{status:row.identity?'恢复失败':'待恢复',reason:safeReason(error,'请检查原账号、开发目录和合入记录')})}
    if(typeof resumeOwner!=='function')return save(row,{status:'恢复失败',reason:'未连接原开发执行器'});
    const ready=await prepare(row);
    if(!ready.branch)return ready;
    try{
      cwd=fs.realpathSync(path.join(trees,row.key.slice(0,24)));
      requireThat(await sameCheckout(root,cwd)&&await git(cwd,['branch','--show-current'])===ready.branch&&
        await git(cwd,['rev-parse','HEAD'])===ready.baseSha,'返修目录不符');
    }catch{return save(ready,{status:'恢复失败',reason:'返修分支或工作目录已变化'})}
    const active=save(ready,{status:'恢复中',reason:undefined,pid:process.pid,attempt:(ready.attempt||0)+1});
    async function dispatchOwner(){
      try{
        const result=await resumeOwner({...dev,cwd,decisionId:row.decisionId,taskId:row.taskId,runId:row.runId,
          branch:ready.branch,baseSha:ready.baseSha,note:row.note,round:row.round,
          regression:structuredClone(row.regression),evidence:structuredClone(row.evidence)});
        requireThat(binding(result)===row.identity&&result.cwd===cwd,'原开发线程不可用');
      }catch(error){return save(active,{status:'恢复失败',reason:safeReason(error,'原开发会话无法恢复，请检查执行器后重试'),pid:null})}
      return save(active,{status:'已恢复',pid:null});
    }
    // A developer turn can outlive the HTTP deadline. Keep the durable PID
    // lease while it runs and let the caller poll without sending another turn.
    const turn=dispatchOwner();
    if(!privateOwner)return turn;
    let timer;
    try{return await Promise.race([turn,new Promise(resolve=>{timer=setTimeout(()=>resolve(active),1500)})])}
    finally{clearTimeout(timer)}
  }
  async function verify(row,repairRunId){
    if(row.newPr&&row.repairRunId===repairRunId)return row;
    requireThat(row.status==='已恢复'&&id(repairRunId)!==row.runId,'需要独立返修运行');
    const next=await getRun(repairRunId);
    requireThat(next?.id===repairRunId&&next.project===project&&merged(next)&&next.pr.number!==row.originalPr&&
      next.candidateSha!==row.evidence.sourceSha&&next.mergeResult.sha!==row.evidence.commit&&
      Object.hasOwn(next.units||{},row.taskId)&&next.target==='dev','需要本次返修的新 PR');
    const m=next.mergeChecks;
    requireThat(m?.eligible===true&&m.baseSha===row.baseSha&&m.candidateSha===next.candidateSha&&
      m.round===next.round&&m.revision===next.revision&&(!m.planHash||m.planHash===next.planHash)&&
      (m.visual?.status==='PASS'||m.visual?.status==='NOT_APPLICABLE'&&m.visual.reason),'本轮合入检查未通过或已过期');
    requireThat(m.tdd?.status==='PASS'&&Array.isArray(m.tdd.redIds)&&m.tdd.redIds.includes(row.regression.id),
      '缺少本轮回归用例的红绿证据');
    await git(root,['merge-base','--is-ancestor',row.baseSha,next.candidateSha]);
    return save(row,{status:'已合入',checks:'通过',repairRunId,newPr:next.pr.number,newCommit:next.mergeResult.sha});
  }
  return async(action,args={},access={})=>{
    const {runId,taskId,decisionId}=args;
    const key=revisionFor([id(runId),id(taskId),id(decisionId)]);
    requireThat(action==='repair.get'||access.canRun===true,'无返修权限');
    const lock=path.join(directory,key);
    async function dispatch(){
      let row=read(key);
      if(action==='repair.return'){
        if(!row)row=await record(key,args,access);
        requireThat(row.evidence.receipt===args.receipt&&row.note===args.note?.trim(),'重复决定内容冲突');
      }else{
        requireThat(row,'返修决定不存在');
        if(action==='repair.prepare'){
          requireThat(!privateOwner,'本机返修需明确恢复原开发会话');
          row=await prepare(row);
        }
        else if(action==='repair.resume')row=await resume(row);
        else if(action==='repair.verify')row=await verify(row,args.repairRunId);
        else requireThat(action==='repair.get','未知返修操作');
      }
      return {...view(row),canResume:access.canRun===true&&typeof resumeOwner==='function'};
    }
    const task=(pending.get(lock)||Promise.resolve()).then(dispatch,dispatch);
    pending.set(lock,task);
    try{return await task}finally{if(pending.get(lock)===task)pending.delete(lock)}
  };
}
module.exports={createRework};
