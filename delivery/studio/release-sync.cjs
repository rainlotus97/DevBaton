'use strict';
const {SHA,requireThat}=require('../protocol.cjs');
const {projectAccess}=require('../desktop/project-access.cjs');
const {repositoryProfile}=require('../desktop/repository-profile.cjs');
const {resumeRelease,runGit}=require('../desktop/release-resume.cjs');
const {checkpoint,verifyDestination}=require('./publication-job.cjs');
const {releaseIntent}=require('./release-intent.cjs');
const {autoMergeAfterPublish,readPublished}=require('../publish.cjs');

function remoteReceipt(row,intent,pr){
  requireThat(pr?.number===row.number&&pr.head?.ref===row.branch&&pr.head.sha===row.candidateSha&&
    pr.base?.ref===intent.target&&[pr.head,pr.base].every(side=>side.repo?.full_name===intent.repository),
    'PR 的项目、目标或候选已变化');
  if(pr.merged===true){
    const sha=pr.merge_commit_sha;
    return SHA.test(sha)&&!/^0+$/.test(sha)?{status:'merged',sha}:{status:'waiting',code:'MERGE_SHA_MISSING'};
  }
  if(pr.state!=='open')return {status:'closed'};
  if(pr.base.sha!==row.targetSha)return {status:'waiting',code:'BASE_CHANGED'};
  if(pr.draft!==false||pr.mergeable!==true)return {status:'waiting',code:'PR_NOT_READY'};
  return {status:'open'};
}

// Synchronizing a PR never creates a commit, pushes or opens a PR. Only the
// existing guarded runner can perform a merge, after reading fresh checks and
// independent review receipts. A mutation response is not our final receipt.
async function syncRelease(options){
  const {project,task,state,verification,signal=AbortSignal.timeout(35000),current}=options;
  const {config,run,store}=verification||{};
  const stop=code=>({local:task?.state,status:'waiting',code});
  const grant=project.delivery?.grant;
  if(!grant||!run||!config||!store||task.state!=='done')return stop('MISSING_CONTEXT');
  const directory=options.repositoryDirectory||project.directory;
  const repo=await repositoryProfile(directory);
  if(!repo.provider&&grant.provider==='gitea'&&grant.host===repo.host&&repo.pushRemote===repo.remote&&!repo.mismatch){
    repo.provider='gitea';repo.ambiguous=false;
  }
  const access=()=>projectAccess({...repo,projectId:project.id,target:project.delivery.target},project.delivery.grant);
  if(!access().read||access().policy!==project.delivery.policy)return stop('ACCESS_REQUIRED');
  const intent=releaseIntent(project,task,grant);
  const lock=checkpoint(state,intent.id);
  if(!lock)return stop('SYNC_BUSY');
  const {row,save}=lock;
  try{
    if(!row.number||row.id!==intent.id||row.authorization!==intent.authorization||row.number!==run.pr?.number||
      row.branch!==run.pr.branch||row.candidateSha!==run.candidateSha||row.candidateSha!==run.pr.candidateSha||
      row.targetSha!==run.baseline?.baseSha||run.repository!==intent.repository||run.target!==intent.target)
      return stop('CHECKPOINT_MISMATCH');
    const url=verifyDestination(config,intent,directory);
    const bound=()=>{
      const latest=project.delivery.grant;
      if(!latest||intent.policy!==project.delivery.policy||!access().read||task.state!=='done'||signal.aborted)return false;
      const check=releaseIntent(project,task,latest);
      return check.id===intent.id&&check.authorization===intent.authorization&&
        verifyDestination(config,intent,directory)===url&&
        runGit(directory,['show','-s','--format=%T %P',row.candidateSha])===row.tree+' '+row.targetSha;
    };
    const inspect=async()=>remoteReceipt(row,intent,await readPublished(config,run,signal));
    let result=await inspect();
    if(result.status==='open'&&intent.policy==='auto'){
      if(intent.provider!=='github')result={status:'waiting',code:'PROVIDER_REVIEW_REQUIRED'};
      else if(!access().merge||!access().checks||!access().rules||typeof current!=='function')result=stop('MERGE_AUTHORIZATION_REQUIRED');
      else{
        const proof=await resumeRelease({...options,selected:true,targetSha:row.targetSha});
        if(!proof.eligible||row.proof!==proof.proof.digest)return stop('EVIDENCE_CHANGED');
        const valid=()=>bound()&&access().merge&&current()===true;
        if(!valid())return stop('MERGE_AUTHORIZATION_REQUIRED');
        const remote=await autoMergeAfterPublish(config,run,store,signal,valid);
        if(['merged','already-merged'].includes(remote.status)){
          result=await inspect();
          if(result.status!=='merged'||remote.sha&&remote.sha!==result.sha)return stop('VERIFY_REMOTE_MERGE');
        }else result=remote;
      }
    }
    if(!bound())return stop('SCOPE_CHANGED');
    save({sync:result,stage:result.status==='merged'?'merged':row.stage});
    return {...result,local:task.state,number:row.number,candidateSha:row.candidateSha};
  }catch(error){
    const code=error.verdict?.code||'REMOTE_UNVERIFIED';
    save({failure:code});
    return stop(code);
  }finally{lock.close()}
}
module.exports={syncRelease,remoteReceipt};
