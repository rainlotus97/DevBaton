'use strict';
const {randomBytes}=require('node:crypto');
const {requireThat}=require('./protocol.cjs');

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
  if(!s?.token || (settings.api && settings.api!=='https://api.github.com') ||
    s.repository!==settings.repository || Date.now()>=s.expires)return '';
  return s.token;
}
async function deviceFlow(config,action,fetcher=fetch,now=Date.now()){
  const settings={...config.github,...config.release};
  if(action==='forget'){sessions.delete(config);return {status:'disconnected'};}
  const clientId=config.githubDeviceClientId||process.env.DEVBATON_GITHUB_CLIENT_ID;
  requireThat(!settings.api || settings.api==='https://api.github.com','自托管实例请使用本地凭据配置');
  requireThat((settings.provider||'github')==='github' && /^[\w.-]+\/[\w.-]+$/.test(settings.repository||'') &&
    !settings.repository.split('/').some(x=>x==='.'||x==='..'),'请先配置 GitHub 仓库');
  if(action==='status')return {configured:!!clientId,status:credential(config,settings)?'connected':'disconnected'};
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
    sessions.set(config,{code:code.device_code,repository:settings.repository,delay,next:now+delay*1000,expires:now+Math.min(900,code.expires_in)*1000});
    return {status:'pending',userCode:code.user_code,url:'https://github.com/login/device',delay};
  }
  const s=sessions.get(config);
  requireThat(action==='poll'&&s?.code&&s.expires>now&&s.repository===settings.repository,'授权已失效，请重新登录');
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
  sessions.set(config,{token:result.access_token,repository:s.repository,expires:now+1000*(Number(result.expires_in)||28800)});
  return {status:'connected',login:user.login};
}
module.exports={prepareLocal,signingKey,credential,deviceFlow};
