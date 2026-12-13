'use strict';
const {randomUUID}=require('node:crypto');
const {git,commitExists}=require('./git.cjs');
const {requireThat,json}=require('./protocol.cjs');
const {settingsFor}=require('./plan.cjs');
const {object,string,tool}=require('./mcp.cjs');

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
  requireThat(run.phase==='manual' && run.paused && run.profile==='local' && !run.pr && !run.decision &&
    !Object.keys(run.jobs).length && run.settings===settingsFor(config) && run.manual?.key===args.acceptanceKey &&
    run.candidateSha===args.candidateSha,'人工验收记录已变化，请刷新并核对提交');
}
function tools({config,load,save,preview,display}) {
  const key={runId:string,candidateSha:string,acceptanceKey:string};
  const fields=Object.keys(key);
  return {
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
        r.manual={key:randomUUID(),previous:candidateSha,files:info.files,checked:[],note:'',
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
          delete r.manualPrevious;delete r.manual;
          save(r,'MANUAL_EXITED',{candidateSha});
        }else{
          const ids=new Set(r.manual.steps.map(s=>s.id));
          requireThat(['save','accept'].includes(action) && typeof note==='string' && note.length<=3000 &&
            Array.isArray(checked) && checked.every(id=>ids.has(id)) && new Set(checked).size===checked.length,'无效验收记录');
          Object.assign(r.manual,{checked,note:note.trim(),key:randomUUID()});
          if(action==='accept'){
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
module.exports={eligible,verify,tools};
