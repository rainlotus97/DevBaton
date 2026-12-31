import React,{useState} from 'react';
import '../styles/visual-proof.css';
import type {BriefDetail,CheckEvidence,DraftDoc,RunDetail,TaskRecord} from '../types';
import {holdText,type FactoryItem} from '../lib/factory';
import {bi,formatDate,labelUnitState} from '../lib/i18n';
import {currentChecks,mergeState,verdict} from '../lib/mergeChecks';

type RecordData={run?:RunDetail;draft?:DraftDoc;brief?:BriefDetail;ticket?:TaskRecord;error?:boolean};
type Item=FactoryItem&{unitId?:string};
type Fact=readonly [string,string|number|undefined];
type Point={title:string;at?:string;detail?:string;state?:string};
const agent=(name?:string)=>name==='current-session'?bi('当前会话','Current session'):name;
const short=(value:string)=>value.length>20?value.slice(0,12)+'…':value;
const state=(key?:string)=>key?({
  PASS:bi('通过','Passed'),FAIL:bi('未通过','Failed'),BLOCK:bi('受阻','Blocked'),
  RUNNING:bi('执行中','Running'),PENDING:bi('待核验','Pending'),REVIEW:bi('待评审','Review'),
  todo:bi('待开始','To do'),doing:bi('处理中','In progress'),verify:bi('待验收','Verification'),done:bi('完成','Done')
} as Record<string,string>)[key]||labelUnitState(key)||key:'';

function Facts({rows}:{rows:Fact[]}){
  const facts=rows.filter(([,v])=>v!==undefined&&v!=='');
  return facts.length?<dl className="ft-facts">{facts.map(([label,value])=>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>:null;
}

function Block({title,children}:{title:string;children:React.ReactNode}){
  return <section className="ft-block"><h3>{title}</h3>{children}</section>;
}

function Timeline({items}:{items:Point[]}){
  const [limit,setLimit]=useState(6);
  if(!items.length)return null;
  return <Block title={bi('最近动态','Recent activity')}>
    <ol className="ft-timeline">{items.slice(0,limit).map((item,n)=>
      <li key={n} data-state={item.state}>
        <div><b>{item.title}</b>{item.at&&<time dateTime={item.at}>{formatDate(item.at)}</time>}</div>
        {item.detail&&item.detail!==item.title&&<p>{item.detail}</p>}
      </li>)}</ol>
    {items.length>limit&&<button type="button" className="ft-more" onClick={()=>setLimit(n=>n+12)}>
      {bi('更早的记录','Earlier activity')} · {items.length-limit}
    </button>}
  </Block>;
}

function eventName(kind:string){
  const labels:Record<string,string>={
    SESSION_STARTED:bi('会话已启动','Session started'),SESSION_TEST_FAILED:bi('会话测试未通过','Session tests failed'),
    SESSION_TEST_PASSED:bi('会话测试通过','Session tests passed'),SESSION_TASK_RECORDED:bi('会话已记录进展','Progress saved'),
    SESSION_TASK_UPDATED:bi('任务进度已更新','Progress updated'),SESSION_CHECKS_QUEUED:bi('会话检查已排队','Checks queued'),
    ATTEMPT_FINISHED:bi('本次执行结束','Attempt finished'),STAGE_QUEUED:bi('阶段已排队','Stage queued'),
    TDD_RED_QUEUED:bi('基线测试已排队','Baseline tests queued'),RUN_CLOSED:bi('已关闭运行','Run closed'),
    UNIT_QUEUED:bi('任务已排队','Task queued'),UNIT_HELD:bi('任务等待处理','Task on hold'),
    REVIEW_REPAIR:bi('评审要求返修','Review requested fixes'),RETEST_REQUESTED:bi('已要求复测','Retest requested'),
    MERGE_CONFLICT:bi('合入冲突','Merge conflict'),PUBLISH_BLOCKED:bi('发布受阻','Publishing blocked'),
    TASK_COMPLETED:bi('任务完成','Task finished'),TASK_STARTED:bi('开始任务','Task started'),
    RUN_STARTED:bi('开始执行','Run started'),RUN_PAUSED:bi('暂停执行','Run paused'),
    TEST_FAILED:bi('测试未通过','Tests failed'),REVIEW_FAILED:bi('评审未通过','Review failed'),
    RUN_COMPLETED:bi('执行结束','Run finished'),PR_CREATED:bi('已创建 PR','PR created')
  };
  return labels[kind]||kind.replaceAll('_',' ');
}

function Execution({run,unit}:{run:RunDetail;unit?:string}){
  const all=Object.entries(run.units||{});
  const units=unit?all.filter(([key])=>unit===key):all;
  const tasks=new Map(run.tasks?.map(t=>[t.id,t]));
  const picked=unit?tasks.get(unit):undefined;
  const completed=all.filter(([,u])=>u.state==='PASS').length;
  const jobs=Object.values(run.jobs||{}).filter(j=>!unit||!j.unit||j.unit===unit);
  const events=(run.events||[]).filter(e=>!unit||!e.data?.unit||e.data.unit===unit).slice().reverse();
  const activity:Point[]=events.map(({at,kind,data})=>({
    at,title:[data?.unit,eventName(kind)].filter(Boolean).join(' · '),
    state:data?.status||(/FAIL|ERROR/.test(kind)?'FAIL':undefined),detail:data?.summary||data?.message||
      [data?.stage,data&&'caseId' in data&&typeof data.caseId==='string'?data.caseId:undefined,state(data?.status)].filter(Boolean).join(' · ')
  }));
  const summary=unit?units[0]?.[1].attempts?.at(-1)?.result?.summary:undefined;
  return <>
    <Facts rows={[
      [bi('执行进度','Tasks complete'),all.length?completed+' / '+all.length:undefined],
      [bi('检查通过','Checks passed'),!unit&&run.digest?.checksTotal?String(run.digest.checksPassed??0)+' / '+run.digest.checksTotal:undefined],
      [bi('执行者','Executor'),unit?agent(units[0]?.[1].agent||picked?.agent):undefined],
      [bi('前置任务','Prerequisites'),picked?.dependsOn?.join(' · ')],
      [bi('候选提交','Candidate'),run.candidateSha?.slice(0,10)],
      [bi('变更请求','Pull request'),run.pr?.number?'#'+run.pr.number:undefined]
    ]}/>
    {summary&&<p className="ft-note">{summary}</p>}
    {jobs.length>0&&<Block title={bi('正在执行','Active jobs')}>{jobs.map((job,i)=>
      <p key={i}>{[job.unit,job.stage,job.tools?.at(-1)?.name,job.error||state(job.state)].filter(Boolean).join(' · ')}</p>)}</Block>}
    <Timeline items={activity}/>
    {!!units.length&&<Block title={unit?bi('执行记录','Attempts'):bi('任务明细','Tasks')}>
      <div className="ft-units">{units.map(([id,u])=>{
        const task=tasks.get(id),attempt=u.attempts?.at(-1),owner=agent(u.agent||attempt?.agent||task?.agent);
        return <div key={id} className="ft-item">
          <div><code>{id}</code><b>{task?.title||id}</b>{owner&&!unit&&<small>{owner}</small>}<span data-state={u.state}>{state(u.state)}</span></div>
          {!unit&&attempt?.result?.summary&&<p>{attempt.result.summary}</p>}
          {attempt?.reason&&<p>{attempt.reason}</p>}
          {unit&&u.attempts?.slice(0,-1).reverse().map((a,i)=><p key={i}>{a.result?.summary||a.reason||state(a.status)}</p>)}
          {unit&&task?.paths?.length?<p className="ft-paths">{task.paths.join(' · ')}</p>:null}
        </div>;
      })}</div></Block>}
    {!units.length&&!activity.length&&!jobs.length&&<p>{bi('当前版本还没有执行记录。','No activity recorded for this version.')}</p>}
  </>;
}

export function CaseResults({run,tests,unit}:{run:RunDetail;tests:CheckEvidence[];unit?:string}){
  const cases=run.caseExpectations||[];
  const scoped=unit&&cases.some(c=>c.owner===unit);
  const rows=new Map<string,{id:string;check:string;expected?:string;status?:string;summary?:string}>();
  for(const c of cases)if(!scoped||c.owner===unit)rows.set(c.check+'\0'+c.id,{id:c.id,check:c.check,expected:c.expected});
  for(const result of tests)for(const c of result.cases||[]){
    const key=result.check+'\0'+c.id;
    if(scoped&&!rows.has(key))continue;
    rows.set(key,{...rows.get(key),id:c.id,check:result.check,status:c.status,summary:c.summary});
  }
  const rank=(s?:string)=>s==='PASS'?2:!s?1:0;
  const sorted=Array.from(rows.values()).sort((a,b)=>rank(a.status)-rank(b.status));
  const [limit,more]=useState(12);
  if(!sorted.length)return null;
  return <Block title={(scoped?bi('本任务用例','Task cases'):bi('本轮用例','Run cases'))+' · '+sorted.length}>
    {sorted.slice(0,limit).map(c=><div className="ft-item" key={c.check+'\0'+c.id}>
      <div><code>{c.id}</code><b>{c.expected||c.check}</b>
        <span data-state={c.status}>{state(c.status)||bi('待核验','Pending')}</span></div>
      {c.summary&&<p>{c.summary}</p>}
    </div>)}
    {sorted.length>limit&&<button className="ft-more" type="button" onClick={()=>more(n=>n+24)}>{bi('显示更多用例','More cases')}</button>}
  </Block>;
}

function Planning({data}:{data:RecordData}){
  const {ticket,brief,draft}=data;
  const note=ticket?.note||brief?.note||brief?.original?.note;
  const sources=[...(ticket?.designs||[]),...(brief?.original?.sources||brief?.sources||[]),...(brief?.addedDesigns||[]),...(brief?.supplements||[])];
  const list=(title:string,values?:Array<string|undefined>)=>values?.some(Boolean)?
    <Block title={title}>{values.filter(Boolean).map((s,i)=><p key={i}>{s}</p>)}</Block>:null;
  return <>
    {note&&<p className="ft-note">{note}</p>}
    {ticket&&<Facts rows={[[bi('前置任务','Prerequisites'),ticket.dependsOn?.join(' · ')],[bi('关联需求','Brief'),ticket.briefId]]}/>}
    {list(bi('待澄清','Open questions'),brief?.openQuestions)}
    {list(bi('已确认','Decisions'),brief?.decisions)}
    {!!brief?.messages?.length&&<Timeline items={brief.messages.slice().reverse().map(m=>({
      title:m.role==='user'?bi('需求补充','User'):agent(m.agent)||bi('讨论回复','Reply'),detail:m.text,at:m.at
    }))}/>}
    {list(bi('验收标准','Acceptance criteria'),[ticket?.expected])}
    {list(bi('需求范围','Requirements'),draft?.behaviors?.map(b=>b.requirement))}
    {!!draft?.tasks?.length&&<Block title={bi('任务拆分','Tasks')}>{draft.tasks.map(t=><div key={t.id} className="ft-item">
      <div><code>{t.id}</code><b>{t.title}</b><small>{agent(t.agent)}</small></div>
      {!!t.dependsOn?.length&&<p>{bi('依赖','Depends on')} {t.dependsOn.join(' · ')}</p>}
      {!!t.paths?.length&&<p>{t.paths.join(' · ')}</p>}
    </div>)}</Block>}
    {list(bi('验收用例','Cases'),draft?.cases?.map(c=>c.id+' · '+(c.expected||c.title||c.check)))}
    {list(bi('设计参考','References'),sources.map(s=>s.name||s.id))}
    <Timeline items={(ticket?.history||[]).slice().reverse().map(h=>({at:h.at,
      title:'v'+h.version+' · '+state(h.status),detail:h.message}))}/>
    {!note&&!ticket?.expected&&!ticket?.history?.length&&!draft?.tasks?.length&&!brief?.openQuestions?.length&&!brief?.messages?.length&&!brief?.decisions?.length&&!sources.length&&
      <p className="ft-note">{bi('尚未补充任务说明或验收标准。','No description or acceptance criteria have been recorded.')}</p>}
  </>;
}

function CaptureActions({run,recapture}:{run:RunDetail;recapture?:()=>Promise<void>}){
  const [pending,setPending]=useState(false);
  const [detail,setDetail]=useState('');
  const visual=currentChecks(run)?.visual;
  if(visual?.status==='NOT_APPLICABLE')return <section className="vp-proof" data-testid="visual.skipped">
    <strong>{bi('无需比图','Visual comparison not required')}</strong>
    <p>{visual.reason||bi('本次改动不影响外观','No appearance changes')}</p>
    <div className="vp-info">{bi('适用检查','Applicable checks')} · {(run.requiredChecks||[]).join(' · ')}</div>
  </section>;
  const mismatch=run.evidence?.some(e=>e.candidateSha===run.candidateSha&&
    (!e.revision||e.revision===run.revision)&&e.status==='REVIEW'&&e.visualDiff);
  if(!mismatch)return null;
  async function replay(){
    setPending(true);setDetail('');
    try{await recapture?.();setDetail(bi('已提交重采','Recapture queued'))}
    catch{setDetail(bi('无法重采，请刷新核对提交与权限','Refresh and check revision and permissions'))}
    finally{setPending(false)}
  }
  return <section className="vp-proof">
    {recapture?<><p>{bi('重新执行当前提交的检查和评审。上一轮验收将移入历史。','Rerun checks and review on this commit. Previous acceptance moves to history.')}</p>
      <footer><button type="button" disabled={pending} onClick={()=>void replay()}>{bi('重采并复验','Recapture and retest')}</button>
      <span role="status">{detail}</span></footer></>:<p>{bi('当前运行不支持重采，请核对权限和运行状态。','Check permissions and run status before recapturing.')}</p>}
  </section>;
}

export function FactoryTrace({card,data,retry,panels,children,recapture}:{
  card:Item;data?:RecordData;retry:()=>void;recapture?:()=>Promise<void>;panels?:React.ReactNode[];children?:React.ReactNode
}){
  const [tab,switchTo]=useState(0);
  const run=data?.run;
  const gate=currentChecks(run);
  const id=card.unitId||card.id;
  const version=run?.draftVersion??card.version;
  const updated=run?.updatedAt||card.updatedAt;
  const issue=run?.reason||run?.hold||run?.digest?.blockers?.length?holdText(run):data?.brief?.error;
  const tabs=[
    {id:'timeline',title:bi('执行轨迹','Activity')},
    {id:'tests',title:bi('测试与 TDD','Tests & TDD'),badge:gate&&verdict(gate.tdd),state:gate?.tdd.status},
    {id:'visual',title:bi('视觉证据','Visuals'),badge:gate&&verdict(gate.visual),state:gate?.visual.status},
    {id:'review',title:bi('评审与合入','Review'),badge:run&&mergeState(run)}
  ];
  return <section className="ft-trace" data-testid="trace.panel">
    <div className="ft-meta">
      <b data-lane={card.lane}>{card.label}</b>
      <code title={id}>{short(id)}</code>
      {version!=null&&<span>v{version}</span>}
      {run?.round!=null&&<span>{bi('第 ','Round ')}{run.round}{bi(' 轮','')}</span>}
      {updated&&<time dateTime={updated}>{formatDate(updated)}</time>}
    </div>
    {!data||data.error?<div className="ft-loader" role="status">
      {data?.error?<>{bi('当前记录与选中版本不一致或暂时不可读取。','The selected version is unavailable.')}
        <button type="button" onClick={retry}>{bi('重试','Retry')}</button></>:bi('正在读取记录…','Loading activity…')}
    </div>:<>
      {issue&&<div className="ft-issue"><b>{bi('需要处理','Needs attention')}</b><p>{issue}</p></div>}
      {run&&<div className="ft-tabs" role="group" aria-label={bi('轨迹详情','Trace details')}>
        {tabs.map((item,i)=><button type="button" data-testid={'trace.'+item.id} key={item.id} aria-pressed={i===tab} onClick={()=>switchTo(i)}>
          {item.title}{item.badge&&<small data-state={item.state}>{item.badge}</small>}
        </button>)}
      </div>}
      <div className="ft-content" key={tab}>
        {run&&tab===2&&<CaptureActions run={run} recapture={recapture}/>}
        {run?(tab===0?<><Execution run={run} unit={card.unitId}/>{children}</>:panels?.[tab-1]):<Planning data={data}/>}
      </div>
    </>}
  </section>;
}
