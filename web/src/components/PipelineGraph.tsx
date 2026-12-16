import React, { useLayoutEffect, useRef, useState } from 'react';
import type { BadgeTone, DraftDoc, PipelineStage, PipelineStageKey, RunSummary, StageState } from '../types';
import { platformBadge } from '../types';
import { bi, labelUnitState } from '../lib/i18n';
import { IconBranch, IconCheck, IconCode, IconDraft, IconEye, IconScreen, IconShield } from './Icons';

interface WireSegment {
  id: string;
  d: string;
  arrow: string;
  ready: boolean;
  progress: boolean;
}

export interface PipelineGraphProps {
  title: string;
  statusLabel: string;
  statusTone?: BadgeTone;
  commitSha?: string;
  platform?: string;
  modeBadge?: string;
  actionLabel?: string;
  onAction?: () => void;
  stages: PipelineStage[];
  selectedStage?: PipelineStageKey;
  onSelectStage?: (key: PipelineStageKey) => void;
  testId?: string;
}

function StageIcon({ kind }: { kind: PipelineStage['icon'] }) {
  if (kind === 'draft') return <IconDraft />;
  if (kind === 'code') return <IconCode />;
  if (kind === 'shield') return <IconShield />;
  if (kind === 'screen') return <IconScreen />;
  if (kind === 'eye') return <IconEye />;
  if (kind === 'branch') return <IconBranch />;
  return <IconCheck />;
}

const PHASE_INDEX: Record<string, number> = {
  preflight: 1,
  develop: 1,
  integrate: 1,
  test: 2,
  review: 3,
  awaiting_acceptance: 4,
  manual: 4,
  publish: 4,
  complete: 5
};

export function buildPipelineStages(run?: RunSummary | null, draft?: DraftDoc | null): PipelineStage[] {
  const only = Boolean(run?.testOnly || run?.profile === 'candidate');
  const blocked = Boolean(run?.paused || run?.hold || run?.reason);
  const phaseIdx = run ? (PHASE_INDEX[run.phase] ?? 1) : 0;
  const hasQuality = Boolean(run?.qualityChecks?.length) || !only;
  const hasReview = !run || Boolean(run.requiredChecks?.includes('review'));
  const isDelivery = run?.profile === 'delivery' || Boolean(run?.pr);

  const stateFor = (stageIdx: number, passedDone = false): StageState => {
    if (!run) return stageIdx === 0 ? 'passed' : 'pending';
    if (run.phase === 'complete') return 'passed';
    if (phaseIdx > stageIdx || passedDone) return 'passed';
    if (phaseIdx === stageIdx) return blocked ? 'blocked' : 'current';
    return 'pending';
  };

  const labelFor = (state: StageState, activeText: string, passedText: string, pendingText: string): string => {
    if (state === 'passed') return passedText;
    if (state === 'blocked') return bi('已阻塞', 'Blocked');
    if (state === 'failed') return bi('未通过', 'Failed');
    if (state === 'current') return activeText;
    return pendingText;
  };

  const stages: PipelineStage[] = [];
  let col = 1;

  const planState: StageState = run ? 'passed' : draft ? 'current' : 'pending';
  stages.push({
    key: 'plan',
    label: bi('需求计划', 'Requirements'),
    sublabel: labelFor(planState, bi('待排期', 'Ready'), bi('已确认', 'Confirmed'), bi('待规划', 'Drafting')),
    state: planState,
    tone: 'blue',
    icon: 'draft',
    col: col++,
    row: 1,
    rowSpan: 2
  });

  if (!only) {
    const devState = stateFor(1);
    stages.push({
      key: 'develop',
      label: bi('开发', 'Implement'),
      sublabel: labelFor(devState, bi('开发中', 'Coding'), bi('已通过', 'Passed'), bi('等待中', 'Queued')),
      state: devState,
      tone: 'purple',
      icon: 'code',
      col: col++,
      row: 1,
      rowSpan: 2
    });
  }

  const testState = stateFor(2);
  if (hasQuality) {
    stages.push({
      key: 'quality',
      label: bi('质量检查', 'Quality Gate'),
      sublabel: labelFor(testState, bi('检查中', 'Checking'), bi('已通过', 'Passed'), bi('待检查', 'Pending')),
      state: testState,
      tone: 'amber',
      icon: 'shield',
      col,
      row: 1
    });
    stages.push({
      key: 'test',
      label: bi('功能测试', 'Functional & UI'),
      sublabel: labelFor(testState, bi('验证中', 'Testing'), bi('已通过', 'Passed'), bi('待验证', 'Pending')),
      state: testState,
      tone: 'teal',
      icon: 'screen',
      col,
      row: 2
    });
    col++;
  } else {
    stages.push({
      key: 'test',
      label: bi('功能测试', 'Functional & UI'),
      sublabel: labelFor(testState, bi('验证中', 'Testing'), bi('已通过', 'Passed'), bi('待验证', 'Pending')),
      state: testState,
      tone: 'teal',
      icon: 'screen',
      col: col++,
      row: 1,
      rowSpan: 2
    });
  }

  if (hasReview) {
    const reviewState = stateFor(3);
    stages.push({
      key: 'review',
      label: bi('独立评审', 'Independent Review'),
      sublabel: labelFor(reviewState, bi('评审中', 'Reviewing'), bi('已通过', 'Approved'), bi('待评审', 'Pending')),
      state: reviewState,
      tone: 'sky',
      icon: 'eye',
      col: col++,
      row: 1,
      rowSpan: 2
    });
  }

  const releaseState: StageState = run?.phase === 'complete'
    ? 'passed'
    : phaseIdx >= 4
      ? (blocked ? 'blocked' : 'current')
      : 'pending';
  const releaseSub = run?.pr?.number
    ? `#${run.pr.number}`
    : run?.decision?.action === 'closed'
      ? bi('已终止', 'Closed')
      : labelFor(releaseState, bi('待验收', 'Awaiting'), bi('已完成', 'Completed'), bi('待交付', 'Pending'));

  stages.push({
    key: 'release',
    label: isDelivery ? 'Draft PR' : bi('验收交付', 'Delivery'),
    sublabel: releaseSub,
    state: releaseState,
    tone: isDelivery ? 'pink' : 'green',
    icon: isDelivery ? 'branch' : 'check',
    col,
    row: 1,
    rowSpan: 2
  });

  return stages;
}

export const PipelineGraph: React.FC<PipelineGraphProps> = ({
  title,
  statusLabel,
  statusTone = 'blue',
  commitSha,
  platform,
  modeBadge,
  actionLabel,
  onAction,
  stages,
  selectedStage,
  onSelectStage,
  testId
}) => {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Partial<Record<PipelineStageKey, HTMLButtonElement | null>>>({});
  const [wires, setWires] = useState<WireSegment[]>([]);

  const maxCol = Math.max(1, ...stages.map((s) => s.col));
  const plat = platform ? platformBadge(platform) : null;

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const computeWires = () => {
      if (!canvasRef.current || canvasRef.current.clientWidth < 520) {
        setWires(prev=>prev.length?[]:prev);
        return;
      }
      const box = canvasRef.current.getBoundingClientRect();
      const rects=new Map(stages.map(s=>[s.key,buttonRefs.current[s.key]?.getBoundingClientRect()]));
      const byCol = new Map<number, PipelineStage[]>();
      for (const s of stages) {
        const arr = byCol.get(s.col) || [];
        arr.push(s);
        byCol.set(s.col, arr);
      }
      const cols = [...byCol.keys()].sort((a, b) => a - b);
      const next: WireSegment[] = [];

      for (let i = 0; i < cols.length - 1; i++) {
        const fromStages = byCol.get(cols[i]) || [];
        const toStages = byCol.get(cols[i + 1]) || [];
        for (const from of fromStages) {
          const fromEl = buttonRefs.current[from.key];
          if (!fromEl) continue;
          const fr = rects.get(from.key)!;
          const x1 = fr.right - box.left;
          const y1 = fr.top + fr.height / 2 - box.top;

          for (const to of toStages) {
            const toEl = buttonRefs.current[to.key];
            if (!toEl) continue;
            const tr = rects.get(to.key)!;
            const x2 = tr.left - box.left - 3;
            const y2 = tr.top + tr.height / 2 - box.top;
            if (x2 <= x1 + 4) continue;
            const mid = x1 + (x2 - x1) * 0.52;
            const d = `M ${x1.toFixed(1)},${y1.toFixed(1)} C ${mid.toFixed(1)},${y1.toFixed(1)} ${mid.toFixed(1)},${y2.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
            const arrow = `M ${(x2 - 5).toFixed(1)},${(y2 - 3.8).toFixed(1)} L ${x2.toFixed(1)},${y2.toFixed(1)} L ${(x2 - 5).toFixed(1)},${(y2 + 3.8).toFixed(1)}`;
            next.push({
              id: `${from.key}->${to.key}`,
              d,
              arrow,
              ready: from.state === 'passed',
              progress: to.state === 'current'
            });
          }
        }
      }
      setWires(prev=>JSON.stringify(prev)===JSON.stringify(next)?prev:next);
    };

    computeWires();
    let frame=0;
    function schedule(){cancelAnimationFrame(frame);frame=requestAnimationFrame(computeWires);}
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    ro?.observe(canvas);
    window.addEventListener('resize', schedule);
    return () => {
      ro?.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
    };
  }, [JSON.stringify(stages)]);

  return (
    <section className="db-pipeline-card" data-testid={testId}>
      <div className="db-pipeline-head">
        <div className="db-pipeline-title">
          <h2>{title}</h2>
          <div className="db-pipeline-meta">
            <span className={`db-badge ${statusTone}`}>{statusLabel}</span>
            {plat && <span className={`db-badge ${plat.tone}`}>{plat.label}</span>}
            {modeBadge && <span className="db-badge neutral">{modeBadge}</span>}
            {commitSha && <code>{commitSha.slice(0, 9)}</code>}
          </div>
        </div>
        {actionLabel && onAction && (
          <button type="button" className="db-pipeline-action" onClick={onAction}>
            <span>{actionLabel}</span>
          </button>
        )}
      </div>

      <div
        id="pipeline"
        ref={canvasRef}
        className="db-pipeline-canvas"
        style={{ ['--db-cols' as string]: maxCol }}
      >
        <svg className="db-pipeline-wires" aria-hidden="true">
          {wires.map((w) => (
            <g key={w.id}>
              <path d={w.d} className={w.ready ? 'ready' : undefined} />
              {w.progress && <path d={w.d} className="progress" />}
              <path d={w.arrow} className={w.ready ? 'ready' : undefined} />
            </g>
          ))}
        </svg>

        {stages.map((stage) => {
          const isSelected = selectedStage === stage.key;
          const classes = [
            'db-station',
            stage.state,
            isSelected ? 'selected' : ''
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={stage.key}
              type="button"
              ref={(el) => { buttonRefs.current[stage.key] = el; }}
              className={classes}
              data-tone={stage.tone}
              data-stage={stage.key}
              aria-pressed={isSelected}
              title={`${stage.label} · ${stage.sublabel || labelUnitState(stage.state.toUpperCase())}`}
              style={{
                gridColumn: stage.col,
                gridRow: stage.rowSpan ? `${stage.row} / span ${stage.rowSpan}` : stage.row
              }}
              onClick={() => onSelectStage?.(stage.key)}
            >
              <span className="db-station-symbol">
                <StageIcon kind={stage.icon} />
              </span>
              <span className="db-station-text">
                <strong>{stage.label}</strong>
                <small>{stage.sublabel}</small>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
};
