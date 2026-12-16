'use strict';
const {randomBytes}=require('node:crypto');
const {requireThat,writeAtomic}=require('./protocol.cjs');
const fs=require('node:fs'),path=require('node:path');
const appFile=config=>path.join(config.state,'github-oauth-client');
function clientFor(config){
  const fixed=config.githubDeviceClientId||process.env.DEVBATON_GITHUB_CLIENT_ID;
  if(fixed || !config.state)return fixed;
  try{return fs.readFileSync(appFile(config),'utf8').trim();}
  catch(e){if(e.code!=='ENOENT')throw e;}
}
function configureClient(config,clientId){
  requireThat(config.state && !config.githubDeviceClientId && !process.env.DEVBATON_GITHUB_CLIENT_ID,
    '本机运行器已指定 OAuth 应用，请在运行器中管理');
  requireThat(typeof clientId==='string' && /^(?:Iv1\.)?[a-zA-Z0-9]{16,25}$/.test(clientId),
    '仅填写 GitHub OAuth 应用的公开 Client ID，请勿输入密钥或 Token');
  writeAtomic(appFile(config),clientId);
  return {configured:true};
}

// Browser consent and the in-process grant are scoped to a single running
// project. Neither credential is attached to config, prompts or subprocesses.
const sessions=new WeakMap();
const localGrants=new WeakMap();
function prepareLocal(config){
  localGrants.set(config,randomBytes(32));
}
function signingKey(config,stage){
  const settings={...config.github,...config.release};
  const name=stage==='publish'?settings.grantEnv:config.publishGrantEnv;
  return process.env[name||'DELIVERY_PUBLISH_SECRET'] || (!name && localGrants.get(config));
}
function credential(config,settings){
  const s=sessions.get(config);
  if(!s?.token || s.clientId!==clientFor(config) || (settings.api && settings.api!=='https://api.github.com') ||
    s.repository!==settings.repository || Date.now()>=s.expires)return '';
  return s.token;
}
function matchesPushUrl(url,repository){
  return ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/']
    .some(prefix=>url===prefix+repository+'.git') || url==='https://github.com/'+repository;
}
// Only opt in an inherited local remote. Existing push overrides, multiple
// destinations and remotes belonging to other repositories are never replaced.
async function configurePush(config,{repository,remote,protocol}){
  const settings={...config.github,...config.release};
  requireThat(config.repo && (settings.provider||'github')==='github' &&
    (!settings.api || settings.api==='https://api.github.com') &&
    repository===settings.repository && /^[\w-]+\/[\w.-]+$/.test(repository) &&
    !['.','..'].includes(repository.split('/')[1]) &&
    remote===(settings.remote||'origin') && /^[\w][\w.-]*$/.test(remote) &&
    ['https','ssh'].includes(protocol),'请重新核对 GitHub 仓库与推送协议');
  const url=(protocol==='ssh'?'git@github.com:':'https://github.com/')+repository+'.git';
  const git=(...args)=>require('./git.cjs').git(config.repo,args);
  const key='remote.'+remote+'.pushurl';
  const pushUrl=()=>git('remote','get-url','--push','--all',remote);
  const fetchUrl=await git('remote','get-url','--all',remote).catch(()=>'');
  requireThat(!/[\r\n]/.test(fetchUrl) && (path.isAbsolute(fetchUrl)||fetchUrl.startsWith('file://')) &&
    await pushUrl()===fetchUrl,'只支持修复单个本地来源，请重新检查执行仓库');
  const current=await require('./jobs.cjs').runProcess('git',['config','--get-all',key],{cwd:config.repo});
  requireThat(current.code===1,'已有独立推送地址，请在执行仓库核对，未覆盖原设置');
  await git('config','--local','--add',key,url);
  try{
    requireThat(await pushUrl()===url && await git('remote','get-url','--all',remote)===fetchUrl,
      '推送地址存在重写或冲突，无法应用');
  }catch(error){
    await git('config','--local','--fixed-value','--unset-all',key,url);
    throw error;
  }
  return {pushTarget:'match',protocol};
}
async function localStatus(config,settings){
  if(!config.repo || config.stages?.publish!=='local:publish')return {};
  const url=await require('./git.cjs').git(config.repo,
    ['remote','get-url','--push','--all',settings.remote||'origin']).catch(()=>'');
  const pushTarget=!url?'missing':matchesPushUrl(url,settings.repository)?'match':
    !url.includes('\n') && (path.isAbsolute(url)||url.startsWith('file://'))?'local':'mismatch';
  const env=settings.tokenEnv||'DELIVERY_GITHUB_TOKEN';
  let localCredential=process.env[env]?'environment':'none';
  if(localCredential==='none' && !settings.tokenEnv){
    // Use the same CLI fallback as publication. Discard all output, even on errors.
    const found=await new Promise(resolve=>{
      const child=require('node:child_process').spawn('gh',['auth','token'],{
        stdio:'ignore',windowsHide:true,timeout:3000,env:{...process.env,GH_PROMPT_DISABLED:'1'}
      });
      child.once('error',()=>resolve(false));
      child.once('close',code=>resolve(code===0));
    });
    if(found)localCredential='gh';
  }
  return {pushTarget,localCredential};
}
async function deviceFlow(config,action,fetcher=fetch,now=Date.now()){
  const settings={...config.github,...config.release};
  if(action==='forget'){sessions.delete(config);return {status:'disconnected'};}
  const clientId=clientFor(config);
  requireThat(!settings.api || settings.api==='https://api.github.com','自托管实例请使用本地凭据配置');
  requireThat((settings.provider||'github')==='github' && /^[\w.-]+\/[\w.-]+$/.test(settings.repository||'') &&
    !settings.repository.split('/').some(x=>x==='.'||x==='..'),'请先配置 GitHub 仓库');
  if(action==='status'){
    const local=await localStatus(config,settings);
    const session=sessions.get(config);
    return {...local,configured:!!clientId,editable:!!config.state&&!config.githubDeviceClientId&&!process.env.DEVBATON_GITHUB_CLIENT_ID,localPublisher:config.stages?.publish==='local:publish',
      ...(credential(config,settings)?{status:'connected',login:session.login}:{status:'disconnected'})};
  }
  requireThat(clientId && config.stages?.publish==='local:publish','请在本地发布服务配置启用设备流的 GitHub OAuth 应用 Client ID');
  const post=async(route,params)=>{
    const response=await fetcher('https://github.com/login/'+route,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(15000),headers:{Accept:'application/json'},body:new URLSearchParams({client_id:clientId,...params})});
    requireThat(response.ok,'GitHub 授权服务不可用');
    return response.json();
  };
  if(action==='begin'){
    const code=await post('device/code',{scope:config.githubDeviceScope==='repo'?'repo':'public_repo'});
    requireThat(code.device_code&&code.user_code&&code.expires_in>0,'GitHub 未返回设备码，请检查应用设置');
    const delay=Math.max(Number(code.interval)||5,5);
    sessions.set(config,{clientId,code:code.device_code,repository:settings.repository,delay,next:now+delay*1000,expires:now+Math.min(900,code.expires_in)*1000});
    return {status:'pending',userCode:code.user_code,url:'https://github.com/login/device',delay};
  }
  const s=sessions.get(config);
  requireThat(action==='poll'&&s?.code&&s.clientId===clientId&&s.expires>now&&s.repository===settings.repository,'授权已失效，请重新登录');
  if(now<s.next)return {status:'pending',delay:Math.ceil((s.next-now)/1000)};
  s.next=now+1000*s.delay;
  const result=await post('oauth/access_token',{device_code:s.code,grant_type:'urn:ietf:params:oauth:grant-type:device_code'});
  requireThat(sessions.get(config)===s,'授权已取消');
  if(result.error==='slow_down')s.delay+=5;
  if(['slow_down','authorization_pending'].includes(result.error)){
    s.next=now+1000*s.delay;
    return {status:'pending',delay:s.delay};
  }
  requireThat(result.access_token,'未获授权，请重试或使用本地交付');
  const get=async route=>{
    const r=await fetcher('https://api.github.com/'+route,{redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+result.access_token,Accept:'application/vnd.github+json'}});
    requireThat(r.ok,'无法核对 GitHub 身份或仓库权限');
    return r.json();
  };
  const [user,repo]=await Promise.all([get('user'),get('repos/'+s.repository)]);
  requireThat(sessions.get(config)===s && user.login && repo.full_name?.toLowerCase()===s.repository.toLowerCase() &&
    repo.permissions?.push===true,'当前账号没有目标仓库的推送权限');
  sessions.set(config,{clientId,login:user.login,token:result.access_token,repository:s.repository,expires:now+1000*(Number(result.expires_in)||28800)});
  return {status:'connected',login:user.login};
}
module.exports={configureClient,configurePush,prepareLocal,signingKey,credential,deviceFlow,matchesPushUrl};
