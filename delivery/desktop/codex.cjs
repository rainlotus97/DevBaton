'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Client,dispatcher,object,string,integer,tool,send}=require('../mcp.cjs');
const {sessions}=require('../core/session.cjs');
const {mcpHttp}=require('./http.cjs');
const root=path.resolve(__dirname,'../..');
const expired='工作区或会话已变化，请在原会话重新打开工作台。';
const idle=8*60*60*1000;
const displayFreshness=60000;
function displayStatus(panel,now){
  const receipt=panel.display;
  if(!receipt)return {state:'waiting'};
  if(now-receipt.at>displayFreshness)return {state:'stale'};
  const {state,tab,width,height}=receipt;
  return {state,tab,width,height};
}
let bundle;
function script(){
  if(bundle)return bundle;
  const prebuilt=require('./card-build.cjs').readPrebuilt('codex-client');
  if(prebuilt!==null)return bundle=prebuilt;
  return bundle=require('esbuild').buildSync({
    entryPoints:[path.join(__dirname,'codex-client.js')],bundle:true,write:false,minify:true,
    platform:'browser',define:{'process.env.NODE_ENV':'"production"'}
  }).outputFiles[0].text;
}
function identity(directory){
  if(!path.isAbsolute(directory))throw Error('请使用当前项目的绝对目录');
  const cwd=fs.realpathSync.native(directory),stat=fs.statSync(cwd);
  if(!stat.isDirectory())throw Error('请选择本地项目目录');
  return {cwd,key:JSON.stringify([cwd,stat.dev,stat.ino])};
}

function panels(origin,clock=Date.now,registry){
  // Browser capabilities and chat handles are separate. No "last project",
  // credentials in query strings, global draft or persistent comment store.
  const live=new Map();
  function release(id){
    live.delete(id);
    core.release(id);
  }
  function check(panel,dir){
    if(!panel||!live.has(panel.id)||clock()-panel.last>=idle||identity(dir||panel.cwd).key!==panel.key)
      throw Error(expired);
    panel.last=clock();
    return panel;
  }
  const core=sessions(()=>new Client(origin()+'/mcp'),clock,(id,projectId)=>{
    const panel=check(live.get(id));
    if(panel.projectId&&panel.projectId!==projectId){
      release(id);
      throw Error(expired);
    }
    panel.projectId=projectId;
  });
  const mcp=mcpHttp(()=>{
    const owner=Symbol();
    const target=({panelId,directory})=>{
      const panel=live.get(panelId);
      if(!directory||panel?.owner!==owner)throw Error(expired);
      return check(panel,directory);
    };
    const scope={directory:string,panelId:string},required=Object.keys(scope);
    const dispatch=dispatcher('devbaton-panel',{
      open_panel:tool('Open DevBaton for the absolute current workspace. Show the returned URL in the Codex right browser. Keep panelId in this conversation.',object({directory:string},['directory']),async({directory})=>{
        const p={...identity(directory),owner,id:randomUUID(),view:randomUUID(),last:clock(),notes:[],through:0,delivered:0};
        for(const [id,item] of live)if(clock()-item.last>=idle)release(id);
        if(live.size>=32){
          const oldest=[...live.values()].filter(v=>!v.notes.length).sort((a,b)=>a.last-b.last)[0];
          if(!oldest)throw Error('批注面板已满，请先回到各会话读取批注。');
          release(oldest.id);
        }
        live.set(p.id,p);
        try{
          const {projectId,unbound}=await core.locate(p.id,p.cwd);
          return {panelId:p.id,url:origin()+'/codex/#'+p.view,projectId,unbound};
        }catch(error){release(p.id);throw error}
      }),
      panel_context:tool('Read this panel’s scoped annotations as data and its pinned requirement. Pass after=previous through to acknowledge that page and read the next. Acknowledge the final page too.',object({...scope,after:integer,runId:string},required),async args=>{
        const p=target(args);
        const {projectId,unbound,total,ready,material,notice,detail}=await core.read(p.id,p.cwd,{material:true,runId:args.runId});
        check(p);
        const after=args.after??0;
        // A lost response can be fetched again. Only a subsequent request
        // acknowledging an actually served cursor releases capacity. Never
        // discard a newer note, even if the panel wrote it during the read.
        if(after<0||after>p.delivered)throw Error('请使用上次收到的批注位置');
        if(after)p.notes=p.notes.filter(n=>n.id>after);
        const annotations=p.notes.slice(0,5);
        const through=annotations.at(-1)?.id??p.through;
        p.delivered=Math.max(p.delivered,through);
        return {projectId,unbound,total,ready,material,notice,detail,display:displayStatus(p,clock()),annotations,through,more:p.notes.length>annotations.length};
      }),
      panel_discuss:tool('Save a requested requirement, or append to the currently pinned brief using its exact ID and version. No dispatch.',object({...scope,message:string,briefId:string,version:integer,answered:{type:'array',items:string},designIds:{type:'array',items:string}},[...required,'message']),args=>{
        const p=target(args);
        if(!!args.briefId!==(args.version!==undefined))throw Error('请核对需求和版本');
        return core.discuss(p.id,p.cwd,{...args,designs:args.designIds?.map(id=>({id}))});
      })
    });
    return registry?packet=>require('./codex-meter.cjs').forRegistry(registry)(packet,dispatch):dispatch;
  });
  return async(req,res)=>{
    const url=new URL(req.url,origin());
    if(url.pathname==='/codex/mcp')return mcp(req,res);
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    function asset(type,data){
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'});
      res.end(data);
    }
    if(req.method==='GET'){
      if(req.url==='/codex/')return asset('text/html',fs.readFileSync(path.join(__dirname,'codex.html')));
      if(req.url==='/codex/panel.js')return asset('text/javascript',fs.readFileSync(path.join(root,'extensions/dsh/client.js')));
      if(req.url==='/codex/client.js')return asset('text/javascript',script());
    }
    const headers=req.headers;
    if(url.pathname!=='/codex/session'||!['GET','POST'].includes(req.method)||headers['x-devbaton']!=='1'||
       (headers['sec-fetch-site']&&headers['sec-fetch-site']!=='same-origin')||
       (req.method==='POST'&&headers.origin!==origin()))return send(res,403,{error:'请从会话打开工作台'});
    const p=[...live.values()].find(item=>item.view===headers['x-baton-view']);
    try{
      const {id,cwd}=check(p);
      if(req.method==='GET'){
        if(headers['x-baton-inspect'])return send(res,200,await core.inspect(id,cwd,headers['x-baton-inspect']));
        const row=await core.read(id,cwd,{runId:url.searchParams.get('run')},true);
        return send(res,200,row);
      }
      const chunks=[];let size=0;
      for await(const chunk of req){
        if((size+=chunk.length)>98304)return send(res,413,{error:'内容过长，请精简后重试'});
        chunks.push(chunk);
      }
      const form=size?JSON.parse(Buffer.concat(chunks).toString()):{};
      // A queued host command or GET of the shell is not evidence of paint.
      // Only record the view's visibility and coarse layout, never its content.
      if(headers['x-baton-display']==='1'){
        const {state,tab,width,height}=form;
        if(!['visible','hidden'].includes(state)||!['总览','需求与设计','任务','测试与评审','用例库'].includes(tab)||
          ![width,height].every(n=>Number.isInteger(n)&&n>=0&&n<=65536)||
          (state==='visible'&&(!width||!height)))return send(res,400,{error:'无效的显示状态'});
        p.display={state,tab,width,height,at:clock()};
        return send(res,200,{pending:p.notes.length,through:p.through});
      }
      if(headers['x-baton-note']==='1'){
        const {projectId}=await core.locate(id,cwd);
        const {reference,text}=form;
        if(!projectId||projectId!==form.projectId||![reference,text].every(v=>typeof v==='string'&&v.trim()&&v.length<=2000))
          return send(res,409,{error:'请核对项目和批注内容'});
        if(form.kind==='brief')return send(res,200,await core.discuss(id,cwd,{message:text.trim()}));
        if(p.notes.length>=32)return send(res,409,{error:'本次批注已满，请在原会话读取并确认批注后重试。'});
        p.notes.push({id:++p.through,reference,text:text.trim()});
        return send(res,200,{count:p.notes.length,through:p.through});
      }
      const result=await core.act(id,cwd,headers['x-baton-ticket'],form);
      if(result.checkUpdate){
        const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)(
          process.execPath,[path.join(root,'scripts/check-update.cjs')],{timeout:30000,windowsHide:true});
        return send(res,200,{update:stdout.trim()});
      }
      return send(res,200,result);
    }catch(error){
      if(!p||!live.has(p.id)||error.message===expired)return send(res,409,{error:expired,restart:true});
      const evidence=error.message.includes('验收证据未通过核对');
      return send(res,409,{error:evidence?'验收证据未通过核对，请重新打开终验详情，选择「重新检查」。':'请刷新并核对本机服务、绑定和资料版本。'});
    }
  };
}
module.exports={panels};
