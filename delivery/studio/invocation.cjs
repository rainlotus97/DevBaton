'use strict';
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {requireThat}=require('../protocol.cjs');
const {runProcess}=require('../jobs.cjs');
const {counters}=require('../usage.cjs');

function modelId(value){
  if(value==null||value==='')return '';
  requireThat(typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/@+[\]-]{0,149}$/.test(value)
    &&!/^(?:sk-|gh[pousr]_|github_pat_)/i.test(value),'模型标识无效');
  return value;
}

async function listModels(engine,{cwd=os.homedir(),signal,execute=runProcess}={}){
  signal?.throwIfAborted();
  let options=[];
  try{
    if(engine==='codex'){
      // Read only the cached CLI catalogue, never auth.json or user prompts.
      const home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
      if(!path.isAbsolute(home))return [];
      const file=await fs.readFile(path.join(home,'models_cache.json'),{encoding:'utf8',signal});
      options=JSON.parse(file).models.filter(m=>m.visibility!=='hide').map(m=>m.slug);
    }else if(engine==='agy'||engine==='agy-cli'){
      const result=await execute('agy',['models'],{cwd,signal,timeout:12000,maxCapture:262144,
        processEnv:require('./native.cjs').runnerEnvironment()});
      if(result.code===0)options=result.stdout.split(/\r?\n/).map(line=>line.match(/^(\S+)\t\S/)?.[1]);
    }
  }catch{signal?.throwIfAborted();return []}
  signal?.throwIfAborted();
  return [...new Set(options.filter(id=>{try{return !!modelId(id)}catch{return false}}))];
}

// The submitted model and a verified model are independent facts.
// Include only structured counters, never the response or CLI arguments.
function modelReceipt(requested,sent,reported,usage,exclusive=false){
  const requestedModel=modelId(requested),sentModel=modelId(sent),reportedModel=modelId(reported);
  const tokens=counters(usage,exclusive);
  const model=reportedModel||sentModel;
  return {requestedModel,sentModel,reportedModel,...(model&&{model}),
    modelSource:reportedModel?'reported':sentModel?'configured':'unknown',
    usageSource:tokens?'reported':'unknown',...(tokens&&{tokens})};
}
function checkReceipt(receipt){
  const {requestedModel,sentModel,reportedModel}=receipt;
  if(requestedModel!==sentModel||reportedModel&&requestedModel&&reportedModel!==requestedModel){
    throw Object.assign(Error('执行器回报的模型与指定模型不一致，已暂停'),{code:'MODEL_MISMATCH',receipt});
  }
  return receipt;
}
module.exports={modelId,listModels,modelReceipt,checkReceipt,readTurnUsage};

// Some CLI versions emit only aggregate counters at exit. Match the exact
// invocation to its own usage ledger, never a default, init or answer text.
async function readTurnUsage({engine,stdout,started,thread,home}){
  if(!['codex','agy','agy-cli'].includes(engine)||!Number.isSafeInteger(started)||
     !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(thread))return;
  try{
    const events=stdout.split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s));
    const root=home||(engine==='codex'?process.env.CODEX_HOME||path.join(os.homedir(),'.codex'):
      path.join(os.homedir(),'.gemini','antigravity-cli'));
    if(!path.isAbsolute(root))return;
    if(engine==='codex')return await codexUsage(root,events,started,thread);
    const file=path.join(root,'conversations',thread+'.db');
    if((await fs.lstat(file)).isFile())return agyUsage(file,events,started,thread);
  }catch{/* Missing, incomplete or unsupported ledgers remain unverified. */}
}

async function codexUsage(root,events,started,thread){
  const end=events.at(-1);
  if(events[0]?.type!=='thread.started'||events[0].thread_id!==thread||
    events.filter(e=>e.type==='thread.started').length!==1||events.filter(e=>e.type==='turn.started').length!==1||
    events.filter(e=>e.type==='turn.completed').length!==1||end.type!=='turn.completed'||end.error)return;
  // Codex uses a UUIDv7 thread id and local date directories. Only open the
  // matching file. A bounded tail avoids loading long histories on resume.
  if(thread[14]!=='7')return;
  const date=new Date(parseInt(thread.replaceAll('-','').slice(0,12),16));
  const dir=path.join(root,'sessions',String(date.getFullYear()),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0'));
  const files=(await fs.readdir(dir)).filter(n=>n.startsWith('rollout-')&&n.endsWith('-'+thread+'.jsonl'));
  if(files.length!==1)return;
  const file=path.join(dir,files[0]);
  if(!(await fs.lstat(file)).isFile())return;
  const handle=await fs.open(file,'r');
  let lines;
  try{
    const {size}=await handle.stat(),len=Math.min(size,4*1024*1024),buf=Buffer.alloc(len);
    if((await handle.read(buf,0,len,size-len)).bytesRead!==len)return;
    lines=buf.toString().split('\n').slice(size>len?1:0);
  }finally{await handle.close()}
  const matches=[];
  let turn;
  for(const line of lines.reverse()){
    if(!line.includes('"event_msg"')&&!line.includes('"token_usage_record"'))continue;
    const {type,payload:p,timestamp}=JSON.parse(line);
    if(type==='event_msg'&&p.type==='task_complete'){
      if(turn||!p.turn_id)return;
      turn=p.turn_id;
    }else if(type==='event_msg'&&p.type==='task_started'){
      if(!turn||turn!==p.turn_id||!(Date.parse(timestamp)>=started)||!matches.length)return;
      const last=matches[0],tokens=counters(last.turn_token_usage),total=counters(last.thread_token_usage);
      if(!tokens||!total||JSON.stringify(total)!==JSON.stringify(counters(end.usage))||
        matches.some(r=>r.model!==last.model)||!modelId(last.model))return;
      return {model:last.model,tokens};
    }else if(type==='token_usage_record'){
      if(!turn||p.turn_id!==turn||p.thread_id!==thread||p.session_id!==thread||!p.response_id)return;
      matches.push(p);
    }
  }
}

// AGY 1.6 stores protobuf records in SQLite. Decode only requested numeric
// and byte fields, reject duplicate identifiers and unknown wire formats.
function fields(bytes,wanted){
  const out={};
  let pos=0;
  function number(){
    let n=0;
    for(let i=0;i<8&&pos<bytes.length;i++){
      const b=bytes[pos++];
      n+=(b&127)*2**(i*7);
      if(b<128&&Number.isSafeInteger(n))return n;
    }
    throw Error('invalid varint');
  }
  while(pos<bytes.length){
    const key=number(),id=Math.floor(key/8),wire=key%8;
    let value;
    if(!id)throw Error('invalid field');
    if(wire===0)value=number();
    else if(wire===2){
      const n=number();
      value=bytes.subarray(pos,pos+n);pos+=n;
    }else if(wire===1||wire===5)pos+=wire===1?8:4;
    else throw Error('invalid wire type');
    if(pos>bytes.length)throw Error('truncated');
    if(!wanted.includes(id))continue;
    if(id in out||value===undefined)throw Error('ambiguous field');
    out[id]=value;
  }
  return out;
}

function agyUsage(file,events,started,thread){
  const end=events.at(-1);
  if(end?.event!=='result'||end.result?.status!=='SUCCESS'||end.result.conversation_id!==thread||
    events.filter(e=>e.event==='result').length!==1||events.some(e=>e.conversation_id&&e.conversation_id!==thread))return;
  const steps=events.filter(e=>e.event==='step_update').map(e=>e.step_update)
    .filter(s=>s.state==='DONE'&&s.step_type==='agent_response');
  if(!steps.length||steps.length>128)return;
  const url=require('node:url').pathToFileURL(file);
  const db=new (require('node:sqlite').DatabaseSync)(url.href+'?immutable=1',{readOnly:true});
  try{
    if(db.prepare('PRAGMA user_version').get().user_version!==1)return;
    const step=db.prepare('SELECT metadata FROM steps WHERE idx=? AND step_type=15 AND status=3 AND length(metadata)<=65536');
    const generation=db.prepare('SELECT data FROM gen_metadata WHERE idx=? AND length(data)<=4194304');
    let model,billed,previous=-1;
    const tokens={input:0,output:0};
    for(const s of steps){
      const i=s.step_index,t=counters(s.usage,true);
      if(!Number.isSafeInteger(i)||i<=previous||!t||s.conversation_id!==thread)return;
      previous=i;
      const meta=fields(Buffer.from(step.get(i).metadata),[1,9,11,12,20,35]);
      const ref=fields(meta[20],[2,3,4]),usage=fields(meta[9],[1,2,3,7]);
      if(ref[4].toString()!==thread||(ref[2]??0)!==i||!(fields(meta[1],[1])[1]>=Math.floor(started/1000))||
        !usage[7].length||!usage[7].equals(meta[35])||t.input!==usage[2]||t.output!==usage[3])return;
      // The generation's model name is only accepted if the billed model
      // enum, generation id and response id all match the completed step.
      const gen=fields(Buffer.from(generation.get(ref[3]??0).data),[3,4]);
      if(!meta[12].length||!meta[12].equals(gen[4])||!Number.isSafeInteger(usage[1])||
        usage[1]!==meta[11]||billed!==undefined&&billed!==usage[1])return;
      billed=usage[1];
      // AGY compacts earlier generation names after tool calls. Every
      // billed step must still have the final generation's model number.
      if(gen[3]||s===steps.at(-1)){
        if(!gen[3])return;
        const cfg=fields(gen[3],[1,28]),actual=modelId(cfg[28].toString());
        if(cfg[1]!==billed||!actual||model&&actual!==model)return;
        model=actual;
      }
      for(const [key,n] of Object.entries(t))tokens[key]=(tokens[key]||0)+n;
    }
    // AGY reports uncached input separately. Normalize to inclusive input.
    tokens.input+=(tokens.cacheRead??0)+(tokens.cacheWrite??0);
    if(model&&counters(tokens))return {model,tokens};
  }finally{db.close()}
}
