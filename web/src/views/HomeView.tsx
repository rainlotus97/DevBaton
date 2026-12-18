import {WorkbenchActions} from '../components/WorkbenchActions';
import {useRoleModels} from '../lib/roleModels';
import { createPortal } from 'react-dom';
import React, { useEffect, useMemo, useState } from 'react';
import type {
  BadgeTone,
  BriefSummary,
  DraftCase,
  DraftDoc,
  DraftSummary,
  DraftTask,
  PipelineStageKey,
  Project,
  ProjectInfo,
  RunDetail,
  RunSummary,
  TaskRecord,
  WorkbenchViewDeps
} from '../types';
import {
  bi,
  labelCheck,
  labelDeliveryStatus,
  labelProgress,
  labelUnitState,
  runDisplayStatus,
  t
} from '../lib/i18n';
import { draftState, homeFocus } from '../lib/workQueue';
import { AgentRosterCard } from '../components/AgentRosterCard';
import { AgentSessionSummary } from '../components/AgentSessionSummary';
import { FileChips, formatCompactDate, shortDepLabel } from '../components/CardPrimitives';
import { DetailModal, LoadingBar, PageLoading } from '../components/DetailModal';
import { ProjectSettings } from '../components/ProjectSettings';
import { ReleaseConfigModal } from '../components/ReleaseConfigModal';
import { IconChevron, IconCode, IconDraft, IconUpload } from '../components/Icons';
import { buildPipelineStages, PipelineGraph } from '../components/PipelineGraph';

interface HomeViewProps {
  project: Project;
  deps: WorkbenchViewDeps;
  renderNonce: number;
  langVersion: number;
}

interface HomeData {
  projectId: string;
  info: ProjectInfo | null;
  briefs: BriefSummary[];
  drafts: DraftSummary[];
  runs: RunSummary[];
  tickets: TaskRecord[];
  focusDetail: RunDetail | null;
  focusDraft: DraftDoc | null;
}

type HomeTab = 'tasks' | 'cases' | 'runs' | 'drafts' | 'tickets';

function scopeText(project: Project, info: ProjectInfo | null): string {
  if (!project.online) return t('project.offline');
  if (project.preview) return bi('模拟预览 · 数据隔离','Simulation · Isolated data');
  if (project.example || info?.simulatedPR) return t('project.demo');
  if (project.profile === 'inbox') return t('project.inbox');
  if (project.profile === 'candidate') return t('project.candidate');
  const mode = project.profile === 'delivery' ? t('project.delivery') : t('project.local');
  const sha = (info?.baseSha || '').slice(0, 8);
  const branch = info?.git?.branch;
  return [mode, branch, sha].filter(Boolean).join(' · ');
}

function unitTone(state?: string): BadgeTone {
  if (state === 'PASS') return 'green';
  if (state === 'FAIL') return 'red';
  if (state === 'BLOCK' || state === 'HELD') return 'amber';
  if (state === 'RUNNING') return 'purple';
  return 'neutral';
}

export const HomeView: React.FC<HomeViewProps> = ({ project, deps, renderNonce, langVersion: _lang }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<HomeData | null>(null);
  const modelLabel=useRoleModels(project.profile==='inbox'?'':project.id,deps,data?.info);
  const [activeTab, setActiveTab] = useState<HomeTab>('drafts');
  const [selectedStage, setSelectedStage] = useState<PipelineStageKey>('develop');
  const [sessionModalOpen, setSessionModalOpen] = useState(false);
  const [settings,setSettings]=useState(false);
  const [releaseModalOpen, setReleaseModalOpen] = useState(() => {
    const url = new URL(location.href);
    return url.searchParams.get('setup')==='release' && url.searchParams.get('projectId')===project.id && !project.preview;
  });

  useEffect(() => {
    let cancelled = false;
    const { $, call, wf } = deps;
    const notice = $('homeNotice');
    const badge = $('homeScopeBadge');
    const connectBtn = $('homeConnectRepo');
    const newAction = $('newAction');

    if (notice) notice.textContent = '';
    for (const id of ['liveRun', 'taskHeadingRow', 'homeLanes']) {
      const el = $(id);
      if (el) {
        el.hidden = true;
        el.replaceChildren();
      }
    }
    if (badge) {
      badge.textContent = scopeText(project, null);
      badge.hidden = false;
    }
    if (connectBtn) {
      connectBtn.hidden = project.profile !== 'inbox' || !!project.preview;
      connectBtn.onclick = () => $('bindings')?.dispatchEvent(new CustomEvent('upgrade',{detail:project.id}));
    }
    if (newAction) newAction.hidden = !project.online;

    if (!project.online) {
      setLoading(false);
      setData(null);
      setError('');
      return () => { cancelled = true; };
    }

    // Stale-while-revalidate: keep existing data when refreshing the same project
    if (data && data.projectId !== project.id) {
      setData(null);
    }
    setLoading(true);
    setError('');

    (async () => {
      const inbox = project.profile === 'inbox';
      try {
        const [ticketRes, snap] = await Promise.all([
          call('task', { projectId: project.id, action: 'list', limit: 100 }).catch(() => ({ items: [] })),
          inbox
            ? call('design_catalog', { projectId: project.id, limit: 1 })
                .then((r) => ({ info: null, briefs: r.briefs || [], drafts: [], runs: [] }))
                .catch(() => ({ info: null, briefs: [], drafts: [], runs: [] }))
            : wf.snapshot(project.id)
        ]);
        if (cancelled) return;

        if (badge) badge.textContent = scopeText(project, snap.info);
        const { run: focus, draft } = homeFocus(snap.runs || [], snap.drafts || []);
        const targetDraftId = draft?.id;
        const [focusDetail, focusDraftRes] = await Promise.all([
          focus ? wf.invoke(project.id, 'run_status', { runId: focus.id }).catch(() => null) : Promise.resolve(null),
          !inbox && targetDraftId
            ? wf.invoke(project.id, 'get_draft', { draftId: targetDraftId }).catch(() => null)
            : Promise.resolve(null)
        ]);
        if (cancelled) return;

        const nextData: HomeData = {
          projectId: project.id,
          info: snap.info,
          briefs: snap.briefs || [],
          drafts: snap.drafts || [],
          runs: (snap.runs || []).map((r: RunSummary) => r.id === focusDetail?.id ? { ...r, ...focusDetail } : r),
          tickets: ticketRes.items || [],
          focusDetail,
          focusDraft: focusDetail?.phase === 'complete' || (draft && focusDraftRes?.draftVersion != null && focusDraftRes.draftVersion !== draft.version) ? null : focusDraftRes?.draft || null
        };
        setData(nextData);

        if (focus) {
          setSelectedStage(
            focus.phase === 'test' ? 'test'
              : focus.phase === 'review' ? 'review'
              : focus.phase === 'manual' || focus.phase === 'awaiting_acceptance' || focus.phase === 'publish' ? 'release'
              : 'develop'
          );
          setActiveTab(focus.phase === 'manual' || focus.phase === 'awaiting_acceptance' ? 'drafts' : focusDetail?.tasks?.length || focusDraftRes?.draft?.tasks?.length ? 'tasks' : 'drafts');
        } else if (!draft && !nextData.briefs.some((b) => !nextData.drafts.some(d => d.briefId === b.id)) &&
          nextData.runs.some(r => r.phase === 'complete' && !r.testOnly && r.profile !== 'candidate') &&
          !nextData.tickets.some(t => !t.draftId && t.status !== 'done')) {
          setSelectedStage('plan');
          setActiveTab('runs');
        } else if (inbox || (!snap.drafts?.length && !snap.briefs?.length)) {
          setSelectedStage('plan');
          setActiveTab('tickets');
        } else {
          setSelectedStage('plan');
          setActiveTab('drafts');
        }
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          const msg = e instanceof Error ? e.message : bi('未读取到项目状态，请刷新重试。', 'Failed to load workspace.');
          setError(msg);
          setLoading(false);
          if (notice) notice.textContent = msg;
        }
      }
    })();

    return () => { cancelled = true; };
  }, [project.id, project.online, project.profile, deps, renderNonce]);

  const computed = useMemo(() => {
    if (!data || data.projectId !== project.id) return null;
    const { info, briefs, drafts, runs, tickets, focusDetail, focusDraft } = data;
    const { deliveries: deliveryRuns, run: focusRun, draft: targetDraft } = homeFocus(runs, drafts);
    const activeItems: Array<{ kind: 'run' | 'draft' | 'brief'; id: string; title: string; meta: string; tone: BadgeTone; statusLabel: string }> = [];
    for (const d of drafts) {
      const { run: r, status, settled } = draftState(d, deliveryRuns);
      if (settled || r?.simulation) continue;
      const aRun = r && r.phase !== 'complete' ? r : null;
      const statusLabel = labelDeliveryStatus(status);
      activeItems.push({
        kind: aRun ? 'run' : 'draft',
        id: aRun ? aRun.id : d.id,
        title: d.title || d.id,
        statusLabel,
        tone: status === 'PAUSED' ? 'amber' : status === 'AWAITING_ACCEPTANCE' ? 'pink' : status === 'IN_PROGRESS' ? 'purple' : 'blue',
        meta: [statusLabel, `v${d.version}`, formatCompactDate(d.createdAt, r?.updatedAt || d.updatedAt)].filter(Boolean).join(' · ')
      });
    }
    for (const b of briefs) {
      if (drafts.some((d) => d.briefId === b.id)) continue;
      const statusLabel = project.preview ? bi('模拟需求','Sample brief') : b.proposed ? bi('待确认提案', 'Proposed') : bi('讨论中', 'Discussing');
      activeItems.push({
        kind: 'brief',
        id: b.id,
        title: b.planTitle || b.title || b.id,
        statusLabel,
        tone: 'blue',
        meta: [statusLabel, formatCompactDate(b.createdAt, b.updatedAt)].filter(Boolean).join(' · ')
      });
    }

    const openTickets = tickets.filter((item) => !item.draftId && item.status !== 'done');
    const doneTickets = tickets.filter((item) => item.status === 'done');
    const settledCount = deliveryRuns.filter((r) => r.phase === 'complete').length + doneTickets.length;

    const focusTasks: DraftTask[] = (focusRun ? focusDetail?.tasks : undefined) || focusDraft?.tasks || [];
    const focusCases: DraftCase[] = focusDraft?.cases || [];
    const isEmpty = !drafts.length && !deliveryRuns.length && !openTickets.length && !briefs.length && !doneTickets.length;

    return {
      info,
      targetDraft,
      focusRun,
      focusDetail,
      focusDraft,
      focusTasks,
      focusCases,
      activeItems,
      deliveryRuns,
      openTickets,
      doneTickets,
      settledCount,
      isEmpty
    };
  }, [data, project.id, project.preview]);

  if (!project.online) {
    return (
      <div className="wb-empty db-fade-in">
        <h2>{project.label || project.id}</h2>
        <p>{t('home.offline')}</p>
        <button type="button" className="primary db-inline-btn" onClick={() => deps.refresh()}>
          {t('home.refresh')}
        </button>
      </div>
    );
  }

  if (!computed && loading) {
    return <PageLoading />;
  }

  if (error && !computed) {
    return <div className="wb-empty"><p>{error}</p></div>;
  }

  if (!computed) return null;

  const inbox = project.profile === 'inbox';
  const { info, targetDraft, focusRun, focusDetail, focusDraft, focusTasks, focusCases, activeItems, deliveryRuns, openTickets, doneTickets, settledCount, isEmpty } = computed;

  const releaseDialog=!inbox && (
        <ReleaseConfigModal
          open={releaseModalOpen}
          projectId={project.id}
          info={info}
          deps={deps}
          onClose={() => {
            setReleaseModalOpen(false);
            const url = new URL(location.href);
            if(url.searchParams.get('setup')==='release'){
              url.searchParams.delete('setup');history.replaceState(history.state,'',url);
            }
          }}
          onSaved={() => deps.refresh()}
        />
  );
  const workflowSettings=<>
    <WorkbenchActions project={project} deps={deps} settings={()=>setSettings(true)}/>
    {!inbox && <>
    {isEmpty && !project.preview && <button className="subtle" type="button" onClick={()=>setReleaseModalOpen(true)}>{bi('发布配置','Release settings')}</button>}
    <button className="subtle" type="button" onClick={()=>setSettings(true)}>{bi('项目设置','Project settings')}</button>
    {settings&&<ProjectSettings project={project} deps={deps} onClose={()=>setSettings(false)}/>}
    </>}
  </>;
  const actions=deps.$('homeConnectRepo')?.parentElement;
  const projectMenu=actions?createPortal(workflowSettings,actions):workflowSettings;
  if (isEmpty) {
    return (
      <div className="db-welcome db-fade-in" data-testid="home.empty">
        {projectMenu}
        {releaseDialog}
        <h2>{bi('从哪里开始？','Where would you like to start?')}</h2>
        <p>{project.preview?bi('预览中的临时项目将在服务停止后清除。','Temporary preview projects expire when the server stops.'):
          inbox?bi('任务、设计和验收记录保存在本机。','Tasks, designs and evidence stay on this computer.'):t('home.emptyRepo')}</p>
        <div className="db-start-actions">
          <button type="button" onClick={()=>deps.go('brief',project.id)}>
            <IconDraft size={22}/><b>{t('home.newBrief')}</b><span>{bi('整理文档、设计稿和验收标准','Gather documents, designs and acceptance criteria')}</span>
          </button>
          <button type="button" onClick={()=>deps.go('task',project.id)}>
            <IconCode size={22}/><b>{t('home.newTask')}</b><span>{bi('交接一个功能或修复项','Hand off a feature or fix')}</span>
          </button>
          <button type="button" onClick={()=>deps.go('assets',project.id)}>
            <IconUpload size={22}/><b>{t('home.importSvg')}</b><span>{bi('收集页面和组件，按需引用','Collect screens and components for reuse')}</span>
          </button>
        </div>
        {!inbox && info?.baseSha && (
          <small className="wb-sub">
            {[
              info.git?.branch || 'HEAD',
              info.baseSha.slice(0, 10),
              ...(info.requiredChecks || []).map((c) => labelCheck(c, info))
            ].filter(Boolean).join(' · ')}
          </small>
        )}
      </div>
    );
  }

  const showPipeline = Boolean(focusRun || (!inbox && focusDraft));
  const stages = showPipeline ? buildPipelineStages(focusRun, focusDraft, info) : [];
  const focusTone: BadgeTone = !focusRun
    ? 'blue'
    : (focusRun.paused || focusRun.reason)
      ? 'amber'
      : focusRun.phase === 'complete'
        ? 'green'
        : focusRun.phase === 'awaiting_acceptance'
          ? 'pink'
          : 'purple';

  const tabs: Array<{ key: HomeTab; label: string }> = [];
  if (focusTasks.length > 0) tabs.push({ key: 'tasks', label: `${bi('任务', 'Tasks')} · ${focusTasks.length}` });
  if (focusCases.length > 0) tabs.push({ key: 'cases', label: `${t('home.tabCases')} · ${focusCases.length}` });
  if (!inbox || activeItems.length > 0) tabs.push({ key: 'drafts', label: `${t('home.tabDrafts')}${activeItems.length ? ` · ${activeItems.length}` : ''}` });
  if (deliveryRuns.length > 0) tabs.push({ key: 'runs', label: `${bi('运行记录', 'Runs')} · ${deliveryRuns.length}` });
  tabs.push({ key: 'tickets', label: `${t('home.tabTickets')}${openTickets.length ? ` · ${openTickets.length}` : ''}` });

  const currentTab: HomeTab = tabs.some((item) => item.key === activeTab) ? activeTab : tabs[0].key;

  const handleSelectStage = (stage: PipelineStageKey) => {
    setSelectedStage(stage);
    if (stage === 'release' && focusRun && ['manual','awaiting_acceptance'].includes(focusRun.phase)) {
      deps.store.state.planSelection = { kind:'run', id:focusRun.id };
      deps.go('plan',project.id);
      return;
    }
    if ((stage === 'develop' || stage === 'integrate') && focusTasks.length > 0) setActiveTab('tasks');
    else if ((['quality','test','api','visual'].includes(stage)) && focusCases.length > 0) setActiveTab('cases');
    else if ((stage === 'review' || stage === 'release') && deliveryRuns.length > 0) setActiveTab('runs');
    else if (stage === 'plan' && activeItems.length > 0) setActiveTab('drafts');
  };

  return (
    <div className="db-page-fill db-fade-in">
      <LoadingBar active={loading} />

      {projectMenu}
      {!showPipeline && !activeItems.length && !openTickets.length && !project.preview && (
        <section className="wb-card db-idle" data-testid="home.idle">
          <div><strong>{bi('暂无待办交付', 'No pending deliveries')}</strong>
            <p className="wb-sub">{bi('所有交付已结束，可在运行记录中查看详情。','No deliveries are queued, running or awaiting acceptance.')}</p></div>
          {settledCount > 0 && <button type="button" onClick={() => deps.go('archive', project.id)}>
            {bi('查看归档', 'View archive')} · {settledCount}</button>}
        </section>
      )}
      {showPipeline && (
        <PipelineGraph run={focusRun} draft={focusDraft}
          testId={focusRun ? 'home.focusRun' : undefined}
          title={focusRun?.title || focusDraft?.title || t('home.focusRun')}
          statusLabel={focusRun ? runDisplayStatus(focusRun) : bi('待排期', 'Pending')}
          statusTone={focusTone}
          commitSha={focusRun?.candidateSha || info?.baseSha}
          platform={focusRun?.platform || focusDraft?.platform || info?.platform}
          modeBadge={focusRun ? (focusRun.sessionMode ? bi('当前会话', 'Session') : bi('CLI 后台', 'CLI Auto')) : undefined}
          actionLabel={
            focusRun
              ? (focusRun.phase === 'awaiting_acceptance' || focusRun.phase === 'manual'
                  ? t('home.goAccept')
                  : (focusRun.paused || focusRun.reason)
                    ? t('home.handleBlock')
                    : t('home.viewRun'))
              : bi('进入编排 →', 'Open Plan →')
          }
          onAction={() => {
            if (focusRun) {
              deps.store.state.planSelection = { kind: 'run', id: focusRun.id };
            } else if (targetDraft) {
              deps.store.state.planSelection = { kind: 'draft', id: targetDraft.id };
            }
            deps.go('plan', project.id);
          }}
          stages={stages}
          selectedStage={selectedStage}
          onSelectStage={handleSelectStage}
        />
      )}

      <div className="db-home-columns">
        <section className="wb-card db-pane-card">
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
            {showPipeline && <button
              type="button"
              className="subtle"
              style={{ marginLeft: 'auto', padding: '4px 8px' }}
              onClick={() => deps.go('plan', project.id)}
            >
              {bi('编辑计划', 'Edit Plan')}
            </button>}
          </div>

          <div className="db-pane-scroll">
            {currentTab === 'tasks' && (
              <div className="wb-list">
                {focusTasks.map((task) => {
                  const unit = focusDetail?.units?.[task.id];
                  const state = unit?.state || 'READY';
                  return (
                    <button
                      key={task.id}
                      type="button"
                      className="db-task-row wb-list-item"
                      onClick={() => {
                        if (focusRun) deps.store.state.planSelection = { kind: 'run', id: focusRun.id };
                        else if (targetDraft) deps.store.state.planSelection = { kind: 'draft', id: targetDraft.id };
                        deps.go('plan', project.id);
                      }}
                    >
                      <span className="db-crew-icon blue" style={{ width: 28, height: 28 }}>
                        <IconDraft size={14} />
                      </span>
                      <span className="db-task-row-main">
                        <b className="db-clamp-2" title={task.title || task.id}>{task.title || task.id}</b>
                        <small>
                          {[
                            task.id,
                            task.dependsOn?.length ? `${bi('依赖', 'Depends')} ${task.dependsOn.map((id) => shortDepLabel(id)).join(', ')}` : ''
                          ].filter(Boolean).join(' · ')}
                        </small>
                        <FileChips paths={task.paths} maxVisible={2} />
                      </span>
                      <span className={`db-badge ${unitTone(state)}`}>{labelUnitState(state)}</span>
                      <IconChevron />
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="subtle db-inline-btn"
                  style={{ justifySelf: 'start', marginTop: 4 }}
                  onClick={() => deps.go('plan', project.id)}
                >
                  {bi('＋ 安排任务', '+ Schedule Tasks')}
                </button>
              </div>
            )}

            {currentTab === 'cases' && (
              <div className="wb-list">
                {focusCases.map((c) => {
                  const ev = focusDetail?.evidence?.findLast((e) => e.check === c.check)?.cases?.find((x) => x.id === c.id);
                  const st = ev?.status || 'NOT_RUN';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className="db-task-row wb-list-item"
                      onClick={() => deps.go('tests', project.id)}
                    >
                      <span className="db-task-row-main">
                        <b className="db-clamp-2" title={c.expected || c.id}>{c.expected || c.id}</b>
                        <small>{[c.id, labelCheck(c.check, info), c.steps?.length ? `${c.steps.length} ${bi('步', 'steps')}` : ''].filter(Boolean).join(' · ')}</small>
                      </span>
                      <span className={`db-badge ${unitTone(st)}`}>{labelUnitState(st)}</span>
                      <IconChevron />
                    </button>
                  );
                })}
              </div>
            )}

            {currentTab === 'drafts' && (
              <div className="wb-list">
                {!activeItems.length ? (
                  <div>
                    <p className="wb-sub">
                      {bi('暂无待办草案，可在「任务编排」发起需求讨论或新建草案。', 'No active drafts. Start a brief or create a draft in Planning.')}
                    </p>
                    <button type="button" className="subtle db-inline-btn" onClick={() => deps.go('plan', project.id)}>
                      {bi('前往任务编排 →', 'Open Planning →')}
                    </button>
                  </div>
                ) : (
                  activeItems.map((item) => (
                    <button
                      key={`${item.kind}:${item.id}`}
                      type="button"
                      className="db-task-row wb-list-item"
                      onClick={() => {
                        deps.store.state.planSelection = { kind: item.kind, id: item.id };
                        deps.go('plan', project.id);
                      }}
                    >
                      <span className="db-crew-icon purple" style={{ width: 28, height: 28 }}>
                        <IconCode size={14} />
                      </span>
                      <span className="db-task-row-main">
                        <b className="db-clamp-2" title={item.title}>{item.title}</b>
                        <small>{item.meta}</small>
                      </span>
                      <span className={`db-badge ${item.tone}`}>{item.tone === 'pink' ? bi('去验收 →','Review →') : item.statusLabel}</span>
                      <IconChevron />
                    </button>
                  ))
                )}
              </div>
            )}

            {currentTab === 'runs' && (
              <div className="wb-list">
                {deliveryRuns.slice(0, 8).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="db-task-row wb-list-item"
                    onClick={() => {
                      deps.store.state.planSelection = { kind: 'run', id: r.id };
                      deps.go('plan', project.id);
                    }}
                  >
                    <span className="db-task-row-main">
                      <b className="db-clamp-2" title={r.title || r.id}>{r.title || r.id}</b>
                      <small>{[r.candidateSha?.slice(0, 8), formatCompactDate(r.createdAt, r.updatedAt)].filter(Boolean).join(' · ')}</small>
                    </span>
                    <span className={`db-badge ${r.simulation ? 'neutral' : r.phase === 'complete' ? 'green' : r.paused ? 'amber' : 'purple'}`}>
                      {runDisplayStatus(r)}
                    </span>
                    <IconChevron />
                  </button>
                ))}
              </div>
            )}

            {currentTab === 'tickets' && (
              <div className="wb-list">
                {!openTickets.length ? (
                  <p className="wb-sub">
                    {doneTickets.length
                      ? bi(`当前没有待处理单任务（已完成 ${doneTickets.length} 项可在归档记录查看）。`, `No open tickets (${doneTickets.length} completed in Archive).`)
                      : bi('暂无单任务记录。点右上角「＋ 新建 → 新建任务」创建。', 'No tickets yet. Use + New → New Task.')}
                  </p>
                ) : (
                  openTickets.map((item) => (
                    <button
                      key={item.taskId}
                      type="button"
                      className="db-task-row wb-list-item"
                      onClick={() => deps.tasks(project.id, item.taskId)}
                    >
                      <span className="db-task-row-main">
                        <b className="db-clamp-2" title={item.title || item.taskId}>{item.title || item.taskId}</b>
                        <small>{[item.taskId, labelProgress(item.status), formatCompactDate(item.createdAt, item.updatedAt)].filter(Boolean).join(' · ')}</small>
                      </span>
                      <span className={`db-badge ${item.status === 'verify' ? 'amber' : item.status === 'doing' ? 'purple' : 'blue'}`}>
                        {labelProgress(item.status)}
                      </span>
                      <IconChevron />
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </section>

        <AgentRosterCard
          project={project}
          info={info}
          focusRun={focusRun}
          modelLabel={modelLabel}
          onOpenModels={deps.openModels}
          onOpenBindings={deps.openBindings}
          onOpenRelease={!inbox ? () => setReleaseModalOpen(true) : undefined}
          onOpenSession={focusDetail ? () => setSessionModalOpen(true) : undefined}
          settledCount={settledCount}
          onOpenArchive={() => deps.go('archive', project.id)}
        />
      </div>

      {releaseDialog}

      {focusDetail && (
        <DetailModal
          open={sessionModalOpen}
          onClose={() => setSessionModalOpen(false)}
          title={focusDetail.title || focusDetail.id}
          subtitle={bi('Agent 会话详情与桌面同步摘要', 'Agent Session & Desktop Echo')}
          badge={<span className="db-badge purple">{runDisplayStatus(focusDetail)}</span>}
        >
          <AgentSessionSummary run={focusDetail} />
        </DetailModal>
      )}
    </div>
  );
};
