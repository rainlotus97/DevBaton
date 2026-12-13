'use strict';

// Snapshots are the sole input. No prompt, additional model, or IR conversion.
function briefDocument(item, kind) {
  const {behaviors, cases, tasks, title, components=[]}=item.plan;
  const clean=value=>String(value??'').replace(/[&<>]/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[x]))
    .replace(/([\\`*_\[\]|])/g,'\\$1').replace(/[\r\n]+/g,' ');
  const lines=['# '+clean(title),'','讨论版本 '+item.version+' · '+kind,''];
  if(kind==='Story'){
    for(const s of behaviors){
      lines.push('## '+clean(s.id)+' · '+clean(s.requirement),'',clean(s.flow),'');
      if(s.edgeCases)lines.push('边界与异常 · '+clean(s.edgeCases),'');
      lines.push('关联任务 · '+tasks.filter(t=>t.behaviors.includes(s.id)).map(t=>t.id).join('、'),
        '', '验收用例 · '+s.cases.join('、'),'');
      for(const b of s.ui?.bindings||[])lines.push('- '+[b.instance,b.node,b.event].map(clean).join(' · '));
    }
  } else if(kind==='用例'){
    lines.push('以下为计划用例，执行结果请查看交付记录。','');
    for(const t of cases){
      lines.push('## '+clean(t.id)+' · '+clean(t.expected),'',clean(t.owner)+' / '+clean(t.check),'');
      for(const [i,x] of (t.steps||[]).entries())lines.push((i+1)+'. '+[x.action,x.testId||x.path,x.value,x.status].filter(v=>v!=null).map(clean).join(' · '));
      lines.push('');
    }
  } else {
    lines.push('| 任务 | 前置 |','| --- | --- |');
    for(const t of tasks)lines.push('| '+clean(t.id+' '+t.title)+' | '+(t.dependsOn?.join('、')||'—')+' |');
    if(components.length)lines.push('','## 设计引用','',...components.map(c=>'- '+clean(c.id+' '+c.name)));
  }
  return lines.join('\n');
}

function renderBriefDocs(item,root){
  const docs=node('div',undefined,'brief-docs');
  docs.dataset.testid='docs.open';
  const panel=node('div',undefined,'brief-doc-content');
  const exportButton=(kind)=>button('导出 Markdown',()=>{
    const blob=new Blob([briefDocument(item,kind)],{type:'text/markdown;charset=utf-8'});
    const a=node('a');
    a.download='DevBaton-'+item.briefId+'-v'+item.version+'-'+kind+'.md';
    a.href=URL.createObjectURL(blob);a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  });
  for(const [kind,id,label] of [['Story','story','Story · '+item.plan.behaviors.length],['用例','tests','测试用例 · '+item.plan.cases.length],['流程','design','依赖与设计']]){
    const tab=button(label,()=>{
      const open=tab.getAttribute('aria-expanded')!=='true';
      for(const child of docs.children)child.setAttribute('aria-expanded','false');
      panel.replaceChildren();
      if(!open)return;
      tab.setAttribute('aria-expanded','true');
      panel.append(exportButton(kind));
      if(kind==='流程'){
        const graph=node('div');graph.dataset.testid='docs.dependencies';panel.append(graph);
        const names=new Map(item.plan.tasks.map(t=>[t.id,t.title]));
        for(const t of item.plan.tasks){
          const row=node('p');
          row.append(node('b',t.id+'  '+t.title),node('small',t.dependsOn?.length?'等候 '+t.dependsOn.map(k=>names.get(k)).join('、'):'可独立开始'));
          graph.append(row);
        }
        for(const c of item.plan.components||[]){
          const figure=node('figure');figure.append(node('figcaption',c.name));panel.append(figure);
          call('brief_thumbnail',{briefId:item.briefId,version:item.version,sourceId:c.id}).then(r=>{
            if(!figure.isConnected)return;
            const img=new Image();img.alt=c.name;img.dataset.testid='docs.thumbnail';
            const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(r.base64),x=>x.charCodeAt(0))],{type:r.type}));
            img.onload=img.onerror=()=>URL.revokeObjectURL(url);
            img.src=url;figure.append(img);
          }).catch(()=>figure.append(node('small','无法显示预览，请查看原始资料')));
        }
        return;
      }
      if(kind==='用例')panel.append(node('small','计划用例 · 执行结果见交付记录'));
      for(const row of kind==='Story'?item.plan.behaviors:item.plan.cases){
        const line=node('details');
        line.append(node('summary',row.id+'  '+(row.requirement||row.expected)));
        line.ontoggle=()=>{
          if(!line.open||line.childElementCount>1)return;
          if(kind==='Story'){
            const p=node('p',row.flow);p.dataset.testid='docs.storyFlow';line.append(p);
            if(row.edgeCases)line.append(node('p',row.edgeCases));
            line.append(node('small','关联用例 · '+row.cases.join('、')));
          }else{
            const list=node('ol');list.dataset.testid='docs.testIds';
            for(const x of row.steps||[])list.append(node('li',[actionTitles[x.action]||x.action,x.testId||x.path,x.value,x.status].filter(v=>v!=null).join(' · ')));
            line.append(node('small',row.owner+' · '+row.check),list);
          }
        };
        panel.append(line);
      }
    });
    tab.dataset.testid='docs.'+id;tab.setAttribute('aria-expanded','false');docs.append(tab);
  }
  root.append(docs,panel);
}
if(typeof module!=='undefined')module.exports={briefDocument};
