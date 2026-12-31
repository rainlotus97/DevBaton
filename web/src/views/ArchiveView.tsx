import {studioCall} from '../components/QuickDiscussion';
import {requestJson} from '../lib/api';
import React, { useEffect, useMemo, useState } from 'react';
import type { BadgeTone, Project, RunDetail, RunSummary, TaskRecord, WorkbenchViewDeps } from '../types';
import { bi, fmtTokens, formatDate, formatStamp, labelProgress, runDisplayStatus, t } from '../lib/i18n';
import { formatCompactDate, SidebarItemCard } from '../components/CardPrimitives';
import { LoadingBar, PageLoading } from '../components/DetailModal';

interface ArchiveViewProps {
  project: Project | null;
  deps: WorkbenchViewDeps;
  renderNonce: number;
  langVersion: number;
}

interface ArchiveEntry {
  type: 'ticket' | 'run';
  id: string;
  title: string;
  tone: BadgeTone;
  statusLabel: string;
  versionLabel?: string;
  timestamp?: string;
}

export const ArchiveView: React.FC<ArchiveViewProps> = ({ project, deps, renderNonce, langVersion: _lang }) => {
  const [loading, setLoading] = useState(true);
  const [loadedProjectId, setLoadedProjectId] = useState('');
  const [error, setError] = useState('');
  const [archive,setArchive]=useState<{owner:string;hidden:string[]}>();
  const [removing,setRemoving]=useState(false);
  const [tickets, setTickets] = useState<TaskRecord[]>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);

  const filter = deps.store.state.archiveFilter;
  const [kindFilter, setKindFilter] = useState<string>(filter.kind || 'all');
  const [statusFilter, setStatusFilter] = useState<string>(filter.status || '');
  const [query, setQuery] = useState<string>(filter.query || '');
  const [selected, setSelected] = useState<{ type: string; id: string } | null>(filter.selected || null);

  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [ticketDetail, setTicketDetail] = useState<TaskRecord | null>(null);
  const [runDetail, setRunDetail] = useState<RunDetail | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [nextStatus, setNextStatus] = useState('open');
  const [noteInput, setNoteInput] = useState('');
  const [saveMsg, setSaveMsg] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!project || !project.online) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    if (loadedProjectId !== project.id) {
      setLoadedProjectId('');
    }
    setLoading(true);
    setError('');

    const inbox = project.profile === 'inbox';
    if(loadedProjectId!==project.id){setArchive(undefined);setTicketDetail(null);setRunDetail(null);}
    Promise.all([
      deps.call('task', { projectId: project.id, action: 'list', limit: 100 }).catch(() => ({ items: [] })),
      inbox ? Promise.resolve({ runs: [] }) : deps.wf.invoke(project.id, 'list_runs').catch(() => ({ runs: [] }))
      ,requestJson<{owner:string;hidden:string[]}>('/archive-visibility',{projectId:project.id,action:'list'}).catch(()=>undefined)
    ]).then(([ticketRes, runRes, visibility]) => {
      if (cancelled) return;
      setArchive(visibility);
      setTickets(ticketRes.items || []);
      setRuns((runRes.runs || []).filter((r: RunSummary) => !r.testOnly && r.profile !== 'candidate' && r.phase === 'complete'));
      setLoadedProjectId(project.id);
      setLoading(false);
    }).catch((e) => {
      if (!cancelled) {
        setError(e instanceof Error ? e.message : 'Failed to load archive');
        setLoading(false);
      }
    });

    return () => { cancelled = true; };
  }, [project?.id, project?.online, project?.profile, deps, renderNonce, reloadNonce]);

  const entries: ArchiveEntry[] = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: ArchiveEntry[] = [];
    if (kindFilter !== 'runs') {
      for (const item of tickets) {
        if (statusFilter && item.status !== statusFilter) continue;
        if (q && !`${item.title || ''} ${item.taskId}`.toLowerCase().includes(q)) continue;
        const st = labelProgress(item.status);
        list.push({
          type: 'ticket',
          id: item.taskId,
          title: item.title || item.taskId,
          statusLabel: st,
          tone: item.status === 'done' ? 'green' : item.status === 'verify' ? 'amber' : 'blue',
          versionLabel: item.taskId,
          timestamp: formatCompactDate(item.createdAt, item.updatedAt)
        });
      }
    }
    if (kindFilter !== 'tickets') {
      for (const r of runs) {
        if (statusFilter && statusFilter !== 'done') continue;
        if (q && !`${r.title || ''} ${r.id}`.toLowerCase().includes(q)) continue;
        const st = runDisplayStatus(r);
        list.push({
          type: 'run',
          id: r.id,
          title: r.title || r.id,
          statusLabel: st,
          tone: r.closed ? 'neutral' : 'green',
          versionLabel: r.draftVersion ? `v${r.draftVersion}` : undefined,
          timestamp: formatCompactDate(r.createdAt, r.updatedAt)
        });
      }
    }
    const hidden=new Set(archive?.hidden);
    return list.filter(r=>!hidden.has(r.type+':'+r.id));
  }, [tickets, runs, kindFilter, statusFilter, query,archive]);

  const activeEntry = useMemo(() => {
    if (!entries.length) return null;
    return entries.find((e) => e.type === selected?.type && e.id === selected?.id) || entries[0];
  }, [entries, selected]);

  useEffect(() => {
    if (!project || !activeEntry) {
      setTicketDetail(null);
      setRunDetail(null);
      return;
    }
    filter.selected = { type: activeEntry.type, id: activeEntry.id };
    let cancelled = false;
    setTicketDetail(null);
    setRunDetail(null);
    setDetailLoading(true);
    setDetailError('');
    setSaveMsg('');
    setNoteInput('');

    (async () => {
      try {
        if (activeEntry.type === 'ticket') {
          const detail: TaskRecord = await deps.call('task', {
            projectId: project.id,
            action: 'get',
            taskId: activeEntry.id
          });
          if (cancelled) return;
          setTicketDetail(detail);
          setRunDetail(null);
          setNextStatus(detail.status);
        } else {
          const detail: RunDetail = await deps.wf.invoke(project.id, 'run_status', { runId: activeEntry.id });
          if (cancelled) return;
          setRunDetail(detail);
          setTicketDetail(null);
        }
        setDetailLoading(false);
      } catch (e) {
        if (!cancelled) {
          setDetailError(e instanceof Error ? e.message : 'Failed to load detail');
          setDetailLoading(false);
        }
      }
    })();

    return () => { cancelled = true; };
  }, [project?.id, activeEntry?.type, activeEntry?.id, reloadNonce]);

  if (!project || !project.online) return <div className="wb-empty db-fade-in">{t('home.offline')}</div>;
  if (loadedProjectId !== project.id && loading) return <PageLoading />;
  if (error && loadedProjectId !== project.id) return <div className="wb-empty">{error}</div>;

  async function visibility(action:'hide'|'restore',item:string){
    if(!project || !archive || removing)return;
    const [type,key]=item.split(':');
    setRemoving(true);setError('');
    try{
      const next=await requestJson<typeof archive>('/archive-visibility',{projectId:project.id,owner:archive.owner,action,type,key});
      setArchive(prev=>prev?.owner===next.owner ? next : prev);
    }catch(e){setError(String(e));}finally{setRemoving(false);}
  }
  const hidden=archive?.hidden||[];
  const nameOf=(key:string)=>runs.find(r=>'run:'+r.id===key)?.title||tickets.find(t=>'ticket:'+t.taskId===key)?.title||key;
  const inbox = project.profile === 'inbox';
  const kindTabs = inbox
    ? [['tickets', t('archive.tickets')]]
    : [['all', t('archive.all')], ['tickets', t('archive.tickets')], ['runs', t('archive.runs')]];
  const currentKind = kindTabs.some(([k]) => k === kindFilter) ? kindFilter : kindTabs[0][0];

  const kindLabels: Record<string, string> = {
    task: bi('任务', 'Task'),
    ui: bi('UI 改动', 'UI Change'),
    bug: bi('Bug 修复', 'Bug Fix'),
    tech: bi('技术改动', 'Tech')
  };

  const reported = runs.filter(r=>r.tokens);
  const sumUsage=(rows:RunSummary[])=>rows.reduce((sum,r)=>sum+(r.tokens?.total??0),0).toLocaleString();
  const recent=reported.filter(r=>Date.parse(r.updatedAt||r.createdAt||'')>=Date.now()-7*86400000);
  const handleSaveTicket = async () => {
    if (!ticketDetail) return;
    const msg = noteInput.trim();
    if (!msg && (nextStatus === 'done' || nextStatus === ticketDetail.status)) {
      setSaveMsg(
        nextStatus === 'done'
          ? bi('完成任务需填写验收结果。', 'Acceptance note required when marking Done.')
          : bi('请填写反馈或更改状态。', 'Enter a note or change status.')
      );
      return;
    }
    setSaving(true);
    setSaveMsg(bi('保存中…', 'Saving…'));
    try {
      await deps.call('task', {
        projectId: project.id,
        action: 'update',
        taskId: ticketDetail.taskId,
        version: ticketDetail.version,
        status: nextStatus,
        message: msg
      });
      setReloadNonce((n) => n + 1);
    } catch (e) {
      setSaveMsg(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyTicket = async () => {
    if (!ticketDetail) return;
    const text =
      '请用 DevBaton task 获取 ' +
      JSON.stringify({ projectId: project.id, action: 'get', taskId: ticketDetail.taskId }) +
      ` 的最新记录（当前 v${ticketDetail.version}），核对进度与验收反馈后继续处理。未经确认暂不开工或发布。`;
    try {
      await navigator.clipboard.writeText(text);
      setSaveMsg(bi('已复制到剪贴板。', 'Copied to clipboard.'));
    } catch {
      setSaveMsg(text);
    }
  };

  return (
    <div className="db-page-fill db-fade-in">
      <LoadingBar active={loading || detailLoading} />
      <div className="wb-split">
        <section className="wb-card db-pane-card" style={{ padding: '16px' }}>
          <div className="wb-tabs" style={{ flex: 'none' }}>
            {kindTabs.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={currentKind === key}
                onClick={() => {
                  filter.kind = key;
                  setKindFilter(key);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {archive && <div className="wb-actions">
            <small>{bi('可见记录','Visible')} · <b aria-busy={removing} data-testid="archive.fixture.count">{entries.length}</b></small>
            {hidden.length>0 && <details><summary>{bi('已移除','Removed')} · {hidden.length}</summary>
              {hidden.map((key,index)=><div key={key}>{nameOf(key)} <button disabled={removing} type="button"
                onClick={()=>visibility('restore',key)}>{bi('恢复','Restore')}</button></div>)}</details>}
            {!!hidden.length && <button className="subtle" data-testid="archive.restore" type="button" disabled={removing}
              onClick={()=>visibility('restore',hidden[0])}>{bi('撤销最近移除','Undo removal')}</button>}
          </div>}
          {error && <small role="alert">{error}</small>}
          {!inbox && runs.length>0 && <details className="db-usage-history">
            <summary>{bi('项目 Token','Project tokens')} · {reported.length?sumUsage(reported):bi('未报告','Unknown')}</summary>
            <p>{bi('已报告的运行','Runs with data')} {reported.length} / {runs.length}</p>
            <p>{bi('近 7 天更新的运行','Runs updated in 7 days')} · {recent.length?sumUsage(recent):'—'}</p>
            {reported.map(r=><button type="button" className="subtle" key={r.id} onClick={()=>{
              deps.store.state.planSelection={kind:'run',id:r.id};
              deps.go('plan',project.id);
            }}><span>{r.title||r.id}</span><b>{r.tokens?.total.toLocaleString()}</b></button>)}
          </details>}
          <input
            type="search"
            style={{ flex: 'none' }}
            placeholder={t('archive.searchPlaceholder')}
            value={query}
            onChange={(e) => {
              filter.query = e.target.value;
              setQuery(e.target.value);
            }}
          />

          {currentKind !== 'runs' && (
            <select
              style={{ flex: 'none' }}
              value={statusFilter}
              onChange={(e) => {
                filter.status = e.target.value;
                setStatusFilter(e.target.value);
              }}
            >
              <option value="">{bi('全部状态', 'All Statuses')}</option>
              {['open', 'doing', 'verify', 'done'].map((s) => (
                <option key={s} value={s}>{labelProgress(s)}</option>
              ))}
            </select>
          )}

          <div className="db-pane-scroll">
            <div className="wb-list">
              {!entries.length ? (
                <p className="wb-sub">{t('archive.empty')}</p>
              ) : (
                entries.map((entry) => (
                  <SidebarItemCard
                    key={`${entry.type}:${entry.id}`}
                    title={entry.title}
                    statusLabel={entry.statusLabel}
                    statusTone={entry.tone}
                    versionLabel={entry.versionLabel}
                    timestamp={entry.timestamp}
                    dataKey={`${entry.type}:${entry.id}`}
                    active={Boolean(activeEntry?.type === entry.type && activeEntry?.id === entry.id)}
                    onClick={() => setSelected({ type: entry.type, id: entry.id })}
                  />
                ))
              )}
            </div>
          </div>
        </section>

        <section className="wb-card db-pane-card">
          <div className="db-pane-scroll">
            {activeEntry && archive && !detailLoading && (runDetail?.phase==='complete'||ticketDetail?.status==='done') &&
              <div className="wb-actions"><button type="button" data-testid="archive.fixture.hide" disabled={removing}
                onClick={()=>visibility('hide',activeEntry.type+':'+activeEntry.id)}>{bi('从归档列表移除','Remove from archive')}</button>
                <small>{bi('保留历史证据，可恢复。','Keeps evidence. Reversible.')}</small></div>}
            {!activeEntry ? (
              <p className="wb-sub">{t('archive.selectPrompt')}</p>
            ) : detailLoading && !ticketDetail && !runDetail ? (
              <PageLoading />
            ) : detailError ? (
              <p className="wb-sub">{detailError}</p>
            ) : runDetail ? (
              <div className="wb-col">
                <div className="wb-card-head">
                  <h2>{runDetail.title || runDetail.id}</h2>
                  <span className={`db-badge ${runDetail.closed ? 'neutral' : 'green'}`}>
                    {runDisplayStatus(runDetail)}
                  </span>
                </div>
                <small className="wb-sub">
                  {[
                    runDetail.draftVersion && `v${runDetail.draftVersion}`,
                    runDetail.candidateSha?.slice(0, 10),
                    formatStamp(runDetail.createdAt, runDetail.updatedAt)
                  ].filter(Boolean).join(' · ')}
                </small>
                {(runDetail.pr?.url || runDetail.decision) && (
                  <p className="wb-sub">
                    {runDetail.pr?.number
                      ? 'PR #'+runDetail.pr.number
                      : runDetail.decision?.action === 'closed'
                        ? bi('已终止归档', 'Closed without release')
                        : bi('已验收并保留本地提交', 'Accepted locally')}
                  </p>
                )}
                {['merged','already-merged'].includes(runDetail.mergeResult?.status||'')&&
                  <ArchiveProof key={project.id+runDetail.id} projectId={project.id} runId={runDetail.id}/>}
                {runDetail.tokenSummary?.total?.hasUsage && (
                  <small className="wb-sub">
                    {`${bi('Token 消耗：', 'Tokens: ')}${fmtTokens(runDetail.tokenSummary.total.total)} (${fmtTokens(runDetail.tokenSummary.total.input)} in / ${fmtTokens(runDetail.tokenSummary.total.output)} out)`}
                  </small>
                )}
                <div className="wb-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      deps.store.state.planSelection = { kind: 'run', id: runDetail.id };
                      deps.go('plan', project.id);
                    }}
                  >
                    {bi('在任务编排中查看完整证据 →', 'Open Full Evidence in Planning →')}
                  </button>
                </div>
              </div>
            ) : ticketDetail ? (
              <div className="wb-col">
                <div className="wb-card-head">
                  <h2>{ticketDetail.title || ticketDetail.taskId}</h2>
                  <span className={`db-badge ${ticketDetail.status === 'done' ? 'green' : ticketDetail.status === 'verify' ? 'amber' : 'blue'}`}>
                    {labelProgress(ticketDetail.status)}
                  </span>
                </div>
                <small className="wb-sub">
                  {[
                    ticketDetail.taskId,
                    `v${ticketDetail.version}`,
                    kindLabels[ticketDetail.kind || ''] || ticketDetail.kind,
                    formatStamp(ticketDetail.createdAt, ticketDetail.updatedAt)
                  ].filter(Boolean).join(' · ')}
                </small>
                {(() => {
                  const parts = [
                    ticketDetail.briefId && `${bi('需求 v', 'Brief v')}${ticketDetail.briefVersion} · ${ticketDetail.briefId}`,
                    ticketDetail.dependsOn?.length && `${bi('前置任务：', 'Depends on: ')}${ticketDetail.dependsOn.join('、')}`,
                    ticketDetail.note && ticketDetail.note !== ticketDetail.title && ticketDetail.note,
                    ticketDetail.expected && `${bi('预期结果\n', 'Expected\n')}${ticketDetail.expected}`,
                    ticketDetail.designs?.length && `${bi('关联设计稿：', 'Designs: ')}${ticketDetail.designs.map((d) => d.name || d.id).join('、')}`,
                    ticketDetail.draftId && `${bi('关联草案：', 'Draft: ')}${ticketDetail.draftId}`
                  ].filter(Boolean);
                  return parts.length ? <pre className="wb-pre">{parts.join('\n\n')}</pre> : null;
                })()}
                <div className="wb-form">
                  <textarea
                    rows={2}
                    placeholder={bi('补充进展、反馈或验收结果', 'Add progress, feedback, or acceptance notes')}
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                  />
                  <div className="wb-actions">
                    <select value={nextStatus} onChange={(e) => setNextStatus(e.target.value)}>
                      {['open', 'doing', 'verify', 'done'].map((s) => (
                        <option key={s} value={s}>{labelProgress(s)}</option>
                      ))}
                    </select>
                    <button type="button" className="primary" disabled={saving} onClick={handleSaveTicket}>
                      {bi('保存更新', 'Save Update')}
                    </button>
                    <button type="button" className="subtle" onClick={handleCopyTicket}>
                      {bi('复制交接指令', 'Copy Handoff Prompt')}
                    </button>
                  </div>
                  {saveMsg && <small className="wb-sub">{saveMsg}</small>}
                </div>

                {ticketDetail.history && ticketDetail.history.length > 0 && (
                  <details className="wb-details" open>
                    <summary>{`${bi('变更记录 · ', 'History · ')}${ticketDetail.history.length}`}</summary>
                    <ol id="taskHistory">
                      {[...ticketDetail.history].reverse().map((entry, idx) => (
                        <li key={idx}>
                          <small>
                            {[`v${entry.version}`, labelProgress(entry.status), formatDate(entry.at)].filter(Boolean).join(' · ')}
                          </small>
                          {(entry.message || entry.action === 'create' || entry.draftId) && (
                            <div>
                              {[
                                entry.message || (entry.action === 'create' ? bi('创建任务', 'Created') : ''),
                                entry.draftId && `${bi('关联草案 · ', 'Draft · ')}${entry.draftId}`
                              ].filter(Boolean).join('\n')}
                            </div>
                          )}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
};


type Proof={taskId:string;receipt:string;actor:string;at:string;round:number;commit:string;digest:string;build:string};
function ArchiveProof({projectId,runId}:{projectId:string;runId:string}){
  const [items,show]=useState<Proof[]>([]);
  const [status,report]=useState('');
  const [selected,pick]=useState<Proof>();
  const [expanded,open]=useState(false);
  useEffect(()=>{
    let current=true;
    studioCall<Proof[]>(projectId,'accept.history',{runId}).then(rows=>{
      if(current){show(rows);report(rows.length?'':'尚无人工终验记录')}
    }).catch(()=>{if(current)report('终验服务未连接')});
    return ()=>{current=false};
  },[projectId,runId]);
  return <div className="wb-col">
    {status&&<small>{status}</small>}
    {items.map(item=><button key={item.receipt+item.taskId} data-testid={items.length===1?'archive.open':'archive.open.'+item.taskId}
      onClick={()=>{pick(item);open(true)}}>{item.taskId} · 第 {item.round} 轮 · 构建 {item.build}</button>)}
    {expanded&&selected&&<section style={{overflowWrap:'anywhere'}}>
      <strong data-testid="archive.state">已归档</strong> · 构建 <span data-testid="archive.build">{selected.build}</span>
      <p>{selected.actor} · {formatDate(selected.at)}</p>
      <p>合入提交 {selected.commit}</p><p>制品 SHA-256 {selected.digest}</p>
      <button onClick={()=>open(false)}>收起</button>
    </section>}
  </div>;
}
