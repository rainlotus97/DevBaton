import React from 'react';
export type SourceCard={base:string;entries:{path:string;symbols:string[]}[];references:{path:string;reason:string}[];
  dependencies:{id:string;paths:string[]}[];missing:string[];partial:boolean};
export type Coverage={cases:number;unique:number;negative:number;assertions:number;weak:string[];
  duplicates:{id:string;original:string}[];groups:{id:string;title:string;count:number;gaps:string[];required?:string[]}[]};

export function SourceDetails({source,title}:{source:SourceCard;title:string}){
  return <details className="db-disclosure" data-testid="source.card">
    <summary>{title} · {source.entries.length} 个入口 · {source.references.length} 个只读参考</summary>
    <small>基线 {source.base.slice(0,10)} · 行号供定位，集成后以工作区为准</small>
    {source.entries.map(f=><p key={f.path}><b>{f.path}</b><br/>{f.symbols.join(' · ')}</p>)}
    {source.references.map(f=><p key={f.path}>{f.reason} · {f.path}</p>)}
    {source.dependencies.map(d=><p key={d.id}>等待 {d.id} · {d.paths.join('、')}</p>)}
    {source.missing.length>0&&<p>拟新增或待定位 · {source.missing.join('、')}</p>}
    {source.partial&&<p>目录或大文件仅列出部分线索，执行时需补查。</p>}
  </details>;
}
export function CoverageView({report}:{report?:Coverage}){
  const summary='coverage-'+React.useId().replace(/[^a-zA-Z0-9_-]/g,'');
  const gaps=report?.groups.filter(g=>g.gaps.length)??[];
  return <section className="db-coverage">
    <strong data-testid="tests.coverage.title" aria-describedby={summary}>覆盖检查</strong>
    <p className="wb-sub" id={summary} data-testid="tests.coverage.summary" data-public-description="true">
      {report?.cases?`已分析 ${report.cases} 条用例，${report.unique} 个不同脚本，${report.assertions} 个值与状态断言，${report.negative} 条异常用例，${report.weak.length} 条缺少结果核对。`:'尚无可执行脚本。选择已有用例或从草案导入。'}
    </p>
    {report?.cases ? <>
      <div className="db-metrics">{[['unique',report.unique,'不同脚本'],['assertions',report.assertions,'值与状态断言'],['negative',report.negative,'异常用例'],['weak',report.weak.length,'待补结果']].map(([key,n,label])=>
        <span key={key} data-testid={'tests.coverage.'+key}><b>{n}</b>{label}</span>)}</div>
      {report.groups.length>0&&<details className="db-disclosure" open={!!gaps.length}>
        <summary>{report.groups.length} 项行为 · {gaps.length} 项有待核对</summary>
        {report.groups.map(g=><p key={g.id}><b>{g.title}</b> · {g.count} 个脚本
          {g.gaps.map(s=><span className="asset-warn" key={s}>{s}</span>)}</p>)}
      </details>}
      {!!report.duplicates.length&&<details className="db-disclosure"><summary>{report.duplicates.length} 条重复脚本</summary>
        {report.duplicates.map(d=><p key={d.id}>{d.id} 与 {d.original} 步骤相同</p>)}</details>}
      {!!report.weak.length&&<p className="asset-warn">尚未核对最终业务值 · {report.weak.join('、')}</p>}
    </>:null}
    <small className="wb-sub">按步骤检查设计覆盖。是否通过，以对应版本的运行证据为准。</small>
  </section>;
}
