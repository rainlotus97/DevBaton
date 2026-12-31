'use strict';
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {projectAccess,scopedRepository,validTarget}=require('./project-access.cjs');

async function credential(provider,host,ref,env){
  if(ref==='gh'&&provider==='github'&&['github.com','ssh.github.com'].includes(host)){
    try{
      const {stdout}=await promisify(execFile)('gh',['auth','token','--hostname','github.com'],{
        timeout:3500,maxBuffer:8192,windowsHide:true,env:{...env,GH_PROMPT_DISABLED:'1'}});
      return stdout.trim();
    }catch{return ''}
  }
  const key=ref?.startsWith('env:')&&ref.slice(4);
  // Do not turn a credential selector into a general process-environment reader.
  const allowed=provider==='github'?['DELIVERY_GITHUB_TOKEN','GITHUB_TOKEN','GH_TOKEN']:
    ['DELIVERY_GITEA_TOKEN','GITEA_TOKEN'];
  return allowed.includes(key)?env[key]?.trim()||'':'';
}

// Only called on explicit project opt-in. A self-hosted instance additionally
// requires confirmation of the actual host; a Git URL cannot request a token.
async function inspectAccess({repo,projectId,target,policy='local',credentialRef,confirmedHost,provider,
  fetch=globalThis.fetch,env=process.env,signal}={}){
  const profile={...repo,projectId,target};
  if(provider==='gitea'&&!profile.provider&&confirmedHost===profile.host&&profile.host&&
    !profile.mismatch&&(!profile.pushRemote||profile.pushRemote===profile.remote)){
    profile.provider='gitea';profile.ambiguous=false;
  }
  const local=reason=>({access:{...projectAccess(profile),reason},grant:null});
  if(policy==='local')return local('');
  if(!['pr','auto'].includes(policy)||!projectId||!validTarget(target))return local('请确认项目和目标分支');
  if(!scopedRepository(profile))return local('须确认唯一的远端仓库，且读取和推送目标一致');
  const {host}=profile,github=profile.provider==='github',repository=profile.push[0].repo;
  if(github?!['github.com','ssh.github.com'].includes(host):confirmedHost!==host)
    return local('请确认托管平台及实际主机');
  const api=github?'https://api.github.com':'https://'+host+'/api/v1';
  const ref=credentialRef??(github?'gh':'env:DELIVERY_GITEA_TOKEN');
  if(typeof ref!=='string'||!['gh','env:DELIVERY_GITHUB_TOKEN','env:GITHUB_TOKEN','env:GH_TOKEN',
    'env:DELIVERY_GITEA_TOKEN','env:GITEA_TOKEN'].includes(ref))return local('请选择受支持的凭据来源');
  const token=await credential(profile.provider,host,ref,env);
  const grant={provider:profile.provider,host,repo:repository,projectId,target,policy,credentialRef:ref,
    expiresAt:Date.now()+5*60*1000};
  const finish=reason=>{
    if(reason)grant.reason=reason;
    return {access:projectAccess(profile,grant),grant};
  };
  if(!token)return finish('未找到项目凭据，请连接账户后重试');
  const timeout=AbortSignal.timeout(7000);
  async function read(suffix){
    const response=await fetch(api+'/repos/'+repository+suffix,{
      method:'GET',redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout,
      headers:{Authorization:(github?'Bearer ':'token ')+token,Accept:'application/json'}});
    const status=response.status;
    if(status!==200){await response.body?.cancel?.();return {status}}
    const scopes=response.headers?.get?.('x-oauth-scopes')?.split(',').map(s=>s.trim());
    return {status,scopes,body:await response.json()};
  }
  try{
    const result=await read('');
    if(result.status===401||result.status===403){
      grant.read=false;
      return finish(result.status===401?'凭据已失效，请重新连接':'无法读取仓库，请检查权限或平台限制');
    }
    const metadata=result.body;
    if(metadata?.full_name?.toLowerCase()!==repository.toLowerCase())return finish('无法核实仓库，请检查访问权限或仓库名称');
    grant.read=true;
    const perms=metadata.permissions||{};
    const readonly=metadata.archived===true||metadata.disabled===true||perms.push===false;
    const writeScope=github&&result.scopes?.some(k=>k==='repo'||k==='public_repo'&&metadata.private===false);
    // Read access alone cannot attest to a write-scoped token. Keep fine-
    // grained credentials unknown when the provider does not disclose scopes.
    grant.push=readonly?false:perms.push===true&&writeScope?true:undefined;
    const create=readonly||metadata.has_pull_requests===false?false:grant.push;
    const branch=await read('/branches/'+encodeURIComponent(target));
    if(branch.body?.name!==target)return finish('无法核实目标分支，已保留本地成果');
    grant.create=create;
    const targetSha=branch.body.commit?.sha||branch.body.commit?.id;
    if(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(targetSha))grant.targetSha=targetSha;
    if(policy==='pr')return finish();
    const protectedBranch=branch.body.protected===true||/^(main|master)$/i.test(target);
    grant.rules=protectedBranch?false:branch.body.protected===false?true:undefined;
    const sha=branch.body.commit?.sha||branch.body.commit?.id;
    if(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)){
      const status=await read('/commits/'+sha+'/status');
      if(status.status===200&&status.body?.sha===sha)grant.checks=true;
      if([401,403].includes(status.status))grant.checks=false;
    }
    grant.merge=perms.merge===false||readonly?false:grant.push;
    return finish(protectedBranch?'目标分支受保护，需满足平台规则':undefined);
  }catch{
    signal?.throwIfAborted();
    return finish('暂时无法确认远端权限，请稍后重试');
  }
}
module.exports={inspectAccess};
