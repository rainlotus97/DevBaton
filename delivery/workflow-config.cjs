'use strict';

const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { hash, isRecord, requireThat, writeAtomic, revisionFor } = require('./protocol.cjs');

const presets = {
  light: { workflow:{ componentFirst:false, concurrency:1 }, testing:{visual:{enabled:false}}, repair:{maxRounds:1} },
  standard: {},
  fidelity: { testing:{visual:{designDiffPercent:1,criticalDiffPercent:0.5},evidence:{screenshots:'all'}} },
  device: { workflow:{concurrency:1}, testing:{evidence:{screenshots:'all'}} }
};
const defaults = {
  version:3, preset:'standard',
  documents:{story:'off',cases:'off',storyTemplate:''},
  workflow:{execution:'hybrid',concurrency:2,independentTaskSessions:true,componentFirst:true},
  design:{context:'compact',starterCode:'on_demand',semanticAnalysis:'uncertain_regions',preserveSource:true,
    preprocess:{stripComments:true,snapToGrid:false,ocr:true,adapters:[]},
    compression:{deduplicateStyles:true,foldRepeaters:true,externalizeVectors:true},budget:{summaryTokens:600,componentTokens:1500}},
  testing:{
    functional:{enabled:true,requireRealAssertions:true},
    visual:{enabled:true,engine:'pixelmatch',designDiffPercent:4,criticalDiffPercent:2,regressionDiffPercent:0.5},
    evidence:{screenshots:'checkpoints',recording:'off',controlTree:true,logs:true,screenshotUnavailable:'allow_verified_controls'},
    block:{requireEvidence:true,approvalAtAcceptance:true,allowReviewRequest:true,allowAutoMerge:false}
  },
  repair:{enabled:true,diagnoseFirst:true,environmentRetries:1,sameDefectRepairs:1,maxRounds:2},
  platforms:{openharmony:{recording:'off',capture:'auto',exclusiveDevice:true},web:{trace:'on_failure'}},
  review:{enabled:true,independent:true,projectRules:'.devbaton/rules.md'},
  usage:{enabled:true,warnAtPercent:80}
};
const options = {
  story:['off','auto','required'],cases:['off','auto','required'],
  execution:['hybrid','cli','desktop'], screenshots:['checkpoints','all'], recording:['off'],
  engine:['pixelmatch','legacy','builtin'], screenshotUnavailable:['allow_verified_controls','block'],
  trace:['on_failure','off'], context:['compact'], starterCode:['on_demand'], capture:['auto'],
  semanticAnalysis:['uncertain_regions'],mode:['draft_pr','ready_pr','local_branch','push'],
  provider:['github','gitlab','gerrit','gitea','gitee']
};
const allowed = {
  ...defaults, usage:{...defaults.usage,runTokens:0,compactEdits:false}, workflow:{...defaults.workflow,developer:'',reviewer:''},
  testing:{...defaults.testing,visual:{...defaults.testing.visual,overrides:{}}},
  platforms:{...defaults.platforms,web:{...defaults.platforms.web,screenshots:''}},
  release:{provider:'',target:'',mode:'',autoMerge:false}
};
// These overrides tune pre-existing checks. Baselines, commands and UI
// bindings remain in the trusted local runner configuration.
function visualOverrides(value) {
  requireThat(isRecord(value),'视觉覆盖项需按检查名填写');
  const {validateComparison}=require('./verify/visual-gate.cjs');
  const fields=['engine','layout','regions','pixelThreshold','maxDiffPercent','criticalDiffPercent','dpr'];
  const only=(obj,names)=>isRecord(obj)&&Object.keys(obj).every(k=>names.includes(k));
  for(const [name,spec] of Object.entries(value)){
    requireThat(/^[a-zA-Z0-9][\w.-]*$/.test(name)&&only(spec,fields),'无效视觉检查设置 '+name);
    if(spec.layout!==undefined)requireThat(only(spec.layout,['mode','designSize','viewport']),'无效布局设置 '+name);
    if(spec.regions!==undefined)requireThat(Array.isArray(spec.regions)&&spec.regions.every(
      r=>only(r,['id','x','y','width','height','maxDiffPercent','textNodeId'])),'无效视觉区域 '+name);
    validateComparison(spec);
  }
  return structuredClone(value);
}
function merge(base, patch, schema=allowed, prefix='') {
  requireThat(isRecord(patch), prefix+' 配置必须为对象');
  const next={...base};
  for(const [k,v] of Object.entries(patch)){
    const key=prefix+k;
    requireThat(Object.hasOwn(schema,k), '未知配置 '+key);
    if(key==='documents.storyTemplate'){
      requireThat(typeof v==='string'&&v.length<=3000&&!v.includes('\0'),'Story 模板最多 3000 字符');
      next[k]=v;
    }
    else if(key==='design.preprocess.adapters')next[k]=require('../packages/ir2-core/design-adapters').validate(v);
    else if(key==='testing.visual.overrides')next[k]=visualOverrides(v);
    else if(isRecord(schema[k])) next[k]=merge(base?.[k],v,schema[k],key+'.');
    else {
      requireThat(typeof v===typeof schema[k], '配置类型错误 '+key);
      if(options[k]) requireThat(options[k].includes(v),'无效选项 '+key);
      if(typeof v==='number'){
        const percent=k.endsWith('Percent');
        const canZero=percent||['maxRounds','sameDefectRepairs','environmentRetries'].includes(k);
        const max=k==='runTokens'?1_000_000_000:percent?100:k==='concurrency'?16:k.endsWith('Tokens')?65536:10;
        requireThat(Number.isFinite(v)&&v>=(canZero?0:1)&&v<=max&&(percent||Number.isInteger(v)), '数值越界 '+key);
      }
      if(typeof v==='string')requireThat(v.trim()&&v.length<=200&&!/[\r\n\0]/.test(v),'无效配置 '+key);
      if(['requireRealAssertions','controlTree','logs','requireEvidence','approvalAtAcceptance','allowAutoMerge',
          'preserveSource','exclusiveDevice','independent','independentTaskSessions','diagnoseFirst'].includes(k))
        requireThat(v===schema[k],'不允许绕过交付约束 '+key);
      next[k]=v;
    }
  }
  return next;
}

function resolve(raw={}) {
  requireThat(isRecord(raw)&&[undefined,3].includes(raw.version),'只支持版本 3');
  const name=raw.preset??'standard';
  requireThat(Object.hasOwn(presets,name),'未知预设 '+name);
  const v=merge(merge(defaults,presets[name]),raw);
  requireThat(/^\.devbaton\/[\w.-]+\.md$/.test(v.review.projectRules),'规范必须位于 .devbaton/*.md');
  if(v.release?.target)requireThat(/^[\w][\w./-]*$/.test(v.release.target)&&!v.release.target.includes('..'),'目标分支无效');
  return v;
}
function location(repo,relative) {
  const full=path.resolve(repo,relative);
  requireThat(path.dirname(full)===path.resolve(repo,'.devbaton'),'非法配置路径');
  for(const item of [path.dirname(full),full]){
    const stat=fs.lstatSync(item,{throwIfNoEntry:false});
    if(stat)requireThat(!stat.isSymbolicLink()&&(item===full?stat.isFile()&&stat.size<=131072:stat.isDirectory()),'配置不能是链接、目录或超过 128 KiB');
  }
  return full;
}
function read(repo,rel) {
  const file=location(repo,rel);
  return fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
}
const configPath='.devbaton/config.yaml';
function decode(text) {
  return text.trim()? YAML.parse(text,{maxAliasCount:20}):{};
}
function apply(config,v) {
  const checks=structuredClone(config.checks||{});
  const required=new Set(config.requiredChecks||[]);
  const overrides=v.testing.visual.overrides||{};
  for(const name of Object.keys(overrides))requireThat(Object.hasOwn(checks,name)&&
    ['visual','builtin-visual'].includes(checks[name].mode),'未配置视觉检查 '+name);
  const toggle=(name,on)=>{ if(on)required.add(name);else required.delete(name); };
  for(const [name,s] of Object.entries(checks)){
    if(s.mode==='builtin-visual')s.mode='visual';
    if(s.mode==='visual'){
      const vis=v.testing.visual;
      toggle(name,vis.enabled);
      if(Object.hasOwn(overrides,name)){
        if(s.themeBaseline){
          const patch=overrides[name];
          requireThat((patch.maxDiffPercent??0)<=(s.maxDiffPercent??s.themeBaseline.debugMaxDiffPercent??0.5)&&
            (patch.criticalDiffPercent??0)<=(s.criticalDiffPercent??0.2),'项目覆盖项不能放宽已固定的视觉检查 '+name);
        }
        Object.assign(s,structuredClone(overrides[name]));
        require('./verify/visual-gate.cjs').validateComparison(s);
      }
      s.engine??=vis.engine==='builtin'?'legacy':vis.engine;
      const regression=s.kind==='regression'||s.baselineType==='regression';
      s.maxDiffPercent??=regression?(s.themeBaseline?.debugMaxDiffPercent??vis.regressionDiffPercent):vis.designDiffPercent;
      s.criticalDiffPercent??=regression?Math.min(0.2,vis.criticalDiffPercent):vis.criticalDiffPercent;
    }
    if(name==='functional') toggle(name,v.testing.functional.enabled);
  }
  if(!v.testing.functional.enabled)required.delete('qa');
  if(!v.review.enabled){
    requireThat((config.profile || (config.github||config.release?.repository?'delivery':'local'))!=='delivery','远程交付必须独立审核');
    required.delete('review');
  } else if(config.profile!=='candidate'&&config.reviewAgent)required.add('review');
  const developer=v.workflow.developer||config.defaultAgent, reviewer=v.workflow.reviewer||config.reviewAgent;
  for(const a of [v.workflow.developer,v.workflow.reviewer])if(a)requireThat(Object.hasOwn(config.agents||{},a),'未配置执行器 '+a);
  const next={...config,v3:v,defaultAgent:developer,reviewAgent:reviewer,checks,
    requiredChecks:[...required],reviewNeeds:config.reviewNeeds?.filter(n=>required.has(n)),
    maxRepairs:v.repair.enabled?v.repair.maxRounds:0,concurrency:v.workflow.concurrency};
  if(v.release){
    const {mode,...settings}=v.release;
    const release={...config.github,...config.release,...settings,...(mode?{prMode:mode}:{})};
    require('./release-policy.cjs').policyFor({...next,release});
    if(release.autoMerge)requireThat(!['local_branch','push'].includes(release.prMode),'本地或仅推送模式不能自动合入');
    Object.assign(next,{release,target:release.target||config.target});
  }
  return next;
}
function load(config){
  if(!config.repo)return config;
  const text=read(config.repo,configPath);
  if(!text.trim()&&config.workflowVersion!==3)return config;
  const v=resolve(decode(text));
  return {...apply(config,v),projectRules:read(config.repo,v.review.projectRules)};
}
function manage(config,args={}){
  requireThat(config.repo,'请先绑定仓库');
  const original=read(config.repo,configPath);
  const current=resolve(decode(original));
  const oldRules=read(config.repo,current.review.projectRules);
  const revision=revisionFor([original,oldRules]);
  let yaml=args.yaml??original;
  if(args.patch){
    merge({},args.patch);
    const doc=YAML.parseDocument(yaml.trim()?yaml:'version: 3\npreset: standard\n');
    function patch(value,keys=[]){
      for(const [key,item] of Object.entries(value)) {
        if(isRecord(item))patch(item,[...keys,key]);
        else doc.setIn([...keys,key],item);
      }
    }
    patch(args.patch);
    yaml=doc.toString();
  }
  requireThat(typeof yaml==='string'&&Buffer.byteLength(yaml)<=131072,'配置太大');
  const raw=decode(yaml);
  const effective=resolve(raw);
  const rules=args.rules??read(config.repo,effective.review.projectRules);
  requireThat(typeof rules==='string'&&Buffer.byteLength(rules)<=65536,'规范超过 64 KiB');
  const changed=revisionFor([yaml,rules])!==revision;
  if(args.yaml!==undefined||args.patch||args.apply)apply(config,effective);
  if(args.apply){
    requireThat(args.revision===revision,'配置已更新，请刷新');
    const file=location(config.repo,configPath);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const ruleFile=location(config.repo,effective.review.projectRules);
    if(args.rules!==undefined&&rules!==read(config.repo,effective.review.projectRules))writeAtomic(ruleFile,rules);
    writeAtomic(file,yaml.trim()?yaml:YAML.stringify({version:3,preset:'standard'}));
  }
  const changes=[];
  function compare(before,after,key=''){
    if(isRecord(before)||isRecord(after)){
      for(const name of new Set([...Object.keys(before||{}),...Object.keys(after||{})]))
        compare(before?.[name],after?.[name],key?key+'.'+name:name);
    }else if(before!==after)changes.push({key,before,after});
  }
  compare(current,effective);
  if(oldRules!==rules)changes.push({key:effective.review.projectRules,updated:true});
  return {revision,changed,changes,raw,yaml,rules,effective,presets:Object.keys(presets),applied:!!args.apply,
    restartRequired:!!args.apply||hash(JSON.stringify(config.v3||null))!==hash(JSON.stringify(original?current:null))};
}
function current(config){
  const text=config.repo?read(config.repo,configPath):'';
  if(text.trim())return resolve(decode(text));
  return {...defaults,...config.v3,documents:config.v3?.documents||defaults.documents};
}
module.exports={current,resolve,apply,load,manage,presets};
