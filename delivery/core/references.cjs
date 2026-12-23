'use strict';
// A project cannot grant itself extensions by committing a file. Only a local
// allowlist can authorize a particular immutable skill or no-argument reader.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {requireThat,hash}=require('../protocol.cjs');
const {Client}=require('../mcp.cjs');
const {port}=require('../desktop/endpoint.cjs');
const active=new Set();
const valid=/^[a-z][a-z0-9_-]{0,47}$/;
function local(file,limit){
  requireThat(path.isAbsolute(file)&&fs.realpathSync(file)===file&&fs.lstatSync(file).isFile()&&fs.statSync(file).size<=limit,
    '扩展必须使用本机普通小文件');
  return fs.readFileSync(file);
}
async function reference(config,lead,question,signal,home=os.homedir()){
  const match=/^\/ref ([a-z][a-z0-9_-]{0,47})(?:\s|$)/.exec(question.trim());
  if(!match)return;
  requireThat(lead?.provider&&lead?.model,'资料扩展需明确选择 Pi 服务');
  const name=match[1];
  const file=path.resolve(home,'.devbaton','references.json');
  const settings=JSON.parse(local(file,32768));
  const spec=settings.entries?.find(e=>e.name===name&&e.project===config.project&&e.repo===config.repo&&
    e.allowSendTo===lead.provider+'/'+lead.model);
  requireThat(settings.version===1&&spec&&path.isAbsolute(config.repo),'请在本机单独授权此项目、资料和目标模型');
  let text;
  if(spec.kind==='skill'){
    requireThat(path.basename(spec.file)==='SKILL.md','仅支持 SKILL.md 文本');
    const bytes=local(spec.file,16384);
    requireThat(hash(bytes)===spec.sha256,'Skill 内容已变化，请重新核对');
    text=bytes.toString('utf8');
  }else{
    requireThat(spec.kind==='mcp'&&valid.test(spec.tool)&&spec.readOnly===true&&
      /^http:\/\/127\.0\.0\.1:\d{2,5}\/mcp$/.test(spec.url)&&Number(new URL(spec.url).port)!==port&&
      !active.has(spec.url),'仅支持已授权、无递归的本机只读 MCP');
    active.add(spec.url);
    try{
      const client=new Client(spec.url);
      client.maxReplyBytes=65536;
      client.signal=signal;
      const info=await client.request('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'devbaton-reference',version:'1'},capabilities:{}});
      requireThat(info.serverInfo?.name===spec.server&&typeof spec.server==='string'&&!/devbaton|uiforge|delivery-runner/i.test(spec.server),'服务标识不符或存在回调');
      client.protocol=info.protocolVersion;
      await client.request('notifications/initialized',undefined,true);
      const {tools}=await client.request('tools/list',{});
      const tool=tools.find(t=>t.name===spec.tool);
      requireThat(tool?.annotations?.readOnlyHint===true&&tool.annotations.destructiveHint===false&&
        tool.inputSchema?.type==='object'&&!tool.inputSchema.required?.length,'工具未声明只读或需要额外参数');
      const reply=await client.request('tools/call',{name:spec.tool,arguments:{}});
      requireThat(!reply.isError&&Array.isArray(reply.content)&&reply.content.every(c=>c.type==='text'&&typeof c.text==='string'),'只接受文字结果');
      text=reply.content.map(c=>c.text).join('\n');
    }finally{active.delete(spec.url)}
  }
  requireThat(text.trim()&&text.length<=6000&&!/-----BEGIN .*PRIVATE KEY|(?:password|secret|token|api[_-]?key|密码|密钥)\s*[:=：]|\b(?:sk-|ghp_|github_pat_|Bearer )[\w-]{8,}/i.test(text),
    '扩展内容为空、过长或疑似包含凭据，未发送');
  return {name,kind:spec.kind,sha256:hash(Buffer.from(text)),text};
}
module.exports={reference};
