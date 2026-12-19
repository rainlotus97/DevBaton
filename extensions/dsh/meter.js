import {createHash} from 'node:crypto';
import usage from '../../delivery/usage.cjs';

// DSH input excludes cache reads and writes. A stream may repeat the
// counters in the final message. Account only the settled attempt once.
export function settled(event){
  const {data,type}=event;
  if(!['assistant/message','assistant/attempt'].includes(type))return;
  const u=data.usage??data.stream?.findLast?.(chunk=>chunk.type==='usage')?.usage;
  const t=usage.counters(u,true);
  if(!t)return;
  t.input+=(t.cacheRead??0)+(t.cacheWrite??0);
  return t;
}
export function nativeMeter(ctx,core){
  const active=new WeakMap();
  ctx.on('session/event',(session,event)=>{
    if(event.type!=='turn/end')return;
    const target=active.get(session);
    active.delete(session);
    if(!target?.projectId||target.turn!==event.data.turn||session.header?.cwd!==target.cwd||
      (session.header?.id??session.id)!==target.id)return;
    const {id,cwd,projectId,start}=target;
    // One receipt per settled attempt, including the answer following
    // the DevBaton tool. Each model selection belongs to this session only.
    let model=target.model;
    const rows=[];
    for(let seq=start;seq<event.seq;seq++){
      const item=session.eventAt(seq);
      if(!item||item.seq!==seq)return;
      if(item.type==='request/context')model=usage.modelName(item.data.model);
      const tokens=settled(item);
      if(!tokens||!tokens.input&&!tokens.output)continue;
      const receipt=createHash('sha256').update(JSON.stringify(['dsh',id,seq])).digest('hex');
      rows.push({host:'dsh',role:'desktop',receipt,usage:{...tokens,...(model&&{model})}});
    }
    return (async()=>{
      for(const row of rows)await core.recordUsage(id,cwd,projectId,row);
    })().catch(()=>{/* Metering cannot stop the host turn. */});
  });
  return (session,projectId)=>{
    const id=session?.header?.id??session?.id,cwd=session?.header?.cwd;
    if(!id||!cwd||!projectId||!session.eventAt)return;
    const old=active.get(session);
    let start,turn,model;
    for(let seq=session.seq-1;seq>=Math.max(0,session.seq-4096);seq--){
      const e=session.eventAt(seq);
      if(!e||e.type==='turn/end'&&start==null)return;
      if(e.type==='turn/start'&&start==null){start=seq;turn=e.data.turn}
      if(start!=null&&e.type==='request/context'){model=usage.modelName(e.data.model);break}
    }
    if(start==null||turn==null)return;
    if(old&&old.turn===turn&&old.projectId!==projectId)projectId=null;
    active.set(session,{id,cwd,projectId,turn,start,model});
  };
}
