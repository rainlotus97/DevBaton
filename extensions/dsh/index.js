import core from '../../delivery/core/session.cjs';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

// A linked checkout can change while DSH retains its backend module in
// memory. Don't accept even a valid click ticket across those installations.
function fingerprint(){
  const hash=createHash('sha256');
  for(const name of ['./index.js','./client.js','../../delivery/core/session.cjs',
    '../../delivery/core/contract.cjs','../../delivery/desktop/endpoint.cjs','../../delivery/mcp.cjs']){
    hash.update(readFileSync(new URL(name,import.meta.url)));
  }
  return hash.digest('hex');
}
const loaded=fingerprint();
function stale(){
  try{return fingerprint()!==loaded}catch{return true}
}
const restart='DevBaton 插件已更新或文件不完整。请检查安装目录，重启 DSH 后再操作。';
export const inject=['webServer','connection','sessionController','tools'];
export function apply(ctx){
  const session=core.sessions();
  ctx.tools.register({
    name:'devbaton_status',
    description:'Read the current DevBaton board and explicitly pinned brief. Pass a runId for check evidence. Never approves, dispatches or publishes.',
    parameters:{runId:{type:'string',description:'Optional run returned by this board.'}},
    output:{schema:{type:'object',properties:{summary:{type:'string'}},required:['summary'],additionalProperties:false},
      render:(_,v)=>[{type:'text',text:v.summary}]},
    async execute(args,exec){
      if(stale())return {summary:restart};
      const header=exec.agent?.session.header;
      const state=await session.read(header?.id??exec.agent?.session.id,header?.cwd,{runId:args.runId,material:true});
      const text=JSON.stringify(state);
      return {summary:text.length>5200?text.slice(0,5150)+'…（仅摘要，请到卡片查看完整内容）':text};
    }
  });
  ctx.effect(()=>ctx.webServer.register({kind:'exact',auth:'required',path:'/api/devbaton',handler:async(req,res,peer)=>{
    // Desktop 0.3 authenticates before calling a handler and forwards no
    // Origin or Fetch Metadata. Require its authenticated local owner peer.
    const legacy=typeof ctx.connection.requestRejection==='function';
    const desktop=!legacy&&peer?.principal?.kind==='owner'&&
      /(?:^|;\s*)dsh-desktop-session=/.test(req.headers.cookie||'')&&
      !req.headers.origin&&!req.headers['sec-fetch-site']&&
      peer.signal?.aborted===false;
    const reject=legacy?ctx.connection.requestRejection(req):desktop?undefined:403;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    const send=(code,value)=>{res.statusCode=code;res.end(JSON.stringify(value))};
    if(reject!==undefined||req.headers['x-devbaton']!=='1'||!['GET','POST'].includes(req.method)||
      !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))return send(reject??403,{error:'需要本机 DSH 会话'});
    try{
      if(stale())return send(409,{error:restart,restart:true});
      const params=new URL(req.url,'http://localhost').searchParams;
      const id=params.get('session');
      const {items}=await ctx.sessionController.list({},AbortSignal.timeout(3000));
      const cwd=items.find(row=>row.sessionId===id)?.cwd;
      if(!cwd)return send(409,{error:'请打开本地项目会话'});
      if(req.method==='POST'){
        if(!desktop&&req.headers['sec-fetch-site']!=='same-origin')return send(403,{error:'仅限本机卡片'});
        return send(200,await session.act(id,cwd,req.headers['x-baton-ticket']));
      }
      return send(200,await session.read(id,cwd,{runId:params.get('run')},true));
    }catch{
      return req.method==='POST'?send(409,{error:'操作未确认，请刷新并核对资料版本或任务状态'}):
        send(503,{error:'请检查 DevBaton 本机服务和项目绑定'});
    }
  }}),'devbaton: session status');
}
