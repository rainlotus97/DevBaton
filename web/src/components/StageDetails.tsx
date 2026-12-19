import {callUsage} from './AgentSessionSummary';
import type {DraftDoc,PipelineStage,RunDetail,UsageRow} from '../types';
import {bi,labelUnitState,labelCheck} from '../lib/i18n';

export function verifiedEvidence(run:RunDetail|null|undefined, name:string) {
  if(!run) return;
  const row=run.evidence?.findLast(e=>e.check===name);
  // Old session submissions contained generated PASS rows, with no runner jobs.
  if(row?.status==='PASS' && ((['review','qa'].includes(name) && (!row.agent || row.context?.mode!=='fresh'))
    || (run.sessionMode && !run.manual && !row.agent))) return;
  return row;
}

function Usage({row,desktop=false}:{row?:UsageRow;desktop?:boolean}) {
  if(!row)return <span className="wb-sub">{bi('暂无模型调用记录','No model calls recorded')}</span>;
  return <span className="wb-sub">{row?.hasUsage ? (row.total ?? 0).toLocaleString()+' Token' : desktop?bi('桌面会话未提供本次用量','Desktop usage unavailable'):bi('执行器未返回用量','Executor usage unavailable')}
    {row?.hasUsage && bi(` · 输入 ${row.input?.toLocaleString()}（含缓存 ${(row.cacheRead??0).toLocaleString()}） · 输出 ${row.output?.toLocaleString()}`,` · Input ${row.input} (including ${row.cacheRead??0} cached) · Output ${row.output}`)}
    {row?.hasUsage && !!row.unknownAttempts && bi(` · 另有 ${row.unknownAttempts} 次未上报`,` · ${row.unknownAttempts} unreported`)}
    {!!row?.promptBytes && bi(` · 提示词 ${row.promptBytes.toLocaleString()} 字节`,` · Prompt ${row.promptBytes.toLocaleString()} bytes`)}</span>;
}

export function StageDetails({stage,run,draft,close}:{stage:PipelineStage;run?:RunDetail|null;draft?:DraftDoc|null;close:()=>void}) {
  const key=stage.key, checks=stage.checks||[];
  const plan=run ? run.planBehaviors || run.manual?.steps : draft?.behaviors;
  const tasks=run ? run.tasks : draft?.tasks;
  const scope=run?.testOnly || run?.profile==='candidate';
  const active=Object.values(run?.jobs||{}).filter(job=>key==='develop'?job.stage==='implement' && job.unit:
    key==='integrate'?job.stage==='implement' && !job.unit:key==='review'?job.stage==='review':checks.length && job.stage==='test');
  const role=key==='review'?'review':key==='develop'?'developer':checks.includes('qa')?'qa':undefined;
  const calls=run?.promptHistory?.filter(p=>role&&p.role===role)||[];
  const desktop=calls.length>0&&calls.every(c=>c.provider==='desktop'||c.agent==='current-session');
  const models=[...new Set(calls.map(c=>c.model||c.provider||c.agent).filter(Boolean))];
  return <section className="db-stage-details" data-testid={'stage.detail.'+key} aria-label={stage.label}>
    <header><strong>{stage.label} · {stage.sublabel}</strong>
      {role && run && <><small>{models.join(' · ')}</small><Usage row={run.tokenSummary?.byStage?.[role]} desktop={desktop}/></>}
      {run && !role && checks.length>0 && <small>{bi('自动检查 · 不调用模型','Automated checks · no model calls')}</small>}
      <button type="button" className="subtle" onClick={close}>{bi('收起','Collapse')}</button></header>
    {calls.length>0 && <details>
      <summary>{bi('查看每次调用','Show each call')}</summary>
      {calls.map((item,i)=><p key={i}>
        {i+1} · {item.model||item.provider||item.agent}{item.modelSource==='default'&&bi('（默认配置）',' (configured default)')} · {item.unit}
        {item.contextMode==='edit'?bi('单文件修改','Single-file edit'):item.contextMode==='packet'?bi('精简上下文','Compact context'):item.contextMode==='workspace'?bi('工作区上下文','Workspace context'):''}
        {item.reviewMode&&' · '+({incremental:'增量评审',full:'完整评审',evidence:'补证',scoped:'按需读取'}[item.reviewMode]||item.reviewMode)}
        {item.reviewMode&&item.reviewMode!=='evidence'&&item.reviewMode!=='scoped'&&!!item.packetBytes&&
          bi(` · 代码包 ${item.packetBytes.toLocaleString()} 字节`,` · Code packet ${item.packetBytes.toLocaleString()} bytes`)}
        {!!item.proofCount&&bi(` · 补证 ${item.proofCount} 份，复用 ${item.indexedRows||0} 条已审记录`,` · ${item.proofCount} supplements, ${item.indexedRows||0} reviewed rows reused`)}
        {' · '}<Usage desktop={item.provider==='desktop'} row={{...callUsage(item.provider,item.tokens),promptBytes:item.promptBytes}}/>
      </p>)}
    </details>}
    {active.map((job,i)=><p key={i}>{job.unit||job.stage} · {job.state||job.status} {job.tools?.at(-1)?.name} {job.error}</p>)}
    {run?.hold?.message && <p>{run.hold.message}</p>}
    {key==='plan' && <>
      {run?.draftId && <small>{bi('关联草案','Draft')} v{run.draftVersion} · {run.draftId}</small>}
      {scope && <p>{run?.candidateSha?.slice(0,10)} · {bi('仅测试，不执行开发与交付。','Test only. No development or delivery.')}
        {!run?.requiredChecks?.some(c=>c==='qa'||c==='review') && bi('本轮不调用 AI。','No AI calls.')}
        {run?.requiredChecks?.map(name=>labelCheck(name)).join(' · ')}</p>}
      {!scope && !plan?.length && <p>{bi('未取得本次需求明细，不能确认需求覆盖。','No requirement details available for this run.')}</p>}
      {plan?.map(b=><article key={b.id}><strong>{b.id} · {b.requirement}</strong><p>{b.flow}</p>
        <small>{bi('关联用例','Cases')} · {b.cases?.join(', ') || bi('未关联','None')}</small></article>)}
      {scope && run?.caseExpectations?.map(c=><article key={c.id}>{c.id} · {c.expected}</article>)}
    </>}
    {(key==='develop'||key==='integrate') && <>
      {!tasks?.length && <p>{bi('没有任务明细','No task records')}</p>}
      {tasks?.map(task=>{
        const unit=run?.units?.[task.id];
        const recent=unit?.attempts?.at(-1);
        const event=run?.events?.findLast(e=>e.data?.unit===task.id && e.data.summary);
        const agent=unit?.agent||recent?.agent||task.agent;
        return <article key={task.id}><strong>{task.id} · {task.title} · {labelUnitState(unit?.state||'NOT_RUN')}</strong>
          <p>{agent && agent+' · '}{bi('尝试','Attempts')} {unit?.attempts?.length||0} · <Usage desktop={agent==='current-session'} row={run?.tokenSummary?.byUnit?.[task.id]}/></p>
          <p>{recent?.result?.summary||event?.data?.summary||recent?.reason}</p>
          <small>{task.paths?.join(', ')} {unit?.commit?.slice(0,10)} {task.dependsOn?.length ? bi('前置','Depends on')+' '+task.dependsOn.join(', '):null}</small></article>;
      })}
    </>}
    {checks.map(name=>{
      const row=run && verifiedEvidence(run,name);
      const base=run?.preflightEvidence?.findLast(e=>e.check===name);
      const self=run?.evidence?.some(e=>e.check===name) && !row;
      return <article key={name}>
        <strong data-check={name}>{labelCheck(name)} · {self ? bi('仅自报，缺少独立执行证据','Unverified self-report') : row ? labelUnitState(row.status) : active.length ? bi('等待结果','Awaiting result') : labelUnitState('NOT_RUN')}</strong>
        {!row && !self && name==='review' && <p>{run?.manual?.localOnly ? bi('本地人工核验未执行独立评审。','Local verification did not run independent review.') :
          run?.phase==='review' ? bi('等待独立评审返回结论和日志。','Awaiting review verdict and log.') :
          bi('本次没有评审结果。评审在前置检查通过后执行。','No verdict. Review follows prerequisite checks.')}</p>}
        {base && <p>{bi('基线','Baseline')} · {base.status} · {base.summary}</p>}
        <p>{row?.agent} {row?.candidateSha?.slice(0,10)} {row?.summary}</p>
        {row?.findings?.map((f,i)=><p key={i}>{f.severity} {f.path} {f.line} · {f.summary}</p>)}
        {run?.caseExpectations?.filter(c=>c.check===name).map(c=>{
          const result=row?.cases?.find(item=>item.id===c.id);
          return <p key={c.id}>{c.id} · {c.expected} → {result ? labelUnitState(result.status) :
            row ? bi('缺少用例结果','Missing case result') : active.length?bi('等待结果','Awaiting result'):bi('未执行','Not run')}
            {result && <small> · {result.steps??'—'} {bi('步','steps')} · {result.assertions??'—'} {bi('项断言','assertions')}</small>} {result?.summary}</p>;
        })}
      </article>;
    })}
    {key==='release' && <p>{run?.candidateSha && run.candidateSha.slice(0,10)+' · '}{run?.manual?.localOnly
      ? bi('仅本地人工核验，不包含独立评审或远程发布。','Local verification without independent review or publishing.')
      : !run?.requiredChecks?.includes('review') ? bi('本次计划未要求独立评审。','Independent review was not required.')
      : bi('独立评审','Independent review')+' · '+(verifiedEvidence(run,'review')?.status||bi('缺少证据','Missing evidence'))}</p>}
  </section>;
}
