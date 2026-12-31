'use strict';
const path=require('node:path'),fs=require('node:fs');
const {requireThat,revisionFor,isRecord}=require('../protocol.cjs');
const {validateRoles,resolveAgent,defaultRoles,providers}=require('../model-policy.cjs');
const store=require('../model-store.cjs');
const defaults=require('../core/studio-roles.json');
const keys=Object.keys(defaults);
const extra=new Set(['planner','review']);
const allowed=(row,fields)=>isRecord(row)&&Object.keys(row).every(k=>fields.includes(k));
const present=(row,key)=>Object.hasOwn(row,key);
function field(value,max,required=true){
  requireThat(typeof value==='string'&&(!required||value.trim())&&value.trim().length<=max&&
    !/[\x00-\x1f\x7f]/.test(value),'请检查角色名称、模型和职责描述');
  return value.trim();
}
function membersFor(list,enabled,primary,key){
  requireThat(Array.isArray(list)&&list.length<=6,'每个角色最多 6 名附加成员');
  requireThat(!enabled||list.length,'请先添加一名只读成员');
  const identifiers=new Set([primary.provider+':'+primary.model.toLowerCase()]);
  const names=new Set([primary.name]);
  return list.map(item=>{
    requireThat(allowed(item,['name','description','provider','model'])&&providers.includes(item.provider),'成员执行器不受支持');
    const {provider}=item;
    const name=field(item.name,20),model=field(item.model,128);
    const id=provider+':'+model.toLowerCase();
    requireThat(!names.has(name)&&!identifiers.has(id),'成员名称和同一执行器的模型不能重复');
    requireThat(/^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]*$/.test(model),'成员需要明确的模型标识');
    requireThat(provider!=='dsh'||model==='deepseek-flash','DSH 仅支持 deepseek-flash');
    requireThat(!enabled||['codex','claude','agy-cli'].includes(provider),'启用附加成员需要支持指定模型和只读运行的执行器');
    requireThat(!(enabled&&key==='planner'&&provider==='agy-cli'),'AGY 没有禁用读取工具的讨论模式，仅可备选或参与只读评审');
    names.add(name);identifiers.add(id);
    return {name,description:field(item.description,120,false),provider,model};
  });
}

// Synchronous like model-store: no await between reading the policy version and
// writing the complete verified model + presentation document.
function roleSettings(ctx,action='roles.get',args={}){
  const {project,state,repo,config:raw,preview,access}=ctx;
  const config=raw||{};
  // A desktop alias and the runner's canonical project must resolve identically.
  const source=config.repo||repo;
  const scope=revisionFor([config.project||project,source&&fs.existsSync(source)?fs.realpathSync(source):source]);
  const writable=!preview&&access?.canManage===true&&config.readOnly!==true;
  const policy=!preview&&config.modelCenter===true?store.policyPath(config):undefined;
  const file=policy||path.join(config.state||state,'studio','roles',scope+'.json');
  const initial=policy?store.initialRoles(config):defaultRoles();
  const saved=store.read(file,initial);
  const prefs=store.studioProfile(file);
  const labels=prefs?.scope===scope?prefs.roles:{};
  const current=store.effective(saved);
  const profiles={planner:config.planningAgent,developer:config.defaultAgent,qa:config.qaAgent,review:config.reviewAgent};
  function row(key,reset){
    const text=reset?defaults[key]:labels[key]||defaults[key];
    let {provider='',model='',effort=''}=current[key]||{};
    const profile=config.agents?.[profiles[key]];
    let reason='';
    if(key==='delivery'){
      provider='rule';reason='由项目发布策略和检查结果驱动，不调用模型。';
    }else if(preview){
      provider='';reason='预览项目未接入实际执行器。';
    }else if(key==='planner'&&saved.piLead){
      provider='pi';model=saved.piLead.model;reason='项目已固定规划执行器。';
    }else if(saved.needsLeadChoice||provider==='pi'){
      reason='项目已配置专用执行器，保留原有绑定。';
    }else if(!profile&&key!=='planner'){
      provider='';model='';reason='项目尚未配置该角色的执行器。';
    }else if(policy&&profile?.unassigned&&(reset||current[key].binding!=='cli')){
      provider='';model='';
    }else if(!policy||profile&&!providers.includes(profile.provider)&&current[key].binding!=='cli'){
      provider=profile?.provider||'';model=profile?.model||'';effort='';
      reason=policy?'由项目自定义命令执行。':'项目未启用模型管理，仅可编辑展示信息。';
    }else if(['qa','review'].includes(key)&&!config.requiredChecks?.includes(key)){
      provider='';model='';reason='本项目当前未启用此检查角色。';
    }else if(reset){
      ({provider,model,effort}=initial[key]);
    }
    if(provider==='dsh')model='deepseek-flash';
    const editable=writable&&!reason;
    const result={name:text.name,description:text.description,provider,model,effort,editable,
      reason:reason||(!writable?'项目只读。':'')};
    const enabled=editable&&extra.has(key)&&text.enabled===true;
    return {...result,enabled,...(text.budget!==undefined&&{budget:text.budget}),members:membersFor(text.members||[],enabled,result,key)};
  }
  const roles=Object.fromEntries(keys.map(key=>[key,row(key,false)]));
  const version=revisionFor([scope,saved.version,roles]);
  if(action==='roles.get')return {version,roles,writable,
    defaults:Object.fromEntries(keys.map(key=>[key,row(key,true)]))};
  requireThat(action==='roles.save'&&writable,'项目只读');
  requireThat(args.version===version,'角色配置已更新，请重新加载');
  requireThat(allowed(args,['version','roles','reset'])&&(args.reset===true?!args.roles:allowed(args.roles,keys)),'请检查角色设置');
  const models=structuredClone(saved.roles),next={};
  for(const key of keys){
    const prior=roles[key],reset=args.reset===true,patch=reset?{}:args.roles[key]??{};
    requireThat(allowed(patch,['name','description','provider','model','effort','members','enabled','budget']),'角色字段无效');
    const change=Object.keys(patch).some(k=>!['name','description'].includes(k));
    requireThat(!change||prior.editable,'此角色的执行方式不可修改');
    if(prior.editable){
      if(reset)models[key]=initial[key];
      if(!reset&&config.agents?.[profiles[key]]?.unassigned&&patch.provider)models[key].binding='cli';
      for(const k of ['provider','model','effort'])if(present(patch,k))models[key][k]=patch[k];
      requireThat(providers.includes(models[key].provider),'请选择受支持的执行器');
    }
    const entry=reset?row(key,true):{...prior,...patch};
    const name=field(entry.name,20),description=field(entry.description,120,false);
    requireThat(typeof entry.enabled==='boolean'&&(!entry.enabled||extra.has(key)),'当前角色仅可设置备选成员');
    const members=membersFor(entry.members,entry.enabled,{...entry,name,model:field(entry.model,128,false)},key);
    if(entry.budget!==undefined){
      requireThat(extra.has(key)&&Number.isInteger(entry.budget)&&entry.budget>=0&&entry.budget<=6,'请设置 0 至 6 次附加调用预算');
      requireThat(key!=='review'||!entry.enabled||members.length<=entry.budget,'附加评审名单超出预算');
    }
    next[key]={name,description,members,enabled:entry.enabled,...(entry.budget!==undefined&&{budget:entry.budget})};
  }
  const validated=validateRoles(models);
  for(const [key,profile] of Object.entries(profiles)){
    if(roles[key].editable&&config.agents?.[profile])resolveAgent(config.agents[profile],key,validated);
  }
  store.save(file,saved.version,validated,{studio:{scope,roles:next}});
  return roleSettings(ctx);
}
module.exports={roleSettings};
