'use strict';

const path=require('node:path');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {database}=require('../jobs.cjs');
const {requireThat,revisionFor,VERSION,SHA,HASH,PLATFORMS}=require('../protocol.cjs');
const {validAgentReceipt}=require('../agents.cjs');
const {openHarness}=require('./harness.cjs');
const {publicText}=require('./sessions.cjs');

const modelName=value=>typeof value==='string' && /^[a-zA-Z0-9._:/-]{1,150}$/.test(value)?value:'';
const normalizedModel=value=>modelName(value).toLowerCase().split('/').pop();
const short=text=>publicText(text??'').slice(0,300);
const known=new Set(['standards','performance','memory','build','functional','qa','review','visual']);
const externalCodes=new Set(['consistent','evidence_gap','conflict','uncertain']);

// Build a local projection from trusted runner receipts. Never accept verdicts,
// identities, tool requests or file paths from the settings panel.
function auditEvidence(run) {
  const rows=Array.isArray(run.evidence)?run.evidence:[];
  const expected=run.caseExpectations||run.baseline?.cases||[];
  const byName=name=>rows.filter(e=>e?.check===name);
  const required=[...new Set([...(run.requiredChecks||[]),'qa','review',...rows.map(r=>r?.check)])];
  const checks=required.map(check=>{
    const matching=byName(check);
    const row=matching[0];
    let status='通过';
    if(!row)status='缺失';
    else if(matching.length>1)status='冲突';
    else if(row.candidateSha!==run.candidateSha||row.revision!==run.revision||row.platform!==run.platform)status='已过期';
    else if(row.version!==VERSION)status='损坏';
    else if(row.status!=='PASS')status=row.status==='FAIL'?'未通过':'未验证';
    else if(check==='qa'||check==='review') {
      const assigned=run[check+'Agent']||row.agent;
      const cfg={agents:{[assigned]:{provider:row.context?.provider||'local',readOnly:true,role:check}}};
      if(run.agentRoles?.[assigned]!==check||!validAgentReceipt(cfg,check,assigned,row,run.agentRoles))status='损坏';
      if(check==='review'&&!require('../review-panel.cjs').valid(run,row))status='损坏';
      if(check==='review'&&row.findings?.some?.(f=>f.severity==='blocking'))status='未通过';
    }
    const log=HASH.test(row?.log?.sha256||'')?row.log.sha256:undefined;
    return {check,status,log,model:modelName(row?.context?.model)};
  });
  const functional=checks.find(c=>c.check==='functional');
  const actual=byName('functional')[0]?.cases||[];
  const cases=expected.filter(c=>c.check==='functional').map(c=>{
    const matched=actual.filter(r=>r.id===c.id);
    const row=matched[0];
    const status=matched.length===0?'缺失':matched.length>1?'冲突':row.status!=='PASS'?'未通过':
      !HASH.test(row.trace?.sha256||'')?'损坏':'通过';
    return {id:c.id,status,expected:short(c.expected),observed:short(row?.lastAssertion?.observed||row?.observed),
      trace:HASH.test(row?.trace?.sha256||'')?row.trace.sha256:undefined};
  });
  if(functional?.status==='通过'&&(!cases.length||actual.length!==cases.length||cases.some(c=>c.status!=='通过')))
    functional.status=cases.find(c=>c.status!=='通过')?.status||'缺失';
  const qa=byName('qa')[0],main=byName('review')[0];
  const independent=checks.filter(c=>['qa','review'].includes(c.check)).every(c=>c.status==='通过')&&qa.agent!==main.agent;
  const merge=run.mergeChecks;
  const stale=checks.some(c=>c.status==='已过期')||merge&&(
    merge.candidateSha!==run.candidateSha || (merge.revision&&merge.revision!==run.revision)||
    (merge.round!==undefined&&merge.round!==run.round));
  const bound=SHA.test(run.candidateSha||'')&&HASH.test(run.revision||'')&&PLATFORMS.includes(run.platform);
  const status=stale?'已过期':!bound?'未验证':checks.find(c=>c.status!=='通过')?.status||(!independent?'角色冲突':'通过');
  const eligible=status==='通过'&&merge?.eligible===true&&!run.decision?.waiveBlocks;
  const visual=merge?.visual;
  if(visual?.status==='NOT_APPLICABLE'&&visual.reason)checks.push({check:'visual',status:'不适用',reason:short(visual.reason)});
  return {status,candidate:run.candidateSha,round:run.round,platform:run.platform,at:run.updatedAt,
    independent,eligible,checks,cases,primary: main?.context?.modelSource==='reported'?modelName(main.context.model):undefined};
}

// Only numeric summaries, whitelisted check labels and locally generated
// ordinals are sent. Keep code, prompts, paths, IDs and raw evidence local.
function summaryOf(audit) {
  return {
    checks:audit.checks.map(c=>({kind:known.has(c.check)?c.check:'other',passed:c.status==='通过',notApplicable:c.status==='不适用'})),
    assertions:audit.cases.map((c,i)=>({index:i+1,hasExpectation:!!c.expected,hasObservation:!!c.observed,
      hasTrace:!!c.trace,passed:c.status==='通过'}))
  };
}
function createReview({project,repo,state,getRun,provider=openHarness({project,state})}){
  requireThat(project&&path.isAbsolute(repo)&&path.isAbsolute(state),'复核项目配置无效');
  const root=path.join(state,'studio','reviews',revisionFor([project,fs.realpathSync(repo)]));
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  function local(fn) {
    const db=database(root,'reviews');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS policy(id INTEGER PRIMARY KEY,version INTEGER,enabled INTEGER,pin TEXT);
        CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,status TEXT,reason TEXT,model TEXT,at INTEGER);
        INSERT OR IGNORE INTO policy VALUES(1,0,0,'');`);
      return fn(db);
    } finally {db.close();}
  }
  function settings() {
    return local(db=>{
      const {version,enabled,pin}=db.prepare('SELECT * FROM policy WHERE id=1').get();
      const extraCalls=db.prepare('SELECT count(*) AS n FROM receipts').get().n;
      const config=provider.get();
      return {version,cross:!!enabled,extraCalls,model:modelName(config.model),configured:!!config.model,
        needsAuthorization:!!enabled&&revisionFor(config)!==pin};
    });
  }
  const receipt=key=>local(db=>db.prepare('SELECT status,reason,model,at FROM receipts WHERE id=?').get(key));
  return async function action(name,args={},access={}) {
    if(name==='review.settings')return settings();
    if(name==='review.save'){
      requireThat(access.canManage===true,'缺少管理权限');
      requireThat(typeof args.cross==='boolean','请选择是否交叉复核');
      const value=provider.get();
      requireThat(!args.cross||modelName(value.model),'请先配置附加模型');
      const version=args.version??settings().version;
      const write=local(db=>db.prepare('UPDATE policy SET version=version+1,enabled=?,pin=? WHERE id=1 AND version=?')
        .run(+args.cross,args.cross?revisionFor(value):'',version));
      requireThat(write.changes===1,'复核设置版本冲突');
      return settings();
    }
    requireThat(['review.run','review.audit'].includes(name),'未知复核操作');
    if(name==='review.run')requireThat(access.canRun===true,'缺少复核运行权限');
    const load=async()=>{
      const reader=access.getRun||getRun;
      const run=reader?await reader(args.runId):access.run;
      requireThat(run?.id&&run.id===args.runId,'缺少匹配的运行记录');
      requireThat(run.project===project,'运行项目不一致');
      return run;
    };
    const run=await load();
    const policy=settings();
    const report=auditEvidence(run);
    const result={...policy,...report};
    if(!policy.cross||report.status!=='通过')return result;
    if(policy.needsAuthorization)return {...result,status:'需重新授权',independent:false,eligible:false};
    if(!normalizedModel(report.primary)||normalizedModel(policy.model)===normalizedModel(report.primary))
      return {...result,status:'需不同的附加模型',independent:false,eligible:false};
    const fingerprint=run=>revisionFor([run.id,run.candidateSha,run.revision,run.round,run.platform,run.evidence,
      run.requiredChecks,run.caseExpectations||run.baseline?.cases,run.mergeChecks,run.agentRoles,run.decision?.waiveBlocks]);
    const source=fingerprint(run);
    const key=revisionFor(['reported-v2',source,policy.version]);
    const prior=receipt(key);
    if(name==='review.run'&&!prior){
      // A unique claim covers simultaneous clicks, service instances and restarts.
      const claimed=local(db=>db.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?,?,?,?)')
        .run(key,'运行中','',policy.model,Date.now()).changes);
      if(claimed){
        let status='未验证',reason='uncertain';
        try{
          const prompt='独立复核以下脱敏验收统计有无缺口或矛盾，不审查源码。仅输出 JSON 对象，status 为 PASS、BLOCK 或 UNVERIFIED，reason 为 consistent、evidence_gap、conflict 或 uncertain。\n';
          const answer=await provider.run({id:randomUUID(),files:[],text:prompt+JSON.stringify(summaryOf(report))},{history:[]});
          const verdict=JSON.parse(answer.text);
          if(externalCodes.has(verdict?.reason)){
            reason=verdict.reason;
            if(verdict.status==='PASS'&&reason==='consistent'&&answer.modelSource==='reported'&&
              answer.reportedModel===policy.model)status='通过';
            if(verdict.status==='BLOCK')status='阻塞';
          }
        }catch{ /* Never save or expose raw provider errors. */ }
        const current=await load(),active=settings();
        if(active.version!==policy.version||active.needsAuthorization||fingerprint(current)!==source)status='已过期';
        local(db=>db.prepare('UPDATE receipts SET status=?,reason=?,at=? WHERE id=?').run(status,reason,Date.now(),key));
        if(status==='已过期')return {...active,...auditEvidence(current),status,eligible:false,independent:false};
      }
    }
    const latest=settings();
    if(latest.version!==policy.version||latest.needsAuthorization)return {...result,status:'已过期',eligible:false,independent:false};
    const row=receipt(key);
    const status=row?.status||'待复核';
    return {...result,extraCalls:latest.extraCalls,status,independent:status==='通过',
      eligible:report.eligible&&status==='通过',extra:{scope:'evidence-summary',...row}};
  };
}

module.exports={createReview,auditEvidence};
