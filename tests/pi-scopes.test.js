'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const edit=require('../delivery/compact-edit.cjs');
const policy=require('../delivery/model-policy.cjs');
test('Pi opt-in permits bounded multi-file edits and checks every preimage before writing',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'edits-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const paths=['a.js','b.js'];
  git('init','-q');
  for(const file of paths)fs.writeFileSync(path.join(root,file),'export const value=1;');
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgSign=false','commit','-qm','base');
  const sha=git('rev-parse','HEAD');
  assert.equal(await edit.prepare(root,sha,{paths}),undefined);
  const group=await edit.prepareGroup(root,sha,{paths});
  assert.doesNotMatch(edit.prompt('edit values',group),/\/private|\/tmp/);
  const apply=(file,before)=>edit.apply(group,JSON.stringify({summary:'changed',edits:[
    {file:0,before:'1',after:'2'},{file,before,after:'3'}]}));
  assert.throws(()=>apply(1,'missing'));
  assert.throws(()=>apply(2,'1'));
  assert.equal(git('status','--porcelain'),'');
  apply(1,'1');
  assert.match(fs.readFileSync(path.join(root,paths[1]),'utf8'),/value=3/);
  assert.throws(()=>apply(1,'1'));
});
test('Pi audit requires fresh read-only packets and rejects cross-role or partial evidence',async()=>{
  const roles=policy.defaultRoles();
  const modelRoles=require('../delivery/model-store.cjs').effective({roles,piChecks:true,piLead:{provider:'deepseek',model:'deepseek-flash'}});
  const config={modelRoles,reviewAgent:'r',agents:{r:{role:'review',provider:'codex'}}};
  assert.equal(policy.resolveAgent(config.agents.r,'review',modelRoles).readOnly,true);
  assert.equal(modelRoles.developer.provider,'codex');
  assert.throws(()=>policy.validateRoles({...modelRoles,developer:modelRoles.review}));
  const {invokeAgent}=require('../delivery/worker.cjs');
  await assert.rejects(invokeAgent(config,'r','review',{role:'review',readOnly:true}),/内联/);
});
