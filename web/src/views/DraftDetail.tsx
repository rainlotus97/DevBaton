import {StudioSwitch} from '../components/StudioControls';
import {CoverageView,SourceDetails,type SourceCard} from '../components/DeliveryContext';
import {PlanDocuments} from '../components/PlanDocuments';
import {useRoleModels} from '../lib/roleModels';
import React, { useEffect, useMemo, useState } from 'react';
import type {
  BriefSummary,
  DraftDoc,
  DraftSummary,
  DraftTask,
  Project,
  ProjectInfo,
  RunSummary,
  WorkbenchViewDeps
} from '../types';
import { platformBadge } from '../types';
import { requestJson } from '../lib/api';
import { bi, labelCheck, labelPhase, labelUnitState, runDisplayStatus, t } from '../lib/i18n';
import { FileChips, shortDepLabel } from '../components/CardPrimitives';
import { DetailModal, LoadingBar, PageLoading } from '../components/DetailModal';

interface DraftDetailProps {
  project: Project;
  draftId: string;
  info: ProjectInfo | null;
  runs: RunSummary[];
  draftsMeta: DraftSummary[];
  briefsMeta: BriefSummary[];
  deps: WorkbenchViewDeps;
  onReload: () => void;
}

function blankDraftSkeleton(info: ProjectInfo | null): DraftDoc {
  const check = info?.caseChecks?.includes('functional') ? 'functional' : (info?.caseChecks?.[0] || 'build');
  return {
    version: 'delivery/v1',
    project: info?.project || '',
    platform: info?.platform || 'web',
    title: '',
    baseSha: info?.baseSha || '',
    behaviors: [{
      id: 'behavior-1',
      requirement: '',
      flow: '',
      api: { decision: 'none' },
      ui: { kind: 'none' },
      cases: ['case-1']
    }],
    tasks: [{
      id: 'task-1',
      kind: 'feature',
      title: '',
      paths: [],
      dependsOn: [],
      behaviors: ['behavior-1']
    }],
    cases: [{
      id: 'case-1',
      owner: 'task-1',
      check,
      expected: ''
    }]
  };
}

function computeTaskWaves(tasks: DraftTask[]): DraftTask[][] {
  const map = new Map<string, DraftTask>();
  for (const t of tasks) map.set(t.id, t);
  const depth = new Map<string, number>();

  const getDepth = (id: string, seen = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const task = map.get(id);
    if (!task?.dependsOn?.length) {
      depth.set(id, 0);
      return 0;
    }
    const maxDep = Math.max(...task.dependsOn.map((d) => (map.has(d) ? getDepth(d, seen) + 1 : 0)));
    depth.set(id, maxDep);
    return maxDep;
  };

  const waves: DraftTask[][] = [];
  for (const task of tasks) {
    const w = getDepth(task.id);
    if (!waves[w]) waves[w] = [];
    waves[w].push(task);
  }
  return waves.filter(Boolean);
}

export const DraftDetail: React.FC<DraftDetailProps> = ({
  project,
  draftId,
  info,
  runs,
  draftsMeta,
  briefsMeta,
  deps,
  onReload
}) => {
  const creating = draftId === '__new__';
  const [loading, setLoading] = useState(!creating);
  const [loadedId, setLoadedId] = useState<string>(creating ? '__new__' : '');
  const [draftVersion, setDraftVersion] = useState(0);
  const [resolvedId, setResolvedId] = useState(creating ? '' : draftId);
  const [rawJson, setRawJson] = useState('');
  const [dirty, setDirty] = useState(creating);
  const [validated, setValidated] = useState<any>(null);
  const validationRequest=React.useRef(0);
  const invalidate=()=>{
    validationRequest.current++;
    setValidated(null);
  };
  const modelLabel=useRoleModels(project.id,deps,info,invalidate);
  const knownVersion=draftsMeta.find(d=>d.id===draftId)?.version;
  const loadedProject=React.useRef(project.id);
  const [showHistory, setShowHistory] = useState(false);
  const [flowFallback, setFlowFallback] = useState<any>(null);
  const [statusLine, setStatusLine] = useState('');
  const [busy, setBusy] = useState(false);

  // Modal states so main page never stacks long editors or full text walls
  const [inspectTaskId, setInspectTaskId] = useState<string | null>(null);
  const [editorModal, setEditorModal] = useState<'form' | 'json' | null>(creating ? 'form' : null);

  useEffect(() => {
    invalidate();
    // A background version update may revoke approval, never discard local edits.
    if (!creating && dirty && loadedId===draftId && loadedProject.current===project.id) {
      setStatusLine(bi('草案已有新版本，已保留当前编辑。', 'Newer draft available. Local edits kept.'));
      return;
    }
    loadedProject.current=project.id;
    setBusy(false);
    if (creating) {
      const blank = blankDraftSkeleton(info);
      setResolvedId('');
      setDraftVersion(0);
      setRawJson(JSON.stringify(blank, null, 2));
      setDirty(true);
      setFlowFallback(null);
      setStatusLine('');
      setLoadedId('__new__');
      setLoading(false);
      setEditorModal('form');
      return;
    }

    let cancelled = false;
    // Stale-while-revalidate: keep current draft on screen while loading next draft
    setLoading(true);
    setStatusLine('');
    setShowHistory(false);
    setInspectTaskId(null);
    setEditorModal(null);

    const meta = draftsMeta.find((d) => d.id === draftId);
    const matchedRun = runs.find((r) => r.draftId === draftId && r.draftVersion === meta?.version)
      || runs.find((r) => r.draftId === draftId);

    (async () => {
      let envelope: any;
      let fb: any = null;
      try {
        envelope = await deps.wf.invoke(project.id, 'get_draft', { draftId });
      } catch {
        try {
          const flow = await requestJson<any>('/delivery-flow', {
            projectId: project.id,
            draftId,
            version: matchedRun?.draftVersion ?? meta?.version ?? 1,
            ...(matchedRun?.id ? { runId: matchedRun.id } : {})
          });
          fb = flow;
          envelope = {
            draftId,
            draftVersion: matchedRun?.draftVersion ?? meta?.version ?? 1,
            draft: {
              title: meta?.title || draftId,
              baseSha: '',
              behaviors: [],
              tasks: (flow.tasks || []).map((x: any) => ({
                id: x.id,
                title: x.title,
                kind: x.kind,
                dependsOn: x.dependsOn || [],
                agent: x.agent,
                paths: [],
                execution: x.mode ? { mode: x.mode } : undefined
              })),
              cases: (flow.tasks || []).flatMap((x: any) => (x.cases || []).map((c: any) => ({ ...c, owner: x.id })))
            }
          };
        } catch {
          fb = { tasks: [] };
          envelope = {
            draftId,
            draftVersion: matchedRun?.draftVersion ?? meta?.version ?? 1,
            draft: { title: meta?.title || draftId, baseSha: '', behaviors: [], tasks: [], cases: [] }
          };
        }
      }
      if (cancelled) return;
      setFlowFallback(fb);
      setResolvedId(envelope.draftId || draftId);
      setDraftVersion(envelope.draftVersion || 1);
      setRawJson(JSON.stringify(envelope.draft, null, 2));
      setDirty(false);
      setLoadedId(draftId);
      setLoading(false);
    })();

    return () => { cancelled = true; };
  }, [project.id, draftId, creating, knownVersion]);

  const draft: DraftDoc = useMemo(() => {
    try {
      return JSON.parse(rawJson || '{}');
    } catch {
      return { title: '', tasks: [], behaviors: [], cases: [] };
    }
  }, [rawJson]);

  const relatedRuns = creating ? [] : runs.filter((r) => r.draftId === resolvedId && !r.testOnly);
  const activeRun = relatedRuns.find((r) => r.phase !== 'complete');
  const settledRun = relatedRuns.find((r) => r.draftVersion === draftVersion && r.phase === 'complete');
  const lockedRun = activeRun || settledRun || null;
  const visibilityOnly = Array.isArray(draft.cases) ? draft.cases.filter(c =>
    c?.check === 'functional' && Array.isArray(c.steps) && c.steps.length &&
    c.steps.every(s => ['visible', 'assertVisible'].includes(s?.action))).length : 0;
  const baseChanged = !!info?.baseSha && !!draft.baseSha && info.baseSha !== draft.baseSha;
  const lockedDone = lockedRun?.phase === 'complete';

  const waves = useMemo(() => computeTaskWaves(draft.tasks || []), [draft.tasks]);
  const flowTaskMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const t of flowFallback?.tasks || []) map.set(t.id, t);
    return map;
  }, [flowFallback]);
  const nameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of draft.tasks || []) map.set(t.id, t.title || t.id);
    return map;
  }, [draft.tasks]);

  if (!loadedId && loading) return <PageLoading />;

  const badgeLabel = creating
    ? bi('新建', 'New')
    : project.preview ? bi('模拟草案','Sample draft') : lockedRun
      ? (lockedDone ? (lockedRun.closed ? bi('已终止归档', 'Closed') : bi('已交付归档', 'Delivered')) : runDisplayStatus(lockedRun))
      : bi('待排期', 'Pending');

  const badgeTone = creating ? 'blue' : lockedDone ? (lockedRun?.closed ? 'neutral' : 'green') : lockedRun ? 'purple' : 'amber';
  const plat = platformBadge(draft.platform || info?.platform);
  const flowDraft = draftsMeta.find((d) => d.id === draftId);
  const briefMeta = flowDraft?.briefId ? briefsMeta.find((b) => b.id === flowDraft.briefId) : null;

  const updateDraft = (mutator: (next: DraftDoc) => void) => {
    try {
      const next: DraftDoc = JSON.parse(rawJson || '{}');
      mutator(next);
      setRawJson(JSON.stringify(next, null, 2));
      setDirty(true);
      invalidate();
    } catch {
      // Ignore if raw JSON invalid
    }
  };

  const handleSave = async () => {
    setBusy(true);
    setStatusLine(bi('保存中…', 'Saving…'));
    try {
      const parsed = JSON.parse(rawJson);
      if (!parsed.title?.trim()) throw Error(bi('请填写需求名称', 'Draft title is required'));
      const res = creating
        ? await deps.wf.invoke(project.id, 'create_draft', { draft: parsed })
        : await deps.wf.invoke(project.id, 'update_draft', { draftId: resolvedId, version: draftVersion, draft: parsed });
      setResolvedId(res.draftId);
      setDraftVersion(res.draftVersion);
      setRawJson(JSON.stringify(res.draft, null, 2));
      setDirty(false);
      invalidate();
      setEditorModal(null);
      deps.store.state.planSelection = { kind: 'draft', id: res.draftId };
      onReload();
    } catch (e) {
      setStatusLine(e instanceof Error ? e.message : 'Save failed');
      setBusy(false);
    }
  };

  const handleFork = async () => {
    setBusy(true);
    try {
      const parsed = JSON.parse(rawJson);
      parsed.title = `${parsed.title || t('plan.noDraftTitle')}${bi('（副本）', ' (Copy)')}`;
      const res = await deps.wf.invoke(project.id, 'create_draft', { draft: parsed });
      deps.store.state.planSelection = { kind: 'draft', id: res.draftId };
      onReload();
    } catch (e) {
      setStatusLine(e instanceof Error ? e.message : 'Fork failed');
      setBusy(false);
    }
  };

  const handleValidate = async () => {
    if (dirty) {
      setStatusLine(bi('请先保存草案修改。', 'Save draft changes first.'));
      return;
    }
    invalidate();
    const request=validationRequest.current;
    setBusy(true);
    setStatusLine(bi('正在校验…', 'Validating…'));
    try {
      const stored = await deps.wf.invoke(project.id, 'get_draft', { draftId: resolvedId });
      if(request!==validationRequest.current)return;
      if(stored.draftId!==resolvedId || stored.draftVersion!==draftVersion){
        throw Error(bi('草案版本已变化，请刷新后重新校验。','Draft changed. Refresh and validate again.'));
      }
      const res = await deps.wf.invoke(project.id, 'validate_draft', { draft: stored.draft });
      if(request!==validationRequest.current)return;
      // Consent belongs only to this validation, never to a draft, profile or model setting.
      setValidated({ ...res, projectId: project.id, draftId: stored.draftId, version: stored.draftVersion, mergeConsent:false });
      setStatusLine(`${bi('校验通过：', 'Validated: ')}${waves.map(w=>w.map(t=>t.id).join(' + ')).join(' → ')} · ${(res.requiredChecks || []).map((c: string) => labelCheck(c, info)).join('、')}`);
    } catch (e) {
      if(request===validationRequest.current)setStatusLine(e instanceof Error ? e.message : 'Validation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleStartSession = async () => {
    if (dirty) {
      setStatusLine(bi('请先保存草案修改。', 'Save draft changes first.'));
      return;
    }
    setBusy(true);
    invalidate();
    setStatusLine(bi('正在启动会话运行…', 'Starting session run…'));
    try {
      const run = await deps.wf.invoke(project.id, 'start_session_run', { draftId: resolvedId, version: draftVersion });
      deps.store.state.planSelection = { kind: 'run', id: run.id };
      onReload();
    } catch (e) {
      setStatusLine(e instanceof Error ? e.message : 'Start failed');
      setBusy(false);
    }
  };

  const currentPlan = validated && !dirty && !loading && !lockedRun && !editorModal &&
    validated.projectId===project.id && resolvedId===draftId && validated.draftId===resolvedId &&
    validated.version===draftVersion && (knownVersion===undefined || knownVersion===draftVersion) &&
    typeof validated.planHash==='string' && !!validated.planHash.trim() && !!validated.revision;
  const allowMerge = currentPlan && !project.preview && info?.execution!=='desktop' &&
    project.profile==='delivery' && validated.profile==='delivery' && validated.mergeVerification===true &&
    [validated.repository,validated.target].every(v=>typeof v==='string' && v.trim());
  const handleStartCli = async () => {
    if (!currentPlan || busy || info?.execution==='desktop') return;
    const authorize=allowMerge && validated.mergeConsent===true;
    invalidate();
    setBusy(true);
    try {
      const run = await deps.wf.invoke(project.id, 'approve_and_start', {
        draftId: validated.draftId,
        version: validated.version,
        approval: validated.revision,
        planHash: validated.planHash,
        ...(authorize ? {autoMerge: validated.planHash} : {})
      });
      deps.store.state.planSelection = { kind: 'run', id: run.id };
      onReload();
    } catch (e) {
      setStatusLine(e instanceof Error ? e.message : 'Start CLI failed');
      setBusy(false);
    }
  };

  const sessionAvailable=info?.supportsSession===true && info?.execution!=='cli' &&
    !(info?.workflowVersion===3 && draft.tasks?.filter(t=>t.execution?.mode!=='skip').length!==1);
  const inspectedTask = inspectTaskId ? (draft.tasks || []).find((x) => x.id === inspectTaskId) || null : null;
  const inspectedFlow = inspectTaskId ? flowTaskMap.get(inspectTaskId) : null;

  return (
    <section className={`wb-card db-pane-card ${loading ? 'db-revalidating' : ''}`}>
      <LoadingBar active={loading} />

      <div style={{ display: 'grid', gap: 10, flex: 'none' }}>
        <div className="wb-card-head">
          <div style={{ minWidth: 0, flex: '1 1 240px' }}>
            <div className="db-pipeline-meta" style={{ marginBottom: 4 }}>
              <span className={`db-badge ${plat.tone}`}>{plat.label}</span>
              <small>
                {creating ? bi('新建草案（尚未保存）', 'New Draft (Unsaved)') : `v${draftVersion} · ${(draft.baseSha || '').slice(0, 10)}`}
              </small>
            </div>
            <h2 style={{ margin: 0 }}>{draft.title || t('plan.noDraftTitle')}</h2>
          </div>
          <span className={`db-badge ${badgeTone}`} data-testid="pool.state">{badgeLabel}</span>
        </div>

        <small className="wb-sub db-clamp-2">
          任务 <span data-testid="plan.taskCount">{draft.tasks?.length??0}</span>
          {' · 并行 ' }<span data-testid="plan.parallel">{waves.filter(w=>w.length>1).map(w=>w.map(t=>t.id).join('、')).join(' / ')||'无'}</span>
          {' · 活跃运行 '}<span data-testid="plan.active">{relatedRuns.filter(r=>!r.simulation && r.draftVersion===draftVersion && !['complete','cancelled','failed','archived'].includes(r.phase)).length}</span>
          {' · UI 指导 '}<span data-testid="skills.ui">{draft.behaviors?.some(b=>b.ui?.kind&&b.ui.kind!=='none')?'已启用':'不适用'}</span>
        </small>
        {briefMeta && (
          <small className="wb-sub db-clamp-2" title={briefMeta.title}>
            {`${bi('来源需求 · ', 'Brief · ')}${briefMeta.title}`}
          </small>
        )}

        {/* Top compact action bar — accessible without scrolling */}
        <div className="wb-actions db-draft-tools">
          {flowFallback && flowDraft && flowDraft.version !== draftVersion && (
            <button
              type="button"
              className="subtle"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const latestFlow = await requestJson<any>('/delivery-flow', {
                    projectId: project.id,
                    draftId,
                    version: flowDraft.version
                  });
                  setFlowFallback(latestFlow);
                  setDraftVersion(flowDraft.version);
                  setRawJson(JSON.stringify({
                    title: flowDraft.title,
                    baseSha: '',
                    behaviors: [],
                    tasks: (latestFlow.tasks || []).map((x: any) => ({
                      id: x.id,
                      title: x.title,
                      dependsOn: x.dependsOn || []
                    })),
                    cases: []
                  }, null, 2));
                  setDirty(false);
                  invalidate();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {bi(`查看草案 v${flowDraft.version}`, `View Draft v${flowDraft.version}`)}
            </button>
          )}
          {!flowFallback && (
            <button type="button" disabled={busy} onClick={handleSave}>
              {bi('保存草案', 'Save Draft')}
            </button>
          )}
          <button type="button" className="subtle" disabled={busy} onClick={() => {invalidate();setEditorModal('form')}}>
            {bi('编辑需求与任务', 'Edit Tasks & Cases')}
          </button>
          <button type="button" className="subtle" disabled={busy} onClick={() => {invalidate();setEditorModal('json')}}>
            {bi('高级 JSON', 'Raw JSON')}
          </button>
          {!creating && (
            <>
              <button type="button" className="subtle" disabled={busy} onClick={handleFork}>
                {bi('另存为新草案', 'Fork New Draft')}
              </button>
              {!lockedRun && project.profile !== 'candidate' && (
                <div className="db-launch-actions">
                  <button type="button" disabled={busy||dirty} data-testid="draft.validate" onClick={handleValidate}>
                    {bi('校验并预览', 'Validate Plan')}
                  </button>
                  {sessionAvailable && <button type="button" className="primary" disabled={busy||dirty} onClick={handleStartSession}>
                    {bi('启动当前会话执行', 'Start Session Run')}
                  </button>}
                  {allowMerge && <div style={{display:'flex',alignItems:'center',gap:8,minWidth:0,flexWrap:'wrap'}}>
                    <StudioSwitch testId="draft.autoMerge" label={bi('授权本次 CLI 自动合入 PR','Authorize automatic PR merge for this CLI run')}
                      checked={validated.mergeConsent} disabled={busy}
                      onChange={mergeConsent=>setValidated({...validated,mergeConsent})}/>
                    <span>{bi('本次 CLI 自动合入 PR','Auto-merge this CLI run')}</span>
                  </div>}
                  {info?.execution!=='desktop' && <button type="button" className={sessionAvailable?'':'primary'} disabled={busy || !currentPlan} data-testid="draft.startCli" onClick={handleStartCli}>
                    {allowMerge&&validated.mergeConsent?bi('授权并启动 CLI','Authorize and start CLI'):bi('后台 CLI 开工', 'Start CLI Run')}
                  </button>}
                  {!sessionAvailable&&info?.workflowVersion===3&&info.execution!=='cli'&&<small className="wb-sub">多任务计划需独立派发。桌面会话请先选择单项。</small>}
                </div>
              )}
              <button type="button" className="subtle" onClick={() => deps.go('tests', project.id)}>
                {bi('去测试中心', 'Open in Tests')}
              </button>
            </>
          )}
        </div>

        {allowMerge&&<div className="wb-sub" aria-live="polite" style={{overflowWrap:'anywhere'}}>
          <strong data-testid="draft.mergeTarget">{validated.repository} → {validated.target}</strong>
          {' · '}{validated.mergeConsent
            ?bi('仅本次 CLI 运行在全部适用检查通过后可自动合入。会话执行不继承授权。','Only this CLI run may merge after all applicable checks pass. Session runs receive no authorization.')
            :bi('未授权自动合入。','Automatic merge is off.')}
        </div>}
        {statusLine && <div className="wb-sub" role="status">{statusLine}</div>}
      </div>

      <div className="db-pane-scroll">
        {!dirty&&validated?.sourceCards&&<div className="db-coverage" data-testid="plan.sources">
          <strong>派发前准备 · 源码与依赖</strong>
          {Object.entries(validated.sourceCards as Record<string,SourceCard>).map(([id,source])=>
            <SourceDetails key={id} source={source} title={draft.tasks?.find(t=>t.id===id)?.title||id}/>)}
        </div>}
        {!dirty&&validated?.testCoverage&&<CoverageView report={validated.testCoverage}/>}
        {!creating && <PlanDocuments plan={draft} version={draftVersion} />}
        {!lockedRun && !creating && (visibilityOnly > 0 || baseChanged) && (
          <div className="wb-summary-bar" role="note" data-testid="plan.preflight">
            <div>
              <strong>{bi('派发前核对', 'Before dispatch')}</strong>
              {baseChanged && <div>{bi('草案基线和绑定项目当前提交不同，请先核对已完成的改动。', 'The draft baseline differs from the bound project. Check existing changes before starting.')}
                {' '}{draft.baseSha?.slice(0, 8)} → {info?.baseSha?.slice(0, 8)}</div>}
              {visibilityOnly > 0 && <div>{bi(
                `${visibilityOnly} 条功能用例只检查可见性。请补充真实操作和结果断言，再用于交付验收。`,
                `${visibilityOnly} functional cases only check visibility. Add actions and outcome assertions before acceptance.`
              )}</div>}
            </div>
          </div>
        )}
        {lockedRun && (
          <div className="wb-summary-bar">
            <span>
              {lockedRun.simulation ? bi('演练快照仅供查看。','Read-only simulation.') : lockedDone
                ? bi('该版本已完成交付并归档，不再重复执行。如需继续迭代，请「另存为新草案」。', 'This revision is already settled. Fork a new draft for further changes.')
                : lockedRun.waitingForCandidate
                ? bi('开发已完成，等待提交绑定仓库中的候选版本。提交后才能开始验证，无需重复派发。', 'Development is complete. Submit a candidate from the bound repository to start verification. No new dispatch is needed.')
                : bi(`当前草案已有进行中的运行（${runDisplayStatus(lockedRun)}），已锁定派发避免重复执行。`, 'Active run in progress; execution locked to prevent duplicates.')}
            </span>
            <button
              type="button"
              className="primary"
              data-testid="pool.viewRun"
              onClick={() => {
                if (flowFallback?.run) {
                  setShowHistory(true);
                  return;
                }
                deps.store.state.planSelection = { kind: 'run', id: lockedRun.id };
                onReload();
              }}
            >
              {!flowFallback && !lockedRun.simulation && (lockedRun.phase === 'awaiting_acceptance' || lockedRun.phase === 'manual') ? t('home.goAccept') : t('home.viewRun')}
            </button>
          </div>
        )}

        {flowFallback?.run && showHistory && (
          <DetailModal open title={bi('运行记录','Run history')} onClose={()=>setShowHistory(false)}
            subtitle={`v${draftVersion} · ${labelPhase(flowFallback.run.phase)}`}>
            <div className="wb-col" data-testid="run.history">
              {flowFallback.tasks.map((task: any) => (
                <section className="wb-details" key={task.id}>
                  <strong>{task.title || task.id}</strong> · {labelUnitState(task.state || 'NOT_RUN')}
                  {task.cases.map((c: any) => <p key={c.id}>{labelCheck(c.check,info)} · {c.id} · {labelUnitState(c.status || 'NOT_RUN')}</p>)}
                </section>
              ))}
              {flowFallback.run.events.map((e: any, i: number) =>
                <small key={i}>{[e.at, e.kind, e.unit, e.caseId, e.status].filter(Boolean).join(' · ')}</small>)}
            </div>
          </DetailModal>
        )}
        {flowFallback?.run && (
          <div className="wb-summary-bar">
            <span>
              {[
                flowFallback.run.round && bi(`第 ${flowFallback.run.round} 轮`, `Round ${flowFallback.run.round}`),
                flowFallback.run.pr && bi(`已创建 PR #${flowFallback.run.pr}`, `Draft PR #${flowFallback.run.pr}`),
                flowFallback.run.local && bi('本地验收', 'Local'),
                labelPhase(flowFallback.run.phase)
              ].filter(Boolean).join(' · ')}
            </span>
          </div>
        )}

        {/* Uniform-height Task DAG Wave Grid */}
        <div className="db-dag-lanes">
          {waves.map((wave, waveIdx) => (
            <div key={waveIdx} className="db-dag-wave">
              <div className="db-dag-wave-head">
                <span className="db-badge purple">{`${bi('阶段波次', 'Wave')} ${waveIdx + 1}`}</span>
                <span>{wave.length > 1 ? bi(`${wave.length} 个可并行任务`, `${wave.length} parallel tasks`) : bi('单路任务', 'Sequential task')}</span>
              </div>
              <div className="db-dag-wave-grid">
                {wave.map((task) => {
                  const ft = flowTaskMap.get(task.id);
                  const skipped = task.execution?.mode === 'skip';
                  const agentName = task.agent || info?.defaultAgent;
                  const depNames = task.dependsOn?.length
                    ? task.dependsOn.map((id) => shortDepLabel(id, nameMap.get(id))).join('、')
                    : '';
                  return (
                    <div
                      key={task.id}
                      role="button"
                      tabIndex={0}
                      className={`db-dag-card wb-list-item ${skipped ? 'skipped' : ''}`}
                      onClick={() => setInspectTaskId(task.id)}
                      onKeyDown={(e) => {
                        if (e.target===e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          setInspectTaskId(task.id);
                        }
                      }}
                    >
                      <div className="db-dag-head">
                        <div className="db-dag-head-left">
                          <span className="db-id-tag">{task.id}</span>
                          {task.stage && <span className="db-badge blue">{task.stage==='component'?bi('组件','Component'):bi('集成','Integration')}</span>}
                          {ft?.state && (
                            <span className={`db-badge ${ft.state === 'PASS' ? 'green' : ft.state === 'FAIL' ? 'red' : 'purple'}`}>
                              {labelUnitState(ft.state)}
                            </span>
                          )}
                          {agentName && <span className="db-badge neutral">{agentName}</span>}
                          {!lockedRun && agentName===info?.defaultAgent && modelLabel('developer') &&
                            <small className="db-model-note">CLI · {modelLabel('developer')}</small>}
                        </div>
                        {!lockedRun && project.profile !== 'candidate' && (
                          <select
                            aria-label={bi('排期模式', 'Schedule mode')}
                            value={task.execution?.mode || 'auto'}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const mode = e.target.value;
                              updateDraft((next) => {
                                const found = next.tasks?.find((x) => x.id === task.id);
                                if (found) found.execution = { ...(found.execution || {}), mode };
                              });
                            }}
                          >
                            <option value="auto">{bi('自动执行', 'Auto')}</option>
                            <option value="manual">{bi('等我放行', 'Manual')}</option>
                            <option value="skip">{bi('本次跳过', 'Skip')}</option>
                          </select>
                        )}
                      </div>

                      <b className="db-dag-title db-clamp-2" title={task.title || task.id}>
                        {task.title || bi('未填写任务标题', 'Untitled task')}
                      </b>

                      <FileChips
                        paths={task.paths || []}
                        maxVisible={2}
                        emptyText={!flowFallback ? bi('未设置写范围路径', 'No paths configured') : undefined}
                      />

                      <div className="db-dep-bar">
                        <span>
                          {depNames ? `${bi('依赖 ', 'Depends: ')}${depNames}` : bi('无前置依赖', 'Independent')}
                        </span>
                        <div className="db-gate-pills">
                          {ft?.repairs ? (
                            <span className="db-badge amber">{bi(`自动打回 ${ft.repairs} 次`, `Auto repairs: ${ft.repairs}`)}</span>
                          ) : null}
                          {ft?.returned?.length ? (
                            <span className="db-badge red">{bi(`验收打回 ${ft.returned.join('、')}`, `Returned: ${ft.returned.join(', ')}`)}</span>
                          ) : null}
                          {ft?.cases?.map((c: any) => (
                            <span
                              key={c.id}
                              className={`db-badge ${c.status === 'PASS' ? 'green' : c.status === 'FAIL' ? 'red' : 'neutral'}`}
                            >
                              {[labelCheck(c.check, info), c.id, labelUnitState(c.status || 'NOT_RUN')].join(' · ')}
                            </span>
                          ))}
                          <span style={{ fontSize: 11, color: 'var(--db-blue-fg)' }}>{bi('详情 ›', 'Details ›')}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Task Detail Popup Modal */}
      {inspectedTask && (
        <DetailModal
          open={Boolean(inspectedTask)}
          onClose={() => setInspectTaskId(null)}
          title={`${inspectedTask.id} · ${inspectedTask.title || bi('未填写任务标题', 'Untitled task')}`}
          subtitle={inspectedTask.agent || info?.defaultAgent || ''}
          badge={
            <span className={`db-badge ${inspectedFlow?.state === 'PASS' ? 'green' : 'purple'}`}>
              {inspectedFlow?.state ? labelUnitState(inspectedFlow.state) : (inspectedTask.kind || 'task')}
            </span>
          }
        >
          <div className="wb-details">
            <strong style={{ fontSize: 13 }}>{bi('写入作用域路径', 'Allowed Write Paths')}</strong>
            <div style={{ marginTop: 8 }}>
              <FileChips
                paths={inspectedTask.paths || []}
                maxVisible={30}
                emptyText={bi('无显式路径限制', 'No explicit paths')}
              />
            </div>
          </div>

          <div className="wb-details">
            <strong style={{ fontSize: 13 }}>{bi('前置依赖', 'Dependencies')}</strong>
            <ul className="wb-step-list">
              {inspectedTask.dependsOn?.length ? (
                inspectedTask.dependsOn.map((depId) => (
                  <li key={depId}>{`${depId} · ${nameMap.get(depId) || ''}`}</li>
                ))
              ) : (
                <li>{bi('无前置依赖（首波次可并行执行）', 'No dependencies (first wave)')}</li>
              )}
            </ul>
          </div>

          {inspectedFlow?.cases?.length ? (
            <div className="wb-details">
              <strong style={{ fontSize: 13 }}>{bi('关联检查用例', 'Linked Check Cases')}</strong>
              <ul className="wb-step-list">
                {inspectedFlow.cases.map((c: any) => (
                  <li key={c.id}>{`${labelCheck(c.check, info)} · ${c.id} · ${labelUnitState(c.status || 'NOT_RUN')}`}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </DetailModal>
      )}

      {/* Structured Form / Raw JSON Editor Modal */}
      <DetailModal
        open={editorModal !== null}
        onClose={() => setEditorModal(null)}
        title={editorModal === 'json' ? bi('高级 · 编辑完整 JSON', 'Advanced · Edit Raw JSON') : bi('编辑需求、任务与验收用例', 'Edit Title, Tasks & Cases')}
        subtitle={draft.title || t('plan.noDraftTitle')}
        badge={<span className="db-badge blue">{creating ? bi('新建', 'New') : `v${draftVersion}`}</span>}
        footer={
          <>
            <button
              type="button"
              className="subtle"
              onClick={() => setEditorModal(editorModal === 'json' ? 'form' : 'json')}
            >
              {editorModal === 'json' ? bi('切回表单视图', 'Switch to Form') : bi('切换 JSON 视图', 'Switch to JSON')}
            </button>
            <button type="button" className="subtle" onClick={() => setEditorModal(null)}>
              {t('common.close')}
            </button>
            {!flowFallback && (
              <button type="button" className="primary" disabled={busy} onClick={handleSave}>
                {bi('保存草案', 'Save Draft')}
              </button>
            )}
          </>
        }
      >
        {editorModal === 'json' ? (
          <textarea
            rows={18}
            spellCheck={false}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
            value={rawJson}
            onChange={(e) => {
              setRawJson(e.target.value);
              setDirty(true);
              invalidate();
            }}
          />
        ) : (
          <div className="wb-form">
            <label>
              {bi('需求名称', 'Title')}
              <input
                value={draft.title || ''}
                placeholder={bi('需求名称，例如：统一工作台重构', 'Draft title')}
                onChange={(e) => {
                  const title = e.target.value;
                  updateDraft((next) => { next.title = title; });
                }}
              />
            </label>
            {(draft.tasks || []).map((task) => (
              <div key={task.id} className="wb-details">
                <small className="wb-sub">{`${bi('任务 · ', 'Task · ')}${task.id}`}</small>
                <div className="wb-form" style={{ marginTop: 6 }}>
                  <input
                    value={task.title || ''}
                    placeholder={bi('任务内容', 'Task title')}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateDraft((next) => {
                        const found = next.tasks?.find((x) => x.id === task.id);
                        if (found) found.title = val;
                      });
                    }}
                  />
                  <label>{bi('任务阶段','Stage')}
                    <select value={task.stage||''} onChange={e=>{
                      const stage=e.target.value as DraftTask['stage'];
                      updateDraft(next=>{
                        const found=next.tasks?.find(x=>x.id===task.id);
                        if(!found)return;
                        if(stage)found.stage=stage;
                        else delete found.stage;
                        if(stage!=='integration')delete found.componentsFrom;
                        for(const other of next.tasks||[]){
                          if(other.stage!=='integration')continue;
                          const components=(next.tasks||[]).filter(t=>t.stage==='component');
                          const selected=components.filter(t=>other.dependsOn?.includes(t.id)||other.componentsFrom?.includes(t.id));
                          other.componentsFrom=selected.map(t=>t.id);
                        }
                      });
                    }}>
                      <option value="">{bi('常规开发','Development')}</option>
                      <option value="component">{bi('独立组件','Component')}</option>
                      <option value="integration">{bi('业务集成','Integration')}</option>
                    </select>
                  </label>
                  {(draft.tasks||[]).length>1 && <div className="db-task-links">
                    <small>{bi('前置任务','Dependencies')}</small>
                    {draft.tasks?.filter(x=>x.id!==task.id).map(dep=>{
                      const component=task.stage==='integration'&&dep.stage==='component';
                      return <label key={dep.id} title={dep.title}>
                        <input type="checkbox" checked={task.dependsOn?.includes(dep.id)||false} onChange={e=>{
                          const checked=e.target.checked;
                          updateDraft(next=>{
                            const found=next.tasks?.find(x=>x.id===task.id);
                            if(!found)return;
                            const toggle=(ids:string[]=[])=>checked?[...new Set([...ids,dep.id])]:ids.filter(id=>id!==dep.id);
                            found.dependsOn=toggle(found.dependsOn);
                            if(component)found.componentsFrom=toggle(found.componentsFrom);
                          });
                        }}/>{dep.id}{component?bi(' · 组件',' · Component'):''}
                      </label>;
                    })}
                  </div>}
                  <label>{bi('允许修改的路径 · 每行一项','Allowed paths · one per line')}
                  <textarea
                    rows={Math.max(2,Math.min(4,task.paths?.length||0))}
                    defaultValue={(task.paths || []).join('\n')}
                    placeholder={bi('项目相对路径，支持换行或逗号分隔','Repo-relative paths, separated by newlines or commas')}
                    onChange={(e) => {
                      const paths = e.target.value.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
                      updateDraft((next) => {
                        const found = next.tasks?.find((x) => x.id === task.id);
                        if (found) found.paths = paths;
                      });
                    }}
                  /></label>
                </div>
              </div>
            ))}
            {(draft.cases || []).map((c) => (
              <div key={c.id} className="wb-details">
                <small className="wb-sub">{`${bi('用例 · ', 'Case · ')}${c.id}`}</small>
                <input
                  style={{ marginTop: 6, width: '100%' }}
                  value={c.expected || ''}
                  placeholder={bi('验收预期结果', 'Expected outcome')}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateDraft((next) => {
                      const found = next.cases?.find((x) => x.id === c.id);
                      if (found) found.expected = val;
                    });
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </DetailModal>
    </section>
  );
};
