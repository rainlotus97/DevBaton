#!/usr/bin/env node
// Use the running HTTP service even when the host has not loaded its native tools.
const {createHash}=require('node:crypto');
const {endpoint}=require('./endpoint.cjs');
const {panelUrl}=require('./selection.cjs');
const {requireThat}=require('../protocol.cjs');

function threadKey(thread=process.env.CODEX_THREAD_ID){
  if(thread)return createHash('sha256').update('UIForge panel\0'+thread).digest('hex').slice(0,32);
}
function parseTarget(target){
  if(!target)return {};
  if(!target.startsWith('http'))return JSON.parse(target);
  const url=new URL(target.replaceAll('\\&','&'));
  requireThat(url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)&&url.pathname==='/',
    '请传入 DevBaton 本机工作台链接');
  // Never connect to user-provided URLs. Only use the two public filter fields.
  return Object.fromEntries(['projectId','collection'].filter(k=>url.searchParams.has(k)).map(k=>[k,url.searchParams.get(k)]));
}
async function online(name='open_workspace',args={},url=endpoint,selectionId=threadKey()){
  const {Client,StreamableHTTPClientTransport}=await import('@modelcontextprotocol/client');
  const transport=new StreamableHTTPClientTransport(new URL(url));
  const client=new Client({name:'uiforge-conversation',version:'1.0.0'});
  try {
    await client.connect(transport);
    requireThat(client.getServerVersion()?.name==='uiforge-desktop','当前端口未连接到 DevBaton');
    if(client.getServerCapabilities()?.experimental?.['uiforge.directory']){
      const opening=name==='panel'||name==='open_workspace';
      const {directory=process.env.INIT_CWD||process.cwd(),...input}=args;
      const launch=await client.callTool({name:'open_workspace',arguments:{
        ...(opening?input:{existingOnly:true}),directory,panelKey:selectionId
      }});
      requireThat(!launch.isError,launch.content?.[0]?.text||'无法打开工作台');
      const panel=launch.structuredContent;
      if(opening)return name==='panel'?{url:panel.url,selectionId:panel.selectionId}:panel;
      args=input;
      if(name==='read_selection'&&!args.selectionId){
        requireThat(selectionId,'请传入打开面板时返回的 selectionId');
        args={selectionId:panel.selectionId};
      }
    }else if(name==='panel'){
      const result=await client.callTool({name:'open_workspace',arguments:args});
      requireThat(!result.isError,result.content?.[0]?.text||'无法打开工作台');
      return panelUrl(new URL(url).origin,args,selectionId);
    }
    if(name==='read_selection'&&!args.selectionId) {
      requireThat(selectionId,'请传入打开面板时返回的 selectionId');
      args={...args,selectionId};
    }
    const result=await client.callTool({name,arguments:args},undefined,{timeout:310000});
    requireThat(!result.isError,result.content?.[0]?.text||'无法读取工作台');
    return result.structuredContent;
  } finally {
    if(transport.sessionId)await transport.terminateSession().catch(()=>{});
    await client.close();
  }
}
if(require.main===module){
  Promise.resolve().then(()=>online(process.argv[2],parseTarget(process.argv[3])))
    .then(r=>console.log(JSON.stringify(r))).catch(e=>{
      console.error(e.message==='fetch failed'?'请先运行 npm run desktop，再打开本机工作台。':e.message);
      process.exitCode=1;
    });
}
module.exports={online,parseTarget,threadKey};
