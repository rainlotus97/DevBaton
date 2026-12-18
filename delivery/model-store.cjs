// Local settings are never read from a user-supplied path or an agent response.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {requireThat,writeAtomic}=require('./protocol.cjs');
const {defaultRoles,validateRoles}=require('./model-policy.cjs');

function policyPath(config){
  return config.modelCenter===true?path.join(config.state,'role-models.json'):undefined;
}
function initialRoles(config){
  const roles=defaultRoles();
  const names={planner:config.planningAgent,developer:config.defaultAgent,qa:config.qaAgent,review:config.reviewAgent};
  const modes={};
  for(const [role,name] of Object.entries(names)){
    const agent=config.agents?.[name];
    modes[role]=!agent?((role==='planner'||role==='qa')?'cli':'unbound'):require('./model-policy.cjs').providers.includes(agent.provider)?'cli':'custom';
    if(modes[role]==='cli' && agent){
      roles[role].provider=agent.provider;
      if(agent.provider==='agy-cli')Object.assign(roles[role],{model:agent.model||'',effort:agent.effort||'medium'});
    }
  }
  // Project defaults need the same effort normalization as saved overrides.
  return Object.defineProperty(validateRoles(roles),'modes',{value:modes});
}
function read(file,defaults){
  if(!file||!fs.existsSync(file))return {version:'initial',roles:defaults||defaultRoles()};
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  requireThat(typeof data.version==='string'&&data.version,'模型配置版本无效');
  // Never convert an earlier loopback-only choice into a network destination.
  // Keep the file untouched until the operator selects a replacement.
  if(data.localLead)return {version:data.version,roles:validateRoles(data.roles),needsLeadChoice:true};
  return {version:data.version,roles:validateRoles(data.roles),...(data.piLead && {piLead:require('./lead-agent.cjs').validate(data.piLead)})};
}
function snapshot(config){
  const file=policyPath(config);
  return file?read(file,initialRoles(config)).roles:undefined;
}
function piLead(config){
  const file=policyPath(config);
  const policy=file&&read(file);
  return policy?.needsLeadChoice?{needsChoice:true}:policy?.piLead;
}
function save(file,version,roles,piLead){
  requireThat(file,'当前项目未开启模型管理');
  const normalized=validateRoles(roles);
  const latest=read(file);
  requireThat(latest.version===version,'配置已更新，请重新加载后再保存。');
  requireThat(!latest.needsLeadChoice||piLead!==undefined,'旧版主 Agent 已停用，请明确选择内置 Pi 或项目执行器');
  const lead=piLead===undefined?latest.piLead:require('./lead-agent.cjs').validate(piLead);
  const data={version:randomUUID(),roles:normalized,...(lead&&{piLead:lead})};
  writeAtomic(file,JSON.stringify(data,null,2)+'\n');
  return data;
}
let cached;
function installed(){
  if(cached&&cached.until>Date.now())return cached.value;
  const value=Promise.all(require('./model-policy.cjs').providers.map(id=>new Promise(resolve=>{
    const command=id==='agy-cli'?'agy':id;
    const done=(error,out)=>resolve({id,installed:!error,version:error?'':out.match(/\b\d+\.\d+\.\d+[\w.-]*/)?.[0]||''});
    // No prompts, API keys, sign-in probes or billable inference.
    const opts={timeout:3000,maxBuffer:8192,windowsHide:true,cwd:require('node:os').homedir()};
    if(process.platform==='win32'){
      const child=require('cross-spawn')(command,['--version'],opts);
      let out='';
      child.stdout?.on('data',chunk=>{if(out.length<8192)out+=chunk;});
      child.stderr?.resume();
      child.once('error',done);
      child.once('close',code=>done(code!==0,out));
    }else execFile(command,['--version'],opts,done);
  })));
  cached={until:Date.now()+60000,value};
  return value;
}
async function modelCenter(registry,input){
  const {projectId,version,roles}=input;
  if(input.piCatalog===true&&typeof projectId==='string'){
    const project=await registry.resolve(projectId);
    requireThat(project.info.modelPolicyFile,'当前项目未开启模型管理');
    return require('./lead-agent.cjs').catalog();
  }
  if(input.catalog===true&&typeof projectId==='string'&&Object.keys(input).every(k=>['projectId','catalog','provider'].includes(k))){
    const project=await registry.resolve(projectId);
    requireThat(project.info.modelPolicyFile,'当前项目未开启模型管理');
    return require('./model-catalog.cjs').catalog(input.provider);
  }
  requireThat(typeof projectId==='string'&&Object.keys(input).every(k=>['projectId','version','roles','piLead'].includes(k)),'请检查项目和模型参数');
  const project=await registry.resolve(projectId);
  const file=project.info.modelPolicyFile;
  // Single desktop writer. Compare-and-swap synchronously before yielding.
  const data=roles!==undefined||version!==undefined?save(file,version,roles,input.piLead):read(file,project.info.modelDefaults);
  const modes=project.info.modelDefaults?.modes||{};
  return {...data,editable:!!file,providers:await installed(),modes};
}
module.exports={piLead,initialRoles,read,snapshot,policyPath,modelCenter};
