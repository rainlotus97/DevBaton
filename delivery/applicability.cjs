// For auto-merge, require positive non-UI scope before omitting any visual gate.
// Existing optional, non-publishing previews still follow their configured inputs.
const {verificationScope}=require('./verification-scope.cjs');
function applicable(config, draft, required, changedPaths) {
  if(!draft?.behaviors?.length || !draft.cases?.length || !Array.isArray(required))return required;
  const noUI=draft.behaviors.every(b=>b.ui?.kind==='none');
  const merge=(config.release?.autoMerge??config.github?.autoMerge)===true;
  const scope=verificationScope({config,draft,changedPaths});
  // An unresolved scope cannot reduce publication prerequisites. The planner
  // stops before dispatch instead of running an unrelated visual comparison.
  if(merge&&scope.visual==='UNVERIFIED')return required;
  const design=draft.components?.length || draft.behaviors.some(b=>b.ui?.bindings?.length);
  return required.filter(name=>{
    if(draft.cases.some(c=>c.check===name))return true;
    const spec=config.checks?.[name];
    if(spec?.mode==='visual')return merge||config.verification?scope.visualChecks.includes(name):!!design;
    if(name==='functional' && noUI)return false;
    return true;
  });
}
module.exports={applicable};
