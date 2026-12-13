// Streamable HTTP, JSON responses. The UI and text transports negotiate
// independently. Durable state is in project storage, never in a connection.
const {randomUUID} = require('node:crypto');
const {body,send} = require('../mcp.cjs');
const versions=new Set(['2025-11-25','2025-06-18','2025-03-26','2024-11-05']);
function mcpHttp(createSession) {
  const sessions=new Map();
  const idle=24*60*60*1000;
  return async function handle(req,res) {
    const reject=(status,message)=>send(res,status,{jsonrpc:'2.0',id:null,error:{code:-32600,message}});
    if(!['POST','DELETE'].includes(req.method)){
      res.setHeader('Allow','POST, DELETE');
      return reject(405,'Use POST for JSON-RPC or DELETE to disconnect');
    }
    const now=Date.now();
    for(const [id,session] of sessions)if(session.last+idle<now)sessions.delete(id);
    const key=req.headers['mcp-session-id'];
    const client=sessions.get(key);
    if(key&&!client)return reject(404,'Session expired. Initialize a new connection');
    if(req.method==='DELETE'){
      if(!client)return reject(400,'Missing MCP-Session-Id');
      sessions.delete(key);
      res.writeHead(204);
      return res.end();
    }
    if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')
      return reject(415,'Expected application/json');
    const version=req.headers['mcp-protocol-version'];
    if(version&&!versions.has(version))return reject(400,'Unsupported MCP protocol version');
    let packet;
    try {packet=await body(req);}
    catch(e){return reject(400,e.message);}
    if(packet?.jsonrpc!=='2.0'||typeof packet.method!=='string')return reject(400,'Invalid JSON-RPC message');
    if(packet.method==='initialize'){
      if(client||packet.id==null)return reject(400,'Initialize a separate session with a request ID');
      const dispatch=createSession();
      const response=await dispatch(packet);
      if(response?.result){
        if(sessions.size>=256)sessions.delete(sessions.keys().next().value);
        const id=randomUUID();
        sessions.set(id,{dispatch,last:now});
        res.setHeader('Mcp-Session-Id',id);
      }
      return send(res,200,response);
    }
    if(!client)return reject(400,'Initialize and send MCP-Session-Id');
    client.last=now;
    if(packet.id===undefined)return send(res,202,null);
    return send(res,200,await client.dispatch(packet));
  };
}
module.exports={mcpHttp};
