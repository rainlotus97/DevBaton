#!/usr/bin/env node
'use strict';
// Local regression evidence only. This script cannot sign a gate, change a plan
// or upload results. Each mapping must resolve to successful executed tests.
const fs=require('node:fs');
const path=require('node:path');
const {run}=require('node:test');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {revisionFor}=require('../delivery/protocol.cjs');
const {measure}=require('./focus-acceptance.cjs');
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const key=([file,name])=>JSON.stringify([file,name]);
const guard=(ok,reason)=>{if(!ok)throw Error(reason)};
function validate(draft,matrix){
  guard(revisionFor(draft)===matrix.revision,'Plan changed. Review case routes before replay.');
  const ids=draft.cases.map(c=>c.id);
  const coverage=[...matrix.browser,...Object.keys(matrix.routes)];
  guard(coverage.length===ids.length&&ids.every(id=>coverage.includes(id))&&new Set(coverage).size===ids.length,'Missing or duplicate case route');
  for(const refs of [...Object.values(matrix.routes),matrix.supplemental]){
    guard(refs.length>0,'Empty route');
    for(const [file,name] of refs)guard(/^tests\/[\w-]+\.test\.js$/.test(file)&&name.length&&fs.existsSync(file),'Invalid test '+file);
  }
}
async function execute(refs,dir){
  const files=[...new Set(refs.map(([file])=>file))].sort();
  const events=[],diagnostics=[];
  // Node 24 emits structured results including the real source file. Never
  // infer a PASS from matching text in logs or a zero process exit alone.
  const testNamePatterns=[...new Set(refs.map(([,title])=>title))].map(title=>new RegExp('^'+RegExp.escape(title)+'$'));
  const stream=run({files,concurrency:2,isolation:'process',testNamePatterns});
  for await(const {type,data} of stream){
    if(type==='test:diagnostic'){
      diagnostics.push(data.message);continue;
    }
    if(!['test:pass','test:fail'].includes(type))continue;
    const file=data.file?path.relative(process.cwd(),data.file).split(path.sep).join('/'):'';
    const status=type==='test:fail'?'FAIL':data.skip||data.todo?'SKIP':'PASS';
    const item={file,name:data.name,line:data.line,status,ms:data.details?.duration_ms};
    if(status==='FAIL')item.error=String(data.details.error?.cause?.stack||data.details.error?.message);
    events.push(item);fs.appendFileSync(path.join(dir,'events.jsonl'),JSON.stringify(item)+'\n');
    if(status==='FAIL')console.error(item);
  }
  save(path.join(dir,'diagnostics.json'),diagnostics);
  return events;
}
function evaluate(refs,events){
  return refs.map(ref=>{
    const matches=events.filter(e=>key([e.file,e.name])===key(ref));
    return matches.length===1?matches[0]:{file:ref[0],name:ref[1],status:'BLOCK',reason:matches.length?'ambiguous':'missing'};
  });
}
async function main([input,out,reference,candidate]){
  guard(input&&out&&reference&&candidate,'Usage: node scripts/focus-matrix.cjs <draft.json> <new-dir> <reference-prefix> <candidate-prefix>');
  const spec=JSON.parse(fs.readFileSync(input)),draft=spec.draft||spec;
  const matrix=require('./focus-routes.json');
  validate(draft,matrix);
  const sha=git('rev-parse','HEAD');
  const clean=()=>guard(!git('status','--porcelain')&&git('rev-parse','HEAD')===sha,'Candidate changed');
  clean();
  const dir=path.resolve(out);
  fs.mkdirSync(dir);
  const mapHash=createHash('sha256').update(JSON.stringify(matrix)).digest('hex');
  save(path.join(dir,'manifest.json'),{sha,mapHash,revision:matrix.revision,matrix});
  const pairs=[reference,candidate].map(p=>path.resolve(p));
  const browser=await measure({draft,output:path.join(dir,'browser'),mode:'candidate',pairs,workers:2,selection:matrix.browser});
  clean();
  const events=await execute([...Object.values(matrix.routes).flat(),...matrix.supplemental],dir);
  clean();
  const rows=draft.cases.map(c=>{
    const base={id:c.id,title:c.title||c.expected,expected:c.expected,owner:c.owner};
    const web=browser.cases.find(r=>r.id===c.id);
    if(web)return {...base,method:'original-steps',status:web.status,batch:web.batch,reason:web.reason,traceVerified:web.traceVerified};
    const results=evaluate(matrix.routes[c.id],events);
    return {...base,method:'local-scenario',status:results.every(e=>e.status==='PASS')?'PASS':'FAIL',results};
  });
  const extra=evaluate(matrix.supplemental,events);
  const passed=rows.filter(c=>c.status==='PASS').length;
  const ok=passed===rows.length&&extra.every(e=>e.status==='PASS')&&!events.some(e=>e.status==='FAIL');
  const summary={sha,revision:matrix.revision,mapHash,scope:'isolated regression only',releaseEligible:false,
    externalPilot:'NOT_VERIFIED',passed,total:rows.length,ok,extra,cases:rows};
  save(path.join(dir,'report.json'),summary);
  console.log('Isolated scenarios:',passed+'/'+rows.length,'release eligibility not established');
  if(!ok)process.exitCode=1;
}
module.exports={validate,evaluate};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1});
