'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const {modelId,modelReceipt,checkReceipt}=require('./invocation.cjs');
const { database } = require('../jobs.cjs');
const { requireThat } = require('../protocol.cjs');

const hash = value => createHash('sha256').update(value).digest('hex');
const LIMIT = 15 * 1024 * 1024;
const generation = randomUUID();
const inlined = /data:[^\s,]{0,120};base64,/i;
const secret = /(?:\b(?:api[_-]?key|access[_-]?token|authorization|password)\s*["']?\s*[:=]\s*["']?\S+|\bbearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{18,}|-----BEGIN [\w ]*PRIVATE KEY-----)/i;
function safeText(value, max = 131072) {
  requireThat(typeof value === 'string' && value.length <= max, '内容过长或格式无效');
  requireThat(!inlined.test(value), '请使用附件引用');
  requireThat(!secret.test(value), '请移除密钥并通过设置配置凭据');
  return value;
}
function publicText(text) {
  if (typeof text !== 'string' || secret.test(text) || inlined.test(text)) return '[受保护内容]';
  return text.slice(0, 131072);
}
function mime(bytes) {
  if (bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0,3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (/^GIF8[79]a/.test(bytes.subarray(0,6).toString())) return 'image/gif';
  if (bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') return 'image/webp';
  return 'application/octet-stream';
}
function fileAt(root, target) {
  let resolved;
  try { resolved = fs.realpathSync(path.resolve(root,target)); } catch { throw Error('附件不可读，请重新关联'); }
  const rel = path.relative(root, resolved);
  requireThat(rel && !path.isAbsolute(rel) && !['..','.delivery-state','.git'].some(p => rel.split(path.sep).includes(p)),
    '拒绝访问：附件不在授权目录中');
  const fd = fs.openSync(resolved,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    requireThat(stat.isFile() && stat.size <= LIMIT, '仅支持 15 MiB 以内的普通文件');
    const bytes = fs.readFileSync(fd);
    requireThat(bytes.length <= LIMIT, '附件过大');
    return { path:resolved, bytes };
  } finally { fs.closeSync(fd); }
}
function isOrphan(turn) {
  if (turn.pid === process.pid) return turn.generation !== generation;
  try { process.kill(turn.pid,0); return false; } catch (e) { return e.code==='ESRCH'; }
}

// Keep the project and the canonical checkout in the key. Session IDs, names and
// caller-supplied filenames are never used to select a database or an upload root.
function openSessions({project,repo,state}) {
  requireThat(typeof project==='string' && project.length>0 && path.isAbsolute(repo) && path.isAbsolute(state),'无效项目目录');
  const root = fs.realpathSync(repo);
  const dir = path.join(state,'studio',hash(JSON.stringify([project,root])));
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const vault = fs.realpathSync(dir);
  const db = database(vault,'sessions');
  db.exec(`CREATE TABLE IF NOT EXISTS sessions(
    id TEXT PRIMARY KEY, body TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS messages(
    session TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(session,seq))`);
  const read = db.prepare('SELECT body FROM sessions WHERE id=?');
  const update = db.prepare('UPDATE sessions SET body=?,updated=? WHERE id=?');
  const addMessage = db.prepare('INSERT INTO messages VALUES(?,?,?)');
  const messages = db.prepare('SELECT body FROM messages WHERE session=? ORDER BY seq');
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const res=fn(); db.exec('COMMIT'); return res; }
    catch(e) { db.exec('ROLLBACK'); throw e; }
  }
  function load(id) {
    const item=read.get(id);
    requireThat(item,'会话不存在或项目不符');
    return JSON.parse(item.body);
  }
  function persist(s) {
    s.version++;
    s.updatedAt=Date.now();
    update.run(JSON.stringify(s),s.updatedAt,s.id);
  }
  function view(s,history=true) {
    const {refs,fileIds,turn,...item}=s;
    item.files=fileIds.map(id=>metadata(refs[id]));
    if (history) item.messages=messages.all(s.id).map(row=>JSON.parse(row.body));
    return item;
  }
  function metadata({id,name,mime,size}) { return {id,name,mime,size}; }
  function resolve(f) {
    requireThat(f && typeof f.id==='string','未知附件');
    let file;
    try { file=fileAt(f.upload ? vault : root, f.location); }
    catch { throw Error('拒绝访问：附件不可读，请重新关联'); }
    requireThat(hash(file.bytes)===f.digest,'附件已变更，请重新关联');
    return file;
  }
  function edit(id,version,fn) {
    const garbage=[];
    const result=transaction(()=>{
      const s=load(id);
      requireThat(s.version===version,'会话版本冲突，请刷新');
      requireThat(!s.turn,'会话正在运行');
      fn(s,garbage);
      persist(s);
      return view(s);
    });
    for(const f of garbage) fs.rmSync(path.join(vault,f),{force:true});
    return result;
  }
  function attach(id,{version,name,path:source,bytes}) {
    let created;
    try {
      return edit(id,version,s=>{
        const key=randomUUID();
        const upload=source===undefined;
        let location;
        if(!upload) {
          requireThat(typeof source==='string'&&bytes===undefined,'附件来源无效');
          const file=fileAt(root,source);
          bytes=file.bytes;
          name=path.basename(file.path);
          location=path.relative(root,file.path);
        }
        requireThat(typeof name==='string'&&/^[^\\/:*?"<>|\x00-\x1f]{1,180}$/u.test(name)&&!/[. ]$/.test(name),'无效文件名');
        requireThat(Buffer.isBuffer(bytes)&&bytes.length<=LIMIT,'无效附件或大小超过 15 MiB');
        requireThat(s.fileIds.length<16 && s.fileIds.reduce((n,k)=>n+s.refs[k].size,bytes.length)<=LIMIT,'本轮附件过多或超过 15 MiB');
        if(upload) {
          location=key+'-'+name;
          fs.writeFileSync(path.join(vault,location),bytes,{mode:0o600,flag:'wx'});
          created=location;
        }
        s.refs[key]={id:key,name,size:bytes.length,digest:hash(bytes),mime:mime(bytes),upload,location};
        s.fileIds.push(key);
      });
    } catch(e) {
      if(created) fs.rmSync(path.join(vault,created),{force:true});
      throw e;
    }
  }
  function save(id,{version,draft,fileIds}) {
    return edit(id,version,(s,garbage)=>{
      if(draft!==undefined) s.draft=safeText(draft);
      if(fileIds!==undefined) {
        requireThat(Array.isArray(fileIds)&&fileIds.every(k=>typeof k==='string'&&Object.hasOwn(s.refs,k)),'未知附件');
        const chosen=[...new Set(fileIds)];
        requireThat(chosen.length<=16 && chosen.reduce((n,k)=>n+s.refs[k].size,0)<=LIMIT,'本轮附件过多或超过 15 MiB');
        // A past message proves only that a file was available back then.
        // Revalidate on relink, and again in begin() if the file later changes.
        for(const k of chosen) if(!s.fileIds.includes(k))resolve(s.refs[k]);
        for(const k of s.fileIds) if(!s.refs[k].sent&&!chosen.includes(k)) {
          if(s.refs[k].upload) garbage.push(s.refs[k].location);
          delete s.refs[k];
        }
        s.fileIds=chosen;
      }
      s.error='';
      s.status='idle';
    });
  }
  function begin(id,{version,model,roleModel}) {
    return transaction(()=>{
      const s=load(id);
      requireThat(s.version===version&&!s.turn,'会话版本冲突或正在运行');
      requireThat(s.draft.trim()||s.fileIds.length,'请提供输入或附件');
      const files=s.fileIds.map(k=>({...metadata(s.refs[k]),path:resolve(s.refs[k]).path}));
      const choice=modelId(model)||s.model||modelId(roleModel);
      const newThread=!!(s.thread&&model&&model!==s.model);
      s.turn={id:randomUUID(),pid:process.pid,generation,model:choice,newThread};
      s.status='running'; s.error='';
      persist(s);
      return {id,turnId:s.turn.id,engine:s.engine,thread:newThread?undefined:s.thread,...(newThread&&{newThread}),text:s.draft,files,
        project,round:1+s.seq/2,...(choice&&{model:choice})};
    });
  }
  function end(id,input,status) {
    return transaction(()=>{
      const s=load(id);
      requireThat(s.turn && (status==='cancelled'?s.version===input.version:s.turn.id===input.turnId),'过期的会话回复');
      if(status==='idle') {
        const {thread,text,summary}=input;
        requireThat(typeof thread==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,255}$/.test(thread)&&(s.turn.newThread||!s.thread||s.thread===thread),'执行器线程不一致，请恢复原线程');
        requireThat(typeof text==='string'&&text.trim(),'执行器未返回内容');
        const receipt=checkReceipt(modelReceipt(s.turn.model||input.requestedModel,input.sentModel,input.reportedModel,
          input.tokens,s.engine==='claude'));
        s.thread=thread;
        const selected=s.turn.model||receipt.sentModel;
        if(selected)s.model=selected;
        const invocation={project,thread,round:1+s.seq/2,engine:s.engine,role:'planner',turnId:s.turn.id,...receipt};
        const append=(role,text,files=[])=>{
          const seq=++s.seq;
          addMessage.run(id,seq,JSON.stringify({seq,role,text,files,at:Date.now(),...(role==='assistant'&&{invocation})}));
        };
        append('user',s.draft,s.fileIds.map(k=>{s.refs[k].sent=true;return metadata(s.refs[k]);}));
        append('assistant',publicText(text));
        if(summary!==undefined)s.summary=publicText(summary).slice(0,4096);
        if(s.seq===2&&s.title==='新讨论')s.title=(s.draft.trim()||s.refs[s.fileIds[0]].name).slice(0,42);
        s.draft='';s.fileIds=[];s.error='';
      } else {
        s.error=status==='cancelled'?'已取消':publicText(input.error||'生成失败').slice(0,512);
      }
      delete s.turn;
      s.status=status==='cancelled'?'idle':status;
      persist(s);
      return view(s);
    });
  }
  let closed=false;
  // Other requests can open the same file concurrently. Recover only pending
  // turns whose owner exited, never steal a live turn from another instance.
  transaction(()=>{
    for(const row of db.prepare("SELECT body FROM sessions WHERE json_extract(body,'$.status')='running'").all()){
      const s=JSON.parse(row.body);
      if(s.turn && isOrphan(s.turn)) {
        delete s.turn;s.status='failed';s.error='上次运行已中断，请核对后重试';persist(s);
      }
    }
  });
  return {
    list:()=>db.prepare('SELECT body FROM sessions ORDER BY updated DESC,rowid DESC').all().map(r=>view(JSON.parse(r.body),false)),
    create({engine='codex',model,title='新讨论'}={}) {
      requireThat(['codex','agy','claude','harness'].includes(engine),'未知执行器');
      const s={id:randomUUID(),engine,...(modelId(model)&&{model}),title:safeText(title,180),version:1,status:'idle',draft:'',refs:{},fileIds:[],seq:0,updatedAt:Date.now()};
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(s.id,JSON.stringify(s),s.updatedAt);
      return view(s);
    },
    get:id=>view(load(id)), save, attach, begin,
    scope(id){
      const s=load(id);
      return {version:s.version,...require('./requirements.cjs').scopeOf({...view(s),project})};
    },
    prepare(id,version){
      return transaction(()=>{
        const s=load(id),talk={...view(s),project};
        const {scopeOf,fromTalk}=require('./requirements.cjs');
        const input=fromTalk(talk,version);
        const checked=new Set();
        for(const row of scopeOf(talk).scope){
          if(!['active','confirmed'].includes(row.state))continue;
          for(const {id} of row.files){
            if(checked.has(id))continue;
            requireThat(s.refs[id]?.sent,'附件来源不属于本会话');
            resolve(s.refs[id]);checked.add(id);
          }
        }
        return input;
      });
    },
    preview(id,fileId) {
      const s=load(id);
      requireThat(typeof fileId==='string'&&Object.hasOwn(s.refs,fileId),'未知附件');
      const f=s.refs[fileId];
      return {...metadata(f),bytes:resolve(f).bytes};
    },
    finish:(id,input)=>end(id,input,'idle'),
    fail:(id,input)=>end(id,input,'failed'),
    cancel:(id,input)=>end(id,input,'cancelled'),
    close(){ if(!closed){db.close();closed=true;} }
  };
}
module.exports={openSessions,publicText};
