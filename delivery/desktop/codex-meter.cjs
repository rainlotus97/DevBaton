'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {counters,modelName}=require('../usage.cjs');
const {revisionFor}=require('../protocol.cjs');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const lifetime=8*3600000;

// Never enumerate chats or pick a recent file by directory. Resolve precisely
// the thread named by the host, including when several chats share one repo.
function snapshot(id,bindings,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
  if(typeof id!=='string'||!uuid.test(id)||!bindings)return;
  const root=fs.realpathSync(home);
  const db=new DatabaseSync(path.join(root,'state_5.sqlite'),{readOnly:true});
  let row;
  try{
    row=db.prepare('SELECT cwd,rollout_path,model,tokens_used FROM threads WHERE id=? AND archived=0').get(id);
  }finally{db.close()}
  if(!row||!row.cwd||!row.rollout_path)return;
  const binding=bindings.match(row.cwd,{bindingOnly:true});
  if(!binding?.identity)return;
  const file=fs.realpathSync(row.rollout_path);
  if(!file.startsWith(path.join(root,'sessions')+path.sep)||!file.endsWith('-'+id+'.jsonl'))return;
  const fd=fs.openSync(file,'r');
  try{
    const stat=fs.fstatSync(fd);
    if(!stat.isFile())return;
    // Read backwards in small blocks. Only decode token envelopes, never
    // retain assistant text, prompts, tool calls, session paths or auth.
    let end=stat.size,partial=Buffer.alloc(0);
    const min=Math.max(0,end-4*1024*1024);
    while(end>min){
      const size=Math.min(32768,end-min);
      const buf=Buffer.allocUnsafe(size);
      end-=size;
      if(fs.readSync(fd,buf,0,size,end)!==size)return;
      const data=Buffer.concat([buf,partial]);
      let right=data.length;
      while(right>0){
        const left=data.lastIndexOf(10,right-1);
        if(left<0&&end>0)break;
        const line=data.subarray(left+1,right);
        right=left;
        if(line.length>65536||!line.subarray(0,180).includes('"token_count"'))continue;
        const event=JSON.parse(line.toString());
        if(event.type!=='event_msg'||event.payload?.type!=='token_count')continue;
        const u=event.payload.info?.total_token_usage;
        const t=counters(u);
        if(!t||t.input+t.output!==u.total_tokens||u.total_tokens!==row.tokens_used)return;
        return {...t,cacheRead:t.cacheRead??0,model:modelName(row.model),
          binding:binding.identity,projectId:binding.projectId,file:stat.dev+':'+stat.ino,size:stat.size};
      }
      // Ignore very long non-event rows without repeatedly copying them.
      partial=right>65536?Buffer.alloc(0):data.subarray(0,Math.max(0,right));
    }
  }finally{fs.closeSync(fd)}
}
function difference(a,b){
  if(!a||!b||a.binding!==b.binding||a.projectId!==b.projectId||a.file!==b.file||b.size<a.size)return;
  const delta=counters({input:b.input-a.input,output:b.output-a.output,cacheRead:b.cacheRead-a.cacheRead});
  if(!delta||!delta.input&&!delta.output)return;
  return {...delta,...(a.model&&a.model===b.model&&{model:b.model})};
}

function operation(name,args){
  const input=args?.input;
  if(name==='workflow'&&args.action==='record_session_task'&&!args.describe&&input){
    return {key:JSON.stringify(['unit',input.runId,input.taskId]),start:input.status==='RUNNING',target:input};
  }
  if(name==='panel_discuss'||name==='compose_brief'||name==='design_turn'||name==='propose_plan'){
    return {key:'brief/'+args.briefId,start:name!=='propose_plan',target:args};
  }
  if(name==='task'&&args.action==='update'&&['doing','verify','done'].includes(args.status)){
    return {key:'task/'+args.taskId,start:args.status==='doing',standalone:true};
  }
}
// Shared across connections, not across registries. Serialize only metering
// boundaries of the same thread. A failed operation never consumes its anchor.
const meters=new WeakMap();
function forRegistry(registry){
  if(!meters.has(registry))meters.set(registry,createMeter(registry));
  return meters.get(registry);
}
function createMeter(registry,read=id=>snapshot(id,registry.bindings),now=Date.now){
  const windows=new Map(),locks=new Map();
  async function run(id,packet,op,dispatch){
    const time=now();
    for(const [k,w] of windows)if(time-w.at>lifetime)windows.delete(k);
    const previous=windows.get(id);
    const args=packet.params.arguments;
    let current;
    try{current=read(id)}catch{/* unsupported or busy local store */}
    const matches=previous&&op.key===previous.key;
    const delta=matches&&!op.start&&difference(previous.snapshot,current);
    // Never change routing to make a measurement fit. Side-panel calls
    // return the pinned project in the successful reply.
    const scoped=current&&(args.projectId===current.projectId||packet.params.name==='panel_discuss');
    const explicit=op.target?.usage;
    if(scoped&&delta&&!op.standalone&&explicit?.input===undefined&&explicit?.output===undefined){
      const usage={host:'codex',...delta,...(explicit?.model&&{model:explicit.model})};
      const target={...op.target,usage};
      packet={...packet,params:{...packet.params,arguments:op.target===args?target:{...args,input:target}}};
    }
    const out=await dispatch(packet);
    if(out?.error||!out?.result||out.result.isError)return out;
    const result=out.result.structuredContent;
    if(!scoped||result?.projectId&&result.projectId!==current.projectId){
      windows.delete(id);return out;
    }
    if(op.start){
      const key=['compose_brief','panel_discuss'].includes(packet.params.name)?'brief/'+result?.briefId:op.key;
      if(previous?.key===key&&previous.snapshot.binding===current.binding)return out;
      // An interleaved scope invalidates the old window instead of billing
      // the same requests to both scopes.
      if(windows.size>=128)windows.delete(windows.keys().next().value);
      windows.set(id,{snapshot:current,key,at:time});
    }else if(matches){
      windows.delete(id);
      if(op.standalone&&delta&&result?.taskId===args.taskId&&result.status===args.status){
        try{
          const project=await registry.resolve(current.projectId);
          if(project.info?.profile!=='inbox')await project.call('desktop_receipt',{
            host:'codex',role:'developer',receipt:revisionFor(['codex',id,op.key,previous.snapshot.input,current.input]),usage:delta});
        }catch{/* A failed accounting write must never replay the task. */}
      }
    }
    return out;
  }
  return (packet,dispatch)=>{
    const p=packet?.params,id=p?._meta?.threadId;
    const op=packet?.method==='tools/call'&&typeof id==='string'&&uuid.test(id)&&p.arguments&&operation(p.name,p.arguments);
    if(!op)return dispatch(packet);
    const job=(locks.get(id)||Promise.resolve()).catch(()=>{}).then(()=>run(id,packet,op,dispatch));
    locks.set(id,job);
    return job.finally(()=>{if(locks.get(id)===job)locks.delete(id)});
  };
}
module.exports={snapshot,difference,createMeter,forRegistry};
