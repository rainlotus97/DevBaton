'use strict';
const fs=require('node:fs'),path=require('node:path');
const {requireThat}=require('./protocol.cjs');
const providers=Object.fromEntries(Object.entries(require('./core/executors.json').services).map(([id,p])=>[id,p.variable]));
function validate(value){
  if(value==null)return null;
  const {provider,model}=value;
  requireThat(typeof provider==='string'&&Object.hasOwn(providers,provider),'请选择 Pi 模型服务');
  requireThat(typeof model==='string'&&/^[a-zA-Z0-9][\w.-]{0,127}$/.test(model),'请选择 Pi 模型');
  return {provider,model};
}
const runtime=()=>import('./pi/runtime.mjs').catch(()=>{throw Error('内置 Pi 依赖不完整，请在项目中运行 npm run setup')});
async function catalog(){
  const sdk=await runtime();
  return {providers:Object.entries(providers).map(([id,variable])=>({
    id,variable,ready:!!process.env[variable]?.trim(),models:sdk.models(id)
  }))};
}
// Files are staged by DevBaton in a fresh per-turn directory. No project
// checkout, terminal, plugins or arbitrary provider URL are exposed to Pi.
function materials(dir){
  const files=new Set(dir?fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&/^[\w-]+\.(json|txt)$/.test(e.name)).map(e=>e.name):[]);
  const reads=new Set();
  return ({file,offset=0})=>{
    requireThat(files.has(file)&&Number.isSafeInteger(offset)&&offset>=0,'仅允许读取本次讨论的已选资料');
    const key=file+':'+offset;
    requireThat(reads.size<4&&!reads.has(key),'已到本轮读取上限，请缩小资料范围');
    reads.add(key);
    const content=fs.readFileSync(path.join(dir,file),'utf8');
    const part=content.slice(offset,offset+6000);
    return {file,offset,part,next:offset+part.length<content.length?offset+part.length:null};
  };
}
async function run(connection,prompt,{dir,signal,onEvent,board,clarify,memory,propose,audit,development=false}={}){
  const {provider,model}=validate(connection);
  const apiKey=process.env[providers[provider]]?.trim();
  requireThat(apiKey,'请为工作台服务配置 '+providers[provider]+'，重启后重试。未调用其他执行器。');
  if(board!==undefined){
    requireThat(Array.isArray(board.items)&&board.items.length<=12&&
      Number.isSafeInteger(board.total)&&board.total>=board.items.length&&
      Number.isSafeInteger(board.ready)&&board.ready>=0&&board.ready<=board.total,'任务看板快照无效');
  }
  requireThat(!audit||['qa','review'].includes(audit)&&!development,'无效的检查角色');
  requireThat(!(development||audit)||!(board||dir||memory||propose||clarify),'独立开发会话不可调用主 Agent 工具');
  const sdk=await runtime();
  const deadline=AbortSignal.timeout(dir||audit?180000:60000);
  signal=signal?AbortSignal.any([signal,deadline]):deadline;
  return sdk.run({provider,model,apiKey,prompt,board,clarify,memory,propose,audit,development,read:dir?materials(dir):undefined,signal,onEvent});
}
module.exports={run,catalog,validate,materials};
