import {describe} from '../lib/description';
import React, { useEffect, useRef, useState } from 'react';
import type { ArtifactRef, CheckCaseEvidence } from '../types';
import { bi } from '../lib/i18n';

type Case = CheckCaseEvidence & {
  trace?: ArtifactRef;
  frames?: ArtifactRef[];
  log?: ArtifactRef;
  scriptWarnings?: {message:string;step?:number}[];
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

function Frame({ image, load, step, title, zoom, onExpand, onReady }: {
  zoom?: number; onExpand?: () => void; onReady?: () => void;
  image: ArtifactRef; load: Loader; step?: Step; title: string;
}) {
  const result = useArtifact(image, load);
  const [size, setSize] = useState<{ w: number; h: number }>();
  const [broken, setBroken] = useState(false);
  useEffect(() => { if (result?.failed || broken || size) onReady?.(); }, [result, broken, size, onReady]);
  const [left, top, right, bottom] = step?.bounds || [];
  const scroll = useRef<HTMLDivElement>(null);
  const dragging = useRef<{x:number;y:number} | null>(null);
  React.useLayoutEffect(() => {
    const el=scroll.current;
    if(!zoom || !size || !el)return;
    const x=right>left ? (left+right)/(2*size.w) : .5;
    const y=bottom>top ? (top+bottom)/(2*size.h) : .5;
    el.scrollLeft=el.scrollWidth*x-el.clientWidth/2;
    el.scrollTop=el.scrollHeight*y-el.clientHeight/2;
  },[size,zoom,left,right,top,bottom]);
  const failed = step?.status !== 'PASS';
  const color = failed ? '#d92d20' : '#1570ef';
  const FrameBox = onExpand ? 'button' : 'div';
  const fitted = zoom && size ? `min(${zoom}cqw, ${zoom * size.w / size.h}cqh)` : undefined;
  return <figure className={zoom ? 'db-replay-frame' : ''} style={{ margin: 0, minWidth: 0 }}>
    <figcaption className="wb-sub">{title}</figcaption>
    <div ref={scroll} className={zoom ? 'db-replay-scroll' : ''} data-zoomed={zoom && zoom>100}
      onPointerDown={e=>{
        if(!zoom || zoom<=100 || e.button!==0 || e.pointerType!=='mouse')return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current={x:e.clientX+e.currentTarget.scrollLeft,y:e.clientY+e.currentTarget.scrollTop};
      }}
      onPointerMove={e=>{
        if(!dragging.current || !e.currentTarget.hasPointerCapture(e.pointerId))return;
        e.currentTarget.scrollLeft=dragging.current.x-e.clientX;
        e.currentTarget.scrollTop=dragging.current.y-e.clientY;
      }}
      onLostPointerCapture={()=>{dragging.current=null;}}>
    {result?.data?.url && !broken ? <FrameBox
      {...(onExpand ? { type:'button' as const, onClick:onExpand, 'aria-label':bi('放大查看','Enlarge')+' · '+title } : {})}
      style={{ display: 'grid', position: 'relative', overflow: 'hidden', borderRadius: 6, margin:'auto',
        padding:0, border:0, width:fitted || '100%', background:'transparent', cursor:onExpand?'zoom-in':'inherit' }}>
      <img draggable={false} src={result.data.url} alt={title} style={{ display: 'block', width: '100%', height:'auto' }}
        onError={()=>setBroken(true)}
        onLoad={event => setSize({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })} />
      {size && right > left && bottom > top && <svg aria-hidden="true"
        viewBox={`0 0 ${size.w} ${size.h}`} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
        <rect x={left} y={top} width={right-left} height={bottom-top} fill={color} fillOpacity=".09"
          stroke={color} vectorEffect="non-scaling-stroke" strokeWidth="2" />
        {step?.action === 'click' && <circle cx={(left+right)/2} cy={(top+bottom)/2} r="9" fill={color} stroke="white" strokeWidth="2" />}
      </svg>}
    </FrameBox> : <small className="wb-sub">{result ? bi('截图读取失败', 'Image unavailable') : bi('读取截图中…', 'Loading image…')}</small>}
    </div>
  </figure>;
}

function Playback({ row, load }: { row: Case; load: Loader }) {
  const trace = useArtifact(row.trace, load);
  const [showLog, setLog] = useState(false);
  const log = useArtifact(showLog ? row.log : undefined, load);
  const [index, setIndex] = useState(0);
  const [playing, play] = useState(false);
  const [expanded, expand] = useState(false);
  const [zoom, setZoom] = useState(100);
  const modal = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState('');
  const [compare, setCompare] = useState(false);
  const steps = React.useMemo<Step[]>(() => {
    try {
      const parsed = JSON.parse(trace?.data?.text || '');
      return Array.isArray(parsed) && parsed.every(item => item && typeof item.action === 'string') ? parsed : [];
    } catch { return []; }
  }, [trace]);
  const step = steps[index];
  const image = step?.frame == null ? undefined : row.frames?.[step.frame];
  const previous = steps.slice(0, index).findLast(item => item.frame != null && item.client === step?.client);
  const before = previous?.frame ?? (step?.client !== 'secondary' ? row.capture?.initial : undefined);
  const oldImage = before == null ? undefined : row.frames?.[before];
  const frameKey = [expanded,index,(image || oldImage)?.sha256].join(':');
  const frameReady = React.useCallback(() => setReady(frameKey), [frameKey]);
  useEffect(() => {
    if (!playing) return;
    if (index >= steps.length - 1) { play(false); return; }
    if ((image || oldImage) && ready !== frameKey) return;
    const timer = window.setTimeout(() => setIndex(index + 1), 1800);
    return () => window.clearTimeout(timer);
  }, [playing, index, steps.length, ready, frameKey, image, oldImage]);
  React.useLayoutEffect(() => {
    if (!expanded || !modal.current) return;
    const dialog = modal.current;
    dialog.showModal();
    return () => dialog.close();
  }, [expanded]);
  if (!step) return <p className="wb-sub">{trace ? bi('步骤记录不可用', 'Trace unavailable') : bi('读取步骤中…', 'Loading trace…')}</p>;
  const seek = (i: number) => { play(false); setIndex(i); };
  const showPrevious = oldImage && (compare || !image);
  const open = () => { setZoom(100); expand(true); };
  const close = () => {
    play(false); expand(false);
    requestAnimationFrame(() => opener.current?.focus({preventScroll:true}));
  };
  const togglePlay = () => {
    if (index === steps.length - 1) setIndex(0);
    play(!playing);
  };
  const controls = <div className="wb-actions">
      {!expanded && <button type="button" className="subtle" ref={opener} onClick={open}
        data-testid="steps.expand">{bi('放大回放','Expand replay')}</button>}
      <button type="button" className="subtle" disabled={!index} onClick={() => seek(index-1)}>{bi('上一步','Previous')}</button>
      <button type="button" disabled={steps.length < 2} onClick={togglePlay}>{playing ? bi('暂停','Pause') : bi('播放','Play')}</button>
      <button type="button" className="subtle" disabled={index === steps.length-1} onClick={() => seek(index+1)}>{bi('下一步','Next')}</button>
      {expanded ? <>
        <span>{index+1} / {steps.length}</span>
        <input type="range" min={0} max={steps.length-1} value={index} disabled={steps.length<2}
          aria-label={bi('跳转步骤','Jump to step')} onChange={e=>seek(Number(e.target.value))}/>
      </> : <select aria-label={bi('跳转步骤', 'Jump to step')} value={index} onChange={event => seek(Number(event.target.value))} style={{ minWidth: 0, maxWidth: '100%' }}>
        {steps.map((item,i) => <option key={i} value={i}>{i+1}/{steps.length} · {item.action} {item.testId} · {item.status}</option>)}
      </select>}
      {oldImage && image && <button type="button" className="subtle" aria-pressed={compare} onClick={() => setCompare(!compare)}>
        {compare ? bi('只看当前', 'Current') : bi('前后对比','Compare')}
      </button>}
    </div>;
  const description = <>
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
  </>;
  const frameProps = expanded ? {zoom} : {onExpand:open};
  const frames = <div className={expanded ? 'db-replay-stage' : ''} style={{ display: 'grid', gap: 8, gridTemplateColumns: showPrevious && image ? '1fr 1fr' : '1fr' }}>
      {showPrevious && <Frame {...frameProps} onReady={image?undefined:frameReady} key={'before-'+oldImage.sha256} image={oldImage} load={load}
        step={step.action === 'click' ? step : undefined} title={bi('上个截图检查点','Previous checkpoint')} />}
      {image && <Frame {...frameProps} onReady={frameReady} key={image.sha256} image={image} load={load} step={step.action === 'click' && showPrevious ? undefined : step}
        title={bi('实际截图','Actual image')} />}
    </div>;
  if (expanded) return <dialog ref={modal} className="db-replay" data-testid="steps.viewer"
      aria-label={bi('截图回放','Screenshot replay')} onCancel={e=>{e.preventDefault();close();}}
      onKeyDown={e=>{
        if (e.target instanceof HTMLInputElement || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key==='ArrowLeft' || e.key==='ArrowRight') {
          e.preventDefault(); seek(Math.max(0,Math.min(steps.length-1,index+(e.key==='ArrowLeft'?-1:1))));
        }
      }}>
    <div className="db-replay-head">
      <strong>{bi('截图回放','Screenshot replay')} · {row.id}</strong>
      <div className="wb-actions">
        <button type="button" className="subtle" disabled={zoom<=100} onClick={()=>setZoom(zoom-50)} aria-label={bi('缩小','Zoom out')}>−</button>
        <button type="button" className="subtle" onClick={()=>setZoom(100)} title={bi('适应窗口','Fit to window')}>{zoom===100?bi('适应窗口','Fit'):zoom+'%'}</button>
        <button type="button" className="subtle" disabled={zoom>=400} onClick={()=>setZoom(zoom+50)} aria-label={bi('放大','Zoom in')}>＋</button>
        <button type="button" className="subtle" aria-label={bi('关闭回放','Close replay')} onClick={close}>×</button>
      </div>
    </div>
    {frames}
    <div className="db-replay-description">{description}</div>
    {controls}
  </dialog>;
  return <div style={{ display: 'grid', gap: 10, marginTop: 10, minWidth:0 }}>
    {controls}
    {description}
    {frames}
    {(step.control || step.bounds) && <details>
      <summary>{bi('控件快照','Control snapshot')}</summary>
      <div className="wb-sub" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{describe({ at: step.at, bounds: step.bounds, ...step.control })}</div>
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
    <summary>{bi('步骤与截图回放','Steps and screenshot replay')} · {rows.length === 1 ? <>
        <span style={{overflowWrap:'anywhere'}}>{row.id}</span>{' '}
        <span className={`db-badge ${row.status === 'PASS' ? 'green' : row.status === 'FAIL' ? 'red' : 'amber'}`}>{row.status}</span>
      </> : rows.length}</summary>
    {open && <>
      {rows.length > 1 && <select style={{ marginTop: 10, maxWidth: '100%' }} aria-label={bi('选择用例','Select case')}
        value={row.id} onChange={event => select(event.target.value)}>
        {rows.map(item => <option key={item.id} value={item.id}>{item.id} · {item.status}</option>)}
      </select>}
      {row.scriptWarnings?.map((warning,i)=><div className="asset-warn" key={i}>
        {bi('脚本自检','Script checks')} · {warning.step && '#'+warning.step+' · '}{warning.message}
      </div>)}
      <Playback key={runId + ':' + row.id + ':' + row.trace?.sha256} row={row} load={loadArtifact} />
    </>}
  </details>;
}
