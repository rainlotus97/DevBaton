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

// Studio actions are restricted to the local workbench, never the inbox
// extension, arbitrary MCP input, or a repository path supplied by a caller.
function serveStudio(registry,create){
  const services=new Map();
  const fs=require('node:fs'),path=require('node:path');
  let closed=false;
  async function handler(req,res) {
    res.setHeader('Cache-Control','no-store');
    const host='127.0.0.1:'+req.socket.localPort;
    const deny=(status,error)=>send(res,status,{error});
    if(req.method!=='POST'||req.headers.host!==host||req.headers.origin!=='http://'+host||
      req.headers['x-uiforge-inbox']!=='1')return deny(403,'只允许本机工作台操作');
    try{
      const upload=req.url==='/studio/file',preview=req.url==='/studio/preview';
      if(!upload&&!preview&&req.url!=='/studio/project')return deny(404,'未知项目操作');
      if(!req.headers['content-type']?.startsWith(upload?'application/octet-stream':'application/json'))return deny(415,'格式错误');
      const data=upload?{projectId:decodeURIComponent(req.headers['x-project']||'')}:await body(req);
      const id=data?.projectId;
      if(typeof id!=='string'||!/^[a-zA-Z][\w-]{0,31}$/.test(id))return deny(403,'项目不可用');
      let p;
      try{p=await registry.resolve(id,{identityOnly:true})}catch{return deny(503,'项目服务离线，请重新连接')}
      if(closed||!p||p.id!==id)return deny(403,'项目不符');
      const demo=!!(registry.previewProject||p.preview);
      const cfg=demo?null:registry.registeredConfigs?.().find(v=>v.id===id);
      const repo=demo?registry.root:cfg?.repo;
      if(!repo||!path.isAbsolute(repo)||!p.info?.workspaceKey&&!demo)return deny(403,'项目没有可用工作目录');
      const root=fs.realpathSync(repo);
      const key=JSON.stringify([p.info?.workspaceKey,id,root,demo]);
      const canRun=canRunProject(demo,cfg,p);
      let entry=services.get(id);
      if(entry&&entry.key!==key)return deny(409,'项目绑定已更改，请重新连接工作台');
      // The workspace key stays stable when either side revokes access.
      if(entry&&entry.canRun!==canRun){
        entry.service.close();services.delete(id);entry=null;
      }
      if(!entry){
        const context={project:id,repo:root,state:demo?registry.root:cfg.state||registry.root,config:cfg,preview:demo,client:p,
          currentConfig:()=>registry.registeredConfigs?.().find(v=>v.id===id),
          previewBaselines:demo&&registry.previewProject===id&&registry.previewBaselines===true};
        entry={key,canRun,service:create(context)};services.set(id,entry);
      }
      const service=entry.service;
      if(data.action==='platform.info')return send(res,200,{
        platform:process.platform,arch:process.arch,project:id,
        mode:demo?'preview':'workspace',connected:true,execution:demo?'isolated':p.info.execution||'local',
        mcp:canRun&&typeof p.call==='function'
      });
      if(upload){
        const chunks=[];let size=0;
        for await (const chunk of req.iterator({destroyOnReturn:false})){
          size+=chunk.length;
          if(size>15*1024*1024){req.resume();return deny(413,'附件超过 15 MiB')}
          chunks.push(chunk);
        }
        return send(res,200,service.attach(req.headers['x-session'],{version:Number(req.headers['x-version']),
          name:decodeURIComponent(req.headers['x-name']||''),bytes:Buffer.concat(chunks)}));
      }
      if(preview) {
        const file=service.preview(data.id,data.fileId);
        res.writeHead(200,{'Content-Type':file.mime,'Content-Security-Policy':"default-src 'none'; sandbox",
          'X-Content-Type-Options':'nosniff','Content-Length':file.bytes.length});
        return res.end(file.bytes);
      }
      if(typeof data.action!=='string'||!data.args||typeof data.args!=='object'||Array.isArray(data.args))return deny(400,'缺少请求参数');
      if(demo&&/^(native\.|provider\.(test|save)|talk\.send|review\.run|delivery\.confirm|deploy\.|merge\.|accept\.(confirm|batch|trial|return)|repair\.)/.test(data.action))
        return deny(403,'隔离预览不可调用真实模型或执行交付');
      return send(res,200,await service.call(data.action,data.args));
    }catch(e){
      const message=e instanceof Error&&!e.code&&!/Bearer |api[_-]?key=|^.*[\\/].*\.(json|sqlite)/i.test(e.message)?e.message:'项目操作失败';
      return deny(/冲突/.test(message)?409:400,message.slice(0,300));
    }
  }
  handler.close=()=>{closed=true;for(const e of services.values())e.service.close();services.clear()};
  return handler;
}
module.exports.serveStudio=serveStudio;

// Browser requests carry intentions only. The registry supplies project paths,
// local privileges and the MCP handle on the trusted side of the bridge.
function canRunProject(preview,config,client){
  return !preview&&config?.readOnly!==true&&client.info?.readOnly!==true;
}
function projectService(context,extend){
  const {client,preview,config}=context;
  const canRun=canRunProject(preview,config,client);
  const access=Object.freeze({actor:'local',canManage:canRun,canRun});
  const talk=require('../studio/conversation.cjs').discussion({...context,access});
  const baseline=require('../verify/theme-baselines.cjs').createBaselines(context);
  const getRun=runId=>client.call('run_status',{runId});
  const review=require('../studio/independent-review.cjs').createReview({...context,getRun});
  const recovery=canRun?require('../studio/worker-recovery.cjs').createWorkerRecovery({...context,getRun}):{privateOwner:true};
  const extra=extend?.({...context,...recovery,access,getRun,talk});
  const delivery=deliveryResume({...context,getRun,canRun,extra});
  let copies;
  return {...talk,close(){copies?.close();talk.close()},async call(name,args={}){
    if(name==='delivery.inspect'||name==='delivery.confirm')return delivery(name,args);
    if(name.startsWith('assignment.')){
      if(!access.canRun)throw Error('只读项目无法分工');
      copies??=require('../studio/web-assignment.cjs').assignments({...context,access});
      return copies.call(name.slice('assignment.'.length),args);
    }
    if(name==='roles.get'||name==='roles.save')
      return require('../studio/roles.cjs').roleSettings({...context,access},name,args);
    if(name.startsWith('baseline.')){
      if(!['baseline.list','baseline.preview','baseline.verify','baseline.confirm','baseline.restore'].includes(name))
        throw Error('不允许从面板写入采集结果');
      // The pilot's registry is an ephemeral, isolated project. Only baseline
      // promotion there can be enabled by its local test host, never by a request.
      return baseline(name,args,preview&&context.previewBaselines===true
        ?{actor:'isolated-pilot',canManage:true}:access);
    }
    if(name.startsWith('review.'))return review(name,args,access);
    if(name==='requirements.prepare'||name==='requirements.scope'){
      if(!access.canManage)throw Error('预览或只读模式不可创建项目需求');
      const sessions=require('../studio/sessions.cjs').openSessions(context);
      let input;
      try{
        if(name==='requirements.scope')return sessions.scope(args.id);
        input=sessions.prepare(args.id,args.version);
      }finally{sessions.close()}
      const {briefId,version}=await client.call('create_brief',{input});
      return {briefId,version};
    }
    if(/^(native|provider|talk)\./.test(name)){
      if(!access.canRun&&['native.probe','provider.save','provider.test','talk.send'].includes(name))throw Error('项目只读');
      return talk.call(name,args);
    }
    if(extra)return extra(name,args);
    throw Error('未知项目操作');
  }};
}
module.exports.projectService=projectService;

// Confirm just the missing operation on a frozen runner candidate. The web
// client never chooses a repository, grant, PR number, waiver or merge base.
function deliveryResume({project,client,getRun,canRun,preview,extra}){
  const {SHA,revisionFor}=require('../protocol.cjs');
  const active=new Set();
  async function inspect(runId){
    const run=await getRun(runId);
    if(!runId||run.id!==runId||run.project!==project)throw Error('成果与当前项目不匹配');
    const {candidateSha:sha,repository,target,pr,acceptance:packet,decision,mergeResult:receipt}=run;
    const demo=!!(preview||run.simulation||run.testOnly);
    const existing=Number.isSafeInteger(pr?.number)&&pr.number>0;
    const view={runId,title:run.title,sha,repository,target,number:existing?pr.number:undefined,demo,
      step:1,next:existing?'仅继续合入':'保留在本地'};
    const stop=(message,settings=false)=>({view:{...view,message,settings}});
    if(['merged','already-merged'].includes(receipt?.status)){
      view.step=3;
      view.next='已合入 · 仅同步';
      if(!demo&&SHA.test(receipt.sha)&&!/^0+$/.test(receipt.sha))view.receipt=receipt.sha;
      return stop(view.receipt?'已记录远端合入回执。':'保留工作流记录，不重复合入。');
    }
    if(demo)return stop('演示记录不会创建或合入真实 PR。');
    if(run.phase==='publish'&&!run.paused){
      view.step=3;view.next='已提交工作流';
      return stop('等待发布回执，无需重复提交。');
    }
    if(!SHA.test(sha)||!run.planHash||!run.revision)return stop('缺少可核对的候选快照，保留原记录。');
    if(run.profile!=='delivery'||run.legacyLocalOnly||run.sessionMode||!repository||!target||decision?.action==='local')
      return stop('这份成果仅供本地使用。启用远端交付不会自动发布旧成果。',true);
    view.step=2;
    if(!canRun)return stop('当前项目为只读。',true);
    if(run.paused||run.closed)return stop(run.hold?.message||'当前工作流已暂停或关闭，保留原进度。');
    if(!existing&&(!packet?.actions?.includes('draft_pr')||!['draft_pr','ready_pr'].includes(packet.prMode)))
      return stop('当前阶段未提供 PR 操作，保留原进度。');
    const audit=await extra?.('pipeline.sync',{runId});
    const gate=audit?.checks;
    const files=audit?.scope?.changedPaths;
    if(Array.isArray(files))view.files=files;
    if(!audit?.canApprove||!gate?.eligible||!audit.review?.eligible||gate.tdd?.status!=='PASS'||
      !['PASS','NOT_APPLICABLE'].includes(gate.visual?.status)||gate.candidateSha!==sha||
      gate.round!==run.round||gate.revision!==run.revision||!SHA.test(gate.baseSha)||!files?.length)
      return stop(audit?.message||audit?.pr?.blocker||'当前提交的变更、检查或独立评审尚未核实。');
    let action,args;
    if(existing){
      if(!audit.canMerge||run.phase!=='complete'||run.mergeBase!==gate.baseSha||pr.status!=='PASS'||
        pr.candidateSha!==sha||decision?.action!=='draft_pr'||!decision.acceptanceKey||decision.waiveBlocks)
        return stop(audit.pr?.blocker||'原 PR 暂无可用的合入授权或匹配的提交。');
      if(decision.policyMerge&&run.mergeAuthorization?.autoMerge&&(!receipt||receipt.status==='waiting'))
        return stop(audit.pr?.blocker||'已授权自动合入，工作流正在核对远端检查。');
      action='merge_pr';
      args={runId,repository,target,number:pr.number,sha,baseSha:run.mergeBase,
        acceptanceKey:decision.acceptanceKey,confirm:true};
      view.confirm='核对并合入 PR #'+pr.number;
    }else{
      if(pr||decision||run.phase!=='awaiting_acceptance'||!packet.acceptanceKey||packet.blocks?.length)
        return stop('当前候选存在未解除的阻塞或已有交付记录。');
      const check=await client.call('release_preview',{runId,candidateSha:sha});
      if(check.blocked!==false||check.base!==gate.baseSha||check.candidate!==sha||
        check.repository!==repository||check.target!==target||check.prMode!==packet.prMode)
        return stop('提交、分支基线或交付策略与原成果不一致，请重新核对。');
      view.files=check.files;
      view.next=packet.prMode==='ready_pr'?'创建正式 PR':'创建草稿 PR';
      view.confirm='推送并'+view.next;
      action='accept_candidate';
      args={runId,candidateSha:sha,acceptanceKey:packet.acceptanceKey,action:'draft_pr',waiveBlocks:false};
    }
    view.token=revisionFor([project,run.planHash,run.revision,run.round,gate.baseSha,action,args,view]);
    return {view,action,args};
  }
  return async(name,{runId,token})=>{
    if(name==='delivery.inspect')return (await inspect(runId)).view;
    if(!canRun||active.has(runId))throw Error('当前无法提交，请刷新交付进度。');
    active.add(runId);
    try{
      const current=await inspect(runId);
      if(!current.action||!token||token!==current.view.token)throw Error('交付状态已变化，请重新核对。');
      await client.call(current.action,current.args);
      return (await inspect(runId)).view;
    }finally{active.delete(runId)}
  };
}
