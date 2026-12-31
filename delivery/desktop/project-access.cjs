'use strict';

const labels={commit:'提交',read:'读取',push:'推送',create:'创建拉取请求',checks:'查看检查结果',rules:'目标分支规则',merge:'合入'};
function validTarget(value){
  return typeof value==='string'&&value.length<=240&&/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(value)&&
    value.split('/').every(s=>s&&!s.startsWith('.')&&!s.endsWith('.')&&!s.endsWith('.lock')&&!s.includes('..'));
}
function scopedRepository(repo){
  const target=repo?.push?.[0];
  return repo?.git===true&&!!repo.remote&&!repo.ambiguous&&!repo.mismatch&&
    ['github','gitea'].includes(repo.provider)&&typeof repo.host==='string'&&
    /^[a-z0-9.-]+$/.test(repo.host)&&repo.host.split('.').every(Boolean)&&
    Array.isArray(repo.push)&&repo.push.length===1&&target?.host===repo.host&&
    typeof target.repo==='string'&&/^[\w.-]+\/[\w.-]+$/.test(target.repo)&&
    !target.repo.split('/').some(p=>p==='.'||p==='..')&&
    (!repo.fetch||(repo.fetch.length===1&&repo.fetch[0]?.host===repo.host&&repo.fetch[0]?.repo===target.repo));
}

// A user-selected project policy authorizes a scope, never an operation.
// Credentials and all positive capabilities expire together. The publishing
// worker must still verify PR identity, checks and platform rules at merge.
function projectAccess(repo,grant){
  repo??={};grant??={};
  const commit=repo.git===true&&!!repo.head&&repo.identity===true;
  const requested=['pr','auto'].includes(grant.policy)?grant.policy:'local';
  const scope=!!scopedRepository(repo)&&typeof repo.projectId==='string'&&!!repo.projectId&&
    grant.projectId===repo.projectId&&validTarget(repo.target)&&grant.target===repo.target&&
    grant.provider===repo.provider&&grant.host===repo.host&&grant.repo===repo.push[0].repo;
  const expired=scope&&(!Number.isFinite(grant.expiresAt)||grant.expiresAt<=Date.now());
  const policy=scope&&!expired?requested:'local';
  const states={commit:commit?'allowed':repo.git?'denied':'disabled'};
  for(const name of ['read','push','create','checks','rules','merge']){
    const enabled=requested==='auto'||requested==='pr'&&['read','push','create'].includes(name);
    states[name]=!enabled?'disabled':!scope||expired?'unknown':
      grant[name]===true?'allowed':grant[name]===false?'denied':'unknown';
  }
  if(states.merge==='allowed'&&['read','checks','rules'].some(k=>states[k]!=='allowed'))
    states.merge=['read','checks','rules'].some(k=>states[k]==='denied')?'denied':'unknown';
  const capabilities=Object.fromEntries(Object.keys(labels).map(k=>[k,states[k]==='allowed']));
  const missing=Object.keys(labels).filter(k=>['unknown','denied'].includes(states[k])).map(k=>labels[k]);
  const reason=requested==='local'?'':!scope?'项目、远端或目标分支未确认':expired?'授权已到期，请重新检查':grant.reason||'';
  return {...capabilities,states,policy,missing,reason};
}
module.exports={projectAccess,scopedRepository,validTarget};
