'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {SHA,requireThat}=require('../protocol.cjs');
const {sha,safe}=require('../studio/task-routing.cjs');
const {repositoryProfile}=require('./repository-profile.cjs');
const {projectAccess}=require('./project-access.cjs');
const {releaseIntent,sameIntent,runnerProof}=require('../studio/release-intent.cjs');

function runGit(directory,args,{index,input,raw=false}={}){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GIT_')));
  Object.assign(env,{GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_LITERAL_PATHSPECS:'1'});
  if(index)env.GIT_INDEX_FILE=index;
  const bytes=execFileSync('git',['-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),
    '-c','core.fsmonitor=false',...args],{cwd:directory,env,input,stdio:['pipe','pipe','pipe'],
    maxBuffer:5*1024*1024,timeout:8000,windowsHide:true});
  return raw?bytes:bytes.toString('utf8').trim();
}

function loadResult(project,task){
  const file=path.join(path.dirname(task.lease.dir),task.lease.key+'.result.json');
  const stat=fs.lstatSync(file);
  requireThat(stat.isFile()&&stat.nlink===1&&stat.size<32*1024*1024,'成果记录不可读');
  const record=JSON.parse(fs.readFileSync(file,'utf8'));
  requireThat(record.task===task.id&&record.project===project.id&&record.round===task.round&&
    record.tree===task.result.tree&&record.tree===sha(JSON.stringify(record.after))&&
    record.changes.length&&record.changes.length===task.result.changed.length&&
    new Set(record.changes.map(c=>c.file)).size===record.changes.length,'成果记录不一致');
  for(const {file,before,after} of record.changes){
    safe(project.directory,file);
    requireThat(task.result.changed.includes(file)&&task.paths.includes(file)&&
      record.before.find(r=>r.file===file)?.hash===(before===null?null:sha(before))&&
      task.lease.before.find(r=>r.file===file)?.hash===(before===null?null:sha(before))&&
      typeof after==='string'&&record.after.find(r=>r.file===file)?.hash===sha(after)&&
      task.result.after.find(r=>r.file===file)?.hash===sha(after),'成果文件摘要不一致');
  }
  return record;
}

// Rebuild the exact result against the target using a private index. Working
// files (including new untracked files) and the user's index are never staged.
function replayTree(directory,record,targetSha){
  requireThat(SHA.test(targetSha),'目标提交无效');
  const git=(args,opts)=>runGit(directory,args,opts);
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-replay-'));
  const index=path.join(scratch,'index');
  try{
    git(['read-tree',targetSha],{index});
    for(const change of record.changes){
      const {file,before,after}=change;
      const old=git(['ls-tree','-z',targetSha,'--',file],{raw:true}).toString('utf8');
      const entry=/^(100644|100755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(old);
      requireThat(before===null?!old:entry&&entry[3]===file&&
        git(['cat-file','blob',entry[2]],{raw:true}).equals(Buffer.from(before)),'无法证明文件基线一致');
      const blob=git(['hash-object','-w','--stdin'],{input:Buffer.from(after)});
      git(['update-index','--add','--cacheinfo',entry?.[1]||'100644',blob,file],{index});
    }
    const tree=git(['write-tree'],{index});
    const actual=git(['diff-tree','--no-commit-id','--name-only','-r','-z','--no-renames',targetSha,tree],
      {raw:true}).toString('utf8').split('\0').filter(Boolean).sort();
    requireThat(JSON.stringify(actual)===JSON.stringify(record.changes.map(c=>c.file).sort()),'重放范围变化');
    return tree;
  }finally{fs.rmSync(scratch,{recursive:true,force:true})}
}

async function resumeRelease({project,task,selected=false,targetSha,verification,repositoryDirectory}){
  const delivery=project.delivery||{},grant=delivery.grant;
  const result={local:task?.state||'missing',eligible:false,missing:[]};
  const stop=(status,reason)=>({...result,status,reason});
  if(!grant||delivery.policy==='local'||grant.policy==='local')return stop('local','仅保留本地成果');
  if(task?.state!=='done'||!task.result?.tree||!task.lease)return stop('unverified','旧记录缺少可核实的本地快照');
  const directory=repositoryDirectory||project.directory;
  const repo=await repositoryProfile(directory);
  if(!repo.provider&&grant.provider==='gitea'&&grant.host===repo.host&&repo.pushRemote===repo.remote&&!repo.mismatch){
    repo.provider='gitea';repo.ambiguous=false;
  }
  const access=projectAccess({...repo,projectId:project.id,target:delivery.target},grant);
  result.missing=access.missing;
  if(!access.read||!access.create||!access.push||!access.commit||access.policy!==delivery.policy)
    return stop('permission',access.reason||'项目发布权限不足');
  try{
    const intent=releaseIntent(project,task,grant);
    Object.assign(result,{intent});
    const authorized=sameIntent(intent,task.result.releaseIntent);
    if(selected!==true&&!authorized)return stop('available','请选择要继续的本地成果');
    const record=loadResult(project,task);
    if(!SHA.test(targetSha||''))return stop('target','需核实远端目标提交');
    if(authorized&&!selected&&targetSha!==task.result.releaseIntent.targetSha)
      return stop('target','目标基线已变化，需重新核对');
    const tree=replayTree(directory,record,targetSha);
    Object.assign(result,{tree,targetSha,drifted:record.head!==targetSha,paths:record.changes.map(c=>c.file)});
    const proof=runnerProof(verification,intent,targetSha);
    if(!proof)return stop('recheck',result.drifted?'已在隔离索引重放，需复验本次改动':'待补齐本次提交的门禁与独立评审');
    const identity=runGit(directory,['show','-s','--format=%T %P',proof.candidateSha]);
    if(identity!==tree+' '+targetSha)return stop('recheck','已验证提交与重放文件树或父提交不符');
    if(!selected&&proof.digest!==task.result.releaseIntent.proof)return stop('recheck','证据版本已变化');
    result.intent={...intent,selected:true,targetSha,proof:proof.digest};
    return {...result,status:'ready',reason:'可继续发布',eligible:true,proof};
  }catch{return stop('unverified','无法证明仓库、基线、成果与证据一致，已保留本地成果')}
}
module.exports={resumeRelease,replayTree,runGit};
