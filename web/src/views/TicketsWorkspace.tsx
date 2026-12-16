import React, { useState } from 'react';
import type { Project, TaskRecord, WorkbenchViewDeps } from '../types';
import { bi, formatStamp, t } from '../lib/i18n';

interface TicketsWorkspaceProps {
  project: Project;
  tickets: TaskRecord[];
  deps: WorkbenchViewDeps;
}

export const TicketsWorkspace: React.FC<TicketsWorkspaceProps> = ({ project, tickets, deps }) => {
  const [selectedIds, setSelectedIds] = useState<Record<string, number>>({});
  const [status, setStatus] = useState('');
  const [copyText, setCopyText] = useState('');

  const selectedList = Object.entries(selectedIds).map(([taskId, version]) => ({ taskId, version }));

  const toggle = (item: TaskRecord, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = { ...prev };
      if (checked) next[item.taskId] = item.version;
      else delete next[item.taskId];
      return next;
    });
  };

  const handleCopyPrompt = async () => {
    const prompt = [
      '请使用 DevBaton。先核对当前目录绑定，项目不符或任务版本变化时停止。只读取以下任务及必要引用：',
      JSON.stringify({ projectId: project.id, tasks: selectedList }),
      '按依赖编排所选任务，给出并行组、写入路径、执行方式和可观察验收用例。仅给出方案等待确认，暂不开工。'
    ].join('\n');
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus(bi('已复制指令，请粘贴到当前对话。', 'Copied to clipboard.'));
    } catch {
      setCopyText(prompt);
    }
  };

  return (
    <section className="wb-card db-pane-card">
      <div className="wb-card-head" style={{ flex: 'none' }}>
        <h2>{t('plan.groupTickets')}</h2>
        <button type="button" className="subtle" onClick={() => deps.go('task', project.id)}>
          {t('home.newTask')}
        </button>
      </div>

      <div className="db-pane-scroll">
        <div className="wb-list">
          {tickets.map((item) => (
            <div key={item.taskId} className="wb-list-item">
              <div className="wb-card-head">
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={item.taskId in selectedIds}
                    onChange={(e) => toggle(item, e.target.checked)}
                  />
                  <b>{item.title || item.taskId}</b>
                </label>
                <button type="button" className="subtle" onClick={() => deps.tasks(project.id, item.taskId)}>
                  {bi('详情', 'Details')}
                </button>
              </div>
              <small>{[item.taskId, formatStamp(item.createdAt, item.updatedAt)].filter(Boolean).join(' · ')}</small>
            </div>
          ))}
        </div>
      </div>

      <div className="wb-actions" style={{ flex: 'none' }}>
        <button type="button" className="primary" disabled={!selectedList.length} onClick={handleCopyPrompt}>
          {bi('复制编排指令给当前对话', 'Copy Planning Prompt')}
        </button>
        <small className="wb-sub">
          {status || `${bi('已选 ', 'Selected ')}${selectedList.length} / ${tickets.length}`}
        </small>
      </div>

      {copyText && <textarea rows={4} readOnly value={copyText} />}
    </section>
  );
};
