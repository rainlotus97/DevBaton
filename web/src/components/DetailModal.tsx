import React, { useEffect } from 'react';
import { bi } from '../lib/i18n';

export interface DetailModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const DetailModal: React.FC<DetailModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  badge,
  footer,
  children
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="db-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="db-modal-panel">
        <div className="db-modal-head">
          <div className="db-modal-title">
            <div className="db-item-meta">
              {badge}
              {subtitle && <span>{subtitle}</span>}
            </div>
            <h3>{title}</h3>
          </div>
          <button
            type="button"
            className="subtle db-modal-close"
            aria-label={bi('关闭', 'Close')}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="db-modal-body">{children}</div>
        {footer && <div className="db-modal-foot">{footer}</div>}
      </div>
    </div>
  );
};

export const LoadingBar: React.FC<{ active: boolean }> = ({ active }) => (
  <div className={`db-loading-bar ${active ? 'active' : ''}`} aria-hidden="true" />
);

export const PageLoading = () => (
  <div className="db-page-loading wb-sub" role="status" aria-busy="true">
    <LoadingBar active />
    {bi('读取中…', 'Loading…')}
  </div>
);
