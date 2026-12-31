'use strict';
const {SHA,HASH,revisionFor,requireThat}=require('../protocol.cjs');
const {createHash}=require('node:crypto');

// A trusted local deployment provider exposes the current manifest, immutable
// artifact bytes and health of the running instance. The browser supplies only
// a run id. Never follow a redirect or trust an origin returned in a manifest.
function createDeployment({project,getRun,environment,fetch=globalThis.fetch}){
  if(!environment)return async()=>({status:'未配置验收环境',verified:false});
  const url=new URL(environment.origin);
  requireThat(['test','staging','preview'].includes(environment.name)&&url.protocol==='http:'&&
    url.hostname==='127.0.0.1'&&url.port&&url.pathname==='/'&&!url.search&&!url.hash&&!url.username&&!url.password,
    '需要独立的本地验收环境');
  const desktop=environment.presentation==='desktop';
  if(desktop)requireThat(['darwin','win32','linux'].includes(environment.desktopPlatform),'请指定桌面应用的目标平台');
  const identity=run=>{
    requireThat(run?.project===project&&['merged','already-merged'].includes(run.mergeResult?.status)&&
      SHA.test(run.mergeResult.sha)&&Number.isSafeInteger(run.pr?.number)&&run.pr.number>0&&
      run.pr.candidateSha===run.candidateSha&&SHA.test(run.candidateSha)&&Number.isSafeInteger(run.round)&&run.round>0,
      '缺少可追溯的合入记录');
    return {project,runId:run.id,round:run.round,pr:run.pr.number,sourceSha:run.candidateSha,
      commit:run.mergeResult.sha,environment:environment.name,
      ...(desktop&&{desktopPlatform:environment.desktopPlatform})};
  };
  const match=(row,expected)=>Object.entries(expected).every(([k,v])=>row?.[k]===v);
  const pending=new Map();
  async function check(action,expected){
    const key=revisionFor(expected);
    const signal=AbortSignal.timeout(20000);
    async function read(path,options={}){
      const response=await fetch(url.origin+path,{...options,signal,cache:'no-store',redirect:'error'});
      requireThat(response.ok,'验收服务不可用');
      const hash=path==='/artifact'?createHash('sha256'):null;
      let size=0;const chunks=[];
      for await(const part of response.body){
        size+=part.length;
        requireThat(size<=(hash?512*1024*1024:65536),'响应过大');
        if(hash)hash.update(part);else chunks.push(part);
      }
      requireThat(size>0,'空响应');
      return hash?hash.digest('hex'):JSON.parse(Buffer.concat(chunks).toString());
    }
    try{
      if(action==='deploy.retry')await read('/deploy',{method:'POST',headers:{'Content-Type':'application/json',
        'Idempotency-Key':key},body:JSON.stringify(expected)});
      const manifest=await read('/manifest');
      const mismatch={verified:false,status:'版本不符'};
      if(!match(manifest,expected)||!HASH.test(manifest.digest)||typeof manifest.build!=='string'||
        !/^[\w.-]{1,96}$/.test(manifest.build))return mismatch;
      const digest=await read('/artifact');
      if(digest!==manifest.digest)return mismatch;
      const binding={...expected,build:manifest.build,digest};
      const health=await read('/health');
      if(!match(health,binding)||!match(identity(await getRun(expected.runId)),expected))return mismatch;
      if(health.healthy!==true)return {verified:false,status:'冒烟失败'};
      return {...binding,status:action==='deploy.retry'?'已恢复':'已部署',smoke:'通过',verified:true,
        url:url.origin+'/',receipt:revisionFor(binding),checkedAt:new Date().toISOString()};
    }catch{return {verified:false,status:'部署失败'}}
  }
  return async(action,{runId},access={})=>{
    requireThat(action==='deploy.verify'||action==='deploy.retry'&&access.canRun===true,'无部署权限');
    const expected=identity(await getRun(runId));
    requireThat(expected.runId===runId,'运行编号不匹配');
    const key=action+revisionFor(expected);
    if(!pending.has(key))pending.set(key,check(action,expected).finally(()=>pending.delete(key)));
    return pending.get(key);
  };
}
module.exports={createDeployment};

// An app-owned channel. Neither the renderer nor a network client receives
// the issuance or observation functions. An interrupted launch loses its nonce.
function desktopTrial({build,digest,platform,clock=Date.now}){
  const {randomUUID}=require('node:crypto');
  requireThat(build&&HASH.test(digest)&&['darwin','win32','linux'].includes(platform),'缺少安装信息');
  const sessionId=randomUUID(),pending=new Map();
  function begin({project,task,round,actor,scene}){
    requireThat(project&&task&&actor&&Number.isSafeInteger(round)&&round>0&&
      ['task.accept','changes.integrate'].includes(scene),'无效体验场景');
    const nonce=randomUUID(),at=clock();
    for(const [id,c] of pending)if(c.expires<=at)pending.delete(id);
    pending.set(nonce,{project,task,round,actor,scene,build,digest,platform,sessionId,nonce,expires:at+900000});
    return nonce;
  }
  function observe(nonce,actual){
    const challenge=pending.get(nonce);
    requireThat(challenge&&challenge.expires>clock(),'体验已到期或已完成');
    requireThat(['project','task','round','actor','scene','build','digest','platform'].every(k=>actual[k]===challenge[k])&&
      actual.state==='done'&&actual.completedAt>0&&actual.completedAt<=clock()&&actual.completedAt>=challenge.expires-900000,
      '体验操作与安装版本不一致');
    pending.delete(nonce);
    const row={...challenge,kind:'desktop',desktopPlatform:platform,completed:true,completedAt:actual.completedAt};
    return {...row,receipt:revisionFor(row)};
  }
  return {begin,observe};
}
module.exports.desktopTrial=desktopTrial;
