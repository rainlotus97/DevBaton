import * as rawI18n from '../../../delivery/desktop/ui/i18n.js';

export const getLang: () => 'zh-CN' | 'en' = rawI18n.getLang;
export const setLang: (lang: string) => string = rawI18n.setLang;
export const isEn: () => boolean = rawI18n.isEn;
export const t: (key: string, fallback?: string) => string = rawI18n.t;
export const bi: (zh: string, en: string) => string = rawI18n.bi;
export const formatDate: (value?: string) => string = rawI18n.formatDate;
export const formatStamp: (createdAt?: string, updatedAt?: string) => string = rawI18n.formatStamp;
export const fmtTokens: (n?: number) => string = rawI18n.fmtTokens;
export const labelProgress: (status?: string) => string = rawI18n.labelProgress;
export const labelPhase: (phase?: string) => string = rawI18n.labelPhase;
export const labelDeliveryStatus: (status?: string) => string = rawI18n.labelDeliveryStatus;
export const labelUnitState: (state?: string) => string = rawI18n.labelUnitState;
export const labelCheck: (name: string, projectInfo?: unknown) => string = rawI18n.labelCheck;
export const runDisplayStatus: (run?: unknown) => string = rawI18n.runDisplayStatus;
export const classifyDeliveryStatus: (draft?: unknown, run?: unknown) => string = rawI18n.classifyDeliveryStatus;
