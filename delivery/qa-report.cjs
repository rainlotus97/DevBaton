'use strict';
function accounted(report, functional) {
  const rows=report?.cases;
  if (!Array.isArray(rows) || rows.length!==functional.length) return false;
  if (!functional.every(c=>rows.some(r=>r?.id===c.id && r.lastControl===c.lastAssertion.testId &&
    ['PASS','FAIL','BLOCK'].includes(r.status) && typeof r.reason==='string' && r.reason.trim()))) return false;
  const first=rows.find(r=>r.status==='FAIL');
  if (!first && report.status==='FAIL') return rows.find(r=>r.status==='BLOCK')?.id===report.caseId && !!report.caseId;
  return first ? report.status==='FAIL' && report.caseId===first.id : report.status==='PASS' && !report.caseId;
}
function summary(report) {
  const failed=report.cases.filter(c=>c.status==='FAIL');
  const blocked=report.cases.filter(c=>c.status==='BLOCK');
  const count=report.cases.length;
  const passed=count-failed.length-blocked.length;
  const text='独立 QA · '+passed+'/'+count+' 条通过'+(blocked.length?'，'+blocked.length+' 条阻塞':'');
  if(!failed.length)return text;
  const ids=failed.length>1?' · 失败 '+failed.map(c=>c.id).join('、'):'';
  return text+ids+' · '+failed[0].id+' '+failed[0].reason.slice(0,350);
}
// Called only after IDs, last controls and declared verdict have been validated.
// A model may flag missing evidence, but cannot create a waivable environment block.
function gateStatus(report, functional) {
  if(report.status!=='PASS')return report.status;
  const passed=new Set(functional.filter(c=>c.status==='PASS').map(c=>c.id));
  return report.cases.some(c=>c.status==='BLOCK'&&passed.has(c.id))?'FAIL':'PASS';
}
function invalidReason(report,functional){
  if(!Array.isArray(report?.cases))return '独立 QA 未返回逐项核验记录';
  const gaps=functional.filter(c=>report.cases.filter(r=>r?.id===c.id&&
    r.lastControl===c.lastAssertion?.testId).length!==1);
  return gaps.length?'独立 QA 缺项、重复或末次控件不匹配 · '+gaps.slice(0,8).map(c=>c.id).join('、'):
    '独立 QA 结论与逐项记录不一致，请核对日志';
}
// The functional driver owns execution. The separate QA agent audits
// those observations. Keep the passing rationale and its evidence join.
function assessments(report,functional){
  const traces=new Map(functional.map(row=>[row.id,row.trace?.sha256]));
  const {brief}=require('./blackbox.cjs');
  return report.cases.map(({id,status,lastControl,reason})=>({
    id,status,lastControl,reason:brief(reason,350),traceSha:traces.get(id)
  }));
}
module.exports={accounted,summary,gateStatus,invalidReason,assessments};
