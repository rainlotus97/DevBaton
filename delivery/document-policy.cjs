'use strict';
const {requireThat,revisionFor,isRecord}=require('./protocol.cjs');
const {normalized,controls}=require('./blackbox.cjs');

const present=v=>typeof v==='string' && Boolean(v.trim()) && !/^(?:待补充|待核对|待定|略|暂无|todo|tbd|n\/a|[-—.]+)$/i.test(v.trim());
const filled=v=>present(v) || (Array.isArray(v)||isRecord(v))&&Object.keys(v).length>0&&Object.values(v).every(filled);
const canonical=v=>typeof v==='string'?v.replace(/\s+/g,'').toLowerCase():
  Array.isArray(v)||isRecord(v)?Object.values(v).map(canonical).join('') : '';
const policy=config=>require('./workflow-config.cjs').current(config).documents;
function instructions(config){
  const p=policy(config);
  const lines=[];
  for(const [key,name] of [['story','Story 详设'],['cases','IR/SR 黑盒表']]){
    if(p[key]==='off')continue;
    lines.push(p[key]==='required'?name+'必须生成。':
      name+'由你按风险决定，计划中填写 documents.'+key+'={generate:boolean,reason:简短依据}。单点低风险修复可跳过，跨模块、持久化、接口或权限变更优先生成。');
  }
  if(p.story!=='off')lines.push('每个 behavior 写 sources（资料 ID，纯讨论用 ["brief"]）、architecture（现有能力、变更职责、数据边界）、flows（前置、状态变化、失败与恢复）、codeDesign（核对已有路径，标明拟新增路径和接口）、edgeCases（边界与不变量，文本）。写清谁在什么条件下操作、可观察结果、哪些能力复用、失败后如何恢复；按任务列文件与接口、状态归属和验收依据。PNG 只作视觉参考，纯 HTML 不推测样式，CSS 标明对应选择器与缺失资源。项目模板仅供格式参考。',p.storyTemplate);
  if(p.cases!=='off')lines.push('生成表时每个行为写 sr（如 FR-SET-004.1）、irName 和需求原文 requirement，不编造需求号。functional 写 id、owner、sr、type（功能或异常）、title、precondition、stepsText（用户动作）、priority（P0-P3）。复用 libraryId 仍写这些字段，否则另写 expected 和 steps。逐项对齐动作与预期，末步断言实际业务值。每 SR 测主流程和异常，免异常写 exceptionExemption 理由。异常核对错误码或可定位日志及应保持的状态。缺观测能力先澄清，不编造。按规则选边界，合并同类输入。记录初始数据、触发动作、结果值和清理方式。涉及保存时重进验证，异步失败核对原状态，动态值用固定数据或可复核关系。只测黑盒，结果备注留空。');
  if(lines.length)lines.push('先给用户预览并确认本版结论、详设及用例后再 adopt_plan。只读需要的行，修订时优先 changes。');
  return lines.filter(Boolean).join('\n');
}

function validateCases(draft){
  const groups=new Map(),seen=new Set();
  for(const b of draft.behaviors){
    requireThat(present(b.irName)&&typeof b.sr==='string'&&/^[\w-]+\.\d+$/.test(b.sr),b.id+' 请填写 IR 名称 irName、SR 编号 sr');
    const prev=groups.get(b.sr);
    requireThat(!prev||prev.irName===b.irName&&prev.requirement===b.requirement,b.id+' 同一 SR 的名称或描述冲突');
    for(const item of groups.values())if(item.sr.split('.')[0]===b.sr.split('.')[0])requireThat(item.irName===b.irName,'同一 IR 名称冲突');
    groups.set(b.sr,b);
  }
  for(const c of draft.cases.filter(c=>c.check==='functional')){
    const linked=draft.behaviors.filter(b=>b.cases.includes(c.id));
    requireThat(groups.has(c.sr)&&linked.length&&linked.every(b=>b.sr===c.sr),c.id+' 未关联正确的 SR');
    requireThat(['功能','异常'].includes(c.type)&&[c.title,c.precondition,c.expected,c.stepsText].every(present)&&/^P[0-3]$/.test(c.priority),
      c.id+' 请填写类型、标题、前置条件、黑盒操作、预期结果与 P0–P3 优先级');
    requireThat(!/拆包验签|审查函数|检查源代码|编译构建|bm dump|module\.json5/i.test(c.stepsText),c.id+' 请改写为用户可执行的黑盒操作');
    const key=revisionFor([c.sr,canonical(c.precondition),canonical(c.stepsText),canonical(c.expected)]);
    requireThat(!seen.has(key),c.id+' 重复用例');seen.add(key);
    requireThat(Array.isArray(c.steps)&&c.steps.length,c.id+' 缺少自动化步骤');
    const steps=normalized(c).steps;
    const script=revisionFor([c.sr,canonical(c.precondition),steps]);
    requireThat(!seen.has(script),c.id+' 与同一前置条件下的自动化步骤重复，请核对预期与测试数据');
    seen.add(script);
    requireThat(controls.includes(steps.at(-1).action)&&steps.at(-1).action!=='visible',c.id+' 请在末步提供实际状态断言，不能仅判断可见');
    if(c.type==='异常')requireThat(/日志|错误码|error code|\blog\b/i.test(c.expected),c.id+' 异常预期应核对错误码或可定位日志');
    requireThat(!c.status&&!c.result&&!c.remark&&!c.caseType&&!c.ir&&!c.irName&&!c.srDesc&&!c.expect&&!c.pre,c.id+' 请移除预填结果或重复字段');
  }
  for(const b of draft.behaviors){
    const rows=draft.cases.filter(c=>c.check==='functional'&&b.cases.includes(c.id));
    requireThat(rows.some(c=>c.type==='功能'),b.sr+' 缺少主流程黑盒用例');
    requireThat(rows.some(c=>c.type==='异常')||present(b.exceptionExemption),b.sr+' 缺少异常用例或不适用说明');
  }
}

// Only adoption writes a receipt. A client cannot approve an edited draft by
// copying the old origin or setting a confirmation flag in its JSON.
function compile(config,draft,decisions={}){
  const p=policy(config);
  const result={};
  for(const key of ['story','cases']){
    const mode=p[key];
    if(mode==='off')continue;
    const row=decisions?.[key];
    if(mode==='auto')requireThat(typeof row?.generate==='boolean'&&present(row.reason)&&row.reason.length<=240,
      '请在 documents.'+key+' 填写 generate 和简短 reason');
    result[key]=mode==='auto'?{mode,generate:row.generate,reason:row.reason}:{mode,generate:true};
  }
  if(!Object.keys(result).length)return;
  if(result.story?.generate){
    for(const b of draft.behaviors){
      for(const k of ['architecture','flows','codeDesign','edgeCases','sources'])
        requireThat(filled(b[k]),b.id+' 缺少 Story 详设 '+k);
      requireThat(Array.isArray(b.sources)&&b.sources.every(present),b.id+' 请关联有效资料');
      requireThat(new Set([b.architecture,b.codeDesign,b.flows,b.flow,b.edgeCases].map(canonical)).size===5,b.id+' 详设不能重复粘贴主流程');
    }
  }
  if(result.cases?.generate)validateCases(draft);
  return {...result,policy:revisionFor([p.story,p.cases,p.story==='off'?'':p.storyTemplate])};
}
function ensureCurrent(config,draft){
  const result=compile(config,draft,draft.documents);
  requireThat(revisionFor([result])===revisionFor([draft.documents]),'文档策略已变化，请重新提出方案并确认');
  return result;
}
function verify(db,config,draft,draftId){
  if(!ensureCurrent(config,draft))return;
  const receipt=db.prepare('SELECT digest FROM document_receipts WHERE draft=?').get(draftId||'');
  requireThat(receipt?.digest===revisionFor(draft),'方案未确认或已修改，请在需求讨论中预览并重新采纳该版本');
}
module.exports={compile,instructions,ensureCurrent,verify};
