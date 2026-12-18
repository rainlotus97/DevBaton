#!/usr/bin/env node
// Only the HTTP endpoint belongs in client settings. The local service owns the project registry.
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const {parseArgs} = require('node:util');
const crossSpawn = require('cross-spawn');
const {requireThat} = require('../protocol.cjs');

const name = 'devbaton';
const legacy = 'uiforge-desk';
const {endpoint} = require('./endpoint.cjs');
function cli(executable,args,env) {
  requireThat(executable==='codex','仅允许 Codex MCP 配置');
  const child=crossSpawn.sync(executable,args,{env,encoding:'utf8',windowsHide:true,timeout:20000});
  if(child.error)throw child.error;
  requireThat(child.status===0,executable+' MCP 配置不可用，请检查 CLI 和安装位置');
  return child.stdout;
}

// The server still speaks the same protocol. Replace only registrations for
// this endpoint, after confirming the new name resolves to the same service.
function registrations(client,run) {
  const rows=new Map();
  if(client==='codex'){
    for(const item of JSON.parse(run(['mcp','list','--json']))){
      if(item.name!==name&&item.name!==legacy)continue;
      const {transport,enabled}=item;
      rows.set(item.name,{enabled,ours:transport?.type==='streamable_http'&&transport.url===endpoint});
    }
  }else{
    for(const row of run(['mcp','list']).split(/\r?\n/)){
      const [id,transport,state,url]=row.trim().split(/\s+/);
      if(id!==name&&id!==legacy)continue;
      rows.set(id,{enabled:state==='enabled',ours:transport==='http'&&url===endpoint});
    }
  }
  return rows;
}

// agy mcp list omits headers and tool policy. Only migrate a plain registration
// created by our installer. Use the CLI, never a direct file edit, for changes.
function plainAgyRegistration() {
  try{
    const file=path.join(os.homedir(),'.gemini','config','mcp_config.json');
    const item=JSON.parse(fs.readFileSync(file,'utf8')).mcpServers[legacy];
    return item.serverUrl===endpoint&&!item.disabled&&
      Object.keys(item).every(key=>key==='serverUrl'||key==='disabled');
  }catch{return false;}
}

function registration(client,install,run,plainAgy=plainAgyRegistration) {
  let rows=registrations(client,run);
  const current=rows.get(name);
  if(current)requireThat(current.ours&&current.enabled,'devbaton 已停用或指向其他地址，已保留原配置');
  const old=rows.get(legacy);
  if(!install){
    if(current)return name;
    requireThat(old?.ours&&old.enabled,'未注册 DevBaton，请运行 npm run mcp:install');
    return legacy;
  }
  if(!current&&old?.ours)requireThat(old.enabled,'uiforge-desk 已停用，已保留原配置');
  if(client==='agy'&&old?.ours&&old.enabled)
    requireThat(plainAgy(),'无法确认原有 agy 配置为默认值，已保留 uiforge-desk，请手动改名');
  if(client==='codex'&&old?.ours&&old.enabled){
    // The list command omits per-tool restrictions. Never discard these or
    // create a second, less restrictive client entry in their place.
    const item=JSON.parse(run(['mcp','get',legacy,'--json']));
    const custom=Object.entries(item.transport).some(([key,value])=>!['type','url'].includes(key)&&value!=null)||
      ['enabled_tools','disabled_tools','startup_timeout_sec','tool_timeout_sec'].some(k=>item[k]!=null);
    requireThat(!custom,'uiforge-desk 有自定义配置，请保留现有设置并手动改名');
  }
  if(!current){
    run(client==='codex'?['mcp','add',name,'--url',endpoint]:['mcp','add','--type','http',name,endpoint]);
    rows=registrations(client,run);
    const added=rows.get(name);
    requireThat(added?.ours&&added.enabled,'无法确认新注册，旧配置已保留');
  }
  const previous=rows.get(legacy);
  if(old?.ours&&old.enabled&&previous?.ours&&previous.enabled)run(['mcp','remove',legacy]);
  return name;
}

async function probe(url=endpoint) {
  const {Client,StreamableHTTPClientTransport}=await import('@modelcontextprotocol/client');
  const transport=new StreamableHTTPClientTransport(new URL(url));
  const client=new Client({name:'uiforge-check',version:'1.0.0'});
  try {
    await client.connect(transport);
    const {tools}=await client.listTools();
    requireThat(client.getServerVersion()?.name==='uiforge-desktop' && tools.some(t=>t.name==='design_catalog'),
      '请重启本机 DevBaton 服务');
    const result=await client.callTool({name:'open_workspace',arguments:{}});
    let projects=result.structuredContent?.projects;
    if(result.structuredContent?.needsDirectory){
      const response=await fetch(new URL('/inbox/projects',url),{headers:{'X-UIForge-Inbox':'1'}});
      projects=(await response.json()).projects;
    }
    requireThat(Array.isArray(projects),'MCP 项目查询失败');
    return {tools:tools.length,online:projects.filter(p=>p.online).length,total:projects.length};
  } finally {
    if(transport.sessionId)await transport.terminateSession().catch(()=>{});
    await client.close();
  }
}
async function main(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    install:{type:'boolean'},registry:{type:'string'},'also-default':{type:'boolean'}
  }});
  const clients=positionals.length?positionals:['codex'];
  requireThat(clients.every(c=>c==='codex'),'此安装命令仅支持 Codex。开发任务可在模型设置中选用官方 AGY CLI。');
  if(values.install) {
    const {projects,defaultFile}=require('./projects.cjs');
    const config=values.registry||process.env.UIFORGE_PROJECTS||defaultFile;
    projects(config);
    await require('./service.cjs').manage('up',config);
  }
  await probe().catch(e=>{throw Error('无法连接 '+endpoint+'，请运行 npm run desktop 或重启旧版服务。'+e.message);});
  const targets=clients.map(client=>({client,env:process.env,label:client}));
  const home=path.join(os.homedir(),'.codex');
  if(values['also-default']&&clients.includes('codex')&&process.env.CODEX_HOME&&path.resolve(process.env.CODEX_HOME)!==home)
    targets.push({client:'codex',env:{...process.env,CODEX_HOME:home},label:'codex (默认目录)'});
  let verified=0;
  for(const {client,env,label} of targets) {
    try{
      const registered=registration(client,values.install,args=>cli(client,args,env));
      const status=await probe();
      console.log(label+' ✓ MCP 已连接，'+status.tools+' 个工具，'+status.online+'/'+status.total+' 个在线项目 · '+registered);
      if(values.install){
        const destination=path.join(env.CODEX_HOME||home,'skills');
        const {installed,preserved}=require('./install-skills.cjs').installSkills(destination);
        console.log('阶段技能已安装 '+installed.length+' 个，保留用户版本 '+preserved.length+' 个');
      }
      verified++;
    }catch(error){
      const missing=error.code==='ENOENT';
      console.error(label+' · '+(missing?'未找到 CLI，跳过':error.message));
      if(!missing||positionals.length)process.exitCode=1;
    }
  }
  if(!verified)process.exitCode=1;
  console.log('收集快捷键 '+(process.platform==='darwin'?'⌥ ⇧ U  ·  ⌘ V  ·  ⌘ Enter':'Alt + Shift + U  ·  Ctrl + V  ·  Ctrl + Enter'));
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={probe,registration,cli};
