import React, { useEffect, useState } from 'react';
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
import { AgentSessionSummary } from '../components/AgentSessionSummary';
import { FileChips } from '../components/CardPrimitives';
import { DetailModal, LoadingBar } from '../components/DetailModal';
import { TestEvidence,readAttachment } from '../components/TestEvidence';
import { buildPipelineStages, PipelineGraph } from '../components/PipelineGraph';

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

type RunTab = 'tasks' | 'checks' | 'acceptance';

export const RunDetail: React.FC<RunDetailProps> = ({
  project,
  runId,
  info,
  runsMeta,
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
        if (res.acceptance?.cases?.length) {
          setReturnCaseId((prev) => prev || res.acceptance!.cases![0].id);
        }
        const stage: PipelineStageKey =
          res.phase === 'test' ? 'test'
            : res.phase === 'review' ? 'review'
            : res.phase === 'awaiting_acceptance' || res.phase === 'publish' || res.phase === 'complete' ? 'release'
            : 'develop';
        if (initial) {
          setSelectedStage(stage);
          if (res.phase === 'awaiting_acceptance' && res.acceptance) setActiveTab('acceptance');
          else if (res.phase === 'test' || res.phase === 'review' || !res.tasks?.length || res.profile === 'candidate') setActiveTab('checks');
          else setActiveTab('tasks');
        }
        setLoading(false);
        if (res.phase !== 'complete') {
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

  if ((!run||run.id!==runId) && loading) return <p className="wb-sub">{t('common.loading')}</p>;
  if ((error && !run) || !run) return <div className="wb-card"><p className="wb-sub">{error || 'Run not found'}</p></div>;

  const stages = buildPipelineStages(run);
  const tone = (run.paused || run.reason)
    ? 'amber'
    : run.phase === 'complete'
      ? 'green'
      : run.phase === 'awaiting_acceptance'
        ? 'pink'
        : 'purple';

  const handleSelectStage = (key: PipelineStageKey) => {
    setSelectedStage(key);
    if (key === 'develop' && run.tasks?.length && run.profile !== 'candidate') setActiveTab('tasks');
    else if (key === 'release' && run.acceptance && run.phase === 'awaiting_acceptance') setActiveTab('acceptance');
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
    if (!confirm(bi('确认终止此运行并归档？不会修改仓库提交。', 'Close and archive this run?'))) return;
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
  if (acc && run.phase === 'awaiting_acceptance') {
    tabs.push({ key: 'acceptance', label: bi('候选验收与发布', 'Acceptance') });
  }
  const currentTab: RunTab = tabs.some((item) => item.key === activeTab) ? activeTab : tabs[0].key;

  return (
    <div className="db-page-fill db-fade-in">
      <LoadingBar active={loading} />

      <PipelineGraph
        title={run.title || run.id}
        statusLabel={runDisplayStatus(run)}
        statusTone={tone}
        commitSha={run.candidateSha}
        platform={run.platform || info?.platform}
        modeBadge={run.sessionMode ? bi('当前会话运行', 'Session Run') : bi('CLI 运行', 'CLI Run')}
        stages={stages}
        selectedStage={selectedStage}
        onSelectStage={handleSelectStage}
      />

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
            <button type="button" className="subtle" onClick={() => setSessionOpen(true)}>
              {bi('Agent 会话', 'Session')}
            </button>
            {run.events && run.events.length > 0 && (
              <button type="button" className="subtle" onClick={() => setTimelineOpen(true)}>
                {`${bi('时间线', 'Timeline')} · ${run.events.length}`}
              </button>
            )}
            {run.canRetest&&run.candidateSha&&<button type="button" disabled={busy} onClick={async()=>{
              if(!confirm('对当前提交重新运行测试及审核？本轮终验记录将归入历史。'))return;
              setBusy(true);
              try{await deps.wf.invoke(project.id,'retest_candidate',accKey||{runId:run.id,candidateSha:run.candidateSha});setReloadNonce(n=>n+1);}
              catch(e){setCtrlMsg(String(e));}finally{setBusy(false);}
            }}>补测当前提交</button>}
            {run.phase !== 'complete' && !run.sessionMode && (
              <button type="button" disabled={busy} onClick={handleTogglePause}>
                {run.paused ? bi('恢复派发', 'Resume') : bi('暂停派发', 'Pause')}
              </button>
            )}
            {run.phase !== 'complete' && (
              <button type="button" className="danger" disabled={busy} onClick={handleCloseRun}>
                {bi('终止并归档', 'Close Run')}
              </button>
            )}
            {run.draftId && (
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
              {(run.requiredChecks || []).map((checkName) => {
                const latest = [...(run.evidence || [])].reverse().find((e) => e.check === checkName);
                return (
                  <div key={checkName} className="wb-details">
                    <div className="wb-card-head">
                      <strong>{labelCheck(checkName, info)}</strong>
                      <span className={`db-badge ${latest?.status === 'PASS' ? 'green' : latest?.status === 'FAIL' ? 'red' : 'neutral'}`}>
                        {labelUnitState(latest?.status || 'NOT_RUN')}
                      </span>
                    </div>
                    {latest?.summary && <p className="wb-sub" style={{ margin: '6px 0 0' }}>{latest.summary}</p>}
                    {latest?.cases?.map((c) => (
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
                {acc.previewAvailable && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const { url } = await deps.wf.invoke(project.id, 'start_preview', accKey);
                        window.open(url, '_blank', 'noopener,noreferrer');
                      } catch (e) {
                        setAccMsg(e instanceof Error ? e.message : 'Preview failed');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {bi('打开在线预览', 'Start Preview')}
                  </button>
                )}
                <button
                  type="button"
                  className="primary"
                  disabled={busy || (needsWaiver&&!waiveBlocks)}
                  onClick={async () => {
                    if (!confirm(bi('确认验收通过并归档到本地？', 'Accept candidate and archive locally?'))) return;
                    setBusy(true);
                    try {
                      await deps.wf.invoke(project.id, 'accept_candidate', { ...accKey, waiveBlocks, action: 'local' });
                      onReload();
                    } catch (e) {
                      setAccMsg(e instanceof Error ? e.message : 'Accept failed');
                      setBusy(false);
                    }
                  }}
                >
                  {bi('验收通过，保留本地', 'Accept Locally')}
                </button>
                {run.profile === 'delivery' && acc.repository && acc.target && acc.actions?.includes('draft_pr')!==false && (
                  <button
                    type="button"
                    disabled={busy || (needsWaiver&&!waiveBlocks)}
                    onClick={async () => {
                      if (!confirm('确认'+deliveryLabel+'？')) return;
                      setBusy(true);
                      try {
                        await deps.wf.invoke(project.id, 'accept_candidate', { ...accKey, waiveBlocks, action: 'draft_pr' });
                        onReload();
                      } catch (e) {
                        setAccMsg(e instanceof Error ? e.message : 'PR failed');
                        setBusy(false);
                      }
                    }}
                  >
                    {deliveryLabel}
                  </button>
                )}
              </div>
              {accMsg && <small className="wb-sub">{accMsg}</small>}

              <details className="wb-details">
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
              </details>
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
