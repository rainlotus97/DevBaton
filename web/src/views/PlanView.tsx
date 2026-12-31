import {createPortal} from 'react-dom';
import React, { useEffect, useState } from 'react';
import type {
  BadgeTone,
  BriefSummary,
  DraftSummary,
  Project,
  ProjectInfo,
  RunSummary,
  TaskRecord,
  WorkbenchViewDeps
} from '../types';
import {
  bi,
  classifyDeliveryStatus,
  labelDeliveryStatus,
  t
} from '../lib/i18n';
import { formatCompactDate, SidebarItemCard } from '../components/CardPrimitives';
import { LoadingBar, PageLoading } from '../components/DetailModal';
import { draftState } from '../lib/workQueue';
import { ProjectSettings } from '../components/ProjectSettings';
import { BriefStudio } from './BriefStudio';
import { DraftDetail } from './DraftDetail';
import { ReviewEvidence } from '../components/ReviewEvidence';
import { RunDetail } from './RunDetail';
import { TicketsWorkspace } from './TicketsWorkspace';
import { FactoryPanel } from '../components/FactoryPanel';

interface PlanViewProps {
  project: Project | null;
  deps: WorkbenchViewDeps;
  renderNonce: number;
  pollEnabled: boolean;
  langVersion: number;
}

interface SidebarEntry {
  kind: 'draft' | 'run';
  id: string;
  draftId?: string;
  runId?: string;
  title: string;
  settled: boolean;
  statusLabel: string;
  statusTone: BadgeTone;
  versionLabel?: string;
  timestamp?: string;
}

interface PlanSnapshot {
  projectId: string;
  info: ProjectInfo | null;
  briefs: BriefSummary[];
  drafts: DraftSummary[];
  runs: RunSummary[];
  openTickets: TaskRecord[];
  tickets: TaskRecord[];
}

function statusToneFor(status: string): BadgeTone {
  if (status === 'DONE') return 'green';
  if (status === 'ARCHIVED') return 'neutral';
  if (status === 'PAUSED') return 'amber';
  if (status === 'AWAITING_ACCEPTANCE') return 'pink';
  if (status === 'IN_PROGRESS') return 'purple';
  return 'blue';
}

function sidebarEntries(drafts: DraftSummary[], deliveryRuns: RunSummary[]) {
  const entries: SidebarEntry[] = [];
  for (const d of drafts) {
    const { run, status } = draftState(d, deliveryRuns);
    const direct = run && (run.phase === 'manual' || run.phase === 'awaiting_acceptance' || run.localCheckStatus === 'RUNNING');
    entries.push({
      kind: direct ? 'run' : 'draft',
      id: direct ? run.id : d.id,
      draftId: d.id,
      runId: run?.id || '',
      title: d.title || d.id,
      settled: status === 'DONE' || status === 'ARCHIVED',
      statusLabel: status === 'AWAITING_ACCEPTANCE' ? bi('去验收 →','Review →') : labelDeliveryStatus(status),
      statusTone: statusToneFor(status),
      versionLabel: `v${d.version}`,
      timestamp: formatCompactDate(d.createdAt, run?.updatedAt || d.updatedAt)
    });
  }
  for (const r of deliveryRuns) {
    if (r.draftId && drafts.some((d) => d.id === r.draftId)) continue;
    const status = classifyDeliveryStatus(null, r);
    entries.push({
      kind: 'run',
      id: r.id,
      runId: r.id,
      title: r.title || r.id,
      settled: status === 'DONE' || status === 'ARCHIVED',
      statusLabel: status === 'AWAITING_ACCEPTANCE' ? bi('去验收 →','Review →') : labelDeliveryStatus(status),
      statusTone: statusToneFor(status),
      versionLabel: r.draftVersion ? `v${r.draftVersion}` : undefined,
      timestamp: formatCompactDate(r.createdAt, r.updatedAt)
    });
  }

  return entries;
}

export const PlanView: React.FC<PlanViewProps> = ({
  project,
  deps,
  renderNonce,
  pollEnabled,
  langVersion: _lang
}) => {
  const [settings,setSettings]=useState(false);
  const [factory,setFactory]=useState(false);
  const [editor,edit]=useState<{kind:'brief'|'draft';id:string;project:string}>();
  useEffect(()=>{
    edit(undefined);
    if(!project?.online||!pollEnabled)return;
    const q=new URLSearchParams(location.search);
    if(q.get('view')==='factory'&&q.get('projectId')===project.id&&!q.has('accept')&&!q.has('run')){
      for(const kind of ['brief','draft'] as const){
        const id=q.get(kind);
        if(!id||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id))continue;
        deps.store.state.planSelection={kind,id};
        edit({project:project.id,kind,id});
        break;
      }
    }
    const prepared=(event:Event)=>{
      const {projectId,briefId}=(event as CustomEvent).detail||{};
      if(projectId===project.id&&briefId){deps.store.state.planSelection={kind:'brief',id:briefId};edit({project:project.id,kind:'brief',id:briefId});}
    };
    window.addEventListener('devbaton:prepared',prepared);
    return ()=>window.removeEventListener('devbaton:prepared',prepared);
  },[project?.id,project?.online,pollEnabled]);
  const [factoryNote,setFactoryNote]=useState('');
  useEffect(()=>{if(!pollEnabled)setFactory(false);},[pollEnabled]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [snap, setSnap] = useState<PlanSnapshot | null>(null);
  const [localNonce, setLocalNonce] = useState(0);
  const [, setSelVersion] = useState(0);

  const reload = () => setLocalNonce((n) => n + 1);
  const selectItem = (sel: { kind: 'brief' | 'draft' | 'run' | 'tickets'; id: string }) => {
    setFactoryNote('');
    deps.store.state.planSelection = sel;
    if (project && new URLSearchParams(location.search).get('view') === 'plan') {
      const url = new URL(location.href);
      for (const kind of ['draft','brief','run']) url.searchParams.delete(kind);
      if (sel.kind !== 'tickets' && sel.id !== '__new__') url.searchParams.set(sel.kind,sel.id);
      history.replaceState(history.state,'',url);
    }
    setSelVersion((v) => v + 1);
  };

  useEffect(() => {
    const { $, store } = deps;
    const topActions = $('planTopActions');
    const scopeBadge = $('planScopeBadge');
    if (topActions) topActions.replaceChildren();

    if (!project || !project.online) {
      if (scopeBadge) scopeBadge.hidden = true;
      setLoading(false);
      setSnap(null);
      return;
    }

    const inbox = project.profile === 'inbox';
    if (scopeBadge) {
      scopeBadge.hidden = false;
      scopeBadge.textContent = project.preview ? bi('模拟预览 · 数据隔离','Simulation · Isolated data') : inbox
        ? t('project.inbox')
        : project.profile === 'candidate'
          ? t('project.candidate')
          : t('project.connected');
    }

    if (topActions) {
      const newBriefBtn = document.createElement('button');
      newBriefBtn.textContent = t('plan.newBrief');
      newBriefBtn.className = 'subtle';
      newBriefBtn.onclick = () => selectItem({ kind: 'brief', id: '' });
      topActions.append(newBriefBtn);

      {
        const factoryButton=document.createElement('button');
        factoryButton.textContent=bi('DevBaton','DevBaton');
        factoryButton.dataset.testid='factory.open';
        factoryButton.className='subtle';
        factoryButton.onclick=()=>setFactory(true);
        topActions.prepend(factoryButton);
      }
      if (!inbox) {
        const settingsBtn=document.createElement('button');
        settingsBtn.textContent=bi('项目设置','Settings');
        settingsBtn.className='subtle';
        settingsBtn.onclick=()=>setSettings(true);
        topActions.prepend(settingsBtn);
        const newDraftBtn = document.createElement('button');
        newDraftBtn.textContent = t('plan.newDraft');
        newDraftBtn.className = 'primary';
        newDraftBtn.onclick = () => selectItem({ kind: 'draft', id: '__new__' });
        topActions.append(newDraftBtn);
      }

      const refreshBtn = document.createElement('button');
      refreshBtn.textContent = t('common.refresh');
      refreshBtn.className = 'subtle';
      refreshBtn.onclick = () => reload();
      topActions.append(refreshBtn);
    }

    let cancelled = false;
    if (snap && snap.projectId !== project.id) {
      setSnap(null);
    }
    setLoading(true);
    setError('');

    Promise.all([
      deps.call('task', { projectId: project.id, action: 'list', limit: 100 }).catch(() => ({ items: [] })),
      inbox
        ? deps.call('design_catalog', { projectId: project.id, limit: 1 })
            .then((r) => ({ info: null, briefs: r.briefs || [], drafts: [], runs: [] }))
            .catch(() => ({ info: null, briefs: [], drafts: [], runs: [] }))
        : deps.wf.snapshot(project.id)
    ]).then(([ticketRes, wfSnap]) => {
      if (cancelled) return;
      const openTickets = (ticketRes.items || []).filter((item: TaskRecord) => !item.draftId && item.status !== 'done');
      const nextSnap: PlanSnapshot = {
        projectId: project.id,
        info: wfSnap.info,
        briefs: wfSnap.briefs || [],
        drafts: wfSnap.drafts || [],
        runs: wfSnap.runs || [],
        openTickets, tickets:ticketRes.items || []
      };

      const deliveryRuns = nextSnap.runs.filter((r) => !r.testOnly && r.profile !== 'candidate');
      const entries = sidebarEntries(nextSnap.drafts, deliveryRuns);
      const activeEntries = entries.filter((e) => !e.settled);
      const archivedEntries = entries.filter((e) => e.settled);
      const openBriefs = nextSnap.briefs.filter((b) => !nextSnap.drafts.some((d) => d.briefId === b.id));

      if (!store.state.planSelection) {
        const q=new URLSearchParams(location.search);
        const requested=q.get('projectId')===project.id;
        if(requested&&nextSnap.runs.some(r=>r.id===q.get('run')))store.state.planSelection={kind:'run',id:q.get('run')!};
        else if(requested&&nextSnap.drafts.some(d=>d.id===q.get('draft')))store.state.planSelection={kind:'draft',id:q.get('draft')!};
        else if(requested&&nextSnap.briefs.some(b=>b.id===q.get('brief')))store.state.planSelection={kind:'brief',id:q.get('brief')!};
        else if (activeEntries[0]) store.state.planSelection = { kind: activeEntries[0].kind, id: activeEntries[0].id };
        else if (openBriefs[0]) store.state.planSelection = { kind: 'brief', id: openBriefs[0].id };
        else if (openTickets.length) store.state.planSelection = { kind: 'tickets', id: 'tickets' };
        else if (archivedEntries[0]) store.state.planSelection = { kind: archivedEntries[0].kind, id: archivedEntries[0].id };
      }

      setSnap(nextSnap);
      setLoading(false);
    }).catch((e) => {
      if (!cancelled) {
        setError(e instanceof Error ? e.message : 'Failed to load planning');
        setLoading(false);
      }
    });

    return () => { cancelled = true; };
  }, [project?.id, project?.online, project?.profile, renderNonce, localNonce]);

  if (!project || !project.online) return <div className="wb-empty db-fade-in">{t('home.offline')}</div>;

  const hasCurrentSnap = Boolean(snap && snap.projectId === project.id);
  if (!hasCurrentSnap && loading) return <PageLoading />;
  if(error&&!hasCurrentSnap&&pollEnabled&&new URLSearchParams(location.search).get('view')==='factory'){
    return createPortal(<div className="studio-load-error" role="alert">
      <strong>{project.label}</strong><span>{error}</span>
      <button type="button" onClick={reload}>{bi('重新加载看板','Reload board')}</button>
    </div>,document.body);
  }
  if (error && !hasCurrentSnap) return <div className="wb-empty">{error}</div>;
  if (!snap || snap.projectId !== project.id) return null;

  const inbox = project.profile === 'inbox';
  const { info, briefs, drafts, runs, openTickets } = snap;
  const deliveryRuns = runs.filter((r) => !r.testOnly && r.profile !== 'candidate');

  const entries = sidebarEntries(drafts, deliveryRuns);
  const activeEntries = entries.filter((e) => !e.settled);
  const archivedEntries = entries.filter((e) => e.settled);
  const openBriefs = briefs.filter((b) => !drafts.some((d) => d.briefId === b.id));
  const sel = deps.store.state.planSelection;
  const factoryQuery = new URLSearchParams(location.search);
  const directFactory = factoryQuery.get('view')==='factory';
  const linkedRun = directFactory && factoryQuery.get('projectId')===project.id
    ? snap.runs.find(r=>r.id===factoryQuery.get('run'))?.id : undefined;
  const factoryPanel = (factory || directFactory) && pollEnabled && <FactoryPanel key={"factory:"+project.id}
    projects={deps.projects?.()} choose={id=>{setFactory(false);deps.go(id?'factory':'home',id);}}
    startRunId={linkedRun} startOnBoard={directFactory}
    close={directFactory&&!inbox?undefined:()=>{setFactory(false);if(directFactory)deps.go('home',project.id);}}
    source={{project, initial:snap,
      newTask:()=>{
        sessionStorage.setItem('db.newTask',project.id);
        deps.go('factory',project.id);
      },
      ticket:taskId=>deps.call('task',{projectId:project.id,action:'get',taskId}),
      wf:inbox ? {...deps.wf,invoke:async(projectId,action,input)=>{
        if(action!=='get_brief')throw Error('Unsupported local operation');
        const detail=await deps.call('design_context',{projectId,briefId:input?.briefId});
        return {briefId:input?.briefId,...detail};
      }}:deps.wf,
      refresh:async()=>{
        const [data,records]=await Promise.all([
          inbox ? deps.call('design_catalog',{projectId:project.id,limit:1})
            .then(r=>({info:null,briefs:r.briefs||[],drafts:[],runs:[]})) : deps.wf.snapshot(project.id),
          deps.call('task',{projectId:project.id,action:'list',limit:100})
        ]);
        return {...data,tickets:records.items||[]};
      },
      open:(kind,id,note)=>{
        if(directFactory&&(kind==='brief'||kind==='draft')){
          deps.store.state.planSelection={kind,id};edit({project:project.id,kind,id});return;
        }
        setFactory(false);
        if(directFactory) deps.go('plan',project.id);
        if(kind==='tickets') {deps.tasks(project.id,id);return;}
        selectItem({kind,id});
        if(note)setFactoryNote(note);
        reload();
      }}}/>;

  if(directFactory&&pollEnabled){
    const closeEditor=()=>{
      const url=new URL(location.href);
      url.searchParams.delete('draft');url.searchParams.delete('brief');
      history.replaceState(history.state,'',url);
      edit(undefined);
    };
    const refreshEditor=()=>{
      const sel=deps.store.state.planSelection;
      if(sel?.kind==='draft'&&sel.id&&sel.id!=='__new__')edit({project:project.id,kind:'draft',id:sel.id});
      else if(sel?.kind==='run')closeEditor();
      reload();
    };
    return <>{factoryPanel}
      {editor&&editor.project===project.id&&createPortal(
        <div className="db-planner" role="dialog" aria-modal="true" aria-label={bi('需求与计划','Requirements and plan')}
          onKeyDown={e=>{if(!e.defaultPrevented&&e.key==='Escape'){e.stopPropagation();closeEditor()}}}>
          <div className="db-plan-head"><button autoFocus type="button" onClick={closeEditor}>‹ {bi('返回看板','Back')}</button>
            <b>{editor.kind==='brief'?bi('整理需求','Requirements'):bi('实施计划','Plan')}</b><span>{project.label}</span></div>
          <div className="db-plan-body">
            {editor.kind==='brief'?<BriefStudio key={editor.id} project={project} briefId={editor.id} info={info} deps={deps} onReload={refreshEditor}/>:
              <DraftDetail key={editor.id} project={project} draftId={editor.id} info={info} runs={runs} draftsMeta={drafts}
                briefsMeta={briefs} deps={deps} onReload={refreshEditor}/>}
          </div>
        </div>,document.body)}
    </>;
  }
  const hasSidebar =
    (sel?.kind === 'run' && runs.some(r=>r.id===sel.id)) ||
    openBriefs.length > 0 ||
    activeEntries.length > 0 ||
    sel?.id === '__new__' ||
    sel?.kind === 'brief' ||
    openTickets.length > 0 ||
    archivedEntries.length > 0;

  if (!hasSidebar) {
    return (
      <div className="wb-empty db-fade-in" data-testid="plan.empty">
        {factoryPanel}
        {settings&&<ProjectSettings project={project} deps={deps} onClose={()=>setSettings(false)}/>}
        <h2>{t('plan.emptyTitle')}</h2>
        <p>{t('plan.emptyHint')}</p>
        <div className="wb-actions">
          <button type="button" className="primary" onClick={() => selectItem({ kind: 'brief', id: '' })}>
            {t('plan.startDiscuss')}
          </button>
          {!inbox ? (
            <button type="button" onClick={() => selectItem({ kind: 'draft', id: '__new__' })}>
              {t('plan.createManual')}
            </button>
          ) : (
            <button type="button" onClick={() => deps.go('task', project.id)}>
              {t('home.newTask')}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="db-page-fill db-fade-in">
      {factoryPanel}
      <LoadingBar active={loading} />
      {settings&&<ProjectSettings project={project} deps={deps} onClose={()=>setSettings(false)}/>}
      <ReviewEvidence key={project.id} {...{project,runs,deps,reload}}/>
      <div className="wb-split">
        <aside className="wb-card db-pane-card" style={{ padding: '16px' }}>
          <div className="db-pane-scroll">
            {openBriefs.length > 0 && (
              <>
                <div className="wb-group-head">
                  <span>{t('plan.groupBriefs')}</span>
                  <span>{openBriefs.length}</span>
                </div>
                <div className="wb-list">
                  {openBriefs.map((b) => (
                    <SidebarItemCard
                      key={`brief:${b.id}`}
                      title={b.planTitle || b.title || b.id}
                      statusLabel={project.preview ? bi('模拟需求','Sample brief') : b.proposed ? bi('待确认提案', 'Proposed') : bi('讨论中', 'Discussing')}
                      statusTone={b.proposed ? 'green' : 'blue'}
                      versionLabel={b.version ? `v${b.version}` : undefined}
                      timestamp={formatCompactDate(b.createdAt, b.updatedAt)}
                      dataId={b.id}
                      active={Boolean(sel && sel.kind === 'brief' && sel.id === b.id)}
                      onClick={() => selectItem({ kind: 'brief', id: b.id })}
                    />
                  ))}
                </div>
              </>
            )}

            {(activeEntries.length > 0 || sel?.id === '__new__') && (
              <>
                <div className="wb-group-head">
                  <span>{t('plan.groupDrafts')}</span>
                  <span>{activeEntries.length}</span>
                </div>
                <div className="wb-list">
                  {activeEntries.map((e) => (
                    <SidebarItemCard
                      key={`${e.kind}:${e.id}`}
                      title={e.title}
                      statusLabel={e.statusLabel}
                      statusTone={e.statusTone}
                      versionLabel={e.versionLabel}
                      timestamp={e.timestamp}
                      dataId={e.draftId || e.id}
                      runId={e.runId}
                      active={Boolean(sel && sel.kind === e.kind && sel.id === e.id)}
                      onClick={() => selectItem({ kind: e.kind, id: e.id })}
                    />
                  ))}
                </div>
              </>
            )}

            {openTickets.length > 0 && (
              <>
                <div className="wb-group-head">
                  <span>{t('plan.groupTickets')}</span>
                  <span>{openTickets.length}</span>
                </div>
                <SidebarItemCard
                  title={bi('勾选单任务复制编排指令', 'Select Tickets to Plan')}
                  statusLabel={`${openTickets.length}${bi(' 项待处理', ' open')}`}
                  statusTone="blue"
                  dataId="tickets"
                  active={Boolean(sel && sel.kind === 'tickets' && sel.id === 'tickets')}
                  onClick={() => selectItem({ kind: 'tickets', id: 'tickets' })}
                />
              </>
            )}

            {archivedEntries.length > 0 && (
              <details
                className="mcp-archive"
                open={Boolean(sel && archivedEntries.some((e) => e.kind === sel.kind && e.id === sel.id))}
              >
                <summary data-testid="draft.archive">{`${t('plan.archived')} · ${archivedEntries.length}`}</summary>
                <div className="wb-list">
                  {archivedEntries.map((e) => (
                    <SidebarItemCard
                      key={`${e.kind}:${e.id}`}
                      title={e.title}
                      statusLabel={e.statusLabel}
                      statusTone={e.statusTone}
                      versionLabel={e.versionLabel}
                      timestamp={e.timestamp}
                      dataId={e.draftId || e.id}
                      runId={e.runId}
                      active={Boolean(sel && sel.kind === e.kind && sel.id === e.id)}
                      onClick={() => selectItem({ kind: e.kind, id: e.id })}
                    />
                  ))}
                </div>
              </details>
            )}
          </div>
        </aside>

        <div className="wb-col db-pane-card">
          {!sel ? (
            <div className="wb-empty" data-testid="plan.empty">
              <h2>{t('plan.emptyTitle')}</h2>
              <p>{t('plan.emptyHint')}</p>
              <div className="wb-actions">
                <button type="button" className="primary" onClick={() => selectItem({ kind: 'brief', id: '' })}>
                  {t('plan.startDiscuss')}
                </button>
                {!inbox && (
                  <button type="button" onClick={() => selectItem({ kind: 'draft', id: '__new__' })}>
                    {t('plan.createManual')}
                  </button>
                )}
              </div>
            </div>
          ) : sel.kind === 'brief' ? (
            <BriefStudio key={project.id+":"+sel.id+":"+factoryNote} initialNote={factoryNote} project={project} briefId={sel.id} info={info} deps={deps} onReload={reload} />
          ) : sel.kind === 'draft' ? (
            <DraftDetail
              project={project}
              draftId={sel.id}
              info={info}
              runs={runs}
              draftsMeta={drafts}
              briefsMeta={briefs}
              deps={deps}
              onReload={reload}
            />
          ) : sel.kind === 'run' && pollEnabled ? (
            <RunDetail
              key={sel.id}
              project={project}
              runId={sel.id}
              info={info}
              draftsMeta={drafts}
              runsMeta={runs}
              deps={deps}
              onReload={reload}
              onFallbackDraft={(dId) => selectItem({ kind: 'draft', id: dId })}
            />
          ) : sel.kind === 'tickets' ? (
            <TicketsWorkspace project={project} tickets={openTickets} deps={deps} />
          ) : null}
        </div>
      </div>
    </div>
  );
};
