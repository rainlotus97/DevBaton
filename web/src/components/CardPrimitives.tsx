import React, { useState } from 'react';
import type { BadgeTone } from '../types';
import { bi, getLang } from '../lib/i18n';

export function formatCompactDate(createdAt?: string, updatedAt?: string): string {
  const raw = updatedAt || createdAt;
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(getLang() === 'en' ? 'en-US' : 'zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

export function shortDepLabel(id: string, name?: string): string {
  if (!name || name === id) return id;
  if (name.length <= 24) return name;
  return `${id} (${name.slice(0, 14)}…)`;
}

export interface FileChipsProps {
  paths?: string[];
  maxVisible?: number;
  emptyText?: string;
}

export const FileChips: React.FC<FileChipsProps> = ({ paths = [], maxVisible = 3, emptyText }) => {
  const [expanded, setExpanded] = useState(false);

  if (!paths.length) {
    return emptyText ? <small className="wb-sub">{emptyText}</small> : null;
  }

  const visible = expanded ? paths : paths.slice(0, maxVisible);
  const hiddenCount = paths.length - visible.length;

  return (
    <div className="db-file-chips">
      {visible.map((p, idx) => (
        <span key={`${p}-${idx}`} className="db-file-chip" title={p}>
          {p}
        </span>
      ))}
      {paths.length > maxVisible && (
        <button
          type="button"
          className="db-chip-toggle"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
        >
          {expanded
            ? bi('收起', 'Collapse')
            : bi(`+${hiddenCount} 个文件`, `+${hiddenCount} files`)}
        </button>
      )}
    </div>
  );
};

export interface SidebarItemCardProps {
  title: string;
  statusLabel?: string;
  statusTone?: BadgeTone;
  versionLabel?: string;
  timestamp?: string;
  active?: boolean;
  dataId?: string;
  runId?: string;
  dataKey?: string;
  onClick: () => void;
}

export const SidebarItemCard: React.FC<SidebarItemCardProps> = ({
  title,
  statusLabel,
  statusTone = 'neutral',
  versionLabel,
  timestamp,
  active,
  dataId,
  runId,
  dataKey,
  onClick
}) => (
  <button
    type="button"
    className="db-nav-card wb-list-item"
    data-id={dataId}
    data-run-id={runId || undefined}
    data-key={dataKey}
    aria-current={active ? 'true' : undefined}
    onClick={onClick}
  >
    <b className="db-clamp-2" title={title}>{title}</b>
    <div className="db-item-meta">
      {statusLabel && <span className={`db-badge ${statusTone}`}>{statusLabel}</span>}
      {versionLabel && <span className="db-badge neutral">{versionLabel}</span>}
      {timestamp && <span>{timestamp}</span>}
    </div>
  </button>
);
