'use strict';
// Project rules may contribute hints, never code, URLs, selectors or DOM edits.
const {createHash}=require('node:crypto');
const kinds=new Set(['button','input','switch','checkbox','slider','tab','chart','gauge','topology','schematic','decoration','custom']);
const fields=new Set(['source','type','id','layerIncludes','groupIncludes','textIncludes','attribute','equals']);
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const safe=v=>typeof v==='string' && v.trim() && v.length<=96 && !/[\x00-\x1f]/.test(v);
function validate(rules=[]){
  if(!Array.isArray(rules)||rules.length>64)throw Error('设计适配规则应为数组，最多 64 条');
  const ids=new Set();
  return rules.map(row=>{
    const m=row?.match;
    if(!object(row)||!Object.keys(row).every(k=>['id','match','kind','component'].includes(k))||
       !/^[a-z][a-z0-9-]{0,39}$/.test(row.id)||typeof row.id!=='string'||ids.has(row.id)||
       !kinds.has(row.kind)||!object(m)||!Object.keys(m).some(k=>k!=='source')||
       !Object.entries(m).every(([k,v])=>fields.has(k)&&safe(v))||
       (!!m.attribute!==!!m.equals)||m.attribute&&!/^(data-[a-z0-9-]+|aria-label|class|role)$/.test(m.attribute)||
       row.component!==undefined&&(!safe(row.component)||!/^[\p{L}\d_.-]+$/u.test(row.component))){
      throw Error('无效或重复的设计适配规则，请检查 id、match、kind、component');
    }
    ids.add(row.id);
    return {id:row.id,match:{...m},kind:row.kind,...(row.component&&{component:row.component})};
  });
}

// Runs inside an offline renderer before <use> expansion, on the original SVG.
// Return only rule IDs and layer keys. No arbitrary attribute values leave it.
function layerMatches(rules){
  const entries=[];
  for(const el of document.body.firstElementChild.querySelectorAll('[id],[data-name]')){
    const key=el.id||el.getAttribute('data-name');
    const matches=rules.filter(r=>r.match.attribute && el.getAttribute(r.match.attribute)===r.match.equals);
    if(matches.length)entries.push([key,matches.map(r=>r.id)]);
  }
  return entries;
}

function annotate(ir,rules,source,layers=[]){
  if(!rules.length)return;
  const attributes=new Map(layers);
  const hits=Object.fromEntries(rules.map(r=>[r.id,0]));
  const report={version:1,digest:createHash('sha256').update(JSON.stringify(rules)).digest('hex'),hits,conflicts:0};
  const includes=(v,q)=>!q||String(v||'').toLowerCase().includes(q.toLowerCase());
  function visit(n){
    const group=n.meta?.groupId;
    const rows=rules.filter(({id,match:m})=>
      (!m.source||m.source===source) && (!m.type||m.type===n.type) && (!m.id||m.id===n.id) &&
      includes(n.name,m.layerIncludes)&&includes(group,m.groupIncludes)&&
      includes(typeof n.text==='string'?n.text:n.text?.content,m.textIncludes)&&
      (!m.attribute||[n.id,n.name,group].some(k=>attributes.get(k)?.includes(id))));
    if(rows.length){
      for(const r of rows)hits[r.id]++;
      const {kind,component}=rows[0];
      const conflict=rows.some(r=>r.kind!==kind||r.component!==component);
      if(conflict)report.conflicts++;
      n.meta??={};
      n.meta.designHint={source:'project',rules:rows.map(r=>r.id),...(conflict?
        {kind:'unresolved',confidence:'unknown',confirm:'conflicting rules'}:
        {kind,component,confidence:'inferred',confirm:'verify against requirement'})};
    }
    n.children?.forEach(visit);
  }
  visit(ir.root);
  ir.meta.adapters=report;
}
module.exports={validate,layerMatches,annotate};
