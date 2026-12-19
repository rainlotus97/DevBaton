'use strict';
const {createHash}=require('node:crypto');
const {origin}=require('../desktop/endpoint.cjs');

// Objects fetched here are UI-only. Never put screenshots, selection tokens,
// raw logs or the full runner state in a model's status response.
async function artifact(wf,runId,ref,limit){
  if(!ref?.sha256)throw Error('缺少证据');
  let offset=0;
  const chunks=[];
  do{
    const part=await wf('read_run_artifact',{runId,ref,offset});
    const chunk=Buffer.from(part.base64,'base64');
    if(part.offset!==offset||part.size>limit||!chunk.length||offset+chunk.length>limit)throw Error('证据无法读取');
    chunks.push(chunk);
    offset+=chunk.length;
    if(part.nextOffset===null&&offset===part.size)break;
    if(part.nextOffset!==offset)throw Error('证据不完整');
  }while(offset<limit);
  const bytes=Buffer.concat(chunks);
  if(createHash('sha256').update(bytes).digest('hex')!==ref.sha256)throw Error('证据已变化');
  return bytes;
}

async function inspect({wf,call,entry,projectId},target,issue,authorize){
  const {kind,runId}=target;
  if(kind==='settings')return require('./session-actions.cjs').settings(wf,authorize);
  if(kind==='design'){
    if(!entry.selectionId)throw Error('请重新打开项目');
    const response=await fetch((entry.client.endpoint?.origin||origin)+'/card',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{'Content-Type':'application/json','X-UIForge-Inbox':'1'},
      body:JSON.stringify({name:'design_preview',selectionId:entry.selectionId,arguments:{projectId,id:target.id}})});
    if(!response.ok)throw Error('设计预览不可用');
    const {png,svg}=await response.json();
    if(png)return {image:'data:image/png;base64,'+png};
    if(!svg)throw Error('没有预览');
    const xml=svg.replace(/<svg\b[^>]*>/i,tag=>/\sxmlns\s*=/.test(tag)?tag:tag.replace('<svg','<svg xmlns="http://www.w3.org/2000/svg"'));
    return {image:'data:image/svg+xml;base64,'+Buffer.from(xml).toString('base64')};
  }
  if(kind==='brief'){
    const b=await call('design_context',{briefId:target.id,version:target.version,overview:true});
    if(b.version!==target.version)throw Error('需求已变化');
    return {brief:b};
  }
  if(kind==='cases'){
    const {suite,audit}=await wf('test_assets',{action:'list'});
    return {cases:suite.cases.map(({id,title,expected,precondition,steps})=>({id,title,expected,precondition,
      steps:(steps||[]).map((s,i)=>require('../export-xlsx.cjs').formatStep(s,i)),
      warnings:audit?.find(a=>a.id===id)?.warnings?.map(w=>w.message)}))};
  }
  if(kind==='image'){
    const bytes=await artifact(wf,runId,target.ref,8*1024*1024);
    if(bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('图片格式错误');
    return {image:'data:image/png;base64,'+bytes.toString('base64')};
  }
  if(kind==='trace'){
    const trace=JSON.parse(await artifact(wf,runId,target.trace,2*1024*1024));
    return {steps:trace.map(({action,testId,expected,observed,client,status,durationMs,frame})=>({
      action,testId,client,status,durationMs,...(action==='response'?{expected:expected?.split(' · ')[0],observed:observed?.split(' · ')[0]}:
        !['fill','select'].includes(action)&&{expected,observed}),
      image:Number.isSafeInteger(frame)&&target.frames?.[frame]?issue('image',{runId,ref:target.frames[frame]}):undefined
    }))};
  }
  if(kind!=='run')throw Error('未知详情');
  const run=await wf('run_status',{runId});
  if(run.candidateSha!==target.candidate)throw Error('版本已变化');
  const decision=run.acceptance;
  return {title:run.title,sha:run.candidateSha,phase:run.phase,review:run.evidenceReview,
    behaviors:decision?.behaviors,cases:decision?.cases,files:decision?.changedFiles,blocks:decision?.blocks?.length,
    checks:(run.evidence||[]).map(c=>({check:c.check,summary:c.summary,status:c.status,findings:c.findings,coverage:c.context?.coverage,
      cases:c.cases?.map(row=>({id:row.id,status:row.status,summary:row.summary,
        trace:row.trace&&issue('trace',{runId,trace:row.trace,frames:row.frames})}))})),
    ...(run.phase==='awaiting_acceptance'&&{...await require('./session-actions.cjs').acceptance(wf,runId,target.candidate,authorize)}),
    usage:(run.promptHistory||[]).map(row=>{
      const {role,model,provider,agent,modelSource,reviewMode}=row;
      const t=require('../context.cjs').summarizeTokens([row]).total;
      return {role,model,provider,agent,modelSource,reviewMode,...(t.hasUsage&&{tokens:{input:t.input,output:t.output,cacheRead:t.cacheRead,total:t.total}})};
    })};
}
module.exports={inspect};
