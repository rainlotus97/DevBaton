import React, { useEffect, useRef, useState } from 'react';
import type { ArtifactRef, CheckCaseEvidence } from '../types';
import { bi } from '../lib/i18n';

type Case = CheckCaseEvidence & {
  trace?: ArtifactRef;
  frames?: ArtifactRef[];
  log?: ArtifactRef;
  capture?: { initial?: number; reason?: string };
};
type Step = {
  step: number;
  action: string;
  testId?: string;
  client?: string;
  status: string;
  expected?: string;
  observed?: string;
  durationMs?: number;
  at?: string;
  bounds?: number[];
  control?: Record<string, unknown>;
  frame?: number;
};
type Payload = { url?: string; text?: string };
type Loader = (ref: ArtifactRef) => Promise<Payload>;

function useArtifact(ref: ArtifactRef | undefined, load: Loader) {
  const loader = useRef(load);
  loader.current = load;
  const [result, setResult] = useState<{ key: string; data?: Payload; failed?: boolean }>();
  const key = ref?.sha256;
  useEffect(() => {
    if (!ref || !key) return;
    let active = true;
    let url: string | undefined;
    function release() { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); }
    loader.current(ref).then(data => {
      url = data.url;
      if (active) setResult({ key, data });
      else release();
    }).catch(() => { if (active) setResult({ key, failed: true }); });
    return () => { active = false; release(); };
  }, [key]);
  return key && result?.key === key ? result : undefined;
}

function Frame({ image, load, step, title }: {
  image: ArtifactRef; load: Loader; step?: Step; title: string;
}) {
  const result = useArtifact(image, load);
  const [size, setSize] = useState<{ w: number; h: number }>();
  const [left, top, right, bottom] = step?.bounds || [];
  const failed = step?.status !== 'PASS';
  const color = failed ? '#d92d20' : '#1570ef';
  return <figure style={{ margin: 0, minWidth: 0 }}>
    <figcaption className="wb-sub">{title}</figcaption>
    {result?.data?.url ? <div style={{ display: 'grid', position: 'relative', overflow: 'hidden', borderRadius: 6 }}>
      <img src={result.data.url} alt={title} style={{ display: 'block', width: '100%' }}
        onLoad={event => setSize({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })} />
      {size && right > left && bottom > top && <svg aria-hidden="true"
        viewBox={`0 0 ${size.w} ${size.h}`} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
        <rect x={left} y={top} width={right-left} height={bottom-top} fill={color} fillOpacity=".09"
          stroke={color} vectorEffect="non-scaling-stroke" strokeWidth="2" />
        {step?.action === 'click' && <circle cx={(left+right)/2} cy={(top+bottom)/2} r="9" fill={color} stroke="white" strokeWidth="2" />}
      </svg>}
    </div> : <small className="wb-sub">{result ? bi('截图读取失败', 'Image unavailable') : bi('读取截图中…', 'Loading image…')}</small>}
  </figure>;
}

function Playback({ row, load }: { row: Case; load: Loader }) {
  const trace = useArtifact(row.trace, load);
  const [showLog, setLog] = useState(false);
  const log = useArtifact(showLog ? row.log : undefined, load);
  const [index, setIndex] = useState(0);
  const [playing, play] = useState(false);
  const [compare, setCompare] = useState(false);
  const steps = React.useMemo<Step[]>(() => {
    try {
      const parsed = JSON.parse(trace?.data?.text || '');
      return Array.isArray(parsed) && parsed.every(item => item && typeof item.action === 'string') ? parsed : [];
    } catch { return []; }
  }, [trace]);
  useEffect(() => {
    if (!playing) return;
    if (index >= steps.length - 1) { play(false); return; }
    const timer = window.setTimeout(() => setIndex(index + 1), 1800);
    return () => window.clearTimeout(timer);
  }, [playing, index, steps.length]);
  const step = steps[index];
  if (!step) return <p className="wb-sub">{trace ? bi('步骤记录不可用', 'Trace unavailable') : bi('读取步骤中…', 'Loading trace…')}</p>;
  const seek = (i: number) => { play(false); setIndex(i); };
  const previous = steps.slice(0, index).findLast(item => item.frame != null && item.client === step.client);
  const before = previous?.frame ?? (step.client !== 'secondary' ? row.capture?.initial : undefined);
  const after = step.frame;
  const oldImage = before == null ? undefined : row.frames?.[before];
  const image = after == null ? undefined : row.frames?.[after];
  const showPrevious = oldImage && (compare || !image);
  return <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
    <div className="wb-actions">
      <button type="button" className="subtle" disabled={!index} onClick={() => seek(index-1)}>{bi('上一步','Previous')}</button>
      <button type="button" disabled={steps.length < 2} onClick={() => {
        if (index === steps.length - 1) setIndex(0);
        play(!playing);
      }}>{playing ? bi('暂停','Pause') : bi('播放','Play')}</button>
      <button type="button" className="subtle" disabled={index === steps.length-1} onClick={() => seek(index+1)}>{bi('下一步','Next')}</button>
      <select aria-label={bi('跳转步骤', 'Jump to step')} value={index} onChange={event => seek(Number(event.target.value))} style={{ minWidth: 0, maxWidth: '100%' }}>
        {steps.map((item,i) => <option key={i} value={i}>{i+1}/{steps.length} · {item.action} {item.testId} · {item.status}</option>)}
      </select>
      {oldImage && image && <button type="button" className="subtle" aria-pressed={compare} onClick={() => setCompare(!compare)}>
        {compare ? bi('只看当前', 'Current') : bi('前后对比','Compare')}
      </button>}
    </div>
    <div aria-live="polite">
      <span className={`db-badge ${step.status === 'PASS' ? 'green' : step.status === 'FAIL' ? 'red' : 'amber'}`}>{step.status}</span>{' '}
      <strong>{step.client && step.client + ' · '}{step.action} {step.testId}</strong>{' '}
      {step.durationMs != null && <small className="wb-sub">{step.durationMs} ms</small>}
      <div style={{ overflowWrap: 'anywhere', marginTop: 5 }}>
        {bi('预期','Expected')} {step.expected} · {bi('实际','Observed')} {step.observed}
      </div>
    </div>
    {(!image || row.capture?.reason) && <div className="wb-sub">
      {row.capture?.reason || bi('此步骤无独立截图，请查看控件记录。','No image for this step. See control details.')}
    </div>}
    <div style={{ display: 'grid', gap: 8, gridTemplateColumns: showPrevious && image ? '1fr 1fr' : '1fr' }}>
      {showPrevious && <Frame key={'before-'+oldImage.sha256} image={oldImage} load={load}
        step={step.action === 'click' ? step : undefined} title={bi('上个截图检查点','Previous checkpoint')} />}
      {image && <Frame key={image.sha256} image={image} load={load} step={step.action === 'click' && showPrevious ? undefined : step}
        title={bi('实际截图','Actual image')} />}
    </div>
    {(step.control || step.bounds) && <details>
      <summary>{bi('控件快照','Control snapshot')}</summary>
      <pre style={{ overflow: 'auto' }}>{JSON.stringify({ at: step.at, bounds: step.bounds, ...step.control }, null, 2)}</pre>
    </details>}
    {row.log && <details onToggle={event => setLog(event.currentTarget.open)}>
      <summary>{bi('操作日志','Operation log')}</summary>
      <pre style={{ maxHeight: 220, overflow: 'auto' }}>{log?.data?.text || (log ? bi('日志不可用','Log unavailable') : '…')}</pre>
    </details>}
  </div>;
}

export function StepTimeline({ runId, cases, loadArtifact, replay }: { replay?: {id:string}; runId: string; cases: Case[]; loadArtifact: Loader }) {
  const rows = cases.filter(row => row.trace);
  const [selected, select] = useState('');
  const [open, setOpen] = useState(false);
  const panel=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    if(!replay||!panel.current)return;
    select(replay.id);
    panel.current.open=true;
    panel.current.querySelector('summary')?.focus({preventScroll:true});
    panel.current.scrollIntoView({block:'nearest'});
  },[replay]);
  const row = rows.find(item => item.id === selected) || rows[0];
  if (!row) return null;
  return <details ref={panel} className="wb-details" data-testid="steps.timeline" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{bi('步骤与截图回放','Steps and screenshot replay')} · {rows.length}</summary>
    {open && <>
      <select style={{ marginTop: 10, maxWidth: '100%' }} aria-label={bi('选择用例','Select case')}
        value={row.id} onChange={event => select(event.target.value)}>
        {rows.map(item => <option key={item.id} value={item.id}>{item.id} · {item.status}</option>)}
      </select>
      <Playback key={runId + ':' + row.id + ':' + row.trace?.sha256} row={row} load={loadArtifact} />
    </>}
  </details>;
}
