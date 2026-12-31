import React, { useEffect, useState } from 'react';
import type { ArtifactRef, BriefDetail, CheckCaseEvidence, CheckEvidence, DraftDoc, ProjectInfo, RunDetail, TaskRecord, WorkflowClient } from '../types';
import { bi, fmtTokens, labelCheck, labelUnitState } from '../lib/i18n';
import { currentChecks, verdict, mergeState } from '../lib/mergeChecks';
import { lanes, type FactoryItem } from '../lib/factory';
import {FactoryTrace,CaseResults} from './FactoryTrace';
import { demoActors, demoScenario } from '../lib/factoryDemo';
import { verifiedEvidence } from './StageDetails';
import { CaptureViewer, type Capture, type CaptureKey } from './CaptureViewer';
import { VisualProof, incomparable, useAsset, type VisualDiffCardProps } from './VisualDiffCard';

type Connection = { preview?:boolean; ticket?:(id:string)=>Promise<TaskRecord>; projectId:string; wf:WorkflowClient; info?:ProjectInfo|null };
type Content = { ticket?:TaskRecord; run?:RunDetail; brief?:BriefDetail; draft?:DraftDoc; error?:boolean };
type Screen = { title:string; body:React.ReactNode; highlight?:boolean };
type RepairPair = { before:string; after:string; frame:ArtifactRef };

function useSelection(card?:FactoryItem, source?:Connection) {
  const [loaded,setLoaded]=useState<Content & {key:string}>();
  const [attempt,retry]=useState(0);
  const id=card?.id;
  const kind=card?.kind;
  const wf=source?.wf;
  const projectId=source?.projectId;
  const phase=card?.run?.phase;
  const sha=card?.run?.candidateSha;
  const key=JSON.stringify([projectId,kind,id,card?.version,phase,sha,card?.run?.round,card?.lane,attempt]);
  const stamp=card?.run?.updatedAt ?? card?.updatedAt ?? card?.run;
  useEffect(()=>{
    if (!wf || !id || !projectId) return;
    let cancelled=false;
    async function read(client:WorkflowClient,project:string):Promise<Content> {
      if(kind==='tickets') {
        const ticket=await source?.ticket?.(id!) ?? card?.ticket;
        return ticket?.taskId===id && ticket?.version===card?.version ? {ticket} : {error:true};
      }
      if(kind==='draft') {
        const result=await client.invoke(project,'get_draft',{draftId:id,version:card?.version});
        if(result.draftId!==id || result.draftVersion!==card?.version) return {error:true};
        return {draft:result.draft};
      }
      if(kind==='brief') {
        const brief:BriefDetail=await client.invoke(project,'get_brief',{briefId:id,summaryOnly:true});
        if (brief.briefId!==id || (card?.version!=null && brief.version!==card.version)) return {error:true};
        return {brief,draft:brief.plan};
      }
      const run:RunDetail=await client.invoke(project,'run_status',{runId:id});
      if(run.id!==id || run.candidateSha!==sha || run.phase!==phase ||
        (card?.run?.round!=null && run.round!==card.run.round)) return {error:true};
      return {run};
    }
    read(wf,projectId).then(data=>{if(!cancelled)setLoaded({...data,key});})
      .catch(()=>{if(!cancelled)setLoaded({key,error:true});});
    return ()=>{cancelled=true;};
  },[key,stamp,wf]);
  return {data:loaded?.key===key ? loaded : undefined, retry:()=>retry(n=>n+1)};
}

function Lines({items,empty}:{items:(string|undefined)[];empty?:string}) {
  const rows=items.filter((s):s is string=>!!s);
  if (!rows.length) return <div className="ff-muted">{empty || bi('暂无记录','No records')}</div>;
  return <>{rows.map((text,i)=><div key={i} title={text}
    className={/FAIL|BLOCK|INVALID/.test(text)?'ff-red':/PASS/.test(text)?'ff-green':''}>{text}</div>)}</>;
}

// Images use the same bounded chunk reader as the detailed evidence viewer.
// Keep pixel data on demand and dispose its blob URLs on selection changes.
function ImagePair({image,read,caseId,repair}:{
  image:VisualDiffCardProps['visualDiff'];read:VisualDiffCardProps['readArtifact'];caseId?:string;repair?:RepairPair
}) {
  const [show,setShow]=useState(false);
  const [expanded,expand]=useState(false);
  const preview=React.useRef<HTMLDialogElement>(null);
  const [single,inspect]=useState<CaptureKey>();
  const refs=image.images;
  const ref=repair?.frame || refs?.aligned || refs?.truth;
  const truth=useAsset(show?ref:undefined,read);
  const actual=useAsset(show?refs?.actual:undefined,read);
  const heat=useAsset(show&&!incomparable(image)?refs?.diff:undefined,read);
  const left=truth?.src || image.truthDataUrl;
  const right=actual?.src || image.actualDataUrl;
  if(!ref && !refs?.actual && !left && !right) return null;
  if(!show) return <button type="button" data-testid="capture.load" className="ff-load" onClick={()=>setShow(true)}>
    {repair?bi('查看截图对照','Compare captures'):bi('查看截图','View captures')} ↗</button>;
  if(truth?.error || actual?.error) return <button className="ff-load" onClick={()=>setShow(false)}>{bi('读取失败，重新选择截图','Capture unavailable. Reset')}</button>;
  if((ref && !left)||(refs?.actual && !right)) return <small>{bi('加载截图中…','Loading…')}</small>;
  const captions=repair ? [bi('此前 ','Earlier ')+repair.before,bi('当前 ','Current ')+repair.after] :
    [bi('基准','Reference'),caseId||bi('实际','Actual')];
  const title=caseId||bi('截图对比','Compare captures');
  const closeLabel=bi('关闭截图','Close captures');
  const items:Capture[]=[
    {key:'truth',label:captions[0],src:left},
    {key:'actual',label:captions[1],src:right},
    {key:'diff',label:bi('热力图','Heatmap'),src:incomparable(image)?undefined:heat?.src || image.diffDataUrl}
  ];
  const pair=(expanded:boolean)=>items.map(({key,src,label},i)=>src && <button type="button" key={key}
      data-testid={'capture.'+(expanded?'open.':'thumbnail.')+key}
      aria-label={bi('单独查看','Inspect ')+label} onClick={()=>inspect(key)}>
    <img alt={i===2?bi('差异热力图','Diff heatmap'):repair?captions[i]:i?bi('实际截图','Actual'):bi('基准截图','Reference')} src={src}/>
    <small>{label}</small>
  </button>);
  return <>
    {heat?.error && <small className="ff-warn">{bi('差异图读取失败','Diff unavailable')}</small>}
    <div className="ff-pair">{pair(false)}</div>
    <button type="button" data-testid="capture.compare" className="ff-compare" onClick={()=>{expand(true);preview.current?.showModal();}}
      aria-label={bi('放大截图','Enlarge captures')}>{bi('放大截图','Enlarge captures')} ↗</button>
    <dialog className="ff-captures" ref={preview} onClose={()=>expand(false)} onCancel={e=>e.stopPropagation()} aria-label={title}>
      <div className="ff-capture-head">
        <strong>{title}</strong>
        <button type="button" aria-label={closeLabel} title={closeLabel} onClick={()=>preview.current?.close()}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M6 6l12 12M18 6 6 18"/>
          </svg>
        </button>
      </div>
      {expanded && <div className="ff-pair">{pair(true)}</div>}
    </dialog>
    {single && <CaptureViewer items={items} initial={single} onClose={()=>inspect(undefined)}/>}
  </>;
}

function caseFrame(c:CheckCaseEvidence, candidate?:string) {
  if(c.capture?.candidateSha && c.capture.candidateSha!==candidate) return;
  const frame=c.screenshot || (c.frame==null ? c.frames?.at(-1) : c.frames?.[c.frame]);
  return frame?.type==='image/png' ? frame : undefined;
}

// Only compare failed and passing attempts for the same approved case in this
// run. These are repair observations, not proof that a test preceded the code.
function repairs(run:RunDetail, tests:CheckEvidence[]) {
  const pairs=new Map<string,RepairPair>();
  const lines:string[]=[];
  if (!run.revision || !run.platform || !run.candidateSha) return {pairs,lines};
  const prior=new Map<string,{sha:string;frame?:ArtifactRef}>();
  for (const attempt of run.stageAttempts||[]) {
    if (attempt.stage!=='test') continue;
    for (const row of attempt.result?.checks||[]) {
      if (!row.candidateSha || row.candidateSha===run.candidateSha || row.revision!==run.revision ||
          row.platform!==run.platform || row.status!=='FAIL') continue;
      for (const c of row.cases||[]) if (c.status==='FAIL') {
        prior.set(row.check+'\0'+c.id,{sha:row.candidateSha,frame:caseFrame(c,row.candidateSha)});
      }
    }
  }
  for (const row of tests) {
    if (row.status!=='PASS' || row.revision!==run.revision || row.platform!==run.platform) continue;
    for (const c of row.cases||[]) {
      const key=row.check+'\0'+c.id;
      const previous=prior.get(key);
      if (previous && c.status==='PASS' && run.caseExpectations?.some(x=>x.check===row.check && x.id===c.id)) {
        const before=previous.sha.slice(0,7), after=run.candidateSha.slice(0,7);
        lines.push(bi('返修 · ','Repair · ')+c.id,bi('此前 ','Earlier ')+before+' · FAIL',bi('当前 ','Current ')+after+' · PASS');
        if(previous.frame) pairs.set(key,{before,after,frame:previous.frame});
      }
    }
  }
  return {pairs,lines};
}

function issuesFirst(a:{status:string}, b:{status:string}) {
  return Number(a.status==='PASS')-Number(b.status==='PASS');
}

function liveScreens(run:RunDetail,source:Connection,trace?:{unitId?:string}): Screen[] {
  const {wf,projectId,info}=source;
  const matchesPlan=(e:CheckEvidence)=>(!e.revision || e.revision===run.revision) && (!e.platform || e.platform===run.platform);
  const evidence=(run.evidence||[]).filter(e=>run.candidateSha && e.candidateSha===run.candidateSha && matchesPlan(e));
  const current={...run,evidence};
  const checks=Array.from(new Set([...(run.requiredChecks||[]),...(run.qualityChecks||[]),...evidence.map(e=>e.check)]));
  const results=checks.map(name=>verifiedEvidence(current,name)).filter((e):e is CheckEvidence=>!!e);
  const visual=(key:string)=>key==='visual' || ['visual','builtin-visual'].includes(info?.checkModes?.[key]||'');
  const images=results.filter(e=>e.visualDiff || e.images || visual(e.check)).sort(issuesFirst);
  const jobs=Object.values(run.jobs||{});
  const tasks=run.tasks||[];
  const units=Object.entries(run.units||{}).sort((a,b)=>Number(b[1].state==='RUNNING')-Number(a[1].state==='RUNNING'));
  const events=(run.events||[]).slice(-4).reverse();
  const review=results.find(e=>e.check==='review');
  const merge=run.mergeResult?.status;
  const cases=run.caseExpectations||[];
  const pending=cases.filter(c=>!results.some(e=>e.check===c.check && e.cases?.some(c2=>c2.id===c.id)));
  const tests=results.filter(e=>e.check!=='review' && !images.includes(e))
    .sort((a,b)=>issuesFirst(a,b) || Number(!a.cases?.length)-Number(!b.cases?.length));
  const history=repairs(run,tests);
  const gate=currentChecks(run);
  const tdd=gate?.tdd;
  const red=run.stageAttempts?.find(a=>a.stage==='tdd-red')?.result?.checks?.find(c=>
    c.check==='functional' && c.candidateSha===gate?.baseSha && c.platform===run.platform && c.revision===run.revision);
  const redIds=tdd?.redIds || [];
  const redSummary=tdd?.status==='PASS' ? [
    'TDD · '+bi('红 → 绿','Red → green')+' · '+tdd.cases+' '+bi('项全绿','passed'),
    gate!.baseSha.slice(0,7)+' → '+run.candidateSha?.slice(0,7), ...redIds.map(id=>id+' · FAIL → PASS')
  ] : tdd ? ['TDD · '+verdict(tdd), tdd.reason, ...redIds.map(id=>id+' · '+bi('基线失败','Base failed'))] : [];
  const captures=tests.flatMap(e=>(e.cases||[]).flatMap(c=>{
    const frame=caseFrame(c,run.candidateSha);
    const key=e.check+'\0'+c.id;
    return frame ? [{key,id:c.id,status:c.status,frame,repair:history.pairs.get(key)}] : [];
  })).sort((a,b)=>issuesFirst(a,b)||Number(!!b.repair)-Number(!!a.repair));
  const waiting=checks.filter(k=>k!=='review' && !visual(k) && !results.some(e=>e.check===k));
  const baseline=(run.preflightEvidence||[]).filter(e=>matchesPlan(e) &&
    (!run.gitHandoff?.baseSha || e.candidateSha===run.gitHandoff.baseSha));
  const tasksById=new Map(tasks.map(t=>[t.id,t]));
  const eventLines=events.map(e=>e.data?.summary||e.data?.message||[e.data?.stage||e.kind,e.data?.unit,e.data?.status].filter(Boolean).join(' · '));
  const usage=run.tokenSummary?.total;
  const read:VisualDiffCardProps['readArtifact']=(ref,offset)=>wf.invoke(projectId,'read_run_artifact',{runId:run.id,ref,offset});
  return [
    {title:bi('执行轨迹','Activity'),body:<Lines items={[
      eventLines[0],
      ...jobs.map(job=>[job.unit||job.stage,job.tools?.at(-1)?.name,job.error||job.state].filter(Boolean).join(' · ')),
      ...units.flatMap(([id,u])=>{
        const task=tasksById.get(id);
        const attempt=u.attempts?.at(-1);
        return [[u.agent||attempt?.agent||task?.agent,task?.title||id,labelUnitState(u.state)].filter(Boolean).join(' · '),
          attempt?.result?.summary||attempt?.reason,task?.paths?.[0]];
      }),
      ...eventLines.slice(1)
    ]}/>},
    {title:bi('测试证据','Tests'),highlight:tdd?.status==='FAIL'||tests.some(e=>e.status==='FAIL'),body:<>
      {trace?<div className="ft-result">
        <Lines items={[...redSummary,...history.lines,
          ...tests.flatMap(e=>[labelCheck(e.check,info)+' · '+e.status,e.summary]),
          ...baseline.map(e=>bi('基线 ','Base ')+e.check+' · '+e.status),
          waiting.length?bi('待核验 · ','Pending · ')+waiting.map(k=>labelCheck(k,info)).join(' / '):'',
          !gate?bi('尚无匹配当前版本的 TDD 红绿记录','No verified TDD pair for this version'):'']}/>
        <CaseResults run={run} tests={tests} unit={trace.unitId}/>
      </div>:<Lines items={[
      ...redSummary, ...history.lines,
      ...tests.flatMap(e=>[labelCheck(e.check,info)+' · '+e.status,e.summary,...(e.cases||[]).slice().sort(issuesFirst).flatMap(c=>
        [c.id+' · '+c.status,c.summary,cases.find(x=>x.check===e.check && x.id===c.id)?.expected])]),
      ...pending.map(c=>[c.id,c.expected].filter(Boolean).join(' · ')),
      waiting.length?bi('待核验 · ','Pending · ')+waiting.map(k=>labelCheck(k,info)).join(' / '):'',
      ...baseline.map(e=>bi('基线 ','Base ')+e.check+' · '+e.status),
      !gate?bi('TDD 前后对照未核验','TDD pair not verified'):''
    ]}/>}
    {tdd?.status==='PASS' && redIds.map(id=>{
      const before=red?.cases?.find(c=>c.id===id && c.status==='FAIL');
      const after=tests.find(e=>e.check==='functional')?.cases?.find(c=>c.id===id && c.status==='PASS');
      const frame=before && caseFrame(before,gate?.baseSha);
      const actual=after && caseFrame(after,run.candidateSha);
      return frame && actual && <div key={id}>
        <small>{id} · {before?.summary}</small>
        <ImagePair caseId={id} read={read} image={{images:{actual}}}
          repair={{before:gate!.baseSha.slice(0,7),after:run.candidateSha!.slice(0,7),frame}}/>
      </div>;
    })}
    </>},
    {title:images.length || !captures.length ? bi('视觉差异','Visual diff'):bi('用例截图','Case captures'),
      highlight:gate?.visual.status==='FAIL'||images.some(e=>e.status==='FAIL'||e.status==='REVIEW'),body:<>
      {gate?.visual.reason && <small className={gate.visual.status==='FAIL'?'ff-red':''}>{gate.visual.reason}</small>}
      {images.map(e=>{
        // Built-in comparisons and external verifiers put captures in different fields.
        const image={...e.visualDiff,images:e.visualDiff?.images||e.images};
        const invalid=incomparable(image);
        return <React.Fragment key={e.check}>
          <VisualProof value={image} candidate={run.candidateSha}/>
          <Lines items={[e.check+' · '+(invalid?bi('不可比','Incomparable'):e.status)+(!invalid&&image.diffPercent!=null?' · Δ '+image.diffPercent+'%':'')]}/>
          {(image.theme||image.maxDiffPercent!=null) && <small>{[image.theme==='dark'?bi('深色','Dark'):image.theme==='light'?bi('浅色','Light'):'',
            image.maxDiffPercent!=null?bi('阈值 ','Limit ')+image.maxDiffPercent+'%':''].filter(Boolean).join(' · ')}</small>}
          <ImagePair image={image} read={read} key={image.images?.actual?.sha256 || image.actualSha}/>
          {(e.summary||!!e.cases?.length) && <Lines items={[e.summary,...(e.cases||[]).map(c=>c.id+' · '+c.status)]}/>}
        </React.Fragment>;
      })}
      {captures.filter(c=>!images.length || c.repair).map(c=><div key={c.key}>
        <Lines items={[c.id+' · '+c.status]}/>
        <ImagePair caseId={c.id} image={{images:{actual:c.frame}}} repair={c.repair} read={read} key={c.frame.sha256}/>
      </div>)}
      {!images.length && <Lines items={[]} empty={checks.some(visual)?bi('等待当前版本的视觉证据','Awaiting visual evidence'):bi('本次未配置视觉检查','No visual check configured')}/>}
    </>},
    {title:bi('评审与交付','Release'),body:<Lines items={[
      gate?mergeState(run):'',run.hold?.message,run.candidateSha?.slice(0,10) || bi('尚无候选提交','No candidate yet'),
      ...(review?[[review.agent,review.status].filter(Boolean).join(' · '),review.summary]:
        checks.includes('review')?[bi('等待独立评审证据','Awaiting independent review')]:[]),
      run.pr?.number?'PR #'+run.pr.number:'',
      !gate && merge && ['merged','already-merged'].includes(merge)?bi('已合入','Merged'):gate?'':merge,
      ...review?.findings?.map(f=>[f.path,f.summary].filter(Boolean).join(' · '))||[],
      run.gitHandoff?.target,usage?.hasUsage?fmtTokens(usage.total)+' tokens':''
    ]}/>}
  ];
}

function ticketScreens(card:FactoryItem):Screen[] {
  const item=card.ticket!;
  return [
    {title:bi('任务内容','Task'),body:<Lines items={[item.note||item.title,item.taskId+' · v'+item.version]}/>},
    {title:bi('验收标准','Acceptance'),body:<Lines items={[item.expected]} empty={bi('尚未填写验收标准','No criteria recorded')}/>},
    {title:bi('设计参考','Designs'),body:<Lines items={(item.designs||[]).map(d=>d.name||d.id)} empty={bi('未引用设计稿','No linked designs')}/>},
    {title:bi('任务状态','Progress'),body:<Lines items={[card.label,item.updatedAt,...(item.dependsOn||[])]}/>}
  ];
}

function planningScreens(card:FactoryItem, data:Content):Screen[] {
  const {brief,draft}=data;
  const tasks=draft?.tasks||[];
  const cases=draft?.cases||[];
  const sources=[...(brief?.original?.sources||brief?.sources||[]),...(brief?.addedDesigns||[]),...(brief?.supplements||[])];
  return [
    {title:bi('目标与拆分','Scope'),body:<Lines items={[brief?.note||brief?.original?.note||draft?.title,...tasks.map(t=>t.title||t.id)]}/>},
    {title:bi('验收用例','Cases'),body:<Lines items={cases.map(c=>c.check+' · '+(c.expected||c.title||c.id))} empty={bi('待定义验收用例','Awaiting test cases')}/>},
    {title:bi('设计与范围','Design & scope'),body:<Lines items={[
      ...sources.map(s=>s.name||s.id),...draft?.behaviors?.map(b=>b.ui?.route)||[],...tasks.flatMap(t=>t.paths||[])
    ]} empty={bi('暂无关联设计或路径','No linked designs or paths')}/>},
    {title:bi('编排状态','Plan status'),body:<Lines items={[card.label,draft?.platform,draft?.baseSha?.slice(0,10),
      ...brief?.openQuestions||[],...tasks.map(t=>[t.agent,t.execution?.mode].filter(Boolean).join(' · '))]}/>}
  ];
}

// These are small, local UI specimens. Real runs use only the captures in ImagePair.
function Specimen({name,fixed}:{name:string;fixed:boolean}) {
  const tint=fixed?'light-dark(#0a8568,#65dcb6)':'light-dark(#ce4935,#f29883)';
  const bars=[0,1,2];
  return <svg className="ff-specimen" viewBox="0 0 76 24" fill="none" aria-hidden="true">
    {name==='Alert' ? <>
      <rect x="21" y="3" width="34" height="18" rx="9" fill={fixed?'#434850':tint}/>
      <circle cx={fixed?30:46} cy="12" r="6" fill="white"/>
    </> : name==='Unread' ? <>
      <path d="M26 5h23v15H26z M26 5l11.5 9L49 5" stroke="light-dark(#354558,#dadde4)" strokeWidth="1.5"/>
      {!fixed&&<circle cx="49" cy="6" r="5" fill={tint}/>}
    </> : name==='Avatar' ? <g style={{filter:fixed?'none':'blur(1px)'}}>
      <circle cx="38" cy="12" r="11" fill="#404a58"/>
      <circle cx="38" cy="9" r="4" fill={tint}/>
      <path d="M31 19q7-12 14 0" fill={tint}/>
    </g> : name==='Search' ? <>
      <circle cx="11" cy="11" r="5" stroke="#aaaeb7" strokeWidth="2"/>
      <path d="M15 15l4 4" stroke="#aaaeb7" strokeWidth="2"/>
      {[0,1,2,3,4].map(i=><rect key={i} x={24+10*i} y="6" width="7" height="12" rx="2" fill={fixed?tint:'#545960'}/>)}
    </> : name==='Hotkey' ? <>
      {['⌘',fixed?'F':'K'].map((key,i)=><g key={i}>
        <rect x={16+i*24} y="2" width="20" height="20" rx="4" fill="#3c4048" stroke={i?tint:'#777d87'}/>
        <text x={26+i*24} y="16" textAnchor="middle" fontSize="12" fill="#fff">{key}</text>
      </g>)}
    </> : name==='TagFilter' ? <>
      {[0,1].map(i=><rect key={i} x={5+34*i} y="5" width="30" height="14" rx="7" fill={i===Number(fixed)?tint:'#464d58'}/>)}
      <path d="M49 12l3 3 6-7" stroke={fixed?'#17352b':'#fff'} strokeWidth="2"/>
    </> : ['Menu','Sidebar','ScrollList'].includes(name) ? <>
      <rect x="9" y="1" width="58" height="22" rx="3" fill="#414650"/>
      <rect x="12" y="4" width={name==='Sidebar'&&!fixed?1:12} height="16" rx="1" fill="#838b9b"/>
      {bars.map(i=><rect key={i} x="28" y={5+i*6} width={name==='Menu'&&!fixed?47:35-i*4} height="3" rx="1.5"
        fill={i===(fixed?1:0)?tint:'#888e99'}/>)}
    </> : name==='EmptyList' && !fixed ? <path d="M23 12h30" stroke="#747880" strokeDasharray="4 3"/>
      : ['Focus','EmptyList','Save','Theme'].includes(name) ? <>
      <rect x="17" y="3" width="42" height="18" rx="5" fill="#464d58" stroke={fixed?tint:'none'} strokeWidth="2"/>
      <path d="M33 12h10m-5-5v10" stroke={!fixed&&name==='Theme'?'#696e76':'white'} strokeWidth="1.6"/>
      {!fixed && name==='Save' && <rect x="23" y="6" width="42" height="16" rx="5" stroke={tint}/>}
    </> : name==='Draft' ? [0,1].map(i=><g key={i}>
      <rect x={20+i*20} y="2" width="15" height="20" rx="2" stroke={tint} strokeDasharray={fixed?undefined:'3 2'}/>
      {fixed && bars.map(j=><rect key={j} x={23+i*20} y={6+j*5} width="9" height="1.5" fill={tint}/>)}
    </g>) : bars.map(i=><rect key={i} x={12+i*18} y="5" width="15" height="14" rx="3" fill={fixed||i===0?tint:'#515661'}/>)}
  </svg>;
}

function demoScreens(card:FactoryItem):Screen[] {
  const {component,expectation,before,after}=demoScenario(card);
  const {lane,role}=card;
  const planned=lane==='plan';
  const built=!planned && lane!=='build';
  const reviewed=lane==='attention' || lane==='end';
  const custom=component==='Brief';
  const agent=demoActors[role];
  const evidence=built && !custom;
  const examining=role===2 && (card.stageProgress??0)>.5;
  const checkpoints=[bi('开发','Build'),bi('测试','Tests'),bi('评审','Review'),bi('确认','Confirm')];
  const count=lane==='end'?4:reviewed?3:role===3?2:built?1:0;
  return [
    {title:bi('工作记录','Activity'),body:<div className="ff-log">
      <b key={card.label}>{agent} · {card.label}</b>
      <div>{card.title}</div>
      <code>{custom?card.id:'src/'+component+'.tsx'}</code>
      <small>{expectation}</small>
      {card.progress!=null && <div key={lane} className="ff-progress"><i style={{transform:'scaleX('+card.progress/100+')'}}/></div>}
    </div>},
    {title:bi('测试用例','Test case'),body:<div className="ff-terminal">
      <b>{custom?card.id:'$ test '+component+'.spec'}</b>
      <div>{expectation}</div>
      {planned || custom?<div>{bi('待定义断言','Define assertions')}</div>:<>
        <div className="ff-red">× {bi('修复前','Before')} · {before}</div>
        <div className={built?'ff-green':'ff-muted'}>{built?'✓ '+bi('修复后','After'):'› '+bi('预期','Expected')} · {after}</div>
      </>}
    </div>},
    {title:bi('界面预览','UI preview'),highlight:examining,body:<div className="ff-spec" data-scanning={examining && !custom}>
      <small>{card.title}</small>
      <div className="ff-variants">
        <div><Specimen name={component} fixed={false}/><b>{before}</b><small>{bi('原状态','Before')}</small></div>
        <span>→</span>
        <div className={evidence?'ff-fixed':''}><Specimen name={component} fixed/><b>{after}</b><small>{evidence?bi('修复后','After'):bi('目标','Target')}</small></div>
      </div>
    </div>},
    {title:bi('交付进度','Delivery'),body:<div className="ff-delivery">
      <b>{card.id} · {card.label}</b>
      <div className="ff-stages" style={{'--stage-progress':card.stageProgress} as React.CSSProperties}>{checkpoints.map((name,i)=>
        <div key={name} className={i<count?'ff-passed':!planned && i===count?'ff-current':''}><i/>{name}</div>)}</div>
      <small>{reviewed?bi('评审完成','Review finished'):bi('当前负责','Owner')+' · '+agent}</small>
    </div>}
  ];
}

function MergePermission({run,source,reload}:{run:RunDetail;source:Connection;reload:()=>void}){
  const [confirm,ask]=useState(false);
  const [busy,working]=useState(false);
  const [error,report]=useState('');
  const {info,wf,projectId}=source;
  const grant=run.mergeAuthorization;
  if(source.preview||run.simulation||info?.readOnly||info?.profile!=='delivery'||
     (info.project&&info.project!==projectId)||!('project' in run)||run.project!==projectId||
     run.profile!=='delivery'||!run.planHash||grant?.autoMerge!==true||grant.planHash!==run.planHash||
     grant.repository!==run.repository||grant.target!==run.target||
     ['merged','already-merged'].includes(run.mergeResult?.status||''))return null;
  const withdraw=async()=>{
    if(!confirm||busy)return;
    working(true);
    try{
      await wf.invoke(projectId,'revoke_merge',{runId:run.id,planHash:run.planHash});
      reload();
    }catch(e){
      report(e instanceof Error?e.message:bi('撤回失败，请重新核对授权','Could not withdraw. Check the current permission.'));
      working(false);
    }
  };
  return <div className="ff-copy">
    {confirm?<div className="ft-item" data-testid="run.confirm">
      <b>{grant.repository} → {grant.target} · {grant.planHash.slice(0,12)}</b>
      <p>{bi('停止本计划后续自动提审和合入。已发出的请求无法撤销。','Stops future automatic publication and merges. Requests already sent cannot be recalled.')}</p>
      <div>
        <button type="button" className="ff-switch" data-cancel disabled={busy} onClick={()=>{report('');ask(false)}}>{bi('取消','Cancel')}</button>
        <button type="button" className="ff-switch" data-testid="run.approve" disabled={busy} onClick={withdraw}>{bi('确认撤回','Withdraw')}</button>
      </div>
      {error&&<p role="alert">{error}</p>}
    </div>:<button type="button" className="ff-switch" data-testid="run.revoke" onClick={()=>ask(true)}>{bi('撤回自动合入','Withdraw auto-merge')}</button>}
  </div>;
}

function ReviewPrompt({run,projectId}:{run:RunDetail;projectId:string}) {
  const [state,setState]=useState<'copied'|'manual'>();
  // Never copy the page URL verbatim. It may include a private selection,
  // authentication fragment or directory. Only these scope fields are needed.
  const url=new URL('/',/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(location.origin)
    ? location.origin : 'http://127.0.0.1:47653');
  url.search=new URLSearchParams({view:'factory',projectId,run:run.id}).toString();
  const scope=JSON.stringify({candidateSha:run.candidateSha,revision:run.revision,round:run.round});
  const prompt=['$devbaton-factory',url.href,scope,bi(
    '只读核验这次运行的 TDD 红绿记录和各主题的视觉差异。列出阻塞原因与下一步。版本变化请说明。不要修改绑定、派发、复测或合入。',
    'Read only. Check TDD and visual differences for each theme on this run. List blockers and next steps. Flag version changes. Do not change bindings, dispatch, retest or merge.'
  )].join('\n');
  async function copy() {
    try { await navigator.clipboard.writeText(prompt);setState('copied'); }
    catch { setState('manual'); }
  }
  return <div className="ff-copy">
    <button className="ff-switch" data-testid="factory.copyReview" onClick={copy}>{bi('复制核验指令','Copy review prompt')}</button>
    <small role="status">{state==='copied'?bi('已复制，粘贴到 Codex 即可核验','Copied. Paste in Codex to check.')
      :state==='manual'?bi('请复制下方指令','Copy the instruction below')
      :bi('只读 · 自动带入项目、运行和版本','Read only · Includes project, run and version')}</small>
    {state==='manual' && <textarea aria-label={bi('核验指令','Review prompt')} readOnly value={prompt} rows={5}
      onFocus={e=>e.currentTarget.select()} autoFocus/>}
  </div>;
}

function ExpandedScreen({screen,close,run,projectId}:{screen:Screen;close:()=>void;run?:RunDetail;projectId?:string}) {
  const ref=React.useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog className="ff-inspector" aria-label={screen.title} ref={ref}
    onCancel={e=>{e.stopPropagation();e.preventDefault();close();}}>
    <div className="ff-line"><strong>{screen.title}</strong>
      <button onClick={close} aria-label={bi('关闭证据','Close evidence')}>×</button></div>
    <div className="ff-output">{screen.body}</div>
    {projectId && run && !run.simulation && <ReviewPrompt key={run.id} run={run} projectId={projectId}/>}
  </dialog>;
}

export function FactoryMonitors({card,source,color,labels,trace,children}:{
  card?:FactoryItem&{unitId?:string};source?:Connection;color:string;labels:string[];trace?:boolean;children?:React.ReactNode
}) {
  const {data,retry}=useSelection(card,source);
  const [inspecting,inspect]=useState<number>();
  useEffect(()=>inspect(undefined),[card?.key,card?.run?.candidateSha,card?.run?.round]);
  const gate=currentChecks(data?.run);
  if(trace&&card&&source){
    const run=data?.run;
    const screens=run?liveScreens(run,source,card):undefined;
    const panels=screens?.slice(1).map(({title,body},i)=>
      <section className="ft-block" key={title}>
        <h3>{title}</h3>
        <div className="ft-evidence">{body}</div>
        {i===2&&run&&run.id===card.id&&card.kind==='run'&&
          <MergePermission key={JSON.stringify([source.projectId,run.id,run.planHash,run.mergeAuthorization,run.round,run.candidateSha])}
            run={run} source={source} reload={retry}/>}
        {i===2&&run&&!run.simulation&&<ReviewPrompt run={run} projectId={source.projectId}/>}
      </section>);
    return <FactoryTrace key={JSON.stringify([card.key,card.id,card.run?.round,card.run?.candidateSha])}
      card={card} data={data} retry={retry} panels={panels}
      recapture={!source.preview&&run?.canRetest&&!run.simulation&&run.candidateSha?async()=>{
        await source.wf.invoke(source.projectId,'retest_candidate',{runId:run.id,candidateSha:run.candidateSha,
          ...(run.phase==='awaiting_acceptance'&&{acceptanceKey:run.acceptance?.acceptanceKey})});
        retry();
      }:undefined}>{children}</FactoryTrace>;
  }
  const demo=card && !source && demoScenario(card).component!=='Brief';
  const simulated=demo && (card.lane==='attention'||card.lane==='end'||card.role===3);
  const badges=gate ? [
    {status:gate.tdd.status,text:'TDD · '+(gate.tdd.status==='PASS'?bi('红 → 绿','Red → green'):verdict(gate.tdd)),tip:gate.tdd.reason},
    {status:gate.visual.status,text:bi('视觉 · ','Visual · ')+verdict(gate.visual),tip:gate.visual.reason},
    {status:gate.eligible?'PASS':'PENDING',text:mergeState(data!.run!),tip:undefined}
  ] : demo ? [
    {status:simulated?'PASS':'PENDING',text:simulated?bi('TDD · 红 → 绿','TDD · Red → green'):bi('TDD · 演示','TDD · Demo'),tip:undefined},
    {status:simulated?'PASS':'PENDING',text:bi('视觉 · 示例','Visual · Example'),tip:undefined}
  ] : [];
  const screens=card && !source ? demoScreens(card) :
    card?.ticket && data?.ticket ? ticketScreens({...card,ticket:data.ticket}) :
    data?.run && source ? liveScreens(data.run,source) :
    card && (data?.brief || data?.draft) ? planningScreens(card,data) : undefined;
  const highlighted=screens?.findIndex(s=>s.highlight) ?? -1;
  const active=highlighted>=0 ? highlighted : card?.role===2?1:card && card.role>=3?3:0;
  const status=!card ? bi('没有匹配的任务','No matching work') :
    data?.error?bi('无法核对当前版本','Cannot confirm revision'):bi('正在读取任务…','Loading…');
  return <section id="factory-monitors" className="ff-monitors" data-testid="factory.tracking" data-id={card?.id} data-lane={card?.lane}
    style={{'--worker':color} as React.CSSProperties}>
    <div className="ff-follow" aria-live="polite">
      {card ? <>
        <b title={card.id}>{card.id.slice(-8)}</b><strong title={card.title}>{card.title}</strong>
        <span>{card.label}</span>
        {!!badges.length && <div className="ff-gates" data-testid="factory.checks">
          {badges.map((badge,i)=><button key={i} disabled={!screens} title={badge.tip || screens?.[i+1]?.title}
            data-status={badge.status} onClick={()=>inspect(i+1)}>{badge.text}</button>)}
        </div>}
        <div className="ff-route">{lanes.map((lane,i)=>
          <span key={lane} aria-current={(demo?card.role===i:card.lane===lane)?'step':undefined}>{labels[i]}</span>)}</div>
      </>:status}
    </div>
    <div className="ff-screens">
      {screens?screens.map(({title,body},i)=><section key={i} data-active={i===active}>
        <div className="ff-window">
          <button className="ff-chrome" onClick={()=>inspect(i)} aria-label={bi('展开','Expand ')+title}>
            <i/><i/><i/><b>{title}</b><span aria-hidden="true">↗</span>
          </button>
          <div className="ff-output" key={card?.id}>{body}</div>
        </div>
      </section>):<div className="ff-reading" role="status"><span>{card?status:'—'}</span>
        {card && data?.error && <button onClick={retry}>{bi('重试','Retry')}</button>}</div>}
    </div>
    {inspecting!==undefined && screens?.[inspecting] &&
      <ExpandedScreen screen={screens[inspecting]} close={()=>inspect(undefined)} run={data?.run} projectId={source?.projectId}/>}
  </section>;
}
