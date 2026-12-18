// The Host resolves the session. The browser must never choose a directory or an endpoint.
import {Client} from '../../delivery/mcp.cjs';
import endpoint from '../../delivery/desktop/endpoint.cjs';
export const inject=['webServer','connection','sessionController'];
export function apply(ctx){
  const clients=new Map();
  ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/api/devbaton',handler:async(req,res)=>{
    const reject=ctx.connection.requestRejection(req);
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    const send=(code,value)=>{res.statusCode=code;res.end(JSON.stringify(value))};
    if(reject!==undefined||req.headers['x-devbaton']!=='1'||req.method!=='GET'||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))return send(reject??403,{error:'需要本机 DSH 会话'});
    try{
      const id=new URL(req.url,'http://localhost').searchParams.get('session');
      const {items}=await ctx.sessionController.list({},AbortSignal.timeout(3000));
      const cwd=items.find(row=>row.sessionId===id)?.cwd;
      if(!cwd)return send(409,{error:'请打开本地项目会话'});
      let entry=clients.get(id);
      if(!entry||entry.cwd!==cwd){
        if(clients.size>=32)clients.delete(clients.keys().next().value);
        entry={cwd,client:new Client(endpoint.endpoint)};
        clients.set(id,entry);
      }
      const {client}=entry;
      const {projectId}=await client.call('open_workspace',{directory:cwd,lookupOnly:true});
      if(!projectId)return send(200,{unbound:true});
      if(entry.bound!==projectId){
        await client.call('open_workspace',{directory:cwd,existingOnly:true,projectId});
        entry.bound=projectId;
      }
      const {cards}=await client.call('workflow',{projectId,action:'task_board',input:{action:'list'}});
      return send(200,{projectId,total:cards.length,ready:cards.filter(c=>c.ready).length,
        url:endpoint.origin+endpoint.workspacePath(projectId,new URLSearchParams({view:'plan'}))});
    }catch{clients.clear();return send(503,{error:'请检查 DevBaton 本机服务和项目绑定'})}
  }}),'devbaton: session status');
}
