// Live data is ephemeral. Persist only the final reply and the safe tool summary.
function briefStream(read) {
  const channels = new Map(), turns = new Map();
  function push(briefId,event) {
    for (const response of channels.get(briefId) || []) {
      if (response.writableLength > 256*1024) response.destroy();
      else response.write('data: '+JSON.stringify(event)+'\n\n');
    }
  }
  function listen(briefId,res) {
    const item=read({briefId});
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no'});
    const group=channels.get(briefId) || new Set();
    group.add(res);
    channels.set(briefId,group);
    const state=turns.get(briefId);
    res.write('retry: 1200\ndata: '+JSON.stringify({type:'snapshot',version:item.version,busy:item.busy,
      text:state?.text || '',tools:[...(state?.tools.values() || [])]})+'\n\n');
    const heart=setInterval(()=>res.write(': alive\n\n'),15000);
    res.on('close',()=>{
      clearInterval(heart);
      group.delete(res);
      if(!group.size) channels.delete(briefId);
    });
  }
  function start({briefId,version}) {
    const state={version,text:'',tools:new Map()};
    turns.set(briefId,state);
    return event=>{
      if (turns.get(briefId)!==state) return;
      if(event.type==='text' && typeof event.text==='string') {
        const text=event.text.slice(0,32768-state.text.length);
        if (!text) return;
        state.text+=text;
        push(briefId,{type:'text',text,version});
      } else if(event.type==='tool') {
        if(!['running','done','failed'].includes(event.status) ||
            !/^[a-zA-Z0-9_.:-]{1,96}$/.test(event.name) || typeof event.id!=='string') return;
        const id=event.id.slice(0,96);
        if(state.tools.size>=40 && !state.tools.has(id)) return;
        const tool={id,name:event.name,status:event.status};
        state.tools.set(id,tool);
        push(briefId,{type:'tool',tool,version});
      }
    };
  }
  function summary(item,unfinished='unknown') {
    const state=turns.get(item.briefId);
    return state?.version===item.version && state.tools.size ? [...state.tools.values()].map(
      tool=>tool.status==='running'?{...tool,status:unfinished}:tool) : undefined;
  }
  function changed({briefId,version,busy}) {
    turns.delete(briefId);
    push(briefId,{type:'changed',version,busy});
  }
  function close() {
    for(const group of channels.values()) for(const res of group) res.end();
    channels.clear();
    turns.clear();
  }
  return {listen,start,summary,changed,close};
}
module.exports={briefStream};
