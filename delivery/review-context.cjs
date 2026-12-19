'use strict';
const {revisionFor,VERSION,HASH,artifactRef}=require('./protocol.cjs');

// Only the immediately preceding independent REVIEW can acknowledge evidence.
// Bind the acknowledgement to the complete reviewed inputs, including the
// exact assertion/observation bytes. Never trust a caller-provided digest alone.
function reviewBasis(request){
  const {jobKey,deliveryHistory,...contract}=request;
  return revisionFor(contract);
}
function priorReceipt(run,agent,artifacts){
  const last=run.stageAttempts?.findLast(s=>s.stage==='review');
  const check=last?.result?.check;
  const ctx=check?.context;
  if(!run.reviewSupplements?.length||!run.previousReviewNotes?.length||
     last?.status!=='REVIEW'||last.result.status!=='REVIEW'||check?.status!=='REVIEW'||
     check.version!==VERSION||check.check!=='review'||check.platform!==run.platform||
     check.agent!==agent||check.revision!==run.revision||last.candidateSha!==run.candidateSha||
     check.candidateSha!==run.candidateSha||check.evidenceGaps?.length!==0||
     ctx?.role!=='review'||ctx.mode!=='fresh'||ctx.resumed!==false||ctx.resumeRequested!==false||
     ctx.reviewMode!=='evidence'||!ctx.packetOnly||!HASH.test(ctx.reviewBasis)||
     !Array.isArray(ctx.reviewedProofs)||!ctx.reviewedProofs.length||
     !ctx.reviewedProofs.every(hash=>HASH.test(hash))||
     revisionFor(check.findings||[])!==revisionFor(run.previousReviewNotes))return;
  try{
    if(artifactRef(check.log).type!=='review/log'||!artifacts.get(check.log).length)return;
  }catch{return}
  return {basis:ctx.reviewBasis,proofs:ctx.reviewedProofs};
}

// Omit transport-only locators from the model packet. Full, revalidated
// receipts stay on the run for the gate, inspection and the next re-review.
function evidenceContext(request){
  const {priorProofs,supplements,previousNotes=[],...history}=request.deliveryHistory;
  const basis=reviewBasis(request);
  const proofs=supplements.map(revisionFor);
  const seen=new Set(priorProofs?.basis===basis&&priorProofs.proofs.every(h=>proofs.includes(h))
    ?priorProofs.proofs:[]);
  const paths=new Set(previousNotes.map(note=>note.path).filter(Boolean));
  let indexed=0;
  const unique=new Map();
  const projected=supplements.map(({caseId,rows},i)=>({
    caseId,rows:rows.map(row=>{
      const {traceRef,trace,report,artifacts,source,...content}=row;
      // A previous REVIEW is not an acknowledgement of every assertion.
      // Reuse identical content within this packet, never a title from an
      // earlier model context. Keep the source scope on each reference.
      const key=revisionFor([caseId,content]);
      if(row.file&&unique.has(key)&&unique.get(key)!==i+1)return {file:row.file,id:row.id,status:row.status,sameProofAs:unique.get(key)};
      if(row.file)unique.set(key,i+1);
      // A marker is metadata only. Keep even previously reviewed PASS rows.
      if(!seen.has(proofs[i])||!row.file||!Array.isArray(row.assertions)||row.status!=='PASS'||
          paths.has(row.file)||previousNotes.some(note=>note.summary?.includes(row.file)))return content;
      indexed++;
      return {...content,previouslyReviewed:true};
    })
  }));
  return {
    request:{...request,deliveryHistory:{...history,previousNotes,supplements:projected}},
    receipt:{reviewBasis:basis,reviewedProofs:proofs,indexedRows:indexed,proofCount:proofs.length}
  };
}
module.exports={priorReceipt,evidenceContext};
