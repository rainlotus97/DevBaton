import {coverage,checkDepth,stepName,describe} from '../lib/description';
import {verifiedEvidence} from '../components/StageDetails';
import { TestAssets } from '../components/TestAssets';
import React, { useEffect, useMemo, useState } from 'react';
import type {
  CaseVerdict,
  DraftCase,
  DraftDoc,
  DraftSummary,
  Project,
  ProjectInfo,
  RunDetail,
  RunSummary,
  WorkbenchViewDeps
} from '../types';
import { platformBadge } from '../types';
import { downloadBase64File, requestJson } from '../lib/api';
import { bi, formatStamp, labelCheck, labelUnitState, runDisplayStatus, t } from '../lib/i18n';
import {createPortal} from 'react-dom';
import {studioCall} from '../components/QuickDiscussion';
import { DetailModal, LoadingBar, PageLoading } from '../components/DetailModal';
import { TestEvidence } from '../components/TestEvidence';

interface TestsViewProps {
  project: Project | null;
  deps: WorkbenchViewDeps;
  renderNonce: number;
  langVersion: number;
}

interface TestsState {
  projectId: string;
  info: ProjectInfo | null;
  drafts: DraftSummary[];
  runs: RunSummary[];
}

// Rechecks update an existing delivery. Creation order alone can select
// diagnostics from an older commit or a different draft.
function latestForDraft(runs: RunSummary[], draftId: string, version?: number, head?:string) {
  // Archiving a superseded diagnostic also changes updatedAt. Keep it in history only.
  return runs.filter(r => !r.closed && !r.simulation && r.draftId === draftId && r.draftVersion === version)
    .sort((a,b) => Number(!!head && b.candidateSha===head) - Number(!!head && a.candidateSha===head) ||
      (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''))[0];
}

type Trial={key:string;requests:number;persisted:number;sameId?:boolean;id?:string|number};
type Platforms={mac:boolean;windows:boolean;complete:boolean;
  bridge?:{mac:boolean;windows:boolean;sha:string;url:string}};
function ProjectChecks({project}:{project:Project}){
  const [panel,open]=useState<'api'|'platform'>();
  const [trial,setTrial]=useState<Trial>(),[first,setFirst]=useState<Trial['id']>();
  const [proof,setProof]=useState<Platforms>();
  const [busy,setBusy]=useState(false),[error,fail]=useState('');
  const ticket=React.useRef(0);
  function close(){
    ticket.current++;open(undefined);setBusy(false);fail('');setTrial(undefined);setFirst(undefined);setProof(undefined);
  }
  async function load(action:'trial.api'|'api.send'|'api.retry'|'coverage.audit'){
    if(busy)return;
    const seq=++ticket.current;
    const audit=action==='coverage.audit';
    open(audit?'platform':'api');setBusy(true);fail('');
    try{
      if(audit){
        setProof(undefined);
        const result=await studioCall<Platforms>(project.id,action);
        if(seq===ticket.current)setProof(result);
      }else{
        if(!project.preview)return;
        const result=await studioCall<Trial>(project.id,action,trial?{key:trial.key}:{});
        if(seq!==ticket.current)return;
        if(!result.key||trial&&trial.key!==result.key||!Number.isSafeInteger(result.requests)||!Number.isSafeInteger(result.persisted)||
          (trial&&result.id==null))throw Error(bi('接口回执不匹配','Unexpected API receipt'));
        if(action==='api.send')setFirst(result.id);
        setTrial(result);
      }
    }catch(e){if(seq===ticket.current)fail(e instanceof Error?e.message:bi('核对失败','Check failed'))}
    finally{if(seq===ticket.current)setBusy(false)}
  }
  const complete=proof?.mac===true&&proof.windows===true&&proof.complete===true;
  const state=(verified:boolean)=>verified===true?bi('通过','Passed'):bi('未验证','Unverified');
  const platform=bi('平台凭证','Platform evidence'),api=bi('接口对照','API control');
  return <>
    {project.preview&&<button type="button" data-testid="trial.api" onClick={()=>load('trial.api')}>{api}</button>}
    <button type="button" data-testid="coverage.audit"
      title={bi('核对本机凭证及已配置仓库的 GitHub Actions 记录','Check local receipts and GitHub Actions for the configured repository')}
      onClick={()=>load('coverage.audit')}>{platform}</button>
    {panel&&createPortal(<DetailModal open onClose={close} subtitle={project.id} title={panel==='api'?api:platform} footer={<>
      <button type="button" onClick={close}>{bi('关闭','Close')}</button>
      {panel==='api'&&trial&&<>
        <button type="button" data-testid="api.send" disabled={busy||first!=null} onClick={()=>load('api.send')}>{bi('首次提交','Submit')}</button>
        <button type="button" data-testid="api.retry" disabled={busy||first==null} onClick={()=>load('api.retry')}>{bi('同键重试','Retry with same key')}</button>
      </>}
      {panel==='platform'&&<button type="button" data-testid="release.complete" disabled={!complete||busy} onClick={close}>
        {bi('完成核对','Finish verification')}</button>}
    </>}>
      <LoadingBar active={busy}/>
      {error&&<p role="alert">{error}</p>}
      {panel==='api'&&trial&&<>
        <p>{bi('在隔离项目中用同一键重复创建，核对请求次数、写入数量与返回编号。','Repeat a create request using the same key in this isolated project.')}</p>
        <div className="wb-summary-bar">
          {bi('请求','Requests')} <strong data-testid="api.requests">{trial.requests}</strong>
          {bi('写入','Persisted')} <strong data-testid="api.persisted">{trial.persisted}</strong>
          {bi('编号一致','Same ID')} <strong data-testid="api.sameId">{trial.requests<2||first==null?'—':
            trial.sameId===true&&first===trial.id?bi('是','Yes'):bi('否','No')}</strong>
        </div>
        {first!=null&&<p className="wb-sub" style={{overflowWrap:'anywhere'}}>{bi('首次编号','First ID')} · {first}
          {trial.requests>1&&<>　{bi('重试编号','Retry ID')} · {trial.id}</>}</p>}
        <p className="wb-sub">{bi('视觉差异','Visual comparison')} · <span data-testid="checks.visual">{bi('不适用','Not applicable')}</span>
          {bi('。本次仅验证接口写入。',' · API persistence only.')}</p>
      </>}
      {panel==='platform'&&proof&&<>
        <strong>{bi('项目桥接与 Chromium','Project bridge and Chromium')}</strong>
        {proof.bridge?<div className="wb-summary-bar">
          macOS <strong data-testid="bridge.mac">{state(proof.bridge.mac)}</strong>
          Windows <strong data-testid="bridge.windows">{state(proof.bridge.windows)}</strong>
          <a href={proof.bridge.url} target="_blank" rel="noopener noreferrer">
            GitHub Actions · {proof.bridge.sha.slice(0,8)}
          </a>
        </div>:<p className="wb-sub">{bi('当前提交没有可核实的集成记录。','No verifiable integration record for this commit.')}</p>}
        <p className="wb-sub">{bi('集成测试仅覆盖部分功能，未测试原生窗口、安装或签名。','Integration tests exclude native windows, installation and signing.')}</p>
        <strong>{bi('原生桌面验收','Native desktop verification')}</strong>
        <div className="wb-summary-bar">macOS <strong data-testid="platform.mac">{state(proof.mac)}</strong>
          Windows <strong data-testid="platform.windows">{state(proof.windows)}</strong></div>
        {!complete&&<p className="wb-sub">{bi('双平台证据尚不完整，暂不能完成核对。','Both platform receipts are required.')}</p>}
      </>}
    </DetailModal>,document.body)}
  </>;
}

export const TestsView: React.FC<TestsViewProps> = ({ project, deps, renderNonce, langVersion: _lang }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [snapshot, setSnapshot] = useState<TestsState | null>(null);
  const [selectedDraftId, setSelectedDraftId] = useState('');

  const [loadedDraft,setLoadedDraft]=useState('');
  const selection=project?.id+'/'+selectedDraftId;
  const selectionRef=React.useRef(selection);
  selectionRef.current=selection;
  const [draftDoc, setDraftDoc] = useState<DraftDoc | null>(null);
  const [draftVersion, setDraftVersion] = useState<number>(1);
  const [verdicts, setVerdicts] = useState<Record<string, CaseVerdict>>({});
  const [replay,setReplay]=useState<{run:string;check:string;id:string}>();
  const [runDetail, setRunDetail] = useState<RunDetail | null>(null);
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const [selectedStatuses, setSelectedStatuses] = useState<Record<string, string>>({});
  const [rowMessages, setRowMessages] = useState<Record<string, string>>({});
  const [savingRow, setSavingRow] = useState<Record<string, boolean>>({});
  const [statusMsg, setStatusMsg] = useState('');
  const [runningHead, setRunningHead] = useState(false);

  useEffect(() => {
    const { $, wf } = deps;
    const testKit = $('testKit');
    const deliveryScope = $('deliveryScope');
    const deliveryRefresh = $('deliveryRefresh');
    const connection = $('connection');

    if (testKit) testKit.hidden = false;
    if (deliveryScope) deliveryScope.hidden = !project;
    if (deliveryRefresh) deliveryRefresh.onclick = () => $('refresh')?.click();

    if (!project) {
      setLoading(false);
      setSnapshot(null);
      return;
    }

    const inbox = project.profile === 'inbox';
    if (connection) {
      connection.textContent = project.example
        ? t('project.demo')
        : !project.online
          ? t('project.offline')
          : inbox
            ? t('project.inbox')
            : project.profile === 'candidate'
              ? t('project.candidate')
              : t('project.connected');
    }

    if (!project.online) {
      setLoading(false);
      setSnapshot(null);
      return;
    }

    let cancelled = false;
    if (snapshot && snapshot.projectId !== project.id) {
      setSnapshot(null);
    }
    setLoading(true);
    setError('');
    setStatusMsg('');

    (async () => {
      try {
        const snap = inbox
          ? { info: null, drafts: [], runs: [] }
          : await wf.snapshot(project.id, { includeBriefs: false });
        if (cancelled) return;
        const drafts: DraftSummary[] = snap.drafts || [];
        setSnapshot({ projectId: project.id, info: snap.info, drafts, runs: snap.runs || [] });
        setSelectedDraftId((prev) => (prev && drafts.some((d) => d.id === prev) ? prev : drafts[0]?.id || ''));
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load tests');
          setLoading(false);
        }
      }
    })();

    return () => { cancelled = true; };
  }, [project?.id, project?.online, project?.profile, deps, renderNonce]);

  useEffect(() => {
    if (!project || !snapshot || snapshot.projectId !== project.id || !selectedDraftId) {
      setLoadedDraft('');
      setDraftDoc(null);
      setVerdicts({});
      setRunDetail(null);
      return;
    }
    let cancelled = false;
    setStatusMsg('');
    setRowMessages({});
    const { wf } = deps;
    const meta = snapshot.drafts.find((d) => d.id === selectedDraftId);

    (async () => {
      const [full, stored] = await Promise.all([
        wf.invoke(project.id, 'get_draft', { draftId: selectedDraftId }).catch(async () => {
          try {
            const flow = await requestJson<any>('/delivery-flow', {
              projectId: project.id,
              draftId: selectedDraftId,
              version: meta?.version || 1
            });
            return {
              draftId: selectedDraftId,
              draftVersion: meta?.version || 1,
              draft: {
                title: meta?.title || selectedDraftId,
                tasks: (flow.tasks || []).map((x: any) => ({ id: x.id, title: x.title })),
                cases: (flow.tasks || []).flatMap((x: any) => (x.cases || []).map((c: any) => ({ ...c, owner: x.id })))
              }
            };
          } catch {
            return { draftId: selectedDraftId, draftVersion: meta?.version || 1, draft: { title: meta?.title || selectedDraftId, tasks: [], cases: [] } };
          }
        }),
        requestJson<{ results?: Record<string, CaseVerdict> }>('/case-results', {
          projectId: project.id,
          draftId: selectedDraftId,
          draftVersion: meta?.version || 1,
          action: 'get'
        }).catch(() => ({ results: {} }))
      ]);
      if (cancelled) return;

      const latestRun =
        latestForDraft(snapshot.runs,selectedDraftId,full.draftVersion,snapshot.info?.baseSha) ||
        null;

      let detail: RunDetail | null = null;
      if (latestRun) {
        detail = await wf.invoke(project.id, 'run_status', { runId: latestRun.id }).catch(() => null);
        if (cancelled) return;
      }

      const revision=full.draftVersion || meta?.version || 1;
      const records=revision===(meta?.version||1)?stored:await requestJson<{results?:Record<string,CaseVerdict>}>('/case-results',{
        projectId:project.id,draftId:selectedDraftId,draftVersion:revision,action:'get'
      }).catch(()=>({results:{}}));
      if(cancelled)return;
      const nextVerdicts: Record<string, CaseVerdict> = records.results || {};
      const nextRemarks: Record<string, string> = {};
      const nextStatuses: Record<string, string> = {};
      for (const c of full.draft?.cases || []) {
        nextRemarks[c.id] = nextVerdicts[c.id]?.remark || '';
        nextStatuses[c.id] = nextVerdicts[c.id]?.status || '';
      }

      setLoadedDraft(selection);
      setDraftDoc(full.draft || null);
      setDraftVersion(full.draftVersion || meta?.version || 1);
      setVerdicts(nextVerdicts);
      setRemarks(nextRemarks);
      setSelectedStatuses(nextStatuses);
      setRunDetail(detail);
    })();

    return () => { cancelled = true; };
  }, [project?.id, snapshot, selectedDraftId, deps]);

  const cases: DraftCase[] = useMemo(() => {
    if (!draftDoc?.cases) return [];
    return draftDoc.cases.filter((c) => {
      const ownerTask = draftDoc.tasks?.find((item) => item.id === c.owner);
      return ownerTask?.execution?.mode !== 'skip';
    });
  }, [draftDoc]);

  const currentRun = runDetail && (!snapshot?.info?.baseSha || runDetail.candidateSha===snapshot.info.baseSha) ? runDetail : null;
  const qa=currentRun?.evidence?.find(e=>e.check==='qa' && e.candidateSha===currentRun.candidateSha);
  const disputed=qa?.assessments?.filter(a=>a.status!=='PASS')||[];
  const gateStats = useMemo(() => {
    let pass = 0;
    let fail = 0;
    let block = 0;
    let pending = 0;
    for (const c of cases) {
      const s = verifiedEvidence(currentRun,c.check)?.cases?.find(row=>row.id===c.id)?.status;
      if (s === 'PASS') pass++;
      else if (s === 'FAIL') fail++;
      else if (s === 'BLOCK') block++;
      else pending++;
    }
    const gate = fail ? bi('机测失败，待诊断', 'Failed · diagnose')
      : pending || !cases.length ? bi('机测未完成', 'Checks incomplete')
      : block ? bi('阻塞待核证，终验需豁免', 'Blocked · waiver required')
      : bi('机测用例通过', 'Automated cases passed');
    return { pass, fail, block, pending, gate };
  }, [cases, currentRun]);

  if (!project) return null;
  if (!project.online) return <div className="wb-empty db-fade-in">{t('home.offline')}</div>;

  const hasCurrentSnap = Boolean(snapshot && snapshot.projectId === project.id);
  if (!hasCurrentSnap && loading) return <PageLoading />;
  if (error) return <div className="wb-empty">{error}</div>;
  if (!snapshot || snapshot.projectId !== project.id) return null;

  const inbox = project.profile === 'inbox';
  const info = snapshot.info || null;
  const drafts = snapshot.drafts || [];
  const runs = snapshot.runs || [];

  const assets = !inbox && <React.Fragment key={project.id}>
    <TestAssets projectId={project.id} deps={deps} info={info} cases={cases} runs={runs}/>
    <ProjectChecks project={project}/>
  </React.Fragment>;
  if (!drafts.length) {
    return (
      <div className="wb-empty db-fade-in">
        <h2>{t('tests.title')}</h2>
        <p>
          {inbox
            ? bi('独立项目可在此导出 UI 测试代码，或接入本地仓库后自动运行黑盒用例与导出 .xlsx 测试单。', 'Standalone projects can export UI test code here, or connect a local Git repo to run automated checks and export .xlsx.')
            : t('tests.empty')}
        </p>
        <div className="wb-actions">
          {assets}
          <button type="button" className="primary" onClick={() => deps.go('plan', project.id)}>
            {bi('前往任务编排', 'Open Planning')}
          </button>
          <button type="button" onClick={() => deps.go('task', project.id)}>
            {t('home.newTask')}
          </button>
        </div>
      </div>
    );
  }

  if(loadedDraft!==selection)return <PageLoading />;
  const relatedRuns = runs.filter((r) => r.draftId === selectedDraftId);
  const plat = platformBadge(draftDoc?.platform || info?.platform);

  const handleExportXlsx = async (mode: 'blank' | 'with_results') => {
    setStatusMsg(bi('正在生成 .xlsx…', 'Exporting .xlsx…'));
    try {
      const res = await requestJson<{ filename: string; mime: string; base64: string; count: number }>('/export-xlsx', {
        projectId: project.id,
        draftId: selectedDraftId,
        runId: currentRun?.id ?? null,
        draftVersion,
        mode
      });
      downloadBase64File(res);
      setStatusMsg(`${bi('已导出 ', 'Exported ')}${res.filename} (${res.count})`);
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'Export failed');
    }
  };

  const handleExportUi = () => {
    const rows = cases.filter((r) => r.steps?.length).map(({ id, expected, steps }) => ({ id, expected, steps }));
    const caseInput = deps.$('caseInput') as HTMLTextAreaElement | null;
    const exportSummary = deps.$('exportSummary');
    if (caseInput) {
      caseInput.value = rows.length ? JSON.stringify({ cases: rows }, null, 2) : '';
      caseInput.dispatchEvent(new Event('input'));
    }
    if (exportSummary) {
      exportSummary.textContent = rows.length
        ? `${bi('已带入 ', 'Loaded ')}${rows.length}${bi(' 条用例，请选择导出格式。', ' cases. Choose output format.')}`
        : '';
    }
    deps.$('testKit')?.click();
  };

  const scripted = cases.filter(c=>c.check==='functional' && c.steps?.length && c.verifyMode!=='manual');
  const shallow = scripted.filter(c=>!checkDepth(c.steps!));
  const handleRunHead = async () => {
    if (!info?.baseSha) return;
    const origin=selection;
    setRunningHead(true);
    setStatusMsg(bi('正在启动当前提交测试…', 'Starting test run…'));
    try {
      const run = await deps.wf.invoke(project.id, 'test_draft', {
        draftId: selectedDraftId,
        version: draftVersion,
        baseSha: info.baseSha
      });
      if(selectionRef.current!==origin)return;
      deps.store.state.planSelection = { kind: 'run', id: run.id };
      deps.go('plan', project.id);
    } catch (e) {
      if(selectionRef.current!==origin)return;
      setStatusMsg(e instanceof Error ? e.message : 'Test run failed');
    } finally {
      setRunningHead(false);
    }
  };

  const handleSaveVerdict = async (caseId: string) => {
    const nextStatus = selectedStatuses[caseId] || '';
    const nextRemark = remarks[caseId] || '';
    setSavingRow((prev) => ({ ...prev, [caseId]: true }));
    setRowMessages((prev) => ({ ...prev, [caseId]: bi('保存中…', 'Saving…') }));
    try {
      const res = await requestJson<{ results: Record<string, CaseVerdict> }>('/case-results', {
        projectId: project.id,
        draftId: selectedDraftId,
        draftVersion,
        action: 'set',
        caseId,
        status: nextStatus,
        remark: nextRemark
      });
      if(selectionRef.current!==selection)return;
      setVerdicts(res.results || {});
      setRowMessages((prev) => ({ ...prev, [caseId]: t('common.saved') }));
    } catch (e) {
      if(selectionRef.current!==selection)return;
      setRowMessages((prev) => ({ ...prev, [caseId]: e instanceof Error ? e.message : 'Save failed' }));
    } finally {
      setSavingRow((prev) => ({ ...prev, [caseId]: false }));
    }
  };

  return (
    <div className="db-page-fill db-fade-in">
      <LoadingBar active={loading} />
      <section className="wb-card db-pane-card" style={{ marginTop: 0 }}>
        <div className="wb-card-head" style={{ flex: 'none' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong>{bi('选择草案：', 'Draft: ')}</strong>
            <select value={selectedDraftId} onChange={(e) => setSelectedDraftId(e.target.value)}>
              {drafts.map((d) => (
                <option key={d.id} value={d.id}>{`${d.title || d.id} (v${d.version})`}</option>
              ))}
            </select>
          </label>
          <div className="db-gate-pills">
            <span className={`db-badge ${plat.tone}`}>{plat.label}</span>
            {info?.baseSha && (
              <small className="wb-sub">
                {[
                  `${bi('执行仓库 ', 'HEAD ')}${info.baseSha.slice(0, 10)}`,
                  ...(info.testChecks || []).map((c) => labelCheck(c, info))
                ].filter(Boolean).join(' · ')}
              </small>
            )}
          </div>
        </div>

        <div className="wb-actions" style={{ flex: 'none' }}>
          {assets}
          <button type="button" disabled={!cases.length} onClick={() => handleExportXlsx('blank')}>
            {t('tests.exportBlank')}
          </button>
          <button type="button" disabled={!cases.length} onClick={() => handleExportXlsx('with_results')}>
            {t('tests.exportResults')}
          </button>
          <button type="button" data-testid="cases.export-ui" disabled={!cases.some(c=>c.steps?.length)} onClick={handleExportUi}>
            {bi('用当前用例生成代码','Generate from these cases')}
          </button>
          <button type="button" className="primary" disabled={!info?.baseSha || runningHead || !cases.length} onClick={handleRunHead}>
            {t('tests.runHead')}
          </button>
          {statusMsg && <small className="wb-sub">{statusMsg}</small>}
        </div>

        <div className="wb-sub" data-testid="tests.scope" style={{lineHeight:1.65,overflowWrap:'anywhere'}}>
          {bi('运行当前提交会执行项目检查和草案用例，不调用 AI。单项复跑请从「项目用例」选取并保存。','Run HEAD checks and draft cases without AI. Save selected cases in Project cases for individual runs.')}
          <div>{bi('功能脚本','Functional scripts')} {scripted.length} · {bi('共','Total')} {scripted.reduce((n,c)=>n+c.steps!.length,0)} {bi('步','steps')}
            {shallow.length>0 && <span className="asset-warn"> · {shallow.length} {bi('条未核对最终业务值','without a final state check')}</span>}
          </div>
          {runDetail && !currentRun && <div className="asset-warn" data-testid="tests.stale">
            {bi('下方历史证据来自其他提交','Historical evidence from another commit')} {runDetail.candidateSha?.slice(0,10)||'—'} · {bi('不计入当前结果，请运行当前提交测试。','Excluded from current results. Run HEAD tests.')}
          </div>}
          {currentRun && <div>{bi('结果版本','Results for')} {currentRun.candidateSha?.slice(0,10)} · {runDisplayStatus(currentRun)}</div>}
          {currentRun?.hold?.message && <div role="alert">{currentRun.hold.message}</div>}
          {qa && qa.status!=='PASS' && <div className="asset-warn">
            <strong>{bi('独立 QA 未通过，机测结果单独统计','Independent QA did not pass. Counts below cover automated checks only.')}</strong>
            {disputed.length ? disputed.map(row=><div key={row.id}>
              {cases.find(c=>c.id===row.id)?.expected||row.id} · {row.reason||bi('需核对证据','Check evidence')}
            </div>) : <div>{qa.summary}</div>}
          </div>}
        </div>
        <div className="db-gate-bar">
          <div className="db-gate-pills">
            <span className="db-badge green">{`${gateStats.pass} ${bi('通过', 'PASS')}`}</span>
            <span className="db-badge amber">{`${gateStats.block} ${bi('阻塞', 'BLOCK')}`}</span>
            <span className="db-badge red">{`${gateStats.fail} ${bi('失败', 'FAIL')}`}</span>
            <span className="db-badge neutral">{`${gateStats.pending} ${bi('未测', 'Pending')}`}</span>
          </div>
          <span className={`db-badge ${gateStats.fail > 0 ? 'red' : gateStats.block ? 'amber' : gateStats.pending === 0 && gateStats.pass > 0 ? 'green' : 'blue'}`}>
            {gateStats.gate}
          </span>
        </div>

        <div className="db-pane-scroll">
          <div>
            {!cases.length ? (
              <p className="wb-sub">{bi('当前草案暂无用例。', 'No cases in this draft.')}</p>
            ) : (
              cases.map((c) => {
                const saved = verdicts[c.id];
                const autoCase = verifiedEvidence(currentRun,c.check)?.cases?.find((item) => item.id === c.id);
                return (
                  <details key={c.id} className="wb-case-item">
                    <summary>
                      <span>{`${c.id} · ${c.expected || bi('待补充预期结果', 'No expected text')}`}</span>
                      {c.priority && <span className="db-badge blue">{c.priority}</span>}
                      {c.category && (
                        <span className="db-badge neutral">
                          {c.category === 'ui_visual' ? bi('UI视觉', 'UI Visual')
                            : c.category === 'boundary_error' ? bi('边界异常', 'Boundary')
                              : bi('功能', 'Functional')}
                        </span>
                      )}
                      {c.verifyMode && <span className="db-badge purple">{c.verifyMode==='manual'?bi('人工核验','Manual'):bi('自动验证','Automated')}</span>}
                      {autoCase?.status && (
                        <span className={`db-badge ${autoCase.status === 'PASS' ? 'green' : autoCase.status === 'FAIL' ? 'red' : 'amber'}`}>
                          {`${bi('机测 ', 'Auto ')}${labelUnitState(autoCase.status)}`}
                        </span>
                      )}
                      {saved?.status && (
                        <span className={`db-badge ${saved.status === 'FAIL' ? 'red' : saved.status === 'PASS' ? 'green' : 'amber'}`}>
                          {bi('手工 ', 'Manual ')}{saved.status}
                        </span>
                      )}
                      <small>
                        {labelCheck(c.check, info)}
                        {c.steps?.length ? ` · ${c.steps.length}${bi(' 步', ' steps')}` : ''}
                      </small>
                    </summary>

                    {scripted.includes(c) && <p className="wb-sub">{coverage(c)}</p>}
                    {shallow.includes(c) && <p className="asset-warn">{bi('部分操作后没有核对页面的最终状态。涉及保存、开关等业务时，请增加值、状态或重新打开后的断言。','Add a value, state or persistence assertion for business behavior.')}</p>}
                    {c.precondition && (
                      <p className="wb-sub" style={{ margin: '6px 0 4px', fontSize: 12 }}>
                        {`${bi('前置条件：', 'Precondition: ')}${c.precondition}`}
                      </p>
                    )}

                    {c.steps && c.steps.length > 0 && (
                      <ol className="wb-step-list">
                        {c.steps.map((s, idx) => {
                          const isAssert = s.action.startsWith('assert') || ['visible', 'text', 'value', 'response','checked','enabled','selected'].includes(s.action);
                          return (
                            <li key={idx}>
                              <span className={`db-step-kind ${isAssert ? 'assert' : ''}`}>
                                {isAssert ? bi('断言', 'Assert') : bi('操作', 'Action')}
                              </span>
                              <span>{stepName(s.action)}</span>
                              {s.client && <small>{s.client}</small>}
                              {(s.testId || s.target || s.path) && <code>{[s.method,s.testId||s.target||s.path,s.direction].filter(Boolean).join(' ')}</code>}
                              {s.status!=null && <strong>HTTP {s.status}</strong>}
                              {s.field && <code>{s.field}</code>}
                              {(s.value??s.expected)!=null && <strong>{s.action==='fill'?'•••':describe(s.value??s.expected)}</strong>}
                            </li>
                          );
                        })}
                      </ol>
                    )}

                    {runDetail && autoCase && <div className="wb-sub" style={{overflowWrap:'anywhere'}}>
                      {bi('机测','Auto')} · {runDetail.candidateSha?.slice(0,10)||runDetail.id} · {autoCase.summary||labelUnitState(autoCase.status)}
                      {autoCase.trace && <button type="button" className="subtle" data-testid="case.replay"
                        onClick={()=>setReplay({run:runDetail.id,check:c.check,id:c.id})}>{bi('查看此例回放','Replay this case')} →</button>}
                    </div>}
                    <div className="wb-verdict">
                      <select
                        value={selectedStatuses[c.id] ?? ''}
                        onChange={(e) => setSelectedStatuses((prev) => ({ ...prev, [c.id]: e.target.value }))}
                      >
                        <option value="">{bi('未测', 'Pending')}</option>
                        <option value="PASS">PASS</option>
                        <option value="FAIL">FAIL</option>
                        <option value="BLOCK">BLOCK</option>
                      </select>
                      <input
                        placeholder={bi('备注（BLOCK/FAIL 必填原因）', 'Remark (required for BLOCK/FAIL)')}
                        value={remarks[c.id] ?? ''}
                        onChange={(e) => setRemarks((prev) => ({ ...prev, [c.id]: e.target.value }))}
                      />
                      <button
                        type="button"
                        className="subtle"
                        disabled={Boolean(savingRow[c.id])}
                        onClick={() => handleSaveVerdict(c.id)}
                      >
                        {bi('保存打标', 'Save Verdict')}
                      </button>
                      {rowMessages[c.id] && <small className="wb-sub">{rowMessages[c.id]}</small>}
                    </div>
                  </details>
                );
              })
            )}
          </div>

          {runDetail?.evidence?.map(ev=><TestEvidence key={ev.check} deps={deps} projectId={project.id} run={runDetail} check={ev} replay={replay?.run===runDetail.id && replay.check===ev.check ? replay : undefined}/>)}

          {relatedRuns.length > 0 && (
            <div className="wb-details">
              <strong style={{ fontSize: 13 }}>{t('tests.recentRuns')}</strong>
              <div className="wb-list" style={{ marginTop: 8 }}>
                {relatedRuns.slice(0, 8).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="wb-list-item"
                    onClick={() => {
                      deps.store.state.planSelection = { kind: 'run', id: r.id };
                      deps.go('plan', project.id);
                    }}
                  >
                    <b>{`${r.title || r.id}${r.testOnly ? bi('（仅测试）', ' (Test-only)') : ''}`}</b>
                    <small>{[runDisplayStatus(r), r.candidateSha?.slice(0, 10), formatStamp(r.createdAt, r.updatedAt)].filter(Boolean).join(' · ')}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
