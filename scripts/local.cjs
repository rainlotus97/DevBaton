#!/usr/bin/env node
'use strict';
// User-initiated offline entry point. No workspace discovery, daemon or model calls.
const fs=require('node:fs'), path=require('node:path');
const {revisionFor,requireThat,hash}=require('../delivery/protocol.cjs');
const {version}=require('../delivery/core/contract.cjs');
const risks=require('../delivery/core/risks.cjs');
const {compile,audit}=require('../delivery/verify/assets.cjs');
const {coverage,enforce}=require('../delivery/verify/coverage.cjs');
function load(file){
  const stat=fs.lstatSync(file);
  requireThat(stat.isFile()&&stat.size<=12*1024*1024,'需要 12 MiB 以内的本地文件');
  return fs.readFileSync(file);
}
const json=file=>JSON.parse(load(file).toString('utf8'));
function inspect(input){
  const platform=input.platform||'web';
  requireThat(['web','arkui'].includes(platform),'不支持此用例平台');
  const cases=compile(input,platform);
  const report=coverage(cases,input.behaviors);
  enforce(report);
  return {coverage:report,audit:cases.map(audit),suite:{version:input.version,platform,cases}};
}
function documents(draft,dir){
  const {briefDocument}=require('../delivery/panel/documents.js');
  const {exportXlsx}=require('../delivery/export-xlsx.cjs');
  requireThat(draft.behaviors?.length&&draft.tasks?.length&&draft.cases?.length,'需要完整的需求、任务与用例');
  const policy={v3:{documents:{story:'required',cases:'required',storyTemplate:''}}};
  const documents=require('../delivery/document-policy.cjs').compile(policy,draft);
  const plan={...draft,documents};
  const {suite,coverage:report}=inspect({platform:plan.platform,version:'uiforge/page-cases/v1',
    cases:plan.cases.filter(c=>c.check==='functional'),behaviors:plan.behaviors});
  for(const b of plan.behaviors){
    requireThat(plan.tasks.some(t=>t.paths?.length&&t.behaviors?.includes(b.id)),b.id+' 未关联可执行任务');
  }
  const files={'Story.md':briefDocument({version:plan.version,plan},'Story'),
    'cases.xlsx':Buffer.from(exportXlsx({draft:plan}).base64,'base64'),
    'page-cases.json':JSON.stringify(suite,null,2)};
  const manifest={version,rules:risks.version,plan:revisionFor(plan),coverage:report,
    files:Object.fromEntries(Object.entries(files).map(([k,v])=>[k,hash(Buffer.from(v))]))};
  fs.mkdirSync(dir);
  try{
    for(const [name,bytes] of Object.entries({...files,'manifest.json':JSON.stringify(manifest,null,2)}))
      fs.writeFileSync(path.join(dir,name),bytes,{flag:'wx'});
  }catch(error){fs.rmSync(dir,{recursive:true,force:true});throw error}
  return manifest;
}
async function main([cmd,file,...options]){
  switch(cmd){
    case 'info':return {version,rules:risks.version,commands:['verify-pack','design','plan','inspect','verify','visual','board','run','soak']};
    case 'verify-pack':{
      const root=fs.realpathSync(path.join(__dirname,'..'));
      const manifest=json(path.join(root,'manifest.json'));
      requireThat(manifest.version===version&&manifest.rules===risks.version&&
        manifest.files?.['scripts/local.cjs']&&manifest.files?.['delivery/core/contract.cjs'],'离线包版本不匹配');
      const files=Object.entries(manifest.files);
      for(const [name,digest] of files){
        const target=path.resolve(root,name);
        requireThat(target.startsWith(root+path.sep)&&fs.realpathSync(target)===target&&
          fs.statSync(target).isFile()&&hash(fs.readFileSync(target))===digest,'离线包文件已变化 · '+name);
      }
      return {version,rules:risks.version,verified:files.length};
    }
    case 'design':{
      const bytes=load(file);
      if(/\.svg$/i.test(file))return {source:hash(bytes),...await require('./design-inspect.cjs').inspect([file,...options])};
      const text=await require('../delivery/planning.cjs').extract(file,bytes);
      return {source:hash(bytes),text:text.slice(0,1800),truncated:text.length>1800};
    }
    case 'plan':return documents(json(file),options[0]);
    case 'verify':{
      const dir=path.dirname(file),manifest=json(file);
      requireThat(manifest.version===version&&manifest.rules===risks.version,'请用同版本工具生成或复核');
      for(const k of ['Story.md','cases.xlsx','page-cases.json'])
        requireThat(manifest.files[k]===hash(load(path.join(dir,k))),k+' 已变化');
      return {verified:true,plan:manifest.plan};
    }
    case 'inspect':{
      const {coverage,audit}=inspect(json(file));
      return {coverage,audit};
    }
    case 'visual':{
      const [actual,outputDir,config]=options;
      const spec=config?json(config):{};
      const {status,summary,metrics}=require('../delivery/verify/visual-gate.cjs').runBuiltinVisualGate({
        ...spec,artifacts:undefined,truthPng:load(file),actualPng:load(actual),outputDir});
      return {status,summary,metrics};
    }
    case 'soak':{
      const config=require('../delivery/server.cjs').parseConfig(file);
      require('../delivery/jobs.cjs').protectEnvironment(config);
      const [suite,rounds,dir]=options;
      return require('../delivery/verify/endurance.cjs').run(config,json(suite),Number(rounds),dir,AbortSignal.timeout(86400000));
    }
    case 'run':return require('../delivery/page-ci.cjs').verify(file);
    case 'board':return require('../delivery/verify/board.cjs').run(file,options[0]==='--run');
    default:throw Error('运行 info 查看支持的操作');
  }
}
if(require.main===module)main(process.argv.slice(2)).then(value=>{
  if(value?.status&&value.status!=='PASS')process.exitCode=1;
  if(value)console.log(JSON.stringify(value,null,2));
}).catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={main,inspect,documents};
