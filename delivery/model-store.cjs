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
      if(['codex','claude'].includes(agent.provider)){
        if(agent.model)roles[role].model=agent.model;
        if(agent.effort)roles[role].effort=agent.effort;
      }
      if(['agy-cli','dsh'].includes(agent.provider))Object.assign(roles[role],{model:agent.model||'',effort:agent.provider==='dsh'?'off':agent.effort||'medium'});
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
  return {version:data.version,roles:validateRoles(data.roles),...(data.piLead&&data.piDeveloper&&data.piMulti===true&&{piMulti:true}),...(data.piLead&&data.piChecks===true&&{piChecks:true}),...(data.piLead&&data.piDeveloper===true&&{piDeveloper:true}),...(data.piLead && {piLead:require('./lead-agent.cjs').validate(data.piLead)})};
}
// Keep CLI preferences intact when switching back. Freeze the effective model at approval.
function effective({roles,piLead,piDeveloper,piChecks,piMulti}){
  if(!piLead)return roles;
  const model=piLead.provider+'/'+piLead.model;
  const embedded=()=>({provider:'pi',model,effort:'medium',binding:'cli'});
  return {...roles,...(piDeveloper&&{developer:{...embedded(),...(piMulti&&{multiFile:true})}}),...(piChecks&&{qa:{...embedded(),readOnly:true},review:{...embedded(),readOnly:true}})};
}
function snapshot(config){
  const file=policyPath(config);
  return file?effective(read(file,initialRoles(config))):undefined;
}
function piLead(config){
  const file=policyPath(config);
  const policy=file&&read(file);
  return policy?.needsLeadChoice?{needsChoice:true}:policy?.piLead;
}
function studioProfile(file){
  return file&&fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).studio:undefined;
}
function save(file,version,roles,{piLead,piDeveloper,piChecks,piMulti,studio}={}){
  requireThat(file,'当前项目未开启模型管理');
  const normalized=validateRoles(roles);
  const latest=read(file);
  requireThat(latest.version===version,'配置已更新，请重新加载后再保存。');
  requireThat(!latest.needsLeadChoice||piLead!==undefined,'旧版主 Agent 已停用，请明确选择内置 Pi 或项目执行器');
  const lead=piLead===undefined?latest.piLead:require('./lead-agent.cjs').validate(piLead);
  requireThat(Object.values(normalized).every(r=>r.provider!=='pi'),'请通过主 Agent 连接启用 Pi 开发');
  requireThat(piDeveloper===undefined||typeof piDeveloper==='boolean','请确认开发角色');
  requireThat(piChecks===undefined||typeof piChecks==='boolean','请确认独立检查角色');
  requireThat(piMulti===undefined||typeof piMulti==='boolean','请确认多文件范围');
  const usePi=piDeveloper??latest.piDeveloper;
  const data={version:randomUUID(),roles:normalized,...(lead&&{piLead:lead}),...(lead&&usePi&&{piDeveloper:true,...((piMulti??latest.piMulti)&&{piMulti:true})}),...(lead&&(piChecks??latest.piChecks)&&{piChecks:true})};
  // Both settings screens share the same compare-and-swap version. Keep
  // names and optional collaborators out of the frozen execution payload.
  const profile=studio??studioProfile(file);
  // The legacy editor changes only the primary models. Validate its proposed
  // values against the retained roster under the same version check and write.
  for(const [key,primary] of Object.entries(normalized)){
    const role=profile?.roles?.[key];
    if(!role?.members?.length)continue;
    const model=primary.provider==='dsh'?'deepseek-flash':primary.model.toLowerCase();
    const duplicate=role.members.some(member=>
      member.provider===primary.provider&&member.model.trim().toLowerCase()===model);
    requireThat(!duplicate,role.name+'的主模型已在成员列表中，请先从成员列表中移除该模型。');
  }
  writeAtomic(file,JSON.stringify(profile?{...data,studio:profile}:data,null,2)+'\n');
  return data;
}
let cached;
function installed(){
  if(cached&&cached.until>Date.now())return cached.value;
  const value=Promise.all(require('./model-policy.cjs').providers.map(id=>new Promise(resolve=>{
    if(id==='dsh'){
      try{require('./dsh-packet.cjs').binary();resolve({id,installed:true,version:'headless · 0.1.5-rc.2'})}
      catch{resolve({id,installed:false,version:''})}
      return;
    }
    const command=require('./core/executors.json').cli[id].command;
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
  requireThat(typeof projectId==='string'&&Object.keys(input).every(k=>['projectId','version','roles','piLead','piDeveloper','piChecks','piMulti'].includes(k)),'请检查项目和模型参数');
  const project=await registry.resolve(projectId);
  const file=project.info.modelPolicyFile;
  // Single desktop writer. Compare-and-swap synchronously before yielding.
  const data=roles!==undefined||version!==undefined?save(file,version,roles,input):read(file,project.info.modelDefaults);
  const modes=project.info.modelDefaults?.modes||{};
  return {...data,editable:!!file,providers:await installed(),modes};
}
module.exports={effective,piLead,initialRoles,read,snapshot,policyPath,modelCenter,studioProfile,save};
