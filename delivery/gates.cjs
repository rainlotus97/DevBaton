'use strict';

const { artifactRef, revisionFor } = require('./protocol.cjs');
const categories = new Set(['DEVICE_UNAVAILABLE','SCREENSHOT_UNAVAILABLE','TEST_ENVIRONMENT','SERVICE_UNAVAILABLE']);

function verifiedBlock(row, candidateSha, artifacts) {
  if (row?.status !== 'BLOCK' || !categories.has(row.category) || !row.id ||
      typeof row.summary !== 'string' || !row.summary.trim() || !candidateSha) return false;
  try {
    const ref = artifactRef(row.blockProof);
    if (ref.type !== 'test/block' || ref.sha256 !== revisionFor({
      caseId:row.id, candidateSha, reason:row.summary, category:row.category
    })) return false;
    if (artifacts) artifacts.get(ref); // Checks the digest against the actual stored bytes.
    return true;
  } catch { return false; }
}

function acceptable(check) {
  const rows = check.cases || [];
  if (!Array.isArray(rows)) return false;
  if (check.status==='PASS') return rows.every(row=>row.status==='PASS');
  return check.status==='BLOCK' && !['qa','review'].includes(check.check) &&
    rows.some(row=>row.status==='BLOCK') && rows.every(row=>
      row.status==='PASS' || verifiedBlock(row,check.candidateSha));
}

function blocks(run) {
  return (run.evidence || []).flatMap(check=>(check.cases || []).filter(c=>c.status==='BLOCK')
    .map(({id,summary,category,blockProof})=>({id,check:check.check,summary,category,blockProof})));
}

function mergeAllowed(run) {
  return !run.decision?.waiveBlocks && !blocks(run).length &&
    !(run.evidence || []).some(check=>check.status==='BLOCK');
}
module.exports = { verifiedBlock, acceptable, blocks, mergeAllowed };
