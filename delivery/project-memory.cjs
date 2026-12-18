'use strict';
const {randomUUID}=require('node:crypto');
const {requireThat,revisionFor}=require('./protocol.cjs');

function memory(db,config,patch){
  const owner=revisionFor([config.project,config.repo,config.platform]);
  db.exec('CREATE TABLE IF NOT EXISTS project_memory(owner TEXT PRIMARY KEY, version TEXT NOT NULL, note TEXT NOT NULL, dispatch INTEGER NOT NULL)');
  const row=db.prepare('SELECT version,note,dispatch FROM project_memory WHERE owner=?').get(owner);
  if(!patch)return row?{...row,dispatch:!!row.dispatch}:{version:'initial',note:'',dispatch:false};
  requireThat(typeof patch.note==='string'&&patch.note.length<=1200&&typeof patch.dispatch==='boolean','项目记忆最多 1200 个字符，请核对权限');
  const note=patch.note.trim(),version=randomUUID();
  requireThat(!/-----BEGIN .*PRIVATE KEY|(?:password|secret|token|api[_-]?key|密码|密钥)\s*[:=：]|\b(?:sk-|ghp_|github_pat_|Bearer )[\w-]{8,}/i.test(note),'请移除密钥、密码和访问令牌');
  const update=db.prepare(`INSERT INTO project_memory SELECT ?,?,?,? WHERE ?='initial' OR EXISTS(SELECT 1 FROM project_memory WHERE owner=? AND version=?)
    ON CONFLICT(owner) DO UPDATE SET version=excluded.version,note=excluded.note,dispatch=excluded.dispatch WHERE project_memory.version=?`);
  requireThat(update.run(owner,version,note,Number(patch.dispatch),patch.version,owner,patch.version,patch.version).changes===1,'项目记忆或权限已变更，请重新加载');
  return {version,note,dispatch:patch.dispatch};
}

// A tool call can suggest one existing group by position, never invent a
// command, a model, a task or a release. The user starts it separately.
function suggestion(cards,index,policy,lead){
  const card=Number.isSafeInteger(index)&&index>0&&index<=12&&cards[index-1];
  requireThat(policy.dispatch&&lead?.model&&card?.ready,'仅可建议当前看板中已批准且就绪的手动任务');
  const {runId,id,title,plan,agent,units,revision}=card;
  return {runId,id,title,plan,agent,units,revision,permission:revisionFor([policy.version,lead,revision])};
}
function verify(db,config,args){
  const policy=memory(db,config),lead=require('./model-store.cjs').piLead(config);
  requireThat(policy.dispatch&&lead?.model&&args.permission===revisionFor([policy.version,lead,args.revision]),'主 Agent 或派发权限已变化，请重新询问');
}
module.exports={memory,suggestion,verify};
