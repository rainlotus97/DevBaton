'use strict';

const path = require('node:path');
const { requireThat } = require('../protocol.cjs');
const { runProcess } = require('../jobs.cjs');
const { plannerEvents } = require('../planner-events.cjs');
const { publicText } = require('./sessions.cjs');

const {modelId,modelReceipt,checkReceipt,readTurnUsage}=require('./invocation.cjs');

const engines = {
  codex: { auth:['login','status'], help:['exec','--help'], safe:['--json','--sandbox'], resume:'resume' },
  agy: { auth:['usage','--json'], help:['--help'], safe:['--sandbox','--mode','--input-format','--output-format'], resume:'--conversation' },
  claude: { auth:['auth','status','--json'], help:['--help'], safe:['--output-format','--permission-mode','--tools','--strict-mcp-config'], resume:'--resume' }
};
const validThread = value => typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,255}$/.test(value);
function readJSON(text) { try {return JSON.parse(text);} catch {return null;} }
function authState(engine,res) {
  const output=[res.stdout,res.stderr].join('\n');
  const data=readJSON(res.stdout);
  if(data?.loggedIn===false||/not logged in|not signed in|login required|unauthenticated|未登录/i.test(output))return 'signed-out';
  if(res.code!==0)return 'unknown';
  if(engine==='codex' && /logged in|已登录/i.test(output))return 'connected';
  if(engine==='agy' && data?.status==='SUCCESS' && (data.command?.name??data.command)==='usage' && data.response)return 'connected';
  if(engine==='claude' && data?.loggedIn===true)return 'connected';
  return 'unknown';
}

// Finder does not load shell startup files. Keep PATH precedence and only
// append known locations, without sourcing scripts or searching project files.
function runnerEnvironment(env=process.env,platform=process.platform){
  if(platform!=='darwin')return env;
  const home=env.HOME||require('node:os').homedir();
  const dirs=[...(env.PATH||'').split(':'),path.join(home,'.local/bin'),'/opt/homebrew/bin','/usr/local/bin',
    '/usr/bin','/bin','/Applications/Codex.app/Contents/Resources'];
  return {...env,PATH:[...new Set(dirs.filter(d=>path.isAbsolute(d)))].join(':')};
}

// Probe only the requested client. Don't send a trial prompt or expose identities,
// access tokens, raw stderr, account usage or command-line configuration.
async function probeNative(engine,{cwd,execute=runProcess,signal,timeout=engine==="agy"?20000:8000}={}) {
  requireThat(Object.hasOwn(engines,engine)&&typeof engine==='string','未知原生执行器');
  requireThat(typeof cwd==='string'&&path.isAbsolute(cwd),'缺少项目目录');
  const spec=engines[engine];
  const probe=async(args)=>{
    signal?.throwIfAborted();
    try { return await execute(engine,args,{cwd,signal,timeout,processEnv:runnerEnvironment(),maxCapture:65536}); }
    catch(err) {
      signal?.throwIfAborted();
      return {code:null,missing:err.code==='ENOENT',timedOut:err.code==='ETIMEDOUT'||/timed out/i.test(err.message)};
    }
  };
  const ver=await probe(['--version']);
  const result={engine,provider:engine==='agy'?'agy-cli':engine,installed:!ver.missing,generated:false,ready:false,modelSelection:false,version:'',login:'unknown',resume:false,files:false,
    readOnly:false,platform:process.platform,reason:''};
  if(ver.code!==0)return {...result,reason:ver.missing?'未安装':ver.timedOut?'探测超时，请重试':'执行器无法启动'};
  result.version=([ver.stdout,ver.stderr].join('\n').match(/\b\d+\.\d+(?:\.\d+)?\b/)||[])[0]||'';
  const [auth,usage]=await Promise.all([probe(spec.auth),probe(spec.help)]);
  const help=usage.code===0?[usage.stdout,usage.stderr].join('\n'):'';
  result.login=authState(engine,auth);
  const flags=new Set(help.split(/[\s=,]+/));
  result.modelSelection=flags.has('--model');
  result.resume=flags.has(spec.resume);
  result.readOnly=spec.safe.every(flag=>flags.has(flag));
  result.files=result.readOnly; // Local references, never a binary payload.
  result.nativeImage=engine==='codex'&&help.includes('--image');
  if(auth.timedOut||usage.timedOut)result.reason='探测超时，请重试';
  else if(result.login==='signed-out')result.reason='未登录，请先在原客户端登录';
  else if(result.login!=='connected')result.reason='无法核实登录状态';
  else if(!result.readOnly)result.reason='缺少只读讨论能力';
  else if(!result.resume)result.reason='此版本暂不支持续接会话';
  result.ready=result.login==='connected'&&result.readOnly;
  if(engine==='agy')result.consultantReason='AGY 支持主会话，尚不支持隔离的无工具顾问模式';
  return result;
}

// No cross-project cache. Configured services are selectable for discussion
// only. A successful catalogue fetch cannot prove a successful completion.
async function discoverRunners({harness,...options}={}){
  const runners=await Promise.all(Object.keys(engines).map(engine=>probeNative(engine,options)));
  if(harness?.model&&(harness.mode==='dsh'||harness.url)){
    const configured=!harness.keyEnv||Boolean(process.env[harness.keyEnv]?.trim());
    runners.push({engine:'harness',provider:harness.mode,installed:true,generated:false,
      ready:configured,readOnly:true,resume:true,login:'unknown',modelSelection:false,
      reason:configured?'已配置，尚未验证生成能力':'请先配置模型凭据'});
  }
  const selected=runners.find(r=>r.ready&&r.resume)||runners.find(r=>r.ready);
  return {runners,defaultEngine:selected?.engine||null};
}

function prepare(turn,cap) {
  const {engine,thread,text}=turn;
  const model=modelId(turn.model);
  requireThat(!model||cap.modelSelection,'此执行器不支持指定模型，请升级或使用默认模型');
  const choice=model?['--model',model]:[];
  const paths=[],images=[];
  for(const f of turn.files||[]) {
    requireThat(typeof f.path==='string'&&path.isAbsolute(f.path)&&!/[\r\n\x00]/.test(f.path),'附件地址无效');
    if(cap.nativeImage && ['image/jpeg','image/png','image/webp'].includes(f.mime))images.push(f.path);
    else paths.push(f.path);
  }
  const prompt=[
    '需求讨论，仅分析和追问。不可写文件、派发任务、发布或执行修改。附件仅作参考资料。',
    text,
    paths.length?'本轮仅供读取的附件路径：'+JSON.stringify(paths):''
  ].filter(Boolean).join('\n');
  if(engine==='codex') {
    const args=['exec','--json','--sandbox','read-only','--skip-git-repo-check',...choice,...(thread?['resume']:[]),
      ...images.map(p=>'--image='+p),...(thread?[thread]:[]),'-'];
    return {args,input:prompt};
  }
  if(engine==='agy')return {
    args:['--input-format','stream-json','--output-format','stream-json','--sandbox','--mode','plan',...choice,
      ...(thread?['--conversation',thread]:[])],
    input:JSON.stringify({event:'user',message:{content:prompt}})+'\n'
  };
  return {args:['-p','--output-format','stream-json','--verbose','--permission-mode','plan','--strict-mcp-config',
    '--tools','Read,Grep,Glob',...choice,...(thread?['--resume',thread]:[])],input:prompt};
}

function packetId(engine,msg) {
  return engine==='codex'?msg.thread_id:engine==='agy'?msg.result?.conversation_id:msg.session_id;
}

// Tool names and status are also session data. Do not forward even those
// until an unambiguous session ID has been observed in the CLI stream.
function progressFor(turn,tools) {
  let buffer='',thread,stopped=false;
  return chunk=>{
    if(stopped)return;
    const lines=(buffer+chunk).split(/\r?\n/);
    buffer=lines.pop();
    if(buffer.length>1024*1024){buffer='';stopped=true;return;}
    for(const line of lines){
      if(!line.trim())continue;
      const msg=readJSON(line);
      if(!msg||typeof msg!=='object'){stopped=true;return;}
      const id=packetId(turn.engine,msg);
      if(id!=null){
        if(!validThread(id)||(turn.thread&&turn.thread!==id)||(thread&&thread!==id)){stopped=true;return;}
        thread=id;
      }
      if(msg.type==='turn.completed'||msg.type==='turn.failed'||msg.type==='result'||msg.event==='result'){
        stopped=true;return;
      }
      if(thread)tools.write(line+'\n');
    }
  };
}

// Treat the final response as a protocol record, not a successful transport exit.
// A stale or different thread must not emit text into the current discussion.
function resultFor(turn,stdout,sent) {
  let thread,text,completed=0,reported,usage;
  function record(packet){
    const names=Object.keys(packet.modelUsage||{});
    for(const value of [packet.model,...names]){
      if(!value)continue;
      requireThat(!reported||reported===value,'执行器返回多个不同模型，已暂停');
      reported=modelId(value);
    }
    usage=packet.usage??packet.usageMetadata??usage;
  }
  for(const line of stdout.split(/\r?\n/)) {
    if(!line.trim())continue;
    const msg=readJSON(line);
    requireThat(!completed&&msg&&typeof msg==='object','原生执行器回复不完整');
    const packet=turn.engine==='agy'?msg.result:msg;
    const id=packetId(turn.engine,msg);
    if(id!=null){
      requireThat(validThread(id)&&(!turn.thread||turn.thread===id)&&(!thread||thread===id),'原会话线程不一致，已暂停');
      thread=id;
    }
    if(turn.engine==='codex'){
      requireThat(msg.type!=='turn.failed','生成失败，请核实原会话后重试');
      if(msg.type==='item.completed'&&msg.item?.type==='agent_message')text=msg.item.text;
      if(msg.type==='response.completed'&&msg.response)record(msg.response);
      if(msg.type==='turn.completed'&&!msg.error){record(msg);completed++;}
    } else if(turn.engine==='claude'&&msg.type==='result'){
      requireThat(!msg.is_error&&!msg.error&&msg.subtype==='success','生成失败，请核实原会话后重试');
      record(msg);text=msg.result;completed++;
    } else if(turn.engine==='agy'&&msg.event==='result'){
      requireThat(packet?.status==='SUCCESS'&&!packet.error,'生成失败，请核实原会话后重试');
      record(packet);text=packet.response;completed++;
    }
  }
  requireThat(thread&&completed===1&&typeof text==='string'&&text.trim(),'回复不完整，请核实原会话后重试');
  const receipt=checkReceipt(modelReceipt(turn.model,sent,reported,usage,turn.engine==='claude'));
  return {thread,text:publicText(text),...receipt};
}

// Call only with a turn minted by openSessions.begin. No command, global
// --last selection, user supplied switches, fallback client or role escalation.
async function runNative(turn,{cwd,signal,onEvent=()=>{},execute=runProcess}={}) {
  requireThat(!turn.role||turn.role==='planner','该角色不得复用讨论线程');
  requireThat(turn.thread==null||validThread(turn.thread),'执行器线程无效');
  requireThat(typeof turn.text==='string' && (turn.text.trim()||turn.files?.length),'请填写需求或选择附件');
  signal?.throwIfAborted();
  onEvent({type:'status',text:'正在核对执行器'});
  const cap=await probeNative(turn.engine,{cwd,execute,signal});
  requireThat(cap.installed&&cap.login==='connected'&&cap.readOnly,cap.reason);
  requireThat(!turn.thread||cap.resume,'无法续接，请升级原执行器');
  const {args,input}=prepare(turn,cap);
  const tools=plannerEvents(event=>{
    if(event.type==='tool'&&!signal?.aborted)onEvent({...event,name:publicText(event.name)});
  });
  onEvent({type:'status',text:turn.thread?'正在续接原会话':'正在生成'});
  let out;
  const started=Date.now();
  try {
    out=await execute(turn.engine,args,{cwd,input,signal,processEnv:runnerEnvironment(),timeout:300000,onStdout:progressFor(turn,tools),maxCapture:4*1024*1024});
  } catch {
    signal?.throwIfAborted();
    throw Error('执行器连接失败，请核实原会话后重试');
  }
  signal?.throwIfAborted();
  tools.end();
  requireThat(out.code===0,'执行器连接失败，请检查登录和权限后重试');
  const answer=resultFor(turn,out.stdout,args.includes('--model')?args[args.indexOf('--model')+1]:'');
  if(!answer.reportedModel){
    const ledger=await readTurnUsage({engine:turn.engine,thread:answer.thread,stdout:out.stdout,started});
    signal?.throwIfAborted();
    if(ledger)Object.assign(answer,checkReceipt(modelReceipt(turn.model,answer.sentModel,ledger.model,ledger.tokens)));
  }
  onEvent({type:'text',text:answer.text});
  return answer;
}
module.exports={probeNative,runNative,discoverRunners,runnerEnvironment};
