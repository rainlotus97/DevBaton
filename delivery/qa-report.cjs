'use strict';
function accounted(report, functional) {
  const rows=report?.cases;
  if (!Array.isArray(rows) || rows.length!==functional.length) return false;
  if (!functional.every(c=>rows.some(r=>r?.id===c.id && r.lastControl===c.lastAssertion.testId &&
    ['PASS','FAIL'].includes(r.status) && typeof r.reason==='string' && r.reason.trim()))) return false;
  const first=rows.find(r=>r.status==='FAIL');
  return first ? report.status==='FAIL' && report.caseId===first.id : report.status==='PASS' && !report.caseId;
}
function summary(report) {
  const failed=report.cases.filter(c=>c.status==='FAIL');
  const count=report.cases.length;
  const text='独立 QA · '+(count-failed.length)+'/'+count+' 条通过';
  if(!failed.length)return text;
  const ids=failed.length>1?' · 失败 '+failed.map(c=>c.id).join('、'):'';
  return text+ids+' · '+failed[0].id+' '+failed[0].reason.slice(0,350);
}
module.exports={accounted,summary};
