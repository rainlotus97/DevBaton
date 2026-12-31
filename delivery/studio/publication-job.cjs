'use strict';

const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {database}=require('../jobs.cjs');
const {requireThat,revisionFor,SHA}=require('../protocol.cjs');
const {resumeRelease,runGit}=require('../desktop/release-resume.cjs');
const {formatCommitSubject}=require('../release-policy.cjs');
const {publicationBranch,gitHubPublisher}=require('../publish.cjs');

function checkpoint(state,id){
  const db=database(path.join(state,'release-jobs'),'checkpoints'),token=randomUUID();
  db.exec('CREATE TABLE IF NOT EXISTS releases (id TEXT PRIMARY KEY, owner TEXT, until INTEGER, body TEXT NOT NULL)');
  db.prepare("INSERT OR IGNORE INTO releases VALUES (?,NULL,0,'{}')").run(id);
  const acquire=db.prepare('UPDATE releases SET owner=?,until=? WHERE id=? AND until<=?');
  if(!acquire.run(token,Date.now()+240000,id,Date.now()).changes){db.close();return}
  const row=JSON.parse(db.prepare('SELECT body FROM releases WHERE id=?').get(id).body);
  return {row,save(change){
    Object.assign(row,change,{updated:Date.now()});
    requireThat(db.prepare('UPDATE releases SET body=?,until=? WHERE id=? AND owner=?')
      .run(JSON.stringify(row),Date.now()+240000,id,token).changes===1,'发布租约过期');
  },close(){
    try{db.prepare('UPDATE releases SET owner=NULL,until=0 WHERE id=? AND owner=?').run(id,token)}finally{db.close()}
  }};
}

function verifyDestination(config,intent,directory){
  const settings={...config.github,...config.release};
  requireThat(fs.realpathSync(config.repo)===fs.realpathSync(directory)&&config.project===intent.project&&
    (settings.provider||'github')===intent.provider&&settings.repository===intent.repository&&settings.target===intent.target&&
    ['ready_pr','draft_pr'].includes(settings.prMode||'draft_pr'),'目标或发布策略不匹配');
  const expectedApi=intent.provider==='github'?'https://api.github.com':'https://'+intent.host;
  requireThat((settings.api||(intent.provider==='github'?'https://api.github.com':'https://gitea.com'))===expectedApi,
    '托管服务主机不匹配');
  const remote=settings.remote||'origin';
  requireThat(/^[\w][\w.-]*$/.test(remote),'远端名称无效');
  const base=intent.host+'/'+intent.repository;
  const urls=['https://'+base,'ssh://git@'+base,'git@'+intent.host+':'+intent.repository];
  const push=runGit(directory,['remote','get-url','--push','--all',remote]);
  // Git applies URL rewrites again to literal URLs passed to push. Refuse
  // a rewritten destination even if the named remote looked correct.
  requireThat(runGit(directory,['ls-remote','--get-url',push])===push,'推送地址存在重写');
  requireThat(urls.some(url=>push===url||push===url+'.git')&&
    runGit(directory,['remote','get-url','--all',remote])===push,'读取或推送地址已变化');
  return push;
}

// Called by the trusted host, never from a browser-provided approval object.
// Local preparation creates an unattached commit. The existing publisher
// still requires a signed runner request for any network mutation.
async function publicationJob(options){
  const {state,project,task,verification,request}=options;
  const first=await resumeRelease(options);
  if(!['recheck','ready'].includes(first.status))return first;
  const {intent,tree,targetSha}=first;
  const directory=options.repositoryDirectory||project.directory;
  const lock=checkpoint(state,intent.id);
  if(!lock)return {...first,eligible:false,status:'busy',reason:'同一成果正在核对'};
  const {row,save}=lock;
  const result=(status,reason='')=>({local:task.state,eligible:false,status,reason,checkpoint:{...row}});
  try{
    if(row.targetSha&&(row.targetSha!==targetSha||row.tree!==tree)){
      if(row.branch)return result('conflict','原发布作业已关联其他基线或分支，请核对');
      save({candidateSha:null});
    }
    if(row.authorization&&row.authorization!==intent.authorization)return result('conflict','授权范围已变化');
    save({id:intent.id,tree,targetSha,authorization:intent.authorization});
    if(!row.candidateSha){
      const subject=formatCommitSubject({title:'DevBaton '+task.id},verification?.config?.release?.commit);
      const candidateSha=first.proof?.candidateSha||runGit(directory,['commit-tree',tree,'-p',targetSha,'-m',subject]);
      requireThat(SHA.test(candidateSha),'提交生成失败');
      save({candidateSha,stage:'committed'});
    }
    const sha=row.candidateSha;
    requireThat(runGit(directory,['show','-s','--format=%T %P',sha])===tree+' '+targetSha,'提交内容不一致');
    if(!first.eligible||first.proof.candidateSha!==sha)return result('recheck','需要本次提交的完整检查与独立评审');
    if(!request)return result('authorization','需要已签名的发布作业');
    const {config,run}=verification;
    const url=verifyDestination(config,intent,directory);
    const branch=publicationBranch(run.id,request.decision,config);
    requireThat(request.runId===run.id&&request.revision===run.revision&&request.round===run.round&&
      request.baseSha===targetSha&&request.candidateSha===sha&&request.decision?.planHash===run.planHash&&
      revisionFor(request.evidence)===revisionFor(run.evidence)&&(!row.branch||row.branch===branch)&&
      runGit(directory,['branch','--show-current'])!==branch,'签名作业与本次成果不符');
    const signal=options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(90000)]):AbortSignal.timeout(90000);
    const publisher=gitHubPublisher(config);
    const res=await publisher(request,{signal,async checkpoint(stage,details){
      const live=await resumeRelease(options);
      requireThat(live.eligible&&first.proof.digest===live.proof.digest&&
        verifyDestination(config,intent,directory)===url&&details.url===url,'发布授权或远端已变化');
      if(stage==='pushing'||stage==='creating')requireThat(runGit(directory,['branch','--show-current'])!==branch,'不能覆盖当前分支');
      if(stage==='pushing')requireThat(!row.pushed&&!row.number&&!row.creating,'发布分支已被移除');
      if(stage==='creating')requireThat(!row.number&&!row.creating,'创建结果待远端确认');
      if(stage==='published')requireThat(!row.number||details.number===row.number,'已有其他 PR');
      save({stage,branch,proof:first.proof.digest,...(stage==='pushed'&&{pushed:true}),
        ...(stage==='creating'&&{creating:true}),...(stage==='published'&&{creating:false,number:details.number})});
    }});
    if(res.status!=='PASS'){save({failure:res.code||'INTERRUPTED'});return result('pending',res.message||'需核对发布记录')}
    requireThat(res.number===row.number&&res.branch===branch&&res.candidateSha===sha,'PR 回执不符');
    save({failure:null});
    return result('published');
  }catch{
    save({failure:'RECONCILE_REQUIRED'});
    return result('pending','发布未完成，保留检查点，重试时先核对已有提交、远端分支和 PR');
  }finally{lock.close()}
}
module.exports={publicationJob,checkpoint,verifyDestination};
