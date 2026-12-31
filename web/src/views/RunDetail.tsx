import React, { useEffect, useState, useRef } from 'react';
import type {
  ArtifactRef,
  DraftSummary,
  PipelineStageKey,
  Project,
  ProjectInfo,
  RunDetail as RunDetailData,
  RunSummary,
  WorkbenchViewDeps
} from '../types';
import { bi, fmtTokens, formatDate, formatStamp, labelCheck, labelUnitState, runDisplayStatus, t } from '../lib/i18n';
import { currentChecks, mergeState, verdict } from '../lib/mergeChecks';
import { CandidatePreview } from '../components/CandidatePreview';
import { AgentSessionSummary } from '../components/AgentSessionSummary';
import { FileChips } from '../components/CardPrimitives';
import { DetailModal, LoadingBar, PageLoading } from '../components/DetailModal';
import { TestEvidence,readAttachment } from '../components/TestEvidence';
import { verifiedEvidence } from '../components/StageDetails';
import { buildPipelineStages, PipelineGraph } from '../components/PipelineGraph';

type Decision = 'revoke' | 'merge' | 'archive' | 'publish' | 'close' | 'retest';

function RunConfirmation({decision, subject, retestDetail, onCancel, onApprove}:{
  decision:Decision; subject:string; retestDetail:string; onCancel:()=>void; onApprove:()=>void;
}) {
  const panel=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const node=panel.current!;
    node.showModal();
    node.querySelector<HTMLButtonElement>('[data-cancel]')?.focus();
    return ()=>node.close();
  },[]);
  const [title,description,action]={
    revoke:[bi('撤回自动合入授权','Withdraw automatic merge permission'),
      bi('停止本计划后续的自动提审和合入。已发出的请求无法撤销，已有 PR 和提交会保留。','Stops future automatic publication and merge attempts for this plan. Requests already sent, PRs and commits are retained.'),
      bi('确认撤回','Withdraw')],
    merge:[bi('核对并合并 PR','Verify and merge PR'),
      bi('仅授权下方 PR 和提交。服务会复核视觉差异、TDD、分支和仓库检查。条件满足时将修改目标分支，本次只尝试一次。',
        'Authorize one attempt for this PR and commit. The service verifies visual evidence, TDD, branches and repository checks before changing the target branch.'),
      bi('确认合入','Confirm merge')],
    archive:[bi('验收并归档到本地','Accept and archive locally'),
      bi('本轮运行将结束。提交和验收记录仅保留在本机。','Ends this run and keeps the commit and evidence locally. No remote push.'),
      bi('确认归档','Archive locally')],
    publish:[bi('确认交付','Confirm delivery'),bi('请核对候选提交和目标分支，此操作会按项目设置交付代码。','Check the candidate and destination before delivering.'),bi('确认交付','Deliver')],
    retest:[bi('补测当前提交','Retest candidate'),retestDetail,bi('开始补测','Retest')],
    close:[bi('终止运行并归档','Close and archive run'),bi('将停止后续派发，保留已有记录和仓库提交。','Stops dispatch and retains history and commits.'),bi('确认终止','Close run')]
  }[decision];
  return <dialog ref={panel} className="db-sheet" data-testid="run.confirm" aria-labelledby="actionTitle" aria-describedby="actionSubject actionDetail"
    onCancel={e=>{e.preventDefault();onCancel();}} onClick={e=>{if(e.target===panel.current)onCancel();}}>
    <div className="db-sheet-inner">
      <header><h3 id="actionTitle">{title}</h3><button type="button" className="dlg-close" onClick={onCancel} aria-label={bi('关闭','Close')}>×</button></header>
      <p id="actionSubject" className="db-subject">{subject}</p><p id="actionDetail">{description}</p>
      <footer><button type="button" data-cancel onClick={onCancel}>{bi('取消','Cancel')}</button>
        <button type="button" className="primary" data-testid="run.approve" onClick={onApprove}>{action}</button></footer>
    </div>
  </dialog>;
}

interface RunDetailProps {
  project: Project;
  runId: string;
  info: ProjectInfo | null;
  draftsMeta: DraftSummary[];
  runsMeta: RunSummary[];
  deps: WorkbenchViewDeps;
  onReload: () => void;
  onFallbackDraft: (draftId: string) => void;
}

interface LoadedArtifact {
  sha256: string;
  label: string;
  isImage: boolean;
  url?: string;
  text?: string;
}

function LocalVerification({run,submit}:{run:RunDetailData;submit:(data:Record<string,unknown>)=>Promise<void>}){
  const m=run.manual!;
  const needsChecks=m.localOnly && m.checkStatus!=='PASS';
  const [checked,setChecked]=useState(m.checked);
  const [note,setNote]=useState(m.note);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const act=async(action:string)=>{
    setBusy(true);
    try{await submit({runId:run.id,acceptanceKey:m.key,candidateSha:run.candidateSha,action,checked,note,confirmed:action==='accept'});}
    catch(e){setError(String(e));}finally{setBusy(false);}
  };
  return <div className="wb-details" data-testid="local.verification">
    <strong>本地人工核验 · {run.candidateSha?.slice(0,10)}</strong>
    <p>{m.verification}</p>
    {m.localOnly && <p role="status">{needsChecks
      ? '自动检查未通过或尚未执行。'+(m.gaps?.join('、')||'')+' '+(m.checkMessage||'')
      : '当前提交的自动检查已通过。独立 QA 与评审未执行。'}</p>}<p className="wb-sub">只归档到本机，未执行的检查不会记为通过。此操作不会创建 PR。</p>
    <p className="wb-sub">请逐项核对并勾选，填写结论后即可确认归档。</p>
    {m.steps.map(s=><label key={s.id} style={{display:'flex',gap:9,alignItems:'start'}}>
      <input style={{width:16,height:16,flex:'none'}} type="checkbox" checked={checked.includes(s.id)}
        onChange={e=>setChecked(e.target.checked?[...checked,s.id]:checked.filter(x=>x!==s.id))}/>
      <span>{s.requirement}<br/><small>{s.flow} · {s.cases.join('、')}</small></span>
    </label>)}
    <textarea style={{width:'100%',margin:'14px 0'}} placeholder="填写人工核验结论" value={note} maxLength={3000} onChange={e=>setNote(e.target.value)}/>
    <div className="wb-actions">
      <button className="subtle" disabled={busy} onClick={()=>act('save')}>保存进度</button>
      {m.localOnly&&<button type="button" className="subtle" disabled={busy} data-testid="local.recheck" onClick={()=>act('recheck')}>{needsChecks?'执行自动检查':'重新检查当前提交'}</button>}
      <button className="primary" data-testid="local.accept" disabled={busy||needsChecks||!note.trim()||checked.length!==m.steps.length} onClick={()=>act('accept')}>确认核验并仅本地归档</button>
      <button className="subtle" disabled={busy} onClick={()=>act('exit')}>退出人工核验</button>
    </div><small role="status">{error}</small>
  </div>;
}

type RunTab = 'tasks' | 'checks' | 'acceptance';

export const RunDetail: React.FC<RunDetailProps> = ({
  project,
  runId,
  info,
  runsMeta,
  draftsMeta,
  deps,
  onReload,
  onFallbackDraft
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [run, setRun] = useState<RunDetailData | null>(null);
  const [selectedStage, setSelectedStage] = useState<PipelineStageKey>('develop');
  const [activeTab, setActiveTab] = useState<RunTab>('tasks');
  const [ctrlMsg, setCtrlMsg] = useState('');
  const [accMsg, setAccMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [decision,setDecision]=useState<{action:Decision;key:string}>();
  const decisionKey=JSON.stringify([project.id,runId,run?.candidateSha,run?.phase,run?.acceptance?.acceptanceKey,
    run?.planHash,run?.mergeAuthorization,run?.decision?.acceptanceKey,run?.pr?.number,run?.mergeBase,run?.repository,run?.target]);
  useEffect(()=>setDecision(undefined),[decisionKey]);
  const [returnCaseId, setReturnCaseId] = useState('');
  const [waivedKey,setWaivedKey]=useState('');
  const [returnFeedback, setReturnFeedback] = useState('');
  const [modalArtifact, setModalArtifact] = useState<LoadedArtifact | null>(null);
  const [sessionOpen, setSessionOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let seq:number|undefined;
    let legacy=false;
    let lastPhase: string | undefined;
    const repeat=()=>{ timer=setTimeout(()=>{if(!cancelled&&deps.store.state.view==='plan')void load(false);},2500); };
    let timer: ReturnType<typeof setTimeout> | null = null;

    const load = async (initial: boolean) => {
      if (initial) {
        setLoading(true);
        setError('');
      }
      try {
        if(!initial && document.hidden){repeat();return;}
        const delta=legacy?null:await deps.wf.invoke(project.id,'run_delta',{runId,afterSeq:seq}).catch((e:Error)=>{
          if(!/unknown tool|未知工具|not found|unsupported/i.test(e.message))throw e;
          legacy=true;return null;
        });
        if(cancelled)return;
        if(delta?.unchanged){repeat();return;}
        seq=delta?.seq;
        const res: RunDetailData = delta?.run || await deps.wf.invoke(project.id, 'run_status', { runId });
        if (cancelled) return;
        setRun(res);
        if (!initial && res.phase==='manual' && res.manual?.localOnly && lastPhase==='test') {
          setActiveTab(res.manual.checkStatus==='PASS'?'acceptance':'checks');
          setSelectedStage(res.manual.checkStatus==='PASS'?'release':'test');
          onReload();
        }
        lastPhase=res.phase;
        if (res.acceptance?.cases?.length) {
          setReturnCaseId((prev) => prev || res.acceptance!.cases![0].id);
        }
        const stage: PipelineStageKey =
          (res.testOnly || res.profile==='candidate') && (res.phase==='complete'||res.phase==='test')
            ? buildPipelineStages(res,null,info).find(s=>s.state==='failed'||s.state==='blocked')?.key ??
              buildPipelineStages(res,null,info).find(s=>s.key==='test'||s.key==='visual')?.key ?? 'plan'
          : res.phase === 'integrate' ? 'integrate' : res.phase === 'test' ? 'test'
            : res.phase === 'review' ? 'review'
            : res.phase === 'manual' || res.phase === 'awaiting_acceptance' || res.phase === 'publish' || res.phase === 'complete' ? 'release'
            : 'develop';
        if (initial) {
          setSelectedStage(stage);
          if ((res.phase === 'manual' && res.manual) || (res.phase === 'awaiting_acceptance' && res.acceptance)) setActiveTab('acceptance');
          else if (res.phase === 'test' || res.phase === 'review' || !res.tasks?.length || res.profile === 'candidate') setActiveTab('checks');
          else setActiveTab('tasks');
        }
        setLoading(false);
        const waitingForMerge=res.mergeAuthorization?.autoMerge&&
          (!res.mergeResult?.status||res.mergeResult.status==='waiting');
        if ((res.phase !== 'complete'||waitingForMerge) && !res.simulation) {
          repeat();
        }
      } catch (e) {
        if (cancelled) return;
        const meta = runsMeta.find((r) => r.id === runId);
        if(!initial){setCtrlMsg(String(e));repeat();return;}
        if (meta?.draftId) {
          onFallbackDraft(meta.draftId);
          return;
        }
        setError(e instanceof Error ? e.message : bi('无法读取运行详情', 'Cannot load run status'));
        setLoading(false);
      }
    };

    load(true);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [project.id, runId, reloadNonce]);

  if ((!run||run.id!==runId) && loading) return <PageLoading />;
  if ((error && !run) || !run) return <div className="wb-card"><p className="wb-sub">{error || 'Run not found'}</p></div>;

  const stages = buildPipelineStages(run, null, info);
  const checks = run.requiredChecks || [];
  const hasAgentChecks = checks.some(name => name === 'qa' || name === 'review');
  const machineOnly = (run.testOnly || run.profile === 'candidate') && !hasAgentChecks;
  const oldTest = machineOnly && !!info?.baseSha && !!run.candidateSha && info.baseSha!==run.candidateSha;
  const retestDetail = machineOnly
    ? (oldTest ? bi('将复现旧版本，不会运行新代码。','Replaying an older version. ') : '') + bi('重新执行此提交的项目检查和用例，保留上轮证据。工作流不会派发 AI 测试或评审。',
        'Rerun configured checks and cases on this commit, preserving prior evidence. No QA or review agents will be dispatched.')
    : [
        bi('本轮终验记录将归入历史。', 'Current acceptance moves to history.'),
        hasAgentChecks ? bi('按本次计划可能调用 Agent 并消耗 Token。', 'This plan may use agents and consume tokens.') : '',
        checks.includes('qa') ? bi('包含 QA 验证。','Includes QA.') : '',
        checks.includes('review') ? bi('包含独立评审。','Includes independent review.') : ''
      ].join('');
  const tone = (run.paused || run.reason)
    ? 'amber'
    : run.phase === 'complete'
      ? 'green'
      : run.phase === 'awaiting_acceptance'
        ? 'pink'
        : 'purple';

  const handleSelectStage = (key: PipelineStageKey) => {
    setSelectedStage(key);
    if ((key === 'develop' || key === 'integrate') && run.tasks?.length && run.profile !== 'candidate') setActiveTab('tasks');
    else if (key === 'release' && ((run.phase === 'manual' && run.manual) || (run.acceptance && run.phase === 'awaiting_acceptance'))) setActiveTab('acceptance');
    else setActiveTab('checks');
  };

  const handleTogglePause = async () => {
    setBusy(true);
    setCtrlMsg('');
    try {
      await deps.wf.invoke(project.id, run.paused ? 'resume_run' : 'pause_run', { runId: run.id });
      setReloadNonce((n) => n + 1);
    } catch (e) {
      setCtrlMsg(e instanceof Error ? e.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCloseRun = async () => {
    setBusy(true);
    setCtrlMsg('');
    try {
      await deps.wf.invoke(project.id, 'close_run', {
        runId: run.id,
        reason: 'abandoned',
        note: bi('从工作台终止运行', 'Closed from workbench'),
        confirmed: true
      });
      onReload();
    } catch (e) {
      setCtrlMsg(e instanceof Error ? e.message : 'Close failed');
      setBusy(false);
    }
  };

  const handleOpenArtifact = async (ref: ArtifactRef, label: string) => {
    try{
      const data=await readAttachment((ref,offset)=>deps.wf.invoke(project.id,'read_run_artifact',{runId:run.id,ref,offset}),ref);
      setModalArtifact({sha256:ref.sha256,label,isImage:!!data.url,...data});
    } catch(e){setCtrlMsg(String(e));}
  };

  const closeArtifactModal = () => {
    if (modalArtifact?.url) URL.revokeObjectURL(modalArtifact.url);
    setModalArtifact(null);
  };

  const grant=run.mergeAuthorization;
  const canRevoke=!project.preview&&!info?.readOnly&&!run.simulation&&project.profile==='delivery'&&
    run.id===runId&&grant?.autoMerge===true&&!!run.planHash&&grant.planHash===run.planHash&&
    grant.repository===run.repository&&grant.target===run.target&&
    !['merged','already-merged'].includes(run.mergeResult?.status||'');
  const gate=currentChecks(run);
  const canMerge=gate?.eligible && gate.tdd.status==='PASS' && gate.visual.status==='PASS' &&
    !run.simulation && run.mergeBase===gate.baseSha && run.pr?.number && run.decision?.action==='draft_pr' &&
    run.decision.acceptanceKey && run.candidateSha && run.repository && run.target;
  const acc = run.acceptance;
  const deliveryLabel=acc?.prMode==='push'?'推送候选分支':acc?.prMode==='local_branch'?'创建本地分支':acc?.prMode==='ready_pr'?'推送并发起正式提审':'推送并创建草稿 PR';
  const needsWaiver=!!acc?.blocks?.length;
  const waiveBlocks=needsWaiver&&waivedKey===acc?.acceptanceKey;
  const accKey = acc ? { runId: run.id, candidateSha: run.candidateSha, acceptanceKey: acc.acceptanceKey } : null;

  const tabs: Array<{ key: RunTab; label: string }> = [];
  if (run.tasks?.length && run.profile !== 'candidate') {
    tabs.push({ key: 'tasks', label: `${bi('任务单元', 'Task Units')} · ${run.tasks.length}` });
  }
  tabs.push({ key: 'checks', label: `${bi('检查与证据', 'Checks & Evidence')} · ${run.requiredChecks?.length || 0}` });
  if (run.phase === 'manual' && run.manual) {
    tabs.push({ key: 'acceptance', label: bi('本地人工核验', 'Local verification') });
  } else if (acc && !run.simulation && run.phase === 'awaiting_acceptance') {
    tabs.push({ key: 'acceptance', label: bi('候选验收与发布', 'Acceptance') });
  }
  const ask=(action:Decision)=>setDecision({action,key:decisionKey});
  async function approve(){
    if(busy||!decision||decision.key!==decisionKey)return;
    const {action}=decision;
    setDecision(undefined);
    if(action==='close')return handleCloseRun();
    if(action==='revoke'){
      if(!canRevoke||!run)return;
      setBusy(true);
      setCtrlMsg('');
      try{
        await deps.wf.invoke(project.id,'revoke_merge',{runId:run.id,planHash:run.planHash});
        setCtrlMsg(bi('已撤回本计划的自动合入授权','Automatic merge permission withdrawn for this plan'));
        setReloadNonce(n=>n+1);
      }catch(e){setCtrlMsg(String(e));}
      finally{setBusy(false);}
      return;
    }
    if(action==='merge') {
      if(!canMerge || !run?.pr || !run.decision)return;
      setBusy(true);
      setCtrlMsg('');
      try {
        await deps.wf.invoke(project.id,'merge_pr',{ runId:run.id, repository:run.repository, target:run.target,
          number:run.pr.number, sha:run.candidateSha, baseSha:run.mergeBase, acceptanceKey:run.decision.acceptanceKey, confirm:true });
        setReloadNonce(n=>n+1);
      } catch(e) { setCtrlMsg(String(e)); }
      finally { setBusy(false); }
      return;
    }
    if(action==='retest'){
      if(!run?.canRetest||!run.candidateSha)return;
      setBusy(true);
      try{await deps.wf.invoke(project.id,'retest_candidate',accKey||{runId:run.id,candidateSha:run.candidateSha});setReloadNonce(n=>n+1);}
      catch(e){setCtrlMsg(String(e));}finally{setBusy(false);}
      return;
    }
    if(!accKey || (needsWaiver&&!waiveBlocks))return;
    setBusy(true);
    try {
      await deps.wf.invoke(project.id,'accept_candidate',{...accKey,waiveBlocks,action:action==='archive'?'local':'draft_pr'});
      onReload();
    } catch(e){
      setAccMsg(e instanceof Error?e.message:bi('交付失败','Delivery failed'));
      setBusy(false);
    }
  }
  const currentTab: RunTab = tabs.some((item) => item.key === activeTab) ? activeTab : tabs[0].key;

  return (
    <div className="db-page-fill db-fade-in">
      <LoadingBar active={loading} />
      {decision?.key===decisionKey&&<RunConfirmation decision={decision.action} retestDetail={retestDetail}
        subject={[run.title||run.id,run.candidateSha?.slice(0,10),
          decision.action==='revoke'&&[run.repository,run.target,run.planHash?.slice(0,12)].join(' → '),
          decision.action==='merge'&&[run.repository+' #'+run.pr?.number,run.candidateSha,run.target+' @ '+run.mergeBase].join(' → '),
          decision.action==='publish'&&[deliveryLabel,acc?.repository,acc?.target].filter(Boolean).join(' → '),
          (decision.action==='publish'||decision.action==='archive')&&waiveBlocks&&bi('含环境豁免','Includes waiver')].filter(Boolean).join(' · ')}
        onCancel={()=>setDecision(undefined)} onApprove={approve}/>}

      <PipelineGraph run={run}
        title={run.title || run.id}
        statusLabel={runDisplayStatus(run)}
        statusTone={tone}
        commitSha={run.candidateSha}
        platform={run.platform || info?.platform}
        modeBadge={run.simulation ? bi('模拟数据','Simulation') : machineOnly ? bi('仅自动检查','Automated checks only') : run.sessionMode||run.promptHistory?.some(p=>p.provider==='desktop') ? bi('桌面协同', 'Desktop session') : run.modelRoles?.developer?.provider==='pi' ? bi('Pi 单文件开发','Pi single-file development') : bi('CLI 运行', 'CLI Run')}
        stages={stages}
        selectedStage={selectedStage}
        actionLabel={currentTab!=='acceptance' && tabs.some(tab=>tab.key==='acceptance')
          ? run.deliveryStatus==='PAUSED'?bi('处理检查 →','Check status →'):bi('去验收 →','Review →')
          : undefined}
        onAction={()=>handleSelectStage('release')}
        onSelectStage={handleSelectStage}
      />

      {['merged','already-merged'].includes(run.mergeResult?.status||'')&&
        <TrialEntry key={run.id} projectId={project.id} runId={run.id}/>}
      {gate && <div className="db-merge-checks"  data-testid="run.mergeChecks">
        <strong>{mergeState(run)}</strong>
        {([['TDD',gate.tdd],[bi('视觉差异','Visual diff'),gate.visual]] as const).map(([name,check])=>
          <span key={name} className={'db-badge '+(check.status==='PASS'?'green':check.status==='FAIL'?'red':'')}>
            {name} · {verdict(check)}
          </span>)}
        <small className="wb-sub">{[gate.tdd.reason || (gate.tdd.redIds?.length && gate.tdd.redIds.join(', ')+' · '+bi('红 → 绿','Red → green')),
          gate.visual.reason || gate.visual.comparisons?.map(v=>v.check+' Δ '+v.diffPercent+'% / '+v.maxDiffPercent+'%').join(' · ')].filter(Boolean).join(' · ')}</small>
        {canMerge && <button disabled={busy} data-testid="run.merge" onClick={()=>ask('merge')}>
          {bi('核对并合并','Verify and merge')} PR #{run.pr!.number}</button>}
      </div>}

      <section className="wb-card db-pane-card">
        <div className="wb-card-head" style={{ flex: 'none' }}>
          <small className="wb-sub">
            {[
              run.draftVersion && `v${run.draftVersion}`,
              formatStamp(run.createdAt, run.updatedAt),
              run.tokenSummary?.total?.hasUsage && `Token ${fmtTokens(run.tokenSummary.total.total)}`
            ].filter(Boolean).join(' · ')}
          </small>
          <div className="wb-actions">
            {canRevoke&&<button type="button" className="subtle" data-testid="run.revoke" disabled={busy}
              onClick={()=>ask('revoke')}>{bi('撤回自动合入','Withdraw auto-merge')}</button>}
            {!machineOnly && <button type="button" className="subtle" onClick={() => setSessionOpen(true)}>
              {bi('Agent 会话', 'Session')}
            </button>}
            {run.events && run.events.length > 0 && (
              <button type="button" className="subtle" onClick={() => setTimelineOpen(true)}>
                {`${bi('时间线', 'Timeline')} · ${run.events.length}`}
              </button>
            )}
            {!run.simulation&&run.canRetest&&run.candidateSha&&<button type="button" disabled={busy} onClick={()=>ask('retest')}>{oldTest?bi('复跑旧版本','Replay old commit'):bi('补测当前提交','Retest commit')}</button>}
            {!run.simulation && run.phase !== 'complete' && !run.sessionMode && run.phase!=='manual' && (
              <button type="button" disabled={busy} onClick={handleTogglePause}>
                {run.paused ? bi('恢复派发', 'Resume') : bi('暂停派发', 'Pause')}
              </button>
            )}
            {!run.simulation && run.phase !== 'complete' && run.phase!=='manual' && (
              <button type="button" className="danger" disabled={busy} onClick={()=>ask('close')}>
                {bi('终止并归档', 'Close Run')}
              </button>
            )}
            {run.draftId && (!run.simulation || draftsMeta.some(d=>d.id===run.draftId)) && (
              <button
                type="button"
                className="subtle"
                onClick={() => {
                  deps.store.state.planSelection = { kind: 'draft', id: run.draftId! };
                  onReload();
                }}
              >
                {bi('查看关联草案', 'View Draft')}
              </button>
            )}
          </div>
        </div>
        {oldTest && <div className="asset-warn" data-testid="run.old-test">
          {bi('这条记录固定在旧提交','This run is pinned to')} {run.candidateSha?.slice(0,10)} · {bi('执行仓库当前为','Current HEAD')} {info?.baseSha?.slice(0,10)}
          <button type="button" className="subtle" onClick={()=>deps.go('tests',project.id)}>{bi('去测试中心选择当前版本','Open test center')} →</button>
        </div>}
        {ctrlMsg && <small className="wb-sub" style={{ flex: 'none' }}>{ctrlMsg}</small>}

        <div className="wb-tabs" style={{ flex: 'none' }}>
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={currentTab === tab.key}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="db-pane-scroll">
          {currentTab==='acceptance'&&run.phase==='manual'&&run.manual&&<LocalVerification run={run} key={run.manual.key} submit={async data=>{
            const next=data.action==='recheck'
              ? await deps.wf.invoke(project.id,'check_session_local',{runId:run.id,candidateSha:run.candidateSha,acceptanceKey:run.manual!.key})
              : await deps.wf.invoke(project.id,'manual_record',data);
            setRun(next);
            if(next.phase==='test'){setActiveTab('checks');setSelectedStage('test');setReloadNonce(n=>n+1);}
            onReload();
          }}/>}
          {currentTab === 'tasks' && run.tasks && (
            <div className="db-dag-wave-grid">
              {(run.order || run.tasks.map((x) => x.id)).map((tId) => {
                const task = run.tasks?.find((x) => x.id === tId);
                const unit = run.units?.[tId];
                if (!task || !unit) return null;
                return (
                  <div key={tId} className="db-dag-card wb-list-item">
                    <div className="db-dag-head">
                      <div className="db-dag-head-left">
                        <span className="db-id-tag">{task.id}</span>
                        <span className={`db-badge ${unit.state === 'PASS' ? 'green' : unit.state === 'FAIL' ? 'red' : 'purple'}`}>
                          {unit.state==='VERIFYING'?'组件验收中':labelUnitState(unit.state)}
                        </span>
                        {unit.agent && <span className="db-badge neutral">{unit.agent}</span>}
                      </div>
                      <small className="wb-sub">{`${bi('尝试 ', 'Attempts ')}${unit.attempts?.length || 0}`}</small>
                    </div>
                    <b className="db-dag-title db-clamp-2" title={task.title || task.id}>{task.title || task.id}</b>
                    <FileChips paths={task.paths || []} maxVisible={3} />
                    {unit.componentCheck&&<details><summary>组件验收 · {unit.componentCheck.status} · {unit.componentCheck.candidateSha.slice(0,8)}</summary>
                      {unit.componentCheck.gaps.map(id=><p key={id}>证据缺失 · {id}</p>)}
                      {unit.componentCheck.checks.map(c=><div key={c.check}><p>{c.check} · {c.status} {c.summary}</p>
                        <TestEvidence deps={deps} projectId={project.id} run={run} check={c}/></div>)}
                    </details>}
                  </div>
                );
              })}
            </div>
          )}

          {currentTab === 'checks' && (
            <div className="wb-col">
              {run.manual?.localOnly && <p role="status">{run.phase==='test'?'正在执行当前提交的自动检查。':'本地核验仅执行自动检查。'} 独立 QA 与评审需另行执行。</p>}
              {(run.requiredChecks || []).map((checkName) => {
                const latest = verifiedEvidence(run, checkName);
                const selfReport = !latest && run.evidence?.findLast(e=>e.check===checkName);
                return (
                  <div key={checkName} className="wb-details">
                    <div className="wb-card-head">
                      <strong>{labelCheck(checkName, info)}</strong>
                      <span className={`db-badge ${latest?.status === 'PASS' ? 'green' : latest?.status === 'FAIL' ? 'red' : 'neutral'}`}>
                        {selfReport ? bi('仅自报 · 未核实','Unverified self-report') : labelUnitState(latest?.status || 'NOT_RUN')}
                      </span>
                    </div>
                    {latest?.summary && <p className="wb-sub" style={{ margin: '6px 0 0' }}>{latest.summary}</p>}
                    {latest?.cases?.map((c, _, cases) => cases.length === 1 && c.trace && !c.summary ? null : (
                      <div key={c.id} className="wb-sub" style={{ marginTop: 4 }}>
                        {`[${c.status}] ${c.id}${c.summary ? ` · ${c.summary}` : ''}`}
                      </div>
                    ))}
                    {latest && <TestEvidence deps={deps} projectId={project.id} run={run} check={latest}/>}
                    {(latest?.log || latest?.report || latest?.cases?.some((c) => c.screenshot)) && (
                      <div className="wb-actions" style={{ marginTop: 8 }}>
                        {latest.log && (
                          <button type="button" className="subtle" onClick={() => handleOpenArtifact(latest.log!, `${checkName} log`)}>
                            {bi('查看日志', 'View Log')}
                          </button>
                        )}
                        {latest.report && (
                          <button type="button" className="subtle" onClick={() => handleOpenArtifact(latest.report!, `${checkName} report`)}>
                            {bi('查看报告', 'View Report')}
                          </button>
                        )}
                        {latest.cases?.map((c) =>
                          c.screenshot ? (
                            <button
                              key={c.id}
                              type="button"
                              className="subtle"
                              onClick={() => handleOpenArtifact(c.screenshot!, c.id)}
                            >
                              {`${c.id}${bi(' 截图', ' Screenshot')}`}
                            </button>
                          ) : null
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {currentTab === 'acceptance' && acc && accKey && run.phase === 'awaiting_acceptance' && (
            <div className="wb-col">
              {needsWaiver && <div className="wb-details db-blocks">
                <strong>环境阻塞 · 补测通过前暂停合入</strong>
                {acc.blocks!.map(c=><p key={c.id}>{c.id} · {c.summary} <button type="button" onClick={()=>handleOpenArtifact(c.blockProof,c.id)}>查看证明</button></p>)}
                <label><input type="checkbox" checked={waiveBlocks} onChange={e=>setWaivedKey(e.target.checked?acc.acceptanceKey:'')}/> 本次终验豁免以上阻塞项，保留补测记录</label>
              </div>}
              {(acc.behaviors || []).map((b) => (
                <div key={b.id} className="wb-details">
                  <strong>{b.requirement}</strong>
                  {b.flow && <div className="wb-sub">{b.flow}</div>}
                  {(acc.cases || [])
                    .filter((item) => b.cases?.includes(item.id))
                    .map((c) => (
                      <div key={c.id} className="wb-sub">{`[${c.status}] ${c.expected || c.id}`}</div>
                    ))}
                </div>
              ))}
              <div className="wb-actions">
                {acc.previewAvailable && acc.actions?.length !== 0 &&
                  <CandidatePreview key={decisionKey} projectId={project.id} deps={deps} request={accKey} busy={busy}/>}
                {acc.actions?.length===0&&<span className="wb-sub">{bi('此记录仅供查看，请在原工作台完成验收。','Read-only record. Accept in the original workspace.')}</span>}
                {acc.actions?.includes('local')!==false&&<button
                  type="button"
                  className="primary"
                  disabled={busy || (needsWaiver&&!waiveBlocks)}
                  onClick={()=>ask('archive')}
                >
                  {bi('验收通过，保留本地', 'Accept Locally')}
                </button>}
                {run.profile === 'delivery' && acc.repository && acc.target && acc.actions?.includes('draft_pr')!==false && (
                  <button
                    type="button"
                    disabled={busy || (needsWaiver&&!waiveBlocks)}
                    onClick={()=>ask('publish')}
                  >
                    {deliveryLabel}
                  </button>
                )}
              </div>
              {accMsg && <small className="wb-sub">{accMsg}</small>}

              {acc.actions?.length!==0&&!!acc.cases?.length&&<details className="wb-details">
                <summary>{bi('按用例退回修复', 'Request Changes')}</summary>
                <div className="wb-form" style={{ marginTop: 8 }}>
                  <select value={returnCaseId} onChange={(e) => setReturnCaseId(e.target.value)}>
                    {(acc.cases || []).map((c) => (
                      <option key={c.id} value={c.id}>{`${c.id} · ${c.expected || ''}`}</option>
                    ))}
                  </select>
                  <textarea
                    rows={2}
                    placeholder={bi('描述未通过的现象与预期结果', 'Describe the issue and expected behavior')}
                    value={returnFeedback}
                    onChange={(e) => setReturnFeedback(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      if (!returnFeedback.trim()) return;
                      setBusy(true);
                      try {
                        await deps.wf.invoke(project.id, 'request_changes', {
                          ...accKey,
                          caseId: returnCaseId,
                          feedback: returnFeedback.trim()
                        });
                        setReturnFeedback('');
                        setReloadNonce((n) => n + 1);
                      } catch (e) {
                        setAccMsg(e instanceof Error ? e.message : 'Return failed');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {bi('提交退回', 'Send Changes')}
                  </button>
                </div>
              </details>}
            </div>
          )}
        </div>
      </section>

      <DetailModal
        open={sessionOpen}
        onClose={() => setSessionOpen(false)}
        title={bi('Agent 会话与上下文摘要', 'Agent Session Summary')}
        subtitle={run.title || run.id}
        badge={<span className="db-badge purple">{runDisplayStatus(run)}</span>}
      >
        <AgentSessionSummary run={run} />
      </DetailModal>

      <DetailModal
        open={timelineOpen}
        onClose={() => setTimelineOpen(false)}
        title={bi('运行事件时间线', 'Run Event Timeline')}
        subtitle={run.title || run.id}
        badge={<span className="db-badge neutral">{run.events?.length || 0}</span>}
      >
        <ol id="taskHistory" style={{ margin: 0, paddingLeft: 18 }}>
          {[...(run.events || [])].reverse().map((ev, idx) => (
            <li key={idx} style={{ marginBottom: 8 }}>
              <small className="wb-sub">{`${formatDate(ev.at)} · ${ev.kind}`}</small>
              {(ev.data?.summary || ev.data?.unit) && (
                <div>{[ev.data.unit, ev.data.status, ev.data.summary].filter(Boolean).join(' · ')}</div>
              )}
            </li>
          ))}
        </ol>
      </DetailModal>

      <DetailModal
        open={Boolean(modalArtifact)}
        onClose={closeArtifactModal}
        title={modalArtifact?.label || ''}
        subtitle={run.id}
      >
        {modalArtifact?.isImage && modalArtifact.url ? (
          <img
            src={modalArtifact.url}
            alt={modalArtifact.label}
            style={{ width: '100%', maxHeight: '62vh', objectFit: 'contain', borderRadius: 8 }}
          />
        ) : (
          <pre className="wb-pre" style={{ maxHeight: '62vh', margin: 0 }}>{modalArtifact?.text || ''}</pre>
        )}
      </DetailModal>
    </div>
  );
};


function TrialEntry({projectId,runId}:{projectId:string;runId:string}){
  const [state,update]=useState<{status:string;archiveCount:number;repairCount:number;taskId?:string}>();
  const [active,setActive]=useState(false);
  useEffect(()=>{
    const report=(event:Event)=>{
      const detail=(event as CustomEvent).detail;
      if(detail?.projectId===projectId&&detail.runId===runId){update(detail);setActive(false)}
    };
    window.addEventListener('devbaton:acceptance-state',report);
    return ()=>window.removeEventListener('devbaton:acceptance-state',report);
  },[projectId,runId]);
  if(active)return null;
  return <section className="db-merge-checks">
    <strong>合入后验收</strong>
    <span data-testid="accept.status">{state?.status||'待核对构建'}</span>
    {state&&<small>归档 <span data-testid="archive.count">{state.archiveCount}</span> · 返修 <span data-testid="repair.count">{state.repairCount}</span></small>}
    <button data-testid="accept.open" onClick={()=>{
      setActive(true);
      window.dispatchEvent(new CustomEvent('devbaton:acceptance',{detail:{projectId,runId,taskId:state?.taskId}}));
    }}>打开验收环境</button>
  </section>;
}
