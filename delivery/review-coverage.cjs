'use strict';
const {revisionFor}=require('./protocol.cjs');

// Collect the actual changed line numbers, not just the @@ context range.
// A deletion uses its original line. A pure move or binary has no line.
function ranges(patch,source=new Map()){
  const paths=new Map();
  let file,old,next;
  for(const line of patch.split('\n')){
    if(line.startsWith('diff --git ')){
      file=undefined;old=next=undefined;
      const same=/^diff --git a\/(.+) b\/\1$/.exec(line);
      if(same){file=new Set();paths.set(same[1],file)}
    }else if(next===undefined&&line.startsWith('+++ b/')){
      const name=line.slice(6).replace(/\t$/,'');
      file=paths.get(name)||new Set();paths.set(name,file);
    }else if(line.startsWith('@@ ')){
      const match=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if(match){old=Number(match[1]);next=Number(match[2])}
    }else if(file&&next!==undefined){
      if(line[0]==='+'||line[0]==='-'){
        if(!source.has(file))source.set(file,new Map());
        source.get(file).set(line[0]==='+'?next:-old,line.slice(1));
      }
      if(line[0]==='+')file.add(next++);
      if(line[0]==='-')file.add(-old++);
      if(line[0]===' '){old++;next++}
    }
  }
  return Object.fromEntries([...paths].map(([name,lines])=>{
    const added=[...lines].filter(x=>x>0);
    const byNumber=source.get(lines);
    if(byNumber)source.set(name,new Map([...byNumber].filter(([n])=>!added.length||n>0).map(([n,v])=>[Math.abs(n),v])));
    source.delete(lines);
    return [name,added.length?added:[...lines].map(Math.abs)];
  }));
}
const areas=['behavior','standards','performance','memory'];
function contract(request,files,mode){
  const goals=(request.behaviors||[]).map(b=>b.id);
  const rows=request.evidence?.find(e=>e.check==='functional')?.cases||[];
  const cases=(request.cases||[]).map(c=>[c.id,rows.find(r=>r.id===c.id)?.lastAssertion?.testId]);
  const unresolved=(request.deliveryHistory?.previousNotes||[]).filter(n=>n.severity==='blocking');
  const spec={goals,cases,files,areas,disputes:['evidence','focused'].includes(mode)?unresolved.length:0};
  const examples=Object.entries(files).map(([p,lines])=>[p,lines?.[0]??null]);
  const prompt=[
    'Mandatory review receipt for PASS (also supply coverage on REVIEW to preserve the audit). Use the findings schema. Combine references to keep it short.',
    mode==='evidence'?'The code audit is already recorded for this commit. Resolve all outstanding questions against the new observations. No fresh file citations required. Flag any contradiction or newly uncovered defect.':
    'For each changed file provide a distinct note with exact path and line of a changed addition (original line for delete-only). Quote an exact changed expression (at least six characters when possible) inside backticks in your summary. Explain the affected invariant, a failure path and what prevents it. For deletion-only files cite the REMOVED expression and original line, never nearby context. For binary or mode-only files use null line. Candidate anchors [path,example line] '+JSON.stringify(examples)+'.',
    'Use [behavior], [standards], [performance], [memory] on separate concrete findings. Set behavior to each required ID at least once: '+JSON.stringify(goals)+'. Cite each case ID and its measured final control (when present) in the SAME summary with outcome: '+JSON.stringify(cases)+'.',
    spec.disputes?'For each previous blocking note in order cite [D1], [D2], etc. in a resolution with the new observation.':'',
    'If information is insufficient report REVIEW. Unsupported PASS is rejected, never inferred from length.'
  ].filter(Boolean).join('\n');
  return {spec,prompt};
}
// Headless packet providers have no schema-enforced response channel.
// Keep the wire format identical: an unanswered slot cannot count as a note.
function worksheet({files,goals,cases,disputes}){
  const slots=[];
  const paths=Object.entries(files);
  const count=Math.max(1,goals.length,paths.length);
  for(let i=0;i<count;i++){
    const [path,lines]=paths[i]||[];
    slots.push({severity:'note',behavior:goals[i]??null,path:path??null,line:lines?.[0]??null,
      summary:'[behavior] <quote and reason>'});
  }
  for(const tag of areas.slice(1))slots.push({severity:'note',behavior:null,path:null,line:null,summary:'['+tag+'] <reason>'});
  for(const [id,control] of cases){
    slots.push({severity:'note',behavior:null,path:null,line:null,
      summary:'[evidence] '+id+' '+(control||'')+' <measured outcome>'});
  }
  return [
    'End of evidence. Return ONLY JSON. status is PASS, REVIEW (missing proof) or FAIL (defect).',
    'Complete every findings row below. Keep each behavior ID and bracketed tag. Replace placeholders with concise, specific reasoning, one risk and the guard or gap per row. Additional rows allowed. For any defect or missing proof use severity "blocking" and state location, impact and precise gap.',
    paths.length?'Check each file independently of its row ordering. Set the correct changed line (example numbers only). In the same summary quote an EXACT changed expression of 6+ characters in backticks. For pure deletions use old lines, binary/mode-only null.':'',
    'Fill each [evidence] row separately: retain its ID and control, replace <measured outcome> with the actual observed value vs expectation or the specific gap. No combined case verdicts.',
    disputes?'Resolve each earlier blocker in order with a new observation marked [D1], [D2] etc.':'',
    JSON.stringify({status:'<verdict>',findings:slots})
  ].filter(Boolean).join('\n');
}
// Correct a bad location only from an unambiguous literal in the same
// changed file. Do not fuzz the line number or use text from unchanged lines.
function locate(findings,source){
  const corrected=[];
  for(const row of findings){
    const lines=source?.get(row.path);
    if(!lines||row.severity!=='note')continue;
    const quotes=Array.from(row.summary.matchAll(/`([^`\n]+)`/g),m=>m[1]).filter(s=>s.trim().length>=6);
    if(quotes.some(q=>lines.get(row.line)?.includes(q)))continue;
    const matches=new Set();
    for(const q of quotes){
      const found=[...lines].filter(([,line])=>line.includes(q));
      if(found.length===1)matches.add(found[0][0]);
    }
    if(matches.size!==1)continue;
    const [line]=matches;
    corrected.push({path:row.path,from:row.line,to:line});
    row.line=line;
  }
  return corrected;
}
function evaluate(spec,findings,source){
  const missing=[],citations=[];
  const seen=new Set();
  const rows=findings.filter(f=>{
    const body=f.summary.replace(/\[[^\]]+\]/g,'').trim().toLowerCase();
    if(/<(?:measured outcome|(?:quote and )?reason)>/i.test(body)||seen.has(body)||!/[\p{L}]/u.test(body)||!/[\s，。；：、,.:;]/u.test(body))return false;
    seen.add(body);return true;
  });
  const tagged=rows.map(r=>spec.areas.filter(tag=>r.summary.includes('['+tag+']')));
  for(const tag of spec.areas)if(!tagged.some(tags=>tags.length===1&&tags[0]===tag))missing.push('['+tag+']');
  for(const [name,lines] of Object.entries(spec.files)){
    const changed=source?.get(name);
    const cite=changed&&[...changed.values()].some(s=>s.trim().length>=6);
    let literal;
    const hit=rows.find(r=>{
      if(r.path!==name)return false;
      if(lines===null)return false; // No verified index for this path.
      if(!lines.length)return r.line===null;
      if(!lines.includes(r.line))return false;
      if(!cite)return !source||changed?.has(r.line)===true;
      const line=changed.get(r.line);
      literal=Array.from(r.summary.matchAll(/`([^`\n]+)`/g),m=>m[1])
        .find(q=>q.trim().length>=6&&line.includes(q));
      return !!literal;
    });
    if(!hit){missing.push('改动行 '+name);continue}
    // Index only the exact literal actually verified against the local patch.
    // This is context for follow-ups, never a substitute for evaluating a new diff.
    citations.push([name,hit.line,literal||null]);
  }
  for(const id of spec.goals)if(!rows.some(r=>r.behavior===id))missing.push('目标 '+id);
  const has=(s,v)=>!v||s.split(/[^a-zA-Z0-9._-]+/).some(t=>t.replace(/\.$/,'')===v)||(/[^\w.-]/.test(v)&&s.includes(v));
  for(const [id,control] of spec.cases)if(!rows.some(r=>has(r.summary,id)&&has(r.summary,control)))missing.push('用例 '+id);
  for(let i=1;i<=spec.disputes;i++)if(!rows.some(r=>r.summary.includes('[D'+i+']')))missing.push('争议 D'+i);
  return {version:1,citations,complete:!missing.length,missing,files:Object.keys(spec.files).length,
    goals:spec.goals.length,cases:spec.cases.length,digest:revisionFor([spec,findings])};
}
// Deduplicate only exact assertion text that is visible in this very prompt.
// Observations, exception values and unresolved notes are never shortened.
function compact(request,packet){
  const history=request.deliveryHistory;
  if(!history)return request;
  const {stages,units,attempts,priorAudit,...rest}=history;
  if(rest.supplements&&packet.anchors){
    rest.supplements=rest.supplements.map(s=>({...s,rows:s.rows.map(row=>{
      const file=packet.source?.get(row.file);
      if(!file||!row.assertions?.length)return row;
      const lines=new Map([...file].map(([n,text])=>[text.trim(),n]));
      const assertions=row.assertions.filter(a=>!lines.has(a));
      if(assertions.length===row.assertions.length)return row;
      return {...row,assertions,alsoExecutedAtChangedLines:row.assertions.filter(a=>lines.has(a)).map(a=>lines.get(a))};
    })}));
  }
  return {...request,deliveryHistory:rest};
}
module.exports={ranges,contract,evaluate,compact,locate,worksheet};
