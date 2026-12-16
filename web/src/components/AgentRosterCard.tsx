import React from 'react';
import type { Project, ProjectInfo, RunSummary } from '../types';
import { platformBadge } from '../types';
import { bi, t } from '../lib/i18n';
import { IconCode, IconDraft, IconEye, IconScreen } from './Icons';

export interface AgentRosterCardProps {
  project: Project;
  info?: ProjectInfo | null;
  focusRun?: RunSummary | null;
  modelLabel?: (role:'planner'|'developer'|'qa'|'review',run?:RunSummary|null)=>string;
  onOpenModels?: () => void;
  onOpenBindings?: () => void;
  onOpenRelease?: () => void;
  onOpenSession?: () => void;
  settledCount?: number;
  onOpenArchive?: () => void;
  className?: string;
}

export const AgentRosterCard: React.FC<AgentRosterCardProps> = ({
  project,
  info,
  focusRun,
  modelLabel=()=>'',
  onOpenModels,
  onOpenBindings,
  onOpenRelease,
  onOpenSession,
  settledCount = 0,
  onOpenArchive,
  className = ''
}) => {
  const isInbox = project.profile === 'inbox';
  const plat = platformBadge(info?.platform || project.platform);
  const devName = info?.defaultAgent || info?.developmentAgents?.[0] || 'desktop-dev';
  const qaName = info?.qaAgent || info?.qaAgents?.[0] || 'desktop-qa';
  const testDevName = info?.testDevAgent;
  const reviewName = info?.reviewAgent || info?.reviewAgents?.[0] || 'desktop-review';
  const plannerName = info?.plannerAgent || (modelLabel('planner') ? bi('需求讨论','Brief') : '');
  const selection=(role:'planner'|'developer'|'qa'|'review')=>{
    const label=modelLabel(role,role==='planner'?null:focusRun);
    return label && <small className="db-model-note" data-testid={'roster.'+role} title={label}>{label}</small>;
  };

  const isOfflineWarn = Boolean(
    focusRun?.hold?.code === 'DESKTOP_OFFLINE' ||
      focusRun?.reason === 'DESKTOP_OFFLINE' ||
      focusRun?.hold?.message?.includes('DESKTOP_OFFLINE')
  );

  if (isInbox) {
    return (
      <section className={`wb-card db-pane-card ${className}`.trim()} data-testid="agent.roster">
        <div className="wb-card-head" style={{ flex: 'none' }}>
          <h3>{t('home.envTitle')}</h3>
          <span className="db-badge neutral">{t('project.inbox')}</span>
        </div>
        <div className="db-pane-scroll">
          <div className="wb-kv">
            <div className="wb-kv-row">
              <small>{bi('项目模式', 'Mode')}</small>
              <span>{t('project.inbox')}</span>
            </div>
            <div className="wb-kv-row">
              <small>{bi('仓库接入', 'Repository')}</small>
              <span>{bi('未绑定本地 Git 仓库', 'Not connected')}</span>
            </div>
          </div>
          {onOpenBindings && (
            <button type="button" className="subtle db-inline-btn" onClick={onOpenBindings}>
              {t('home.connectRepo')}
            </button>
          )}
        </div>
        {settledCount > 0 && onOpenArchive && (
          <div className="db-crew-foot" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="subtle" style={{ padding: '4px 10px', fontSize: 12 }} onClick={onOpenArchive}>
              {`${t('nav.archive')} · ${settledCount}`}
            </button>
          </div>
        )}
      </section>
    );
  }

  const maxRepairs = info?.policy?.maxRepairs;
  const concurrency = info?.policy?.concurrency ?? info?.concurrency;

  return (
    <section className={`wb-card db-pane-card ${className}`.trim()} data-testid="agent.roster">
      <div className="wb-card-head" style={{ flex: 'none' }}>
        <h3>{bi('Agent 分工', 'Agent Roster')}</h3>
        <div className="db-gate-pills">
          {onOpenRelease && (
            <button type="button" className="subtle db-inline-btn" onClick={onOpenRelease}>
              {bi('发布配置', 'Release')}
            </button>
          )}
          {onOpenModels && (
            <button type="button" className="subtle db-inline-btn" onClick={onOpenModels}>
              {t('home.configModels')}
            </button>
          )}
        </div>
      </div>

      <div className="db-pane-scroll">
        {isOfflineWarn && (
          <div className="db-badge amber" style={{ whiteSpace: 'normal', padding: '7px 10px' }}>
            <span>
              {bi(
                '当前绑定了桌面中继模式且心跳离线。请在「配置」中切换为 CLI 自动执行。',
                'Relay mode is offline. Switch to CLI auto-execution in Configure.'
              )}
            </span>
          </div>
        )}

        <div className="db-crew-list">
          {plannerName && (
            <div className="db-crew-row">
              <span className="db-crew-icon blue"><IconDraft size={16} /></span>
              <div className="db-crew-info">
                <strong>{bi('规划', 'Planner')}</strong>
                <small>{plannerName}</small>{selection('planner')}
              </div>
              <span className="db-crew-tag">{bi('按需讨论', 'On Demand')}</span>
            </div>
          )}

          {project.profile !== 'candidate' && (
            <div className="db-crew-row">
              <span className="db-crew-icon purple"><IconCode size={16} /></span>
              <div className="db-crew-info">
                <strong>{bi('开发', 'Developer')}</strong>
                <small>{devName}</small>{selection('developer')}
              </div>
              <span className="db-crew-tag">
                {focusRun?.sessionMode ? bi('当前会话', 'Current Session') : bi('按任务续接', 'Task Resume')}
              </span>
            </div>
          )}

          <div className="db-crew-row">
            <span className="db-crew-icon teal"><IconScreen size={16} /></span>
            <div className="db-crew-info">
              <strong>{bi('测试', 'QA / Test')}</strong>
              <small>{qaName}</small>{selection('qa')}
            </div>
            <span className="db-crew-tag">{bi('独立会话', 'Isolated')}</span>
          </div>

          {testDevName && (
            <div className="db-crew-row">
              <span className="db-crew-icon pink"><IconCode size={16} /></span>
              <div className="db-crew-info">
                <strong>{bi('测试开发', 'Test Dev')}</strong>
                <small>{testDevName}</small>
              </div>
              <span className="db-crew-tag">{bi('仅改 tests/', 'Tests Only')}</span>
            </div>
          )}

          <div className="db-crew-row">
            <span className="db-crew-icon amber"><IconEye size={16} /></span>
            <div className="db-crew-info">
              <strong>{bi('评审', 'Reviewer')}</strong>
              <small>{reviewName}</small>{selection('review')}
            </div>
            <span className="db-crew-tag">{bi('独立只读', 'Read-only')}</span>
          </div>
        </div>
      </div>

      <div className="db-crew-foot" style={{ justifyContent: 'space-between', flex: 'none' }}>
        <div className="db-gate-pills">
          <span className={`db-badge ${plat.tone}`}>{plat.label}</span>
          {info?.baseSha && (
            <span>
              {info.git?.branch ? `${info.git.branch} · ` : ''}
              {info.baseSha.slice(0, 7)}
            </span>
          )}
          {concurrency !== undefined && (
            <span>{bi(`并发 ${concurrency}`, `Concurrency ${concurrency}`)}</span>
          )}
          {maxRepairs !== undefined && (
            <span>{bi(`最多修复 ${maxRepairs} 轮`, `Max repairs ${maxRepairs}`)}</span>
          )}
        </div>
        {(onOpenSession || (settledCount > 0 && onOpenArchive)) && (
          <div className="db-gate-pills">
            {onOpenSession && (
              <button type="button" className="subtle" style={{ padding: '3px 9px', fontSize: 11.5 }} onClick={onOpenSession}>
                {bi('会话摘要 →', 'Session →')}
              </button>
            )}
            {settledCount > 0 && onOpenArchive && (
              <button type="button" className="subtle" style={{ padding: '3px 9px', fontSize: 11.5 }} onClick={onOpenArchive}>
                {`${t('nav.archive')} · ${settledCount}`}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
