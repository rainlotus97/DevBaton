import React from 'react';
import type { RunDetail, RunSummary, UnitAttempt } from '../types';
import { bi, fmtTokens, labelPhase, labelUnitState, runDisplayStatus } from '../lib/i18n';

export interface AgentSessionSummaryProps {
  run: RunSummary | RunDetail;
  compact?: boolean;
}

export function callUsage(provider?:string,tokens?:NonNullable<UnitAttempt['context']>['tokens']){
  if(!tokens||tokens.input==null||tokens.output==null)return {hasUsage:false,total:undefined};
  const input=(tokens.input??0)+(provider==='claude'?(tokens.cacheRead??0)+(tokens.cacheWrite??0):0);
  return {...tokens,hasUsage:true,input,total:tokens.total??input+(tokens.output??0)};
}

function isRunDetail(run: RunSummary | RunDetail): run is RunDetail {
  return 'units' in run || 'jobs' in run || 'promptHistory' in run;
}

function continuityLabel(ctx?: UnitAttempt['context']): { text: string; tone: string } {
  if (ctx?.resumed) return { text: bi('已续接', 'Resumed'), tone: 'green' };
  if (ctx?.requestedResume || ctx?.resumeRequested) return { text: bi('已请求续接', 'Resume Req'), tone: 'blue' };
  if (ctx?.handoff) return { text: bi('新会话交接', 'Handoff'), tone: 'amber' };
  return { text: bi('新会话', 'Fresh'), tone: 'neutral' };
}

export const AgentSessionSummary: React.FC<AgentSessionSummaryProps> = ({ run, compact = false }) => {
  const detail = isRunDetail(run) ? run : null;
  const activeJobs = Object.values(detail?.jobs || {}).filter((j) => j.status === 'running' || j.tools?.length);
  const attempts: Array<{ unitId: string; attempt: UnitAttempt }> = [];

  if (detail?.units) {
    for (const [unitId, unit] of Object.entries(detail.units)) {
      for (const att of unit.attempts || []) {
        attempts.push({ unitId, attempt: {...att,...att.result} });
      }
    }
  }

  const promptCount = detail?.promptHistory?.length || attempts.length;
  const ts = run.tokenSummary;
  const hasUsage = Boolean(ts?.total?.hasUsage);
  const totalTok = ts?.total?.total || 0;
  const execMode = run.sessionMode||detail?.promptHistory?.some(item=>item.provider==='desktop') ? bi('桌面协同', 'Desktop session') : bi('CLI 后台自动', 'CLI Background');

  const cost = run.costSummary;
  const costText = cost && typeof cost.estimatedUsd === 'number' && cost.total
    ? `~$${cost.estimatedUsd.toFixed(4)}`
    : '';
  const digestParts = [
    run.digest?.headline || `${bi('阶段', 'Phase')}: ${labelPhase(run.phase)} (${runDisplayStatus(run)})`,
    run.candidateSha ? `${bi('提交', 'Commit')}: ${run.candidateSha.slice(0, 8)}` : '',
    hasUsage ? `Token: ${fmtTokens(totalTok)}` : '',
    costText ? `${bi('估算费用', 'Est. Cost')}: ${costText}` : '',
    run.hold?.message ? `${bi('阻塞原因', 'Blocker')}: ${run.hold.message}` : ''
  ].filter(Boolean);

  return (
    <details className="db-session-box" open={!compact} data-testid="agent.sessionSummary">
      <summary>
        <span>
          {bi('Agent 会话摘要', 'Agent Session Summary')}
          {promptCount > 0 ? ` · ${promptCount} ${bi('次调用', 'calls')}` : ''}
          {hasUsage ? ` · Token ${fmtTokens(totalTok)}` : ''}
          {costText ? ` · ${costText}` : ''}
        </span>
        <span className={`db-badge ${run.sessionMode ? 'blue' : 'purple'}`}>{execMode}</span>
      </summary>

      <div className="db-digest-card">
        <strong>{bi('本轮执行与用量', 'Desktop Echo Digest')}</strong>
        <span>{digestParts.join(' · ')}</span>
      </div>

      {ts?.total?.unknownAttempts ? <small className="wb-sub">{ts.total.unknownAttempts} 次调用未报告 Token，已从费用估算中排除。</small> : null}
      {hasUsage && !compact && <details><summary>用量明细 · 已报告</summary>
        <p>输入 {ts?.total?.input} · 输出 {ts?.total?.output} · 其中缓存读取 {ts?.total?.cacheRead}</p>
        {(['byUnit','byAgent','byModel'] as const).map((key,i)=><div className="db-tool-row" key={key}>
          <strong>{['任务','执行器','模型'][i]}</strong>
          {Object.entries(ts?.[key]||{}).map(([name,item])=><span key={name} className="db-badge neutral">{name} · {item.hasUsage?item.total.toLocaleString():'未报告'}</span>)}
        </div>)}
      </details>}
      {hasUsage && ts?.byStage && Object.keys(ts.byStage).length > 0 && (
        <div className="db-tool-row">
          {Object.entries(ts.byStage).map(([stage, info]) => (
            <span key={stage} className="db-badge neutral">
              {labelPhase(stage)} · {info.hasUsage!==false?fmtTokens(info.total || (info.input || 0) + (info.output || 0)):bi('未报告','Unknown')}
            </span>
          ))}
          {(ts.hotspots || []).map((spot, idx) => (
            <span key={idx} className="db-badge amber">{typeof spot==='string'?spot:spot.message}</span>
          ))}
        </div>
      )}

      {activeJobs.length > 0 && (
        <div className="db-tool-row">
          {activeJobs.flatMap((job, jIdx) =>
            (job.tools || []).slice(-6).map((tool, tIdx) => (
              <span
                key={`${jIdx}-${tIdx}`}
                className={`db-tool-chip ${tool.status === 'done' ? 'done' : tool.status === 'error' ? 'error' : 'running'}`}
              >
                <span>{tool.status === 'done' ? '✓' : tool.status === 'error' ? '!' : '◌'}</span>
                <span>{tool.name || 'tool'}</span>
              </span>
            ))
          )}
        </div>
      )}

      {!compact && attempts.length > 0 && (
        <div className="db-attempt-list">
          {attempts.slice(-8).map(({ unitId, attempt }, idx) => {
            const cont = continuityLabel(attempt.context);
            const model=attempt.context?.model||attempt.model;
            const usage=attempt.context?.tokens;
            const tok=callUsage(attempt.context?.provider||attempt.provider,usage).total;
            return (
              <div key={`${unitId}-${idx}`} className="db-attempt-item">
                <div className="db-attempt-head">
                  <strong>
                    {unitId} · {attempt.agent || attempt.provider || 'agent'}
                    {model ? ` (${model})` : ''}
                  </strong>
                  <div className="db-gate-pills">
                    <span className={`db-badge ${cont.tone}`}>{cont.text}</span>
                    {attempt.status && (
                      <span className={`db-badge ${attempt.status === 'PASS' ? 'green' : attempt.status === 'FAIL' ? 'red' : 'neutral'}`}>
                        {labelUnitState(attempt.status)}
                      </span>
                    )}
                    {tok !== undefined && <span className="db-badge neutral">{fmtTokens(tok)}</span>}
                  </div>
                </div>
                {attempt.summary && <span className="wb-sub">{attempt.summary}</span>}
              </div>
            );
          })}
        </div>
      )}
    </details>
  );
};
