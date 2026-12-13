// Only explicit non-UI scope or lack of visual inputs can make a page
// gate inapplicable. Missing tools or missing tests never justify a skip.
function applicable(config, draft, required) {
  if(!draft?.behaviors?.length || !draft.cases?.length || !Array.isArray(required))return required;
  const noUI=draft.behaviors.every(b=>b.ui?.kind==='none');
  const design=draft.components?.length || draft.behaviors.some(b=>b.ui?.bindings?.length);
  return required.filter(name=>{
    if(draft.cases.some(c=>c.check===name))return true;
    const spec=config.checks?.[name];
    if(spec?.mode==='visual')return !!design;
    if(name==='functional' && noUI)return false;
    return true;
  });
}
module.exports={applicable};
