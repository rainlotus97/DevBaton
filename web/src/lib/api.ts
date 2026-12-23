import * as rawApi from '../../../delivery/desktop/ui/api.js';

export const requestJson: <T = any>(path: string, data: Record<string, unknown>, timeoutMs?: number) => Promise<T> =
  rawApi.requestJson;

export const downloadBase64File: (result: { base64: string; mime: string; filename: string }) => void =
  rawApi.downloadBase64File;
