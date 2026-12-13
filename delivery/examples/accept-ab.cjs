'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { git } = require('../git.cjs');
const { artifacts } = require('../protocol.cjs');
const { planningTools } = require('../planning.cjs');
const { requirementTools } = require('../requirements.cjs');
const { defaultRoles } = require('../model-policy.cjs');
const { exampleTasks } = require('./demo/draft.cjs');

const key = ({briefId,version}) => ({briefId,version});
async function scenarios() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-brief-'));
  const db = new DatabaseSync(':memory:');
  const blobs = artifacts(path.join(dir,'artifacts'));
  const drafts = requirementTools(db,blobs);
  const repo = path.join(dir,'repo');
  const config = {repo,project:'devbaton',platform:'web',requiredChecks:['functional','review'],agents:{}};
  const service = () => ({call:(name,args)=>drafts[name].call(args)});
  const planning = planningTools(db,config,blobs,{service,verifyComponents(parts){
    assert.deepEqual(parts.components,[]);
  }});
  let timer;
  function close(){
    clearTimeout(timer);
    planning.close();
    db.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
  try {
    await git(dir,['init','-b','main',repo]);
    await git(repo,['commit','--allow-empty','-m','seed']);
    const plan = exampleTasks(await git(repo,['rev-parse','HEAD']));
    const call = async (name,args) => (planning.tools[name]||drafts[name]).call(args);
    async function discuss(note,reply){
      const item = await call('create_brief',{input:{note}});
      return call('answer_brief',{...key(item),reply});
    }
    const questions = ['优先接入哪个平台？','是否自动合并？','采用哪个分支？'];
    const partial = await discuss('分步确认交付策略',{message:'请确认交付策略',openQuestions:questions});
    const stale = await discuss('确认代码平台',{message:'请确认平台',openQuestions:questions.slice(0,1)});
    await call('brief_turn',{...key(stale),message:'仅 GitHub',answered:questions.slice(0,1),decisions:['仅 GitHub']});
    await assert.rejects(call('brief_turn',{...key(stale),message:'替换平台',decisions:['GitLab']}),/对话已更新/);

    const proposal = await discuss('新增告警设置',{message:'确认后加入任务池',plan});
    const changed = await discuss('调整告警设置',{message:'确认后加入任务池',plan});
    const saved = await call('adopt_plan',key(changed));
    const old = {draftId:saved.draftId,version:saved.draftVersion};
    const {revision} = await call('validate_draft',{draft:saved.draft});
    await call('update_draft',{...old,draft:{...saved.draft,title:'更新后的告警设置'}});
    await assert.rejects(call('freeze_draft',{...old,approval:revision}),/changed since approval/);

    const aliases = new Map(Object.entries({partial,stale,proposal,changed}));
    const handlers = Object.fromEntries(['list_briefs','adopt_plan','list_drafts','get_draft','validate_draft'].map(name=>[name,args=>call(name,args)]));
    handlers.get_brief = ({briefId}) => call('get_brief',{briefId:aliases.get(briefId)?.briefId||briefId});
    function listenBrief(id,res){
      planning.listen(id,res);
      if(id!==partial.briefId || timer)return;
      // A second client answers only after the first browser has subscribed.
      timer=setTimeout(()=>call('brief_turn',{...key(partial),message:'仅 GitHub，不自动合并',
        answered:questions.slice(0,2),decisions:['仅 GitHub','不自动合并']}),900);
    }
    const modelPolicyFile = id=>path.join(dir,id+'.json');
    const roles = defaultRoles();
    roles.developer.fallbacks = ['A','B'].map(model=>({provider:'codex',model,effort:'low'}));
    fs.writeFileSync(modelPolicyFile('order'),JSON.stringify({version:'v1',roles}));
    return {handlers,listenBrief,modelPolicyFile,close};
  } catch(error) {
    close();
    throw error;
  }
}
module.exports={scenarios};
