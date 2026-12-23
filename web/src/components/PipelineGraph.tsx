import { StageDetails, verifiedEvidence } from './StageDetails';
import React, { useLayoutEffect, useRef, useState } from 'react';
import type { BadgeTone, DraftDoc, PipelineStage, PipelineStageKey, ProjectInfo, RunDetail, StageState } from '../types';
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
  run?: RunDetail | null;
  draft?: DraftDoc | null;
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

export function buildPipelineStages(run?: RunDetail | null, draft?: DraftDoc | null, info?: ProjectInfo | null): PipelineStage[] {
  // An unvalidated draft has no frozen execution plan.
  if (!run) return draft ? [{
    key: 'plan', label: bi('需求计划', 'Requirements'), sublabel: bi('待排期', 'Pending'),
    state: 'pending', tone: 'blue', icon: 'draft', col: 1, row: 1
  }] : [];

  const only = run.testOnly || run.profile === 'candidate';
  const closed = run.closed || run.decision?.action === 'closed';
  const blocked = run.paused || run.hold || run.reason || run.waiting?.manual?.length;
  const phases = ['preflight','develop','integrate','test','review','awaiting_acceptance','manual','publish','complete'];
  const phase = phases.indexOf(run.phase);
  const stateAt = (name: string): StageState => {
    const at = phases.indexOf(name);
    if (closed) return 'pending';
    if (phase > at) return 'passed';
    if (phase !== at || run.simulation || run.waiting?.scheduled?.length) return 'pending';
    return blocked ? 'blocked' : 'current';
  };
  const stages: PipelineStage[] = [];
  let col = 1;
  function add(key: PipelineStageKey, label: string, state: StageState, tone: BadgeTone,
    icon: PipelineStage['icon'], active: string, sublabel?: string) {
    const text = { passed: bi('已通过','Passed'), current: active, blocked: bi('已阻塞','Blocked'),
      failed: bi('未通过','Failed'), pending: closed ? bi('已终止','Closed') : run?.simulation ? bi('未演练','Not simulated') : bi('等待中','Pending') };
    stages.push({ key, label, state, tone, icon, sublabel: sublabel || text[state], col, row: 1 });
  }
  const hasPlan = Boolean(run.draftId);
  add('plan', only ? bi('测试范围','Test scope') : bi('需求计划','Requirements'),
    only || hasPlan ? 'passed' : 'pending', 'blue', 'draft', '',
    only ? [run.caseExpectations?.length ? bi(run.caseExpectations.length+' 条用例',run.caseExpectations.length+' cases') : bi('仅测试','Test only'),
      run.requiredChecks?.some(c=>c==='review'||c==='qa') ? bi('含 AI','With AI') : bi('无 AI','No AI')].join(' · ') : hasPlan ? bi('已关联','Linked') : bi('无关联计划','No linked plan'));
  col++;
  if (!only) {
    const units = Object.values(run.units || {});
    const done = units.length > 0 && units.every(u => u.state === 'PASS');
    const devState = stateAt('develop');
    const missing = !done && devState === 'passed';
    add('develop', bi('开发','Implement'), done ? 'passed' : missing ? 'pending' : devState, 'purple', 'code', bi('开发中','Coding'),
      missing ? bi('缺少完成记录','No completion record') : run.phase === 'preflight' && !closed && !done ? bi('准备检查','Preflight') : undefined);
    col++;
    if (!run.sessionMode && (run.phase === 'integrate' || (run.tasks?.length || 0) > 1)) {
      add('integrate', bi('集成','Integration'), stateAt('integrate'), 'purple', 'branch', bi('集成中','Integrating'),
        run.simulation && run.phase === 'integrate' ? bi('演练停留点','Snapshot') : undefined);
      col++;
    }
  }

  // The run owns the check list. Project modes only help name custom checks.
  const required = run.requiredChecks || [];
  const groups = new Map<PipelineStageKey, string[]>();
  for (const name of required) {
    // QA is a separate agent verdict. Local machine verification never runs it.
    if (name === 'review' || (name === 'qa' && run.manual?.localOnly)) continue;
    const mode = info?.checkModes?.[name];
    const key = name === 'visual' || mode === 'visual' || mode === 'builtin-visual' ? 'visual'
      : name === 'api' ? 'api'
      : ['functional','qa'].includes(name) || mode === 'web' || mode === 'arkui' ? 'test' : 'quality';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(name);
  }
  const rows = Math.max(1, groups.size);
  let row = 0;
  // Reaching manual acceptance says nothing about checks that never ran.
  function checkState(names: string[], name: 'test' | 'review'): StageState {
    const results = names.map(check => verifiedEvidence(run,check)?.status);
    if (results.some(s => s === 'FAIL' || s === 'INVALID')) return 'failed';
    if (results.some(s => s === 'BLOCK' || s === 'UNAVAILABLE')) return 'blocked';
    if (results.every(s => s === 'PASS')) return 'passed';
    const state = stateAt(name);
    return state === 'passed' ? 'pending' : state;
  }
  const missingLabel = (state: StageState, names: string[]) =>
    state === 'pending' && !closed && stateAt('test') === 'passed' && !run.simulation
      ? names.some(name => run.evidence?.some(e => e.check === name && e.status === 'PASS'))
        ? bi('部分未执行','Incomplete') : bi('未执行','Not run')
      : undefined;
  for (const [key, names] of groups) {
    const stage = checkState(names, 'test');
    const label = key === 'visual' ? bi('视觉验收','Visual tests') : key === 'api' ? bi('接口测试','API tests')
      : key === 'test' ? bi('功能测试','Functional tests')
      : names.length === 1 && names[0] === 'build' ? bi('构建','Build') : bi('质量检查','Quality checks');
    add(key, label, stage, key === 'quality' ? 'amber' : 'teal', key === 'quality' ? 'shield' : 'screen', bi('验证中','Testing'), missingLabel(stage, names));
    stages[stages.length - 1].checks = names;
    stages[stages.length - 1].row = ++row;
  }
  const checksCol = col;
  if (row) col++;
  if (required.includes('review')) {
    const verdict = run.evidence?.findLast(e => e.check === 'review');
    const selfReported = verdict?.status === 'PASS' && !verifiedEvidence(run,'review');
    const stage = selfReported ? 'pending' : checkState(['review'], 'review');
    add('review', bi('独立评审','Independent review'), stage,
      'sky', 'eye', bi('评审中','Reviewing'), verdict?.status==='REVIEW' ? bi('待核对证据','Evidence needed') : selfReported ? bi('仅自检','Self-check only') : missingLabel(stage, ['review']));
    stages[stages.length - 1].checks = ['review'];
    col++;
  }
  if (!only) {
    const checksMissing = run.phase === 'manual' && run.manual?.localOnly && run.manual.checkStatus !== 'PASS';
    const release = closed || checksMissing ? 'blocked' : run.phase === 'complete' ? 'passed' : phase >= 5 && !run.simulation ? 'current' : 'pending';
    add('release', run.pr ? 'PR' : bi('验收交付','Delivery'), release, 'green', 'check', bi('待验收','Awaiting acceptance'),
      closed ? bi('已终止','Closed') : checksMissing ? bi('待检查','Checks required') : run.pr?.number ? '#' + run.pr.number : run.phase === 'publish' ? bi('发布中','Publishing')
        : release === 'passed' ? bi('已完成','Completed') : undefined);
  }
  for (const stage of stages) if (stage.col !== checksCol || !row) stage.rowSpan = rows;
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
  run, draft, selectedStage,
  onSelectStage,
  testId
}) => {
  const [opened, setOpened] = useState<string>();
  const identity = run?.id || draft?.origin?.briefId || draft?.title || '';
  const detail = stages.find(s=>opened===identity+'#'+s.key && s.key===selectedStage);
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
              aria-expanded={detail?.key===stage.key}
              onClick={() => {
                setOpened(identity+'#'+stage.key);
                onSelectStage?.(stage.key);
              }}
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
      {detail && <StageDetails key={opened} stage={detail} run={run} draft={draft} close={()=>setOpened(undefined)}/>}
    </section>
  );
};
