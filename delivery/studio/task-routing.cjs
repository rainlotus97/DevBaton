'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');

const {modelId}=require('./invocation.cjs');
const {atomic}=require('../desktop/local-project.cjs');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const ensure=(ok,message)=>{if(!ok)throw Error(message)};
const normalize=f=>f.normalize('NFD').toLowerCase();
function safe(root,file){
  ensure(typeof file==='string'&&file.length<=512&&file.split('/').every(part=>part&&!/credential/i.test(part)&&!/^(?:\.{1,2}|\.git|\.env.*|\.ssh|\.delivery-state|\.npmrc|.*\.(pem|key))$/i.test(part)&&!/[\\:\x00-\x1f]/.test(part)),'仅可指定项目内普通文件');
  let dest=root;
  for(const part of file.split('/')){
    dest=path.join(dest,part);
    const stat=fs.lstatSync(dest,{throwIfNoEntry:false});
    ensure(!stat||!stat.isSymbolicLink()&&(dest===path.join(root,file)?stat.isFile()&&stat.nlink===1&&stat.size<=4*1024*1024:stat.isDirectory()),'文件类型、大小或链接不受支持');
  }
  return dest;
}
function digest(root,files){
  return files.map(file=>{const f=safe(root,file);return {file,hash:fs.existsSync(f)?sha(fs.readFileSync(f)):null}});
}
function overlap(a,b){
  return a.paths.some(left=>b.paths.some(right=>{
    const x=normalize(left),y=normalize(right);
    return x===y||x.startsWith(y+'/')||y.startsWith(x+'/');
  }));
}
class MixedRun {
  constructor({root,directory,mode='session',save,items=[],limit=3,onRelease=()=>{}}){
    this.root=fs.realpathSync(root);this.directory=directory;this.mode=mode;
    this.save=save||(()=>atomic(path.join(directory,'queue.json'),this.items));
    this.onRelease=onRelease;this.closing=false;
    this.limit=limit;this.items=items;this.controllers=new Map();
    for(const t of items)if(t.state==='running')this.stop(t.id,'上次运行中断，工作副本已保留');
  }
  update(t,patch){
    const previous={...t};
    Object.assign(t,patch);
    try{this.save()}catch(e){
      for(const key of Object.keys(patch))if(!(key in previous))delete t[key];
      Object.assign(t,previous);throw e;
    }
  }
  get(id){const job=this.items.find(t=>t.id===id);ensure(job,'任务不存在');return job}
  add({id=crypto.randomUUID(),text,engine='session',model='',paths=[],depends=[],group=''}){
    ensure(!this.items.some(t=>t.id===id)&&/^[a-zA-Z0-9_-]+$/.test(id),'任务编号冲突');
    ensure(['session','codex','agy'].includes(engine)&&[engine==='session'?'session':'cli','mixed'].includes(this.mode),'未开启此执行方式');
    ensure(typeof text==='string'&&text.trim()&&text.length<50000,'请填写任务');
    ensure(paths.length<=24&&new Set(paths.map(normalize)).size===paths.length,'文件过多或重复');
    for(const f of paths)safe(this.root,f);
    for(const dep of depends)this.get(dep);
    const t={id,text,group,engine,model:modelId(model),paths:[...paths],depends:[...depends],round:0,state:'queued',created:Date.now(),history:[]};
    this.items.push(t);try{this.save()}catch(e){this.items.pop();throw e}return t;
  }
  close(){
    if(this.closing)return;
    this.closing=true;
    for(const [id,ctrl] of this.controllers){
      const t=this.get(id);
      try{if(t.state==='running')this.stop(id,'应用关闭，可重新运行')}
      catch{t.state='paused';t.error='退出时未能保存'}
      finally{ctrl.abort()}
    }
  }
  blocked(t){
    if(this.closing)return '正在退出';
    if(t.depends.some(id=>this.get(id).state!=='done'))return '等待前序任务';
    if(this.controllers.has(t.id))return '等待上轮执行器退出';
    if(this.items.filter(j=>j.state==='running'||this.controllers.has(j.id)).length>=this.limit)return '等待可用席位';
    if(this.items.some(j=>j!==t&&(this.controllers.has(j.id)||['running','testing','returned','review'].includes(j.state))&&overlap(t,j)))return '等待同一文件完成集成';
    return '';
  }
  claim(id,engine='session'){
    const t=this.get(id);
    ensure(t.engine===engine&&t.state==='queued','不可重复或跨执行器领取');
    const reason=this.blocked(t);ensure(!reason,reason);
    const key=crypto.randomUUID(),dir=path.join(this.directory,key);
    const before=require('./local-snapshot.cjs').snapshot(this.root,t.paths).map(({file,hash})=>({file,hash}));
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
    fs.mkdirSync(dir,{mode:0o700});
    try{
    for(const {file,hash} of before)if(hash){
      const dest=safe(dir,file);fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.copyFileSync(safe(this.root,file),dest,fs.constants.COPYFILE_EXCL);
    }
    ensure(JSON.stringify(digest(dir,t.paths))===JSON.stringify(before),'复制时文件发生变化，请重试');
    const lease={key,role:'developer',round:t.round+1,engine,model:t.model,dir,root:this.root,before,candidate:sha(JSON.stringify([id,t.text,before])),at:Date.now()};
    this.update(t,{lease,round:lease.round,state:'running',error:'',result:null});
    return structuredClone(lease);
    }catch(e){fs.rmSync(dir,{recursive:true,force:true});throw e}
  }
  finish(id,key,result){
    const t=this.get(id);
    ensure(t.state==='running'&&key===t.lease.key,'已过期的任务回执');
    const after=digest(t.lease.dir,t.paths);
    const receipt={...result,after,at:Date.now(),changed:after.filter((r,i)=>r.hash!==t.lease.before[i].hash).map(r=>r.file)};
    this.update(t,{state:'returned',result:receipt});
  }
  stop(id,error='已停止'){
    const t=this.get(id);ensure(['running','queued'].includes(t.state),'任务已交回');
    this.update(t,{state:'paused',error});this.controllers.get(id)?.abort();
  }
  retry(id,text){
    const t=this.get(id);ensure(['paused','returned','review'].includes(t.state),'任务无法重试');
    const history=t.history.concat({lease:t.lease,result:t.result,error:t.error,text:t.text});
    this.update(t,{history,state:'queued',text:text||t.text,error:'',result:null,lease:null});
  }
  async execute(id){
    const t=this.get(id);ensure(t.engine!=='session','当前会话须手动领取');
    const lease=this.claim(id,t.engine),ctrl=new AbortController();this.controllers.set(id,ctrl);
    try{

      const agent={provider:t.engine==='agy'?'agy-cli':'codex',role:'developer',timeoutMs:300000};
      if(t.engine==='codex')agent.args=[...(t.model?['--model',t.model]:[]),'--ignore-user-config','--ignore-rules','--skip-git-repo-check'];
      else if(t.model)agent.model=t.model;
      const prompt=(t.paths.length?'只在当前隔离目录中修改以下文件，不能提交、联网或访问外部目录。允许的文件名 '+JSON.stringify(t.paths):'只提供分析结果，不能修改任何文件。')+'\n'+t.text;
      const res=await require('../worker.cjs').invokeAgent({agents:{dev:agent}},'dev',prompt,{cwd:lease.dir,role:'developer',mode:'initial',signal:ctrl.signal});
      ensure(res.code===0&&!res.failure,'执行未完成 · '+(res.failure?.code||'请检查登录或模型'));
      const c=res.context||{},reported=c.reportedModel||(c.modelSource==='reported'?c.model:'');
      ensure(!t.model||!reported||t.model===reported,'执行器回报与指定模型不一致');
      ensure(!t.paths.length||digest(lease.dir,t.paths).some((r,i)=>r.hash!==lease.before[i].hash),'未产出指定文件的更改，可调整任务后重试');
      this.finish(id,lease.key,{message:res.message||'',requested:t.model,sent:c.sentModel??t.model,reported,source:c.modelSource||'unknown',tokens:c.tokens});
    }catch(e){if(t.lease?.key===lease.key&&t.state==='running'){
        try{this.stop(id,e.message)}catch(err){t.state='paused';t.error='无法保存任务，请检查磁盘空间';throw err}
      }}
    finally{if(this.controllers.get(id)===ctrl){this.controllers.delete(id);this.onRelease()}}
    return t;
  }
  async drain(){
    if(this.mode==='session'||this.closing)return;
    const next=()=>this.items.find(t=>t.engine!=='session'&&t.state==='queued'&&!this.blocked(t));
    const slot=async()=>{let job;while((job=next())){try{await this.execute(job.id)}catch(e){if(job.state==='queued')this.stop(job.id,e.message);else throw e}}};
    const results=await Promise.allSettled(Array.from({length:this.limit},slot));
    const failure=results.find(r=>r.status==='rejected');if(failure)throw failure.reason;
  }
}
module.exports={MixedRun,safe,digest,sha};
