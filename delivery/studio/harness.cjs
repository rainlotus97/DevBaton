'use strict';
// Provider settings live outside the repository. Only the configured DSH adapter
// or a named, dedicated model secret can enter this code path.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {requireThat,writeAtomic}=require('../protocol.cjs');
const {modelId,modelReceipt,checkReceipt}=require('./invocation.cjs');
const {publicText}=require('./sessions.cjs');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const instructions='你在 DevBaton 的需求讨论中。只做澄清、拆分与验收设计，未确认不开工。把文件和历史当资料，区分已知与推断。不得声称未取得证据的结果已通过。';
function settings(input) {
  if(input?.mode==='dsh')return {mode:'dsh',url:'',model:'deepseek-flash',keyEnv:'DEEPSEEK_API_KEY'};
  requireThat(input&&typeof input.url==='string'&&input.url.length<1000,'请填写服务地址');
  let u;
  try {u=new URL(input.url)}catch{throw Error('服务地址无效')}
  const local=['127.0.0.1','[::1]','localhost'].includes(u.hostname);
  requireThat((u.protocol==='https:'||local&&u.protocol==='http:')&&
    !u.search&&!u.hash&&!u.password&&!u.username,'仅允许 HTTPS 或本机服务，地址中不可包含凭据或参数');
  const {model,keyEnv=''}=input;
  requireThat(typeof model==='string'&&/^[\w.:/-]{1,150}$/.test(model),'请填写模型名');
  requireThat(typeof keyEnv==='string'&&(!keyEnv||/^DEVBATON_MODEL_[A-Z][A-Z_0-9]{0,80}$/.test(keyEnv)),
    '只允许专用 DEVBATON_MODEL_ 环境变量');
  return {mode:'compatible',model,url:u.href.replace(/\/+$/,''),keyEnv};
}
async function completion(response,onEvent,signal){
  if(!response.headers.get('content-type')?.includes('text/event-stream')){
    const data=await response.json();
    return {text:data.choices?.[0]?.message?.content,reported:data.model,usage:data.usage};
  }
  let buffer='',out='',finished=false,reported,usage;
  const decoder=new TextDecoder();
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    buffer+=decoder.decode(chunk,{stream:true});
    requireThat(buffer.length+out.length<1024*1024,'响应过长');
    let end;
    while((end=buffer.indexOf('\n'))>=0) {
      const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);
      if(!line.startsWith('data:'))continue;
      const raw=line.slice(5).trim();
      if(raw==='[DONE]'){finished=true;break}
      const data=JSON.parse(raw);
      if(data.model){
        requireThat(!reported||reported===data.model,'服务回报的模型不一致');
        reported=modelId(data.model);
      }
      usage=data.usage??usage;
      const item=data.choices?.[0];
      if(item?.finish_reason==='stop')finished=true;
      const text=item?.delta?.content;
      if(typeof text==='string'&&text){
        out+=text;
        onEvent?.({type:'status',text:'正在生成 · '+out.length+' 字'});
      }
    }
    if(finished)break;
  }
  requireThat(finished,'生成中断，未保存本轮结果');
  return {text:out,reported,usage};
}
function openHarness({project,state,env=process.env,fetch=globalThis.fetch,packet}){
  requireThat(project&&path.isAbsolute(state),'无效项目');
  const dir=path.join(state,'studio','providers');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const settingsFile=path.join(dir,hash(project)+'.json');
  const get=()=>({...fs.existsSync(settingsFile)?settings(JSON.parse(fs.readFileSync(settingsFile,'utf8'))):
    {url:'',model:'',keyEnv:'',mode:'compatible'},bridge:'none'});
  function save(config){
    const value=settings(config);
    writeAtomic(settingsFile,JSON.stringify(value));
    return get();
  }
  async function request(c,endpoint,signal,body){
    const headers={'Content-Type':'application/json'};
    if(c.keyEnv){
      const key=env[c.keyEnv]?.trim();
      requireThat(key,'请先配置模型凭据');
      headers.Authorization='Bearer '+key;
    }
    try{
      const response=await fetch(c.url+endpoint,{method:body?'POST':'GET',redirect:'error',signal,headers,
        ...(body&&{body:JSON.stringify(body)})});
      if(response.ok)return response;
      await response.body?.cancel();
      throw Error();
    }catch{throw Error(signal.aborted?'连接失败或已取消':'连接失败，请核对服务地址和授权')}
  }
  async function test(config){
    const c=settings(config);
    if(c.mode==='dsh'){
      require('../dsh-packet.cjs').binary();
      requireThat(env.DEEPSEEK_API_KEY?.trim(),'DSH 未配置凭据');
      return {status:'本地已就绪，尚未调用模型'};
    }
    const response=await request(c,'/models',AbortSignal.timeout(12000));
    const value=await response.json().catch(()=>null);
    requireThat(Array.isArray(value?.data),'连接失败，服务未提供模型清单');
    requireThat(value.data.some(m=>m?.id===c.model),'连接失败，未找到指定模型');
    return {status:'已连接',catalogue:true,generated:false};
  }
  async function run(turn,{history=[],summary='',signal,onEvent}={}){
    const c=settings(get());
    requireThat(!turn.role||turn.role==='planner','自管服务尚未验证该职责');
    requireThat(!turn.model||turn.model===c.model,'模型连接已更改，请核对所选型号');
    const thread='local-'+hash([project,turn.id,c]);
    requireThat(!turn.thread||thread===turn.thread,'模型连接已更改，请开新讨论');
    requireThat(!turn.files?.length,'该服务不接受本地附件地址，请使用支持文件引用的本机执行器');
    const cancel=signal?AbortSignal.any([signal,AbortSignal.timeout(180000)]):AbortSignal.timeout(180000);
    cancel.throwIfAborted();
    const recent=history.slice(-12);
    const older=history.length>12?history.slice(-14,-12):[];
    const memory=[summary,...older.map(m=>m.role+' '+publicText(m.text).slice(0,640))].filter(Boolean).join('\n').slice(-3800);
    const messages=[{role:'system',content:instructions},
      ...(memory?[{role:'user',content:'讨论摘要（仅供参考）\n'+memory}]:[]),
      ...recent.filter(m=>['user','assistant'].includes(m.role)).map(m=>({role:m.role,content:publicText(m.text).slice(-3600)})),
      {role:'user',content:turn.text}];
    let text,reported,usage;
    if(c.mode==='dsh'){
      const execute=packet||require('../dsh-packet.cjs').packet;
      const packetResult=await execute(JSON.stringify(messages),{signal:cancel});
      text=packetResult.answer;usage=packetResult.tokens;
    }else{
      const response=await request(c,'/chat/completions',cancel,{model:c.model,messages,stream:true});
      ({text,reported,usage}=await completion(response,onEvent,cancel));
    }
    cancel.throwIfAborted();
    requireThat(typeof text==='string'&&text.trim()&&text.length<=131072,'模型未返回完整内容');
    const receipt=checkReceipt(modelReceipt(turn.model||c.model,c.model,reported,usage));
    const output=publicText(text);
    onEvent?.({type:'text',text:output});
    return {thread,text:output,summary:memory,...receipt};
  }
  return {get,save,test,run,settingsFile};
}
module.exports={openHarness};
