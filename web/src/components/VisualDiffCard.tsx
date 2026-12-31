import React, { useEffect, useRef, useState } from 'react';
import type { ArtifactRef, VisualDiffPayload } from '../types';
import { bi } from '../lib/i18n';
import { CaptureViewer, type Capture, type CaptureKey } from './CaptureViewer';

type ReadArtifact = (ref: ArtifactRef, offset: number) => Promise<{
  base64: string; nextOffset: number | null; offset?: number; size?: number;
}>;
type Observation={
  state?:string; testId?:string; selected?:string[][]; dialogs?:string[]; project?:string; fixture?:string;
  data?:string; loading?:boolean; box?:{x:number;y:number;width:number;height:number}
};
type Scope={
  scene?:string;theme?:string;testId?:string;sourceSha?:string;attempt?:number;component?:boolean;
  expected?:Observation;observed?:Observation
};
interface Comparison extends VisualDiffPayload {
  scope?: Scope;
  algorithm?: string;
  status?: string;
  summary?: string;
  state?: string;
  maxDiffPercent?: number;
  geometryScore?: number;
  regions?: { id: string; passed: boolean; diffPercent: number; maxDiffPercent: number; edgeCheck?: { residualPercent: number; edges: number } }[];
  issues?: string[];
  transform?: { mode: string; scale: number; dpr: number; designSize: number[]; actual: number[]; target: number[] };
  structure?: ArtifactRef;
  snapshot?: ArtifactRef;
}

export interface VisualDiffCardProps {
  visualDiff: Comparison;
  history?: Comparison[];
  title?: string;
  readArtifact?: ReadArtifact;
  onOpenArtifact?: (ref: ArtifactRef, label: string) => void;
}

function differences(scope?:Scope) {
  const a=scope?.expected,b=scope?.observed;
  if(!a||!b)return [];
  const rows:Array<[string,string,string]>=[];
  const add=(label:string,first:unknown,second:unknown)=>{
    const format=(value:unknown)=>Array.isArray(value)?value.flat().join(' · '):String(value??'');
    if(JSON.stringify(first)!==JSON.stringify(second))rows.push([label,format(first)||'—',format(second)||'—']);
  };
  add(bi('状态','State'),a.state,b.state);
  add(bi('组件','Target'),a.testId,b.testId);
  add(bi('选中项','Selection'),a.selected,b.selected);
  add(bi('弹层','Overlay'),a.dialogs,b.dialogs);
  add(bi('加载中','Loading'),a.loading,b.loading);
  add(bi('项目','Project'),a.project,b.project);
  add(bi('样例','Fixture'),a.fixture,b.fixture);
  add(bi('数据','Data'),a.data?.slice(0,12),b.data?.slice(0,12));
  add(bi('边界','Bounds'),bounds(a.box),bounds(b.box));
  return rows;
}

function bounds(box?:Observation['box']){
  return box&&[box.width+' × '+box.height,'('+box.x+', '+box.y+')'].join(' · ');
}
export function incomparable(v:Comparison){
  return v.status==='REVIEW'||!!v.scope&&(!v.scope.expected||!v.scope.observed||!!differences(v.scope).length);
}

export function VisualProof({value:v,candidate}:{value:Comparison;candidate?:string}){
  const s=v.scope;
  if(!s)return null;
  const delta=differences(s),invalid=incomparable(v);
  const theme=s.theme==='dark'?bi('深色','Dark'):s.theme==='light'?bi('浅色','Light'):s.theme;
  return <section className="vp-proof" data-testid="visual.scope" data-visual-state={invalid?'incomparable':'comparison'}
    data-appearance={s.theme} data-invalid={invalid}>
    <header><strong>{s.scene||s.testId}</strong><small>{[theme,s.component?bi('组件','Component'):bi('整页','Page')].join(' · ')}</small></header>
    <div className="vp-info"><code>{s.testId}</code><span>{s.observed?.state}</span><span>{bounds(s.observed?.box)}</span></div>
    <div className="vp-info"><span>{bi('基准','Reference')} <code>{s.sourceSha?.slice(0,9)}</code></span>
      {candidate&&<span>{bi('实际','Actual')} <code>{candidate.slice(0,9)}</code></span>}
      {s.attempt===2&&<span>{bi('已自动重采一次','Retried once')}</span>}</div>
    {invalid&&<strong role="status">{v.status==='REVIEW'&&v.summary||bi('场景不可比，请核对后重采','Scene mismatch. Check and recapture.')}</strong>}
    {delta.map(([label,a,b])=><div className="vp-difference" key={label}>
      <strong>{label}</strong><span>{a}</span><span aria-hidden>→</span><span>{b}</span></div>)}
  </section>;
}

// Fetch only the images currently being inspected. Never put long data URLs
// into run JSON or hold on to decoded images when closing the evidence panel.
export function useAsset(ref: ArtifactRef | undefined, read?: ReadArtifact, json = false) {
  const reader = useRef(read);
  reader.current = read;
  const [result, setResult] = useState<{ key: string; src?: string; text?: string; error?: boolean }>();
  const key = read && ref?.sha256;
  useEffect(() => {
    const get = reader.current;
    if (!get || !ref || !key) return;
    let disposed = false;
    let url: string | undefined;
    async function load(id: string, image: ArtifactRef, readChunk: ReadArtifact) {
      const chunks: BlobPart[] = [];
      let offset = 0;
      for (;;) {
        const { base64, nextOffset, offset: start, size } = await readChunk(image, offset);
        if (disposed) return;
        if (start != null && start !== offset) throw new Error('Invalid chunk offset');
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        offset += bytes.byteLength;
        if (!bytes.length || offset > (json ? 8 : 80) * 1024 * 1024) throw new Error('Invalid artifact size');
        if (nextOffset === null && size != null && offset !== size) throw new Error('Truncated artifact');
        chunks.push(bytes);
        if (nextOffset === null) break;
        if (nextOffset !== offset) throw new Error('Incomplete artifact');
      }
      if (json) {
        const data = JSON.parse(await new Blob(chunks).text());
        if (!disposed) setResult({ key: id, text: JSON.stringify(data, null, 2) });
        return;
      }
      url = URL.createObjectURL(new Blob(chunks, { type: 'image/png' }));
      setResult({ key: id, src: url });
    }
    void load(key, ref, get).catch(() => { if (!disposed) setResult({ key, error: true }); });
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [key, json]);
  return result?.key === key ? result : undefined;
}

function StructureRecord({ record, read, label }: { record: ArtifactRef; read: ReadArtifact; label: string }) {
  const [open, setOpen] = useState(false);
  const data = useAsset(open ? record : undefined, read, true);
  return <div>
    <button type="button" className="subtle" aria-expanded={open} onClick={()=>setOpen(!open)}>{label} {open?'−':'+'}</button>
    {open && <pre style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {data?.text || (data?.error ? bi('结构工件读取失败', 'Artifact unavailable') : bi('加载中…', 'Loading…'))}
    </pre>}
  </div>;
}

function Slider({ left, right }: { left: string; right: string }) {
  const [split, setSplit] = useState(50);
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setSplit(Math.min(100, Math.max(0, Math.round(100 * (e.clientX - rect.x) / rect.width))));
  };
  return <div>
    <div className="wb-sub" style={{ display: 'flex', justifyContent: 'space-between' }}>
      <span>{bi('设计基准', 'Reference')}</span><span>{bi('实际组件', 'Actual')}</span>
    </div>
    <div data-testid="visual.mask" role="slider" tabIndex={0} aria-valuenow={split}
      aria-label={bi('拖动对比设计与实际','Compare reference and actual')} aria-valuemin={0} aria-valuemax={100}
      onKeyDown={e=>{
        const moves:Record<string,number>={ArrowLeft:split-1,ArrowDown:split-1,ArrowRight:split+1,ArrowUp:split+1,Home:0,End:100,PageUp:split+10,PageDown:split-10};
        if(!Object.hasOwn(moves,e.key))return;
        e.preventDefault();e.stopPropagation();setSplit(Math.max(0,Math.min(100,moves[e.key])));
      }}
      style={{ position: 'relative', touchAction: 'pan-y', cursor: 'ew-resize', userSelect: 'none' }}
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); move(e); }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e); }}>
      <img alt={bi('实际组件', 'Actual')} src={right} draggable={false} style={{ width: '100%', display: 'block' }} />
      <img alt={bi('设计基准', 'Reference')} src={left} draggable={false}
        style={{ position: 'absolute', inset: 0, width: '100%', clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }} />
      <span style={{ position: 'absolute', top: 0, left: split + '%', bottom: 0, borderLeft: '2px solid white',
        boxShadow: '0 0 3px #0c223b' }} />
    </div>
    <div aria-hidden="true" style={{height:15,margin:'4px 6px',paddingTop:6,cursor:'ew-resize',touchAction:'pan-y'}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);move(e)}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))move(e)}}>
      <div style={{height:3,background:'var(--line)',borderRadius:2}}>
      <div style={{width:split+'%',height:3,borderRadius:2,background:'var(--db-blue-fg)',position:'relative'}}>
        <i style={{display:'block',position:'absolute',right:-5,top:-4,width:11,height:11,borderRadius:10,background:'var(--db-blue-fg)'}}/>
      </div>
      </div>
    </div>
  </div>;
}

const views = () => ({
  slider: bi('拖动对比', 'Slider'), pair: bi('并排', 'Side by side'), heat: bi('热力图', 'Heatmap'),
  structure: bi('结构', 'Structure'), source: bi('原始图像', 'Originals')
});

function Images({ visualDiff: v, readArtifact: read, onOpenArtifact }: VisualDiffCardProps) {
  const invalid=incomparable(v);
  const origin=useRef<HTMLButtonElement|null>(null);
  const [mode, setMode] = useState<keyof ReturnType<typeof views>>(invalid ? 'pair' : 'slider');
  const [zoom, setZoom] = useState<CaptureKey>();
  const images = v.images || {};
  const pair = mode === 'pair' || mode === 'slider' || mode === 'source';
  const first = mode === 'source' ? images.truth : (images.aligned || images.truth);
  const second = mode === 'source' ? (images.original || images.actual) : images.actual;
  const left = useAsset(pair || zoom ? first : undefined, read);
  const right = useAsset(pair || zoom ? second : undefined, read);
  const diff = useAsset(!invalid && (mode === 'heat' || zoom && mode !== 'source') ? images.diff : undefined, read);
  const refSrc = left?.src || v.truthDataUrl, actualSrc = right?.src || v.actualDataUrl;
  const t = v.transform;
  const items:Capture[]=[
    {key:'truth',label:bi('基准','Reference'),src:refSrc},
    {key:'actual',label:mode==='source'?bi('原始截图','Full capture'):bi('实际','Actual'),src:actualSrc},
    {key:'diff',label:bi('热力图','Heatmap'),src:invalid||mode==='source'?undefined:diff?.src || v.diffDataUrl}
  ];
  function pane(key: CaptureKey, label: string, src?: string, ref?: ArtifactRef, sha?: string, error?: boolean) {
    const image = ref || (sha ? { sha256: sha, type: 'image/png' } : undefined);
    return <div style={{ minWidth: 0, display: 'grid', gap: 6, alignContent: 'start' }}>
      <small className="wb-sub">{label}</small>
      {src ? <button type="button" style={{ background: 'transparent', padding: 0, cursor: 'zoom-in' }}
        onClick={e=>{origin.current=e.currentTarget;setZoom(key)}}><img src={src} alt={label} style={{ maxWidth: '100%', maxHeight: 480 }} /></button>
      : ref && read && !error ? <small>{bi('读取图像中…', 'Loading…')}</small>
      : image && onOpenArtifact ? <button type="button" className="subtle" onClick={() => onOpenArtifact(image, label)}>
        {bi('查看 PNG', 'Open PNG')}</button>
      : <small>{bi('图像不可用', 'Image unavailable')}</small>}
    </div>;
  }
  return <>
    <div className="db-gate-pills" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
      {Object.entries(views()).filter(([key])=>!invalid||!['heat','slider'].includes(key)).map(([key, label]) =>
        <button type="button" key={key} aria-pressed={mode === key} className={mode === key ? 'db-badge blue' : 'subtle'}
          disabled={key === 'slider' && !!t && t.target.join() !== t.actual.join()}
          onClick={() => setMode(key as typeof mode)}>{label}</button>)}
    </div>
    {pair && (mode === 'slider' && refSrc && actualSrc
      ? <Slider left={refSrc} right={actualSrc} />
      : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
        {pane('truth', bi('设计基准', 'Reference'), refSrc, first, v.truthSha, left?.error)}
        {pane('actual', mode === 'source' ? bi('原始截图', 'Full capture') : bi('实际组件', 'Actual'), actualSrc, second, v.actualSha, right?.error)}
      </div>)}
    {mode === 'heat' && pane('diff', bi('像素差异', 'Pixel differences'), diff?.src || v.diffDataUrl, images.diff, v.diffSha, diff?.error)}
    {mode === 'structure' && <div style={{ display: 'grid', gap: 6 }}>
      {t && <div>{t.mode} · {t.designSize.join('×')} × {Number(t.scale.toFixed(4))} · DPR {t.dpr} ·
        {' '}{bi('预期', 'Expected')} {t.target.join('×')} · {bi('实际', 'Actual')} {t.actual.join('×')}</div>}
      {v.geometryScore != null && <div>{bi('几何匹配度', 'Geometry score')} {v.geometryScore}%</div>}
      {!v.issues?.length && <span className="wb-sub">{v.summary || bi('未记录结构详情', 'No structural details')}</span>}
      {v.issues?.map((issue, index) => <div key={index}>{issue}</div>)}
      {read && v.snapshot && <StructureRecord record={v.snapshot} read={read} label={bi('控件快照', 'Snapshot')} />}
      {read && v.structure && <StructureRecord record={v.structure} read={read} label={bi('结构报告', 'Structure report')} />}
      {!read && onOpenArtifact && v.snapshot && <button className="subtle" type="button"
        onClick={() => onOpenArtifact(v.snapshot!, bi('结构快照', 'Snapshot'))}>{bi('查看控件快照', 'View snapshot')}</button>}
      {!read && onOpenArtifact && v.structure && <button className="subtle" type="button"
        onClick={() => onOpenArtifact(v.structure!, bi('结构报告', 'Report'))}>{bi('查看结构报告', 'View structure report')}</button>}
    </div>}
    {zoom && items.some(item=>item.src) && <CaptureViewer items={items} initial={zoom} onClose={()=>{setZoom(undefined);requestAnimationFrame(()=>origin.current?.focus({preventScroll:true}))}}/>}
  </>;
}

export function VisualDiffCard(props: VisualDiffCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [index, setIndex] = useState(0);
  const { visualDiff, history = [], title } = props;
  const attempts = [visualDiff, ...history];
  const v = attempts[index] || visualDiff;
  const invalid=incomparable(v);
  const decision = invalid?'amber':v.status === 'PASS' ? 'green' : v.status === 'FAIL' ? 'red' : 'amber';
  return <div className="wb-details" style={{ display: 'grid', gap: 10, marginTop: 8 }} data-testid="visual.diffCard">
    <div className="wb-card-head">
      <strong>{title || bi('视觉对比', 'Visual comparison')}{v.state && ' · ' + v.state}</strong>
      <div className="db-gate-pills">
        {v.status && <span className={'db-badge ' + decision}>{invalid?bi('不可比','Incomparable'):v.status}</span>}
        {!invalid&&v.diffPercent != null && <span className="db-badge neutral">{bi('全局差异 ', 'Diff ')}{v.diffPercent}%
          {v.maxDiffPercent != null && ' / ' + v.maxDiffPercent + '%'}</span>}
        <button type="button" className="subtle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? bi('收起', 'Hide') : bi('查看证据', 'Inspect')}</button>
      </div>
    </div>
    <VisualProof value={v}/>
    {v.summary && !(invalid&&v.scope) && <div style={{ overflowWrap: 'anywhere' }}>{v.summary}</div>}
    {expanded && <>
      <div className="wb-card-head">
        <span className="wb-sub">{v.algorithm}</span>
        {!!history.length && <div role="listbox" aria-label={bi('历史版本', 'History')} style={{display:'flex',gap:5,flexWrap:'wrap'}}>
          {attempts.map((a,i)=><button type="button" role="option" key={i} aria-selected={index===i}
            data-testid={'visual.version.'+i} onClick={()=>setIndex(i)} className={index===i?'db-badge blue':'subtle'}
            title={a.algorithm}>{i ? bi('历史版本 ', 'Previous ') + i : bi('当前版本', 'Current')} · {a.status}</button>)}
        </div>}
      </div>
      {!invalid&&v.regions?.map(r => <div key={r.id} className="wb-card-head"><span>{r.id}</span>
        <span className={'db-badge ' + (r.passed ? 'green' : 'red')}>{r.passed ? 'PASS' : 'FAIL'} · {r.edgeCheck && <>{bi('原始 ', 'Raw ')}{r.diffPercent}% · {bi('已核验文字边缘 ', 'Verified text edges ')}{r.edgeCheck.edges}px · {bi('剩余 ', 'Residual ')}</>}{r.edgeCheck?.residualPercent ?? r.diffPercent}% / {r.maxDiffPercent}%</span></div>)}
      <Images {...props} key={index + ':' + v.actualSha} visualDiff={v} />
    </>}
  </div>;
}
