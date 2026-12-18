import React from 'react';

export type DesignUsage = {sources:number;svgBytes:number;irBytes:number;textBytes:number;imageBytes:number;cacheHits:number;reads:Record<string,number>};

export function DesignSummary({usage}:{usage:DesignUsage}) {
  return <details data-testid="design.summary" className="wb-details" open>
    <summary>设计读取 · {usage.sources} 份</summary>
    <p className="wb-sub">SVG {Math.round(usage.svgBytes/1024)} KB · IR {Math.round(usage.irBytes/1024)} KB</p>
    <p>已读文本 {usage.textBytes.toLocaleString()} B · 图片 {usage.imageBytes.toLocaleString()} B</p>
    <small>摘要 {usage.reads.summary||0} · 局部 {usage.reads.region||0} · 裁剪 {usage.reads.crop||0} · 缓存命中 {usage.cacheHits}</small>
  </details>;
}
