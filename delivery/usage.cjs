'use strict';
const {object,integer,string}=require('./mcp.cjs');
const {requireThat}=require('./protocol.cjs');

// Codex exec --json can omit the model. Resolve a configuration hint at
// invocation time only. Don't import credentials, pin flags or infer old runs.
function codexDefault(options,cwd){
  const path=require('node:path'),fs=require('node:fs');
  if(options.provider!=='codex'||options.command&&options.command!=='codex'||
    options.args?.some(arg=>/^(?:-p|--profile|--oss|model\s*=|profile\s*=)/.test(arg)))return;
  const home=process.env.CODEX_HOME||path.join(require('node:os').homedir(),'.codex');
  if(!path.isAbsolute(home)||cwd&&fs.existsSync(path.join(cwd,'.codex/config.toml')))return;
  const {configuredModels}=require('./model-catalog.cjs').parseCodexConfig({},path.join(home,'config.toml'),null);
  if(configuredModels.length===1)return modelName(configuredModels[0]);
}
const count=n=>Number.isSafeInteger(n)&&n>=0;
function modelName(value){
  return typeof value==='string' && /^[\w][\w.:/@+-]{0,127}$/.test(value)?value:undefined;
}
// One terminal response, never the running total of a conversation. Callers
// retain the provider's cache convention until the ledger normalizes it.
function counters(t,exclusive=false){
  if(!t||typeof t!=='object')return;
  const input=t.input??t.input_tokens??t.inputTokens??t.prompt_tokens??t.promptTokenCount;
  const output=t.output??t.output_tokens??t.outputTokens??t.completion_tokens??t.candidatesTokenCount;
  const read=t.cacheRead??t.cached_input_tokens??t.cache_read_input_tokens??t.cache_read_tokens??t.cachedInputTokens??t.cacheReadTokens??t.prompt_tokens_details?.cached_tokens??t.input_tokens_details?.cached_tokens??t.cachedContentTokenCount;
  const write=t.cacheWrite??t.cache_creation_input_tokens??t.cacheWriteTokens;
  if(![input,output,read??0,write??0].every(count))return;
  const cache=(read??0)+(write??0);
  if(!count(input+output+(exclusive?cache:0))||(!exclusive&&cache>input))return;
  return {input,output,...(read!=null&&{cacheRead:read}),...(write!=null&&{cacheWrite:write})};
}
const desktopSchema=object({host:{type:'string',enum:['codex','dsh']},input:integer,output:integer,cacheRead:integer,cacheWrite:integer,model:string});
function desktopContext(usage){
  const tokens=counters(usage);
  const model=modelName(usage?.model);
  requireThat(usage===undefined||((!usage.model||model)&&(tokens||
    (model&&['input','output','cacheRead','cacheWrite'].every(k=>usage[k]===undefined)))),
    '桌面实报需要本次输入、输出和有效模型标识，输入应包含缓存，不能填会话累计值');
  return {provider:'desktop',...(['codex','dsh'].includes(usage?.host)&&{desktopHost:usage.host}),...(model&&{model}),...(tokens&&{tokens,source:'desktop'})};
}
module.exports={codexDefault,counters,modelName,desktopContext,desktopSchema};
