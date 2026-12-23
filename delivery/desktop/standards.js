import {bi} from './ui/i18n.js';

export function standardsPanel({$,wf,active}){
  const dialog=$('standardsPanel'), status=$('standardsStatus'), save=$('standardsSave');
  const story=$('storyMode'), cases=$('caseMode'), prompt=$('storyTemplate'), svg=$('svgAdapters');
  let revision, projectId, epoch=0;
  const refresh=()=>{
    prompt.disabled=story.value==='off';
    $('storyOptions').hidden=prompt.disabled;
    $('caseOptions').hidden=cases.value==='off';
    $('strategyNote').hidden=![story,cases].some(x=>x.value==='auto');
  };
  for(const field of [story,cases]){
    for(const [value,label] of [['off',bi('关闭','Off')],['auto',bi('由 AI 判断','AI decides')],['required',bi('必须生成','Required')]])
      field.append(new Option(label,value));
    field.onchange=refresh;
  }
  function tab(showRules){
    $('documentOptions').hidden=showRules;
    $('svgOptions').hidden=!showRules;
    $('standardsDocs').setAttribute('aria-pressed',String(!showRules));
    $('standardsSvg').setAttribute('aria-pressed',String(showRules));
  }
  $('standardsDocs').onclick=()=>tab(false);
  $('standardsSvg').onclick=()=>tab(true);
  $('standardsClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{epoch++;};
  $('standardsOpen').onclick=async()=>{
    $('moreMenu').open=false;
    const project=active();
    if(!project)return;
    const ticket=++epoch;
    projectId=project.id;
    $('standardsProject').textContent=project.label||project.id;
    tab(false);
    status.textContent=bi('正在读取项目设置…','Loading settings…');
    save.disabled=true;
    $('standardsBody').hidden=true;
    dialog.showModal();
    try{
      const data=await wf.invoke(projectId,'workflow_settings',{});
      if(ticket!==epoch)return;
      revision=data.revision;
      const docs=data.effective.documents||{};
      story.value=docs.story||'off';cases.value=docs.cases||'off';
      prompt.value=docs.storyTemplate||'';
      svg.value=JSON.stringify(data.effective.design.preprocess.adapters||[],null,2);
      $('standardsBody').hidden=false;
      $('standardsBody').querySelectorAll('select,textarea').forEach(el=>{el.disabled=!!project.preview;});
      refresh();
      if(project.preview)prompt.disabled=true;
      status.textContent=project.preview?bi('只读预览，无法修改项目规范。','Read-only preview.'):bi('仅影响新方案和新导入的设计。','Applies to new plans and imports.');
      save.disabled=!!project.preview;
    }catch(e){if(ticket===epoch)status.textContent=e.message;}
  };
  save.onclick=async()=>{
    const ticket=epoch;
    let adapters;
    try{adapters=JSON.parse(svg.value);}
    catch{tab(true);svg.focus();status.textContent=bi('请检查 SVG 规则的 JSON 格式。','Invalid SVG rules JSON.');return;}
    if(active()?.preview||active()?.id!==projectId)return dialog.close();
    save.disabled=true;
    $('standardsBody').inert=true;
    try{
      const patch={documents:{story:story.value,cases:cases.value,storyTemplate:prompt.value.trim()},design:{preprocess:{adapters}}};
      await wf.invoke(projectId,'workflow_settings',{patch,revision,apply:true});
      if(ticket!==epoch)return;
      const data=await wf.invoke(projectId,'workflow_settings',{});
      if(ticket!==epoch)return;
      revision=data.revision;
      status.textContent=bi('已保存。下次拆分或导入时生效。','Saved for the next plan or import.');
    }catch(e){if(ticket===epoch)status.textContent=e.message;}
    finally{if(ticket===epoch)save.disabled=false;$('standardsBody').inert=false;}
  };
}
