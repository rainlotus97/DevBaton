'use strict';
const {openSessions,publicText}=require('./sessions.cjs');
const {openHarness}=require('./harness.cjs');
const native=require('./native.cjs');
const {requireThat}=require('../protocol.cjs');

function discussion({project,repo,state,runNative=native.runNative}){
  const sessions=openSessions({project,repo,state});
  const provider=openHarness({project,state});
  const jobs=new Map();
  let closed=false;
  function view(id,ifVersion){
    const job=jobs.get(id);
    if(job&&job.version===ifVersion){
      return {unchanged:true,id,version:ifVersion,status:'running',progress:job.progress};
    }
    const current=sessions.get(id);
    return {...current,progress:jobs.get(id)?.progress||[]};
  }
  function send(id,version){
    const current=sessions.get(id);
    requireThat(!jobs.has(id),'会话仍在运行');
    const turn=sessions.begin(id,{version});
    const controller=new AbortController();
    const job={controller,progress:[],version:version+1};
    jobs.set(id,job);
    const onEvent=event=>{
      if(controller.signal.aborted||event.type==='text')return;
      const text=event.type==='tool'?[event.name,event.status].join(' · '):event.text;
      if(text)job.progress=[...job.progress.slice(-7),publicText(text).slice(0,160)];
    };
    const opts={cwd:repo,signal:controller.signal,onEvent};
    job.done=Promise.resolve().then(()=>{
      opts.signal.throwIfAborted();
      return turn.engine==='harness'
        ?provider.run(turn,{...opts,history:current.messages,summary:current.summary})
        :runNative(turn,opts);
    }).then(result=>{
      if(!closed&&!opts.signal.aborted)sessions.finish(id,{...result,turnId:turn.turnId});
    }).catch(e=>{
      if(!closed&&!opts.signal.aborted)sessions.fail(id,{turnId:turn.turnId,error:e.message});
    }).finally(()=>{if(jobs.get(id)===job)jobs.delete(id)});
    return view(id);
  }
  function call(action,args={}){
    const {id,version}=args;
    switch(action){
      case 'talk.list':return sessions.list();
      case 'talk.create':return sessions.create({engine:args.engine});
      case 'talk.get':return view(id,args.ifVersion);
      case 'talk.save':return sessions.save(id,{version,draft:args.draft,fileIds:args.fileIds});
      case 'talk.send':return send(id,version);
      case 'talk.cancel':{
        requireThat(jobs.has(id),'当前进程没有可取消的任务');
        const next=sessions.cancel(id,{version});
        const old=jobs.get(id);
        jobs.delete(id);
        old.controller.abort();
        return next;
      }
      case 'provider.get':return provider.get();
      case 'provider.save':return provider.save(args);
      case 'provider.test':return provider.test(args);
      case 'native.probe':return native.probeNative(args.engine,{cwd:repo});
      default:throw Error('未知会话操作');
    }
  }
  return {call,wait:id=>jobs.get(id)?.done,
    attach:(id,{version,bytes,name})=>sessions.attach(id,{version,bytes,name}),
    preview:(id,fileId)=>sessions.preview(id,fileId),
    close(){
      if(closed)return;
      for(const [id,job] of jobs){
        job.controller.abort();
        const row=sessions.get(id);
        if(row.status==='running')sessions.cancel(id,{version:row.version});
      }
      closed=true;
      sessions.close();
    }};
}
module.exports={discussion};
