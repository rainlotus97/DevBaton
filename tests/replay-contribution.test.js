const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {git}=require('../delivery/git.cjs');
const {replayContribution}=require('../delivery/replay-contribution.cjs');
test('a downstream rebuild retains only its own prior work, and rejects another scope or parent',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'replay-unit-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const run=(...args)=>git(dir,args);
  await run('init','-b','main');
  const save=async(file,body)=>{
    fs.writeFileSync(path.join(dir,file),body);
    await run('add',file);
    await run('commit','-m',body);
    return run('rev-parse','HEAD');
  };
  const inputSha=await save('upstream','old');
  await run('switch','-c','previous');
  const commit=await save('downstream','prior work');
  await run('switch','main');
  const updated=await save('upstream','new');
  await assert.rejects(replayContribution(dir,{commit,inputSha:updated},['downstream']),/parent/);
  await assert.rejects(replayContribution(dir,{commit,inputSha},['other']),/scope/);
  await replayContribution(dir,{commit,inputSha},['downstream']);
  assert.equal(await run('rev-parse','HEAD'),updated);
  assert.equal(fs.readFileSync(path.join(dir,'upstream'),'utf8'),'new');
  assert.equal(fs.readFileSync(path.join(dir,'downstream'),'utf8'),'prior work');
});
