// For auto-merge, require positive non-UI scope before omitting any visual gate.
// Existing optional, non-publishing previews still follow their configured inputs.
const {verificationScope}=require('./verification-scope.cjs');
function applicable(config, draft, required, changedPaths) {
  if(!draft?.behaviors?.length || !draft.cases?.length || !Array.isArray(required))return required;
  const noUI=draft.behaviors.every(b=>b.ui?.kind==='none');
  const merge=(config.release?.autoMerge??config.github?.autoMerge)===true;
  const scope=merge&&verificationScope({config,draft,changedPaths});
  const design=draft.components?.length || draft.behaviors.some(b=>b.ui?.bindings?.length);
  return required.filter(name=>{
    if(draft.cases.some(c=>c.check===name))return true;
    const spec=config.checks?.[name];
    if(spec?.mode==='visual')return merge?scope.visual==='REQUIRED':!!design;
    if(name==='functional' && noUI)return false;
    return true;
  });
}
module.exports={applicable};
