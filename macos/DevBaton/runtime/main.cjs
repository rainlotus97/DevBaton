'use strict';
const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline');
const load=name=>require('../../../delivery/'+name+'.cjs');
const {projects}=load('desktop/local-project'),{detectEnvironment}=load('desktop/dev-environment');
const {repositoryProfile}=load('desktop/repository-profile'),{projectAccess}=load('desktop/project-access');
const {openSessions}=load('studio/sessions'),{runNative,probeNative,discoverRunners}=load('studio/native');
const {listModels,modelId}=load('studio/invocation'),{MixedRun,digest,safe,sha}=load('studio/task-routing');
const state=process.env.DEVBATON_STATE;
const installed=path.resolve(__dirname,'../../../../../_CodeSignature/CodeResources');
function identity(){
  if(!fs.existsSync(installed)||process.platform!=='darwin')return null;
  return {platform:process.platform,build:process.env.DEVBATON_VERSION||'local',digest:sha(fs.readFileSync(installed))};
}
const build=identity();
const trials=build&&load('studio/deployment').desktopTrial(build);
function capture(p,t,scene){
  if(!trials)return ()=>{};
  const fields={project:p.id,task:t.id,round:t.round,actor:String(process.getuid()),scene};
  const nonce=trials.begin(fields);
  return ()=>{t.experience=trials.observe(nonce,{...fields,...identity(),state:t.state,completedAt:t.accepted})};
}
const db=projects(state),queues=new Map(),dialogs=new Map(),active=new Map();
let closing=false;
const lifetime=new AbortController();
const send=event=>!closing&&process.stdout.write(JSON.stringify(event)+'\n');
const notify=()=>send({event:'changed',payload:db.data.active});
const save=()=>{db.save();notify()};
function drain(q){if(!closing)q.drain().catch(()=>send({event:'warning',payload:'无法保存任务，请检查可用磁盘空间'}))}
function scheduleChecks(p){
  if(closing)return db.save();
  for(const t of p.tasks){
    if(t.state!=='returned'||!t.paths.length||t.result.checks)continue;
    t.state='testing';
    void Promise.resolve().then(async()=>{
      try{
        verify(p,t);check(t.result.changed.length,'没有指定范围内的改动，请调整任务');
        const checks=await require('./checks.cjs').checkChanges(t);
        verify(p,t);t.result.checks=checks;t.state='returned';
      }catch(e){t.error=e.message;t.state='paused'}
      save();drain(queue(p));
    }).catch(()=>send({event:'warning',payload:'请检查文件及磁盘空间'}));
  }
  save();
}
const check=(ok,message)=>{if(!ok)throw Error(message)};
function sessions(p){
  if(!dialogs.has(p.id))dialogs.set(p.id,openSessions({project:p.id,repo:p.directory,state}));
  return dialogs.get(p.id);
}
function queue(p){
  if(!queues.has(p.id))queues.set(p.id,new MixedRun({root:p.directory,items:p.tasks,mode:'mixed',
    directory:path.join(state,'runs',p.id),onRelease:notify,save:()=>scheduleChecks(p)}));
  return queues.get(p.id);
}
function view(){
  const {active,theme,projectList,welcomed}=db.data;
  const p=db.get(),basic={active,theme,welcomed,projects:projectList.map(({id,name,directory})=>({id,name,directory}))};
  if(!p)return basic;
  try{fs.accessSync(p.directory,fs.constants.R_OK|fs.constants.X_OK);if(fs.realpathSync(p.directory)!==p.directory)throw Error()}catch{return {...basic,offline:true}}
  const q=queue(p);
  return {...basic,p:{...p,tasks:p.tasks.map(({history,lease,result,...t})=>({...t,output:lease?.dir,key:lease?.key,blocked:t.state==='queued'?q.blocked(t):'',
    result:result&&{...result,message:result.message?.slice(0,10000)}})),threads:sessions(p).list().map(({id,title,engine,model,status})=>({id,title,engine,model,status}))}};
}
let generation=0;
async function open(dir){
  const tag=++generation;
  const [repo,env]=await Promise.all([repositoryProfile(dir),detectEnvironment(dir)]);
  check(tag===generation,'已选择其他目录');
  const p=db.open(dir);
  Object.assign(p,{env,repo,access:projectAccess({...repo,projectId:p.id,target:p.delivery.target},p.delivery.grant)});
  db.data.welcomed=true;db.save();return view();
}
async function chat(p,arg){
  const talk=sessions(p);
  let s=arg.id?talk.get(arg.id):talk.create({engine:arg.engine,model:arg.model});
  for(const file of arg.files||[]){
    const st=fs.lstatSync(file);check(st.isFile()&&st.size<15*1024*1024,'请选择小于 15 MB 的普通文件');
    s=talk.attach(s.id,{version:s.version,name:path.basename(file),bytes:fs.readFileSync(file)});
  }
  s=talk.save(s.id,{draft:arg.text,version:s.version});
  const turn=talk.begin(s.id,{version:s.version});
  const ctrl=new AbortController(),opts={cwd:p.directory,signal:ctrl.signal,onEvent:e=>{
    if(e.type==='status')send({event:'progress',payload:{id:s.id,text:e.text}});
  }};
  active.set(s.id,ctrl);
  const panel=load('studio/panel-agent');
  void (async()=>{
    try{
      const members=p.members.filter(m=>m.advice&&(m.provider!==turn.engine||m.model!==turn.model));
      const r=await panel.brainstorm(turn,{members,enabled:members.length>0,budget:members.length},opts);
      const answer=await runNative(r.turn,opts);
      talk.finish(s.id,{...answer,turnId:turn.turnId});
      if(r.notice||r.reports?.length){p.consults??={};p.consults[s.id]={notice:r.notice,reports:r.reports};db.save()}
    }catch(e){talk.fail(s.id,{turnId:turn.turnId,error:ctrl.signal.aborted?'已停止，草稿已保留':e.message})}
    finally{active.delete(s.id);notify()}
  })();
  return talk.get(s.id);
}
function verify(p,t){
  check(t.result&&t.lease&&p.directory===t.lease.root,'任务尚未交回');
  const current=digest(p.directory,t.paths),after=digest(t.lease.dir,t.paths);
  check(JSON.stringify(t.result.after)===JSON.stringify(after),'副本已变化，请重新执行');
  check(JSON.stringify(t.lease.before)===JSON.stringify(current),'项目文件已变化，请重做这项任务');
  return after;
}
function describe(p,t){
  verify(p,t);
  const contents=(dir,f)=>{const dest=safe(dir,f);if(!fs.existsSync(dest))return null;
    const b=fs.readFileSync(dest);check(b.length<256000&&!b.includes(0),'大文件或二进制文件请在 Finder 中查看');return b.toString()};
  return t.result.changed.map(file=>({file,before:contents(p.directory,file),after:contents(t.lease.dir,file)}));
}
async function review(p,t,retainReview){
  check(t.state==='returned','任务当前不能评审');
  const code=JSON.stringify(describe(p,t)),candidateSha=sha(code);
  const [primary,...members]=p.members.filter(m=>m.review);
  check(primary,'请在设置中启用评审成员');
  check(code.length<96000,'本次变更超过独立评审容量，请缩小范围');
  t.state='review';save();
  try{
    const r=await load('studio/panel-agent').reviewCandidate({candidateSha,project:p.id,round:t.round,primary,
      retainReview,enabled:members.length>0,members,budget:members.length,code,evidence:JSON.stringify({task:t.text,hashes:t.result.after,report:t.result.message?.slice(0,1600)})},
      {state,cwd:t.lease.dir,signal:AbortSignal.timeout(240000)});
    verify(p,t);t.result.review=r;
  }finally{t.state='returned';save()}
}
async function handle(method,a){
  switch(method){
    case 'state':return view();
    case 'detect':return a.engine?probeNative(a.engine,{cwd:state,signal:lifetime.signal}):discoverRunners({cwd:state,signal:lifetime.signal});
    case 'models':return listModels(a.engine,{cwd:state,signal:lifetime.signal});
    case 'theme':db.data.theme=a.theme;db.save();return view();
    case 'open':return open(a.dir);
    case 'select':return open(db.get(a.id).directory);
  }
  const p=db.get();check(p&&p.id===a.project,'项目已切换，请重新打开');
  check(fs.realpathSync(p.directory)===p.directory,'项目目录已改变，请重新选择');
  const q=queue(p),talk=sessions(p);
  if(method==='handoff')return load('desktop/setup-handoff').guidance({selected:true,scope:a.scope,repo:p.repo,env:p.env});
  if(method==='scope')return talk.scope(a.id);
  if(method==='thread')return talk.get(a.id);
  if(method==='chat')return chat(p,a);
  if(method==='scratch'){p.scratch=a.text.slice(0,50000);db.save();return true}
  if(method==='cancelChat'){active.get(a.id)?.abort();return}
  if(method==='access'){
    const repo=await repositoryProfile(p.directory);
    check(repo.host===p.repo.host&&JSON.stringify(repo.push)===JSON.stringify(p.repo.push),'远端已改变，请重新识别');
    const {grant,access}=await load('desktop/forge-access').inspectAccess({repo,projectId:p.id,target:a.target,policy:a.policy,
      provider:repo.provider||'gitea',confirmedHost:a.confirmedHost});
    return {access};
  }
  if(method==='members'){
    check(Array.isArray(a.members)&&a.members.length<=6,'最多可添加六位成员');
    check(new Set(a.members.map(m=>m.name.trim())).size===a.members.length&&new Set(a.members.map(m=>m.provider+'/'+m.model.toLowerCase())).size===a.members.length,'成员名称或型号重复');
    for(const m of a.members){check(m.name.trim()&&m.name.length<=64&&modelId(m.model),'请填写成员名称和型号');check(['codex','agy-cli','claude'].includes(m.provider),'无效执行器')}
    p.members=a.members;db.save();return view();
  }
  if(method==='create'){
    check(a.tasks?.length>0&&a.tasks.length<=100,'请分配 1 到 100 项任务');
    const newTasks=[];
    const group=a.tasks[0]?.group||new Date().toLocaleString('zh-CN',{hour12:false})+' 创建';
    try{
      for(const task of a.tasks){
        const job=q.add({...task,group,depends:task.serial&&newTasks.length?[newTasks.at(-1).id]:task.depends||[]});
        if(task.origin)job.origin=task.origin;
        newTasks.push(job);
      }
    }catch(e){p.tasks.splice(p.tasks.length-newTasks.length,newTasks.length);save();throw e}
    drain(q);return view();
  }
  const t=q.get(a.id);
  if(method==='finish')check(t.lease?.key===a.key,'已过期的领取记录');
  if(method==='summary'){
    const jobs=require('../Trial/groups.cjs').validateGroup(p.tasks,a.selected);
    return require('../Trial/summary.cjs').summarize(jobs).map((item,i)=>({...item,
      receipt:jobs[i].experience?.receipt,version:jobs[i].experience?.build}));
  }
  if(method==='release'){
    check(t.state==='done'&&t.result?.tree&&t.paths.length,'此任务未保留可交付的文件');
    return {tree:t.result.tree,paths:t.result.changed,candidate:t.result.candidate,repo:p.repo,head:p.repo.head};
  }
  if(method==='candidate'){
    check(t.state==='done'&&t.paths.length&&t.result?.tree&&t.result.tree===a.tree,'选中的成果已改变');
    const repo=await repositoryProfile(p.directory);
    check(repo.host&&repo.host===a.host&&JSON.stringify(repo.push)===JSON.stringify(p.repo.push),'远端有变，请重新识别');
    const {grant,access}=await load('desktop/forge-access').inspectAccess({repo,projectId:p.id,target:a.target,policy:'pr',
      provider:repo.provider||'gitea',confirmedHost:a.host});
    check(grant?.targetSha&&access.create&&access.push&&access.commit,access.reason||'缺少提交、推送或 PR 权限，未更改项目');
    const project={...p,delivery:{policy:'pr',target:a.target,grant}};
    const result=await load('studio/publication-job').publicationJob({state,project,task:t,selected:true,targetSha:grant.targetSha});
    if(result.checkpoint?.candidateSha){
      t.result.candidate={sha:result.checkpoint.candidateSha,target:a.target,base:grant.targetSha};
      db.save();
    }
    return {reason:result.reason,status:result.status,candidate:t.result.candidate};
  }
  switch(method){
    case 'hide':check(t.state==='paused','只能收起暂停任务');t.hidden=!t.hidden;break;
    case 'claim':q.claim(t.id);break;
    case 'finish':
      check(t.engine==='session'&&a.text?.trim(),'请填写实现记录');
      q.finish(t.id,t.lease.key,{message:a.text,source:'session'});break;
    case 'stop':q.stop(t.id);break;
    case 'retry':check(t.state!=='review','正在评审');q.retry(t.id,a.text);t.hidden=false;break;
    case 'detail':return describe(p,t);
    case 'review':await review(p,t,a.retainReview===true);break;
    case 'accept':{
      const items=a.ids.map(id=>q.get(id));
      check(items.every(i=>i.state==='returned'&&i.result&&!i.result.changed.length&&!i.paths.length),'含代码的任务应单独核对差异');
      check(new Set(items.map(t=>t.id)).size===items.length&&new Set(items.map(t=>t.group)).size===1,'请勾选同组任务');
      const undo=structuredClone(items);const record=items.map(item=>capture(p,item,'task.accept'));
      try{
      items.forEach((item,i)=>{item.result.tree=sha(JSON.stringify([item.id,item.round,item.result.message]));item.state='done';item.accepted=Date.now();record[i]()});db.save()
      }catch(e){items.forEach((item,i)=>{delete item.accepted;delete item.experience;Object.assign(item,undo[i])});throw e}
      notify();drain(q);return view();
    }
    case 'integrate':{
      check(t.state==='returned'&&t.round===a.round,'任务已更新');
      check(t.result?.checks?.length>0,'文件检查尚未完成');
      const changes=describe(p,t);
      check(changes.length||!t.paths.length,'未产出文件变更，请打回或查看副本');
      check(!t.result.review||t.result.review.status==='PASS','评审未通过，请先打回修改');
      const complete=capture(p,t,'changes.integrate');
      const undo=structuredClone(t);
      load('studio/local-result').integrate(p,t,changes,tree=>{
        try{
          t.result.tree=tree;t.result.publication='local';
          t.state='done';t.accepted=Date.now();complete();db.save();
        }catch(e){delete t.experience;delete t.accepted;Object.assign(t,undo);throw e}
      });
      notify();drain(q);return view();
    }
    default:throw Error('不支持的操作');
  }
  save();drain(q);return view();
}
for(const p of db.data.projectList){
  for(const t of p.tasks){
    if(t.state==='review')t.state='returned';
    if(t.state==='testing'||t.state==='returned'&&t.paths.length&&!t.result?.checks?.length){t.state='paused';t.error='上次文件检查未完成'}
    if(t.state==='queued'&&t.engine!=='session'){t.state='paused';t.error='上次排队中断，请确认后继续'}
  }
  if(p.id===db.data.active&&fs.existsSync(p.directory)&&fs.realpathSync(p.directory)===p.directory)queue(p);
}
const input=readline.createInterface({input:process.stdin});
input.on('line',async line=>{
  let id;
  try{const m=JSON.parse(line);id=m.id;const value=await handle(m.method,m.params||{});send({id,result:value??null})}
  catch(e){send({id,error:e.message||'操作失败'})}
});
function shutdown(){
  if(closing)return;
  closing=true;lifetime.abort();
  for(const controller of active.values())controller.abort();
  for(const q of queues.values())q.close();
  setTimeout(()=>process.exit(0),350).unref();
}
input.on('close',shutdown);process.on('SIGTERM',shutdown);
