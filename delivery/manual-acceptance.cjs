'use strict';
const {randomUUID}=require('node:crypto');
const {git,commitExists}=require('./git.cjs');
const {requireThat,json}=require('./protocol.cjs');
const {settingsFor}=require('./plan.cjs');
const {object,string,tool}=require('./mcp.cjs');

// A local record can never submit a PR. Keep repository, target, test policy,
// agent settings and every other input pinned, including the full run hash
// used by ordinary acceptance and publication.
function localSettings(config){
  function withoutPublication(value){
    if(!value)return value;
    const {prMode,mergeMethod,branchTemplate,autoDraftPR,autoMerge,...rest}=value;
    return rest;
  }
  return settingsFor({...config,github:withoutPublication(config.github),release:withoutPublication(config.release)});
}

function settingsMatch(config,run){
  if(run.settings===settingsFor(config))return true;
  if(!run.manual || run.pr || run.decision ||
    !(run.profile==='local'||(run.sessionMode && run.manual.localOnly)))return false;
  if(run.manual.localSettings)return run.manual.localSettings===localSettings(config);
  // Old records contain only a whole-config digest. The first save of the
  // release form also materialized two implicit defaults. Reconstruct only
  // those known forms and require an exact match with the original digest.
  function prior(value,mode,implicit){
    if(!value)return value;
    const copy={...value};
    if(mode)copy.prMode=mode;
    else delete copy.prMode;
    if(implicit && copy.mergeMethod==='merge')delete copy.mergeMethod;
    if(implicit && copy.branchTemplate==='codex/{runId}')delete copy.branchTemplate;
    return copy;
  }
  for(const implicit of [true,false]){
    for(const mode of [undefined,'draft_pr','ready_pr','push','local_branch']){
      if(run.settings===settingsFor({...config,github:prior(config.github,mode,implicit),
        release:prior(config.release,mode,implicit)}))return true;
    }
  }
  return false;
}

function eligible(config,run) {
  return !!(config.repo && run.profile==='local' && !run.testOnly && !run.autoDraftPR &&
    !run.pr && !run.decision && run.paused && run.candidateSha && ['review','test'].includes(run.phase) &&
    run.settings===settingsFor(config) && Object.values(run.jobs).every(j=>j.state==='QUEUED') &&
    Object.values(run.units).every(u=>u.state==='PASS'));
}

async function choice(config,run,sha) {
  await commitExists(config.repo,sha);
  if (sha===run.candidateSha) return {sha,files:[]};
  const files=await require('./local-repair.cjs').correctionFiles(config,run,run.candidateSha,sha);
  return {sha,files};
}
function verify(config,run,args) {
  requireThat(run.phase==='manual' && run.paused && (run.profile==='local'||(run.sessionMode&&run.manual?.localOnly)) && !run.pr && !run.decision &&
    !Object.keys(run.jobs).length && run.manual?.key===args.acceptanceKey &&
    run.candidateSha===args.candidateSha,'人工验收记录已变化，请刷新并核对提交');
  requireThat(settingsMatch(config,run),'项目配置与核验时不一致，请核对仓库、目标分支和检查规则，恢复原配置或重新验证候选');
}
function tools({config,load,save,preview,display,startLocalChecks,localGaps}) {
  const key={runId:string,candidateSha:string,acceptanceKey:string};
  const fields=Object.keys(key);
  return {
    stage_session_local:tool('Pin the desktop commit and run machine checks before local verification. No agent review or publication.',
      object({runId:string,candidateSha:string,note:string},['runId','candidateSha','note']),async args=>{
        const r=load(args.runId);
        requireThat(require('./status.cjs').waitingForCandidate(r)&&!r.workflowSnapshot&&
          !r.pr&&!r.autoDraftPR&&!r.decision&&!r.testOnly&&!Object.keys(r.jobs).length&&r.settings===settingsFor(config),
          '仅支持配置未变化且尚未提交候选的旧版桌面任务');
        const sha=args.candidateSha;
        requireThat(sha!==r.baseline.baseSha&&/^[a-f0-9]{40}$/.test(sha)&&args.note?.trim()&&args.note.length<=2400,'请提供本机已验证的提交和验证范围');
        await commitExists(config.repo,sha);
        requireThat(await git(config.repo,['rev-parse','HEAD'])===sha,'请核对最新的工作目录提交');
        for(const unit of Object.values(r.units)){
          requireThat(/^[a-f0-9]{40}$/.test(unit.commit)&&
            (await git(config.repo,['merge-base',unit.commit,sha]))===unit.commit,'候选没有包含已记录的任务提交');
        }
        const ref='refs/delivery/'+r.id+'/'+sha;
        await git(config.repo,['update-ref',ref,sha]);
        requireThat(json(r)===json(load(r.id)),'运行已变化');
        r.manualPrevious={phase:r.phase,round:r.round,paused:r.paused,evidence:r.evidence,hold:r.hold,deadline:r.deadline,candidateSha:null,candidateRef:null};
        r.manual={localOnly:true,localSettings:localSettings(config),key:randomUUID(),previous:r.baseline.baseSha,files:[],checked:[],note:'',
          verification:args.note.trim(),blockers:['仅本地核验，未完成自动审核，禁止发布'],
          steps:r.baseline.behaviors.map(b=>({id:b.id,requirement:b.requirement,flow:b.flow,cases:b.cases}))};
        r.candidateSha=sha;r.candidateRef=ref;
        startLocalChecks(r);
        save(r,'MANUAL_STARTED',{candidateSha:sha,localOnly:true,verification:r.manual.verification});
        return display(r);
      }),
    check_session_local:tool('Run machine checks again for this local candidate without agents or publishing.',
      object(key,fields),args=>{
        const r=load(args.runId);
        verify(config,r,args);
        requireThat(r.sessionMode && r.manual.localOnly,'仅支持本地会话候选');
        r.round++;
        r.manual.key=randomUUID();
        startLocalChecks(r);
        save(r,'LOCAL_RETEST',{candidateSha:r.candidateSha,round:r.round});
        return display(r);
      }),
    manual_candidates:tool('List the paused local commit and scoped direct corrections. Read only.',
      object({runId:string},['runId']),async ({runId})=>{
        const r=load(runId);
        requireThat(eligible(config,r),'当前没有可接管的本地候选');
        const refs=await git(config.repo,['for-each-ref','--format=%(objectname) %(parent) %(refname:short)','refs/heads']);
        const choices=new Map();
        for(const line of refs.split('\n')){
          const [sha,parent,branch,extra]=line.split(' ');
          if(parent!==r.candidateSha || extra || choices.has(sha))continue;
          const info=await choice(config,r,sha).catch(()=>null);
          if(info)choices.set(sha,{...info,branch});
        }
        return {previous:r.candidateSha,choices:[...choices.values(),await choice(config,r,r.candidateSha)]};
      }),
    manual_takeover:tool('Pin a selected local candidate for human verification. No jobs or acceptance.',
      object({runId:string,previous:string,candidateSha:string},['runId','previous','candidateSha']),async args=>{
        const r=load(args.runId);
        requireThat(eligible(config,r) && r.candidateSha===args.previous,'当前候选已变化');
        const info=await choice(config,r,args.candidateSha);
        const ref='refs/delivery/'+r.id+'/'+info.sha;
        await git(config.repo,['update-ref',ref,info.sha]);
        await preview.stop(r.id);
        requireThat(json(r)===json(load(r.id)),'运行状态已变化');
        const {phase,hold,jobs,evidence,candidateSha,candidateRef,round}=r;
        r.manualPrevious={phase,hold,jobs,evidence,candidateSha,candidateRef,round};
        r.manual={key:randomUUID(),localSettings:localSettings(config),previous:candidateSha,files:info.files,checked:[],note:'',
          blockers:(hold?.result?.findings||[]).filter(f=>f.severity==='blocking').map(f=>f.summary),
          steps:r.baseline.behaviors.map(b=>({id:b.id,requirement:b.requirement,flow:b.flow,cases:b.cases}))};
        r.phase='manual'; r.round++; r.jobs={}; r.evidence=[]; r.hold=null;
        r.candidateSha=info.sha; r.candidateRef=ref;
        save(r,'MANUAL_STARTED',{previous:candidateSha,candidateSha:info.sha,round:r.round});
        return display(r);
      }),
    manual_record:tool('Save, exit or explicitly confirm a human-only local acceptance. Never publish or dispatch.',
      object({...key,action:string,note:string,checked:{type:'array',items:string},confirmed:{type:'boolean'}},[...fields,'action']),
      args=>{
        const r=load(args.runId);
        verify(config,r,args);
        const {action,checked,note}=args;
        if(action==='exit'){
          const {candidateSha}=r;
          Object.assign(r,r.manualPrevious);
          if(r.manual.localOnly)r.evidence=r.manualPrevious.evidence||[];
          delete r.manualPrevious;delete r.manual;
          save(r,'MANUAL_EXITED',{candidateSha});
        }else{
          const ids=new Set(r.manual.steps.map(s=>s.id));
          requireThat(['save','accept'].includes(action) && typeof note==='string' && note.length<=3000 &&
            Array.isArray(checked) && checked.every(id=>ids.has(id)) && new Set(checked).size===checked.length,'无效验收记录');
          Object.assign(r.manual,{checked,note:note.trim(),key:randomUUID()});
          if(action==='accept'){
            if(r.manual.localOnly)requireThat(r.manual.checkStatus==='PASS'&&!localGaps(r).length,'请先完成并通过当前提交的自动检查');
            requireThat(args.confirmed===true && r.manual.note && checked.length===ids.size,'请完成验证、填写结论并确认本地归档');
            r.decision={action:'local',manual:true,at:new Date().toISOString(),candidateSha:r.candidateSha,
              previous:r.manual.previous,round:r.round,acceptanceKey:args.acceptanceKey,planHash:r.planHash,
              automaticChecksPassed:false,checked,note:r.manual.note};
            r.decisions.push(r.decision);
            r.phase='complete';r.paused=false;delete r.budgetPausedAt;
            save(r,'MANUAL_ACCEPTED',{candidateSha:r.candidateSha,checked:checked.length});
          }else save(r,'MANUAL_SAVED',{candidateSha:r.candidateSha,checked:checked.length});
        }
        if(action!=='save')void preview.stop(r.id);
        return display(r);
      })
  };
}
module.exports={eligible,verify,tools,settingsMatch};
