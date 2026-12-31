'use strict';
// Rendering only. Trust is determined by the desktop process, not by this view.
function trialEvidence(rows){
  return rows.map(r=>entry(names[r.engine]+' · 第 '+r.round+' 轮',
    [r.source==='reported'?'已回报 '+r.model:r.source==='configured'?'已指定 '+r.model+'（未核实）':'未回报型号',
      '变更 '+r.changed+' 个文件',r.review==='unknown'?'未执行独立评审':'评审 '+r.review].join(' · '))+
    '<div class="note"><small>成果摘要</small><pre>'+esc(r.tree)+'</pre>'+
    (r.receipt?'<small>本机操作回执 · '+esc(r.version)+'</small><pre>'+esc(r.receipt)+'</pre>':'')+'</div>').join('');
}
