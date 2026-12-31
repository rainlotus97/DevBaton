import {ThemeBaselines} from './ThemeBaselines';
import {CoverageView,type Coverage} from './DeliveryContext';
import {stepName,coverage} from '../lib/description';
import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DraftCase, ProjectInfo, RunSummary, WorkbenchViewDeps } from '../types';
import { bi, runDisplayStatus } from '../lib/i18n';
import { DetailModal, LoadingBar } from './DetailModal';

type Props = {
  deps: WorkbenchViewDeps;
  projectId: string;
  info: ProjectInfo | null;
  cases: DraftCase[];
  runs: RunSummary[];
};
type Report = {
  coverage?:Coverage;
  suite: { version: string; platform: string; cases: DraftCase[] };
  audit: { id:string; assertions:number; warnings:{code:string;step?:number;message:string}[] }[];
};
type Library = Report & {revision:number; runnable:boolean; canUndo?:boolean};

export function TestAssets({deps, projectId, info, cases, runs}: Props) {
  const file = useRef<HTMLInputElement>(null);
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [library,setLibrary] = useState<Library>();
  const [preview,setPreview] = useState<Report>();
  const [selection,setSelection] = useState<string[]>([]);
  const [active,setActive] = useState('');
  const [confirm,setConfirm] = useState<'remove'|'replace'|'run'|'undo_import'>();
  const draft = cases.filter(c=>c.check==='functional' && c.steps?.length && c.verifyMode!=='manual');
  const report = preview || library;
  const rows = report?.suite.cases || [];
  const selected = rows.filter(c=>selection.includes(c.id));
  const current = rows.find(c=>c.id===active);
  const audit = report?.audit.find(c=>c.id===active);
  const overlap = selected.some(c=>library?.suite.cases.some(item=>item.id===c.id));
  const history = runs.filter(r=>r.testOnly && !r.draftId && !r.simulation).sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||'')).slice(0,5);
  const invoke = (action:string, args = {}) => deps.wf.invoke(projectId,'test_assets',{action,...args});
  const request = async (work:()=>Promise<void>) => {
    setBusy(true);
    setError('');
    setConfirm(undefined);
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  function display(data?:Report) {
    setPreview(data);
    const first = (data || library)?.suite.cases[0]?.id;
    setActive(first || '');
    setSelection([]);
    setConfirm(undefined);
    setError('');
  }
  function saved(data:Library) {
    setLibrary(data);
    setPreview(undefined);
    const first = data.suite.cases[0]?.id;
    setActive(first || '');
    setSelection([]);
  }
  function inspect(read:()=>Promise<unknown>) {
    void request(async()=>{
      const suite = await read();
      display(await invoke('inspect',{suite}));
    });
  }
  function showRun(id:string) {
    setOpen(false);
    deps.store.state.planSelection = {kind:'run',id};
    deps.go('plan',projectId);
  }
  const suite = {...report?.suite,cases:selected};
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(suite,null,2)],{type:'application/json'}));
    const a = document.createElement('a');
    a.href = url;
    a.download = projectId+'-cases.json';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function apply(action:'undo_import'|'run'|'remove'|'save') {
    const revision = library?.revision;
    void request(async()=>{
      if (action==='run') {
        const run = await invoke(action,{revision,ids:selection,baseSha:info?.baseSha});
        showRun(run.id);
      } else if(action==='undo_import')saved(await invoke(action,{revision}));
      else if (action==='remove') saved(await invoke(action,{revision,ids:selection}));
      else {
        const data = await invoke('save',{revision,suite,replace:confirm==='replace'});
        setLibrary(data);
        setActive(selected[0].id);
        setPreview(undefined);
      }
    });
  }
  const describe = (cases:DraftCase[])=>({version:'uiforge/page-cases/v1',platform:info?.platform,cases});
  const close = ()=>{ if (!busy) setOpen(false); };
  const locked = busy || !!confirm;
  return <>
    <ThemeBaselines key={projectId} projectId={projectId}/>
    <button type="button" data-testid="tests.assets" onClick={()=>{
      setOpen(true);
      setLibrary(undefined);setSelection([]);setActive('');
      setPreview(undefined);
      void request(async()=>saved(await invoke('list')));
    }}>{bi('项目用例 · 复用与移除','Project cases · Reuse and remove')}</button>
    {open && createPortal(<DetailModal open onClose={close} title={bi('项目用例','Project cases')}
      subtitle={projectId+'  /  '+(info?.platform==='arkui'?'OpenHarmony':'Web')+'  ·  '+bi('独立回归，不改变交付验收','Separate from acceptance')}
      footer={confirm ? <>
        <span className="asset-message">{confirm==='undo_import'?bi('恢复上次导入前的用例库，历史结果保持不变。','Restore cases before the last import?'):confirm==='run'
          ? bi('在 '+info?.baseSha?.slice(0,10)+' 仅运行所选功能步骤，不调用 AI。可能修改测试数据。','Run on HEAD. Steps may change test data.')
          : confirm==='remove' ? bi('仅从项目用例移除，保留草案和历史证据。','Remove from library only. Keep drafts and history.')
            : bi('替换同名用例，历史结果保持不变。','Replace matching cases and keep past results.')}</span>
        <button onClick={()=>setConfirm(undefined)}>{bi('取消','Cancel')}</button>
        <button className="primary" onClick={()=>apply(confirm==='replace'?'save':confirm)}>{bi('确认','Confirm')}{confirm!=='undo_import'&&' · '+selection.length}</button>
      </> : <>
        <span className="asset-message">{bi('已选 ','Selected ')}{selection.length} / {rows.length}</span>
        <button disabled={busy || !selection.length} onClick={download}>{bi('导出所选','Export selected')}</button>
        {preview ? <button className="primary" disabled={busy || !selection.length}
          onClick={()=>overlap ? setConfirm('replace') : apply('save')}>{bi('保存所选','Save selected')}</button> : <>
          <button disabled={busy || !selection.length} onClick={()=>setConfirm('remove')}>{bi('移除','Remove')}</button>
          <button className="primary" disabled={busy || !selection.length || !library?.runnable || !info?.baseSha}
            onClick={()=>setConfirm('run')}>{bi('运行所选','Run selected')}</button>
        </>}
      </>}>
      <div className="asset-tools">
        {!preview && library?.canUndo && <button disabled={locked} onClick={()=>setConfirm('undo_import')}>{bi('撤回上次导入','Undo import')}</button>}
        {preview && <button disabled={locked} onClick={()=>display()}>← {bi('返回项目库','Library')}</button>}
        <button data-testid="tests.assets.import" disabled={locked || !library} onClick={()=>file.current?.click()}>{bi('导入用例文件','Import cases')}</button>
        <input type="file" hidden accept=".json,application/json" ref={file} onChange={e=>{
          const f = e.target.files?.[0];
          e.target.value='';
          if (f) inspect(async()=>{
            if (f.size>524288) throw Error(bi('文件不能超过 512 KiB','Maximum size 512 KiB'));
            return JSON.parse(await f.text());
          });
        }}/>
        {draft.length>0 && <button disabled={locked || !library} onClick={()=>inspect(async()=>describe(draft))}>
          {bi('从当前草案选取','Choose from draft')} · {draft.length}</button>}
        {info?.hasCaseLibrary && <button disabled={locked || !library} onClick={()=>inspect(async()=>{
          const git = await deps.wf.invoke(projectId,'get_page_cases',{baseSha:info.baseSha});
          return describe(git.cases);
        })}>{bi('从 Git 读取','Read from Git')}</button>}
        <span className="wb-sub">{preview ? bi('预览 · 尚未保存','Unsaved preview') : library && 'v'+library.revision}</span>
      </div>
      <LoadingBar active={busy}/>
      {error && <div role="alert" className="asset-warn">{error}</div>}
      <section className="asset-audit" aria-busy={busy}>
        <CoverageView report={report?.coverage}/>
        <h4 data-testid="tests.audit.title">{bi('脚本自检','Script checks')}</h4>
        <div className="wb-sub">{bi('检查平台动作与断言覆盖。实际效果需运行验证，不调用模型。','Checks platform steps and assertions. Run to verify outcomes. No model calls.')}</div>
        {!!library && !library.runnable && <div className="wb-sub">{bi('当前项目未启用可用的功能执行器，仅可管理用例。','No functional runner available. Library only.')}</div>}
        {!busy && !!library && !rows.length && <div className="asset-empty">{bi('从草案选取可执行用例，保存后可单独运行、组合复跑或移除。也可以导入用例文件。','Import v1 JSON or inspect executable draft steps.')}</div>}
        {rows.length>0 && <div className="asset-grid">
          <div className="asset-list">
            <label><input type="checkbox" disabled={locked} checked={selection.length===rows.length}
              onChange={e=>setSelection(e.target.checked ? rows.map(c=>c.id) : [])}/>{bi('全选','Select all')} · {rows.length}</label>
            {rows.map((row,i)=><div key={row.id} className={active===row.id?'is-current':''}>
              <input type="checkbox" disabled={locked} aria-label={row.id} checked={selection.includes(row.id)}
                onChange={e=>setSelection(e.target.checked ? [...selection,row.id] : selection.filter(k=>k!==row.id))}/>
              <button className="subtle" disabled={locked} aria-pressed={active===row.id} onClick={()=>{
                setActive(row.id);
              }}>
                {row.title||row.id}{!!report?.audit[i].warnings.length && <span className="db-badge amber">{bi('待核对','Check')}</span>}
              </button>
            </div>)}
          </div>
          {current && audit && <div className="asset-detail" key={active}>
            <strong>{current.title || current.id}</strong>
            <div>{current.expected}</div>
            {current.precondition && <div className="wb-sub">{bi('前置条件 · ','Requires · ')}{current.precondition}</div>}
            {audit.warnings.map((w,i)=><div key={i} className="asset-warn">{w.step && '#'+w.step+' · '}{w.message}</div>)}
            <small className="wb-sub">{coverage(current)} · {current.steps?.length} {bi('步','steps')}</small>
            <ol>{current.steps?.map((s,i)=><li key={i}>
              {s.client==='secondary'?'② ':''}{stepName(s.action)} <code>{s.testId || s.target || s.path?.split('?')[0]}</code>
              {s.action==='response' && <span> {s.method || 'GET'} · {s.status} {s.field}</span>}
              {s.direction && ' '+s.direction}
              {s.action==='fill' ? ' •••' : (s.value ?? s.expected) !== undefined && ' → '+String(s.value ?? s.expected)}
            </li>)}</ol>
          </div>}
        </div>}
      </section>
      {!!history.length && <details><summary>{bi('最近回归记录','Recent runs')}</summary>
        {history.map(r=><button className="subtle" key={r.id} disabled={locked} onClick={()=>showRun(r.id)}>
          {r.title} · {r.candidateSha?.slice(0,8)} · {runDisplayStatus(r)}</button>)}</details>}
    </DetailModal>,document.body)}
  </>;
}
