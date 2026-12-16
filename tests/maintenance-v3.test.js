const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {artifacts}=require('../delivery/protocol.cjs');
const {manage}=require('../delivery/desktop/storage.cjs');
const {discover}=require('../delivery/model-catalog.cjs');

test('cleanup requires a current preview, respects active runs and follows nested evidence',async t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'baton-gc-'));
  const root=path.join(state,'artifacts');
  const store=artifacts(root);
  fs.mkdirSync(path.join(state,'workflow'));
  const db=new DatabaseSync(path.join(state,'workflow','delivery.sqlite'));
  t.after(()=>{db.close();fs.rmSync(state,{recursive:true,force:true});});
  db.exec('CREATE TABLE runs(data TEXT); CREATE TABLE svg_compiled(owner TEXT, ref TEXT, lease TEXT, expires INTEGER);');
  const old=data=>{
    const {sha256}=store.put('test',data);
    const file=path.join(root,sha256);
    fs.utimesSync(file,1,1);
    return sha256;
  };
  const leaf=old(Buffer.from('image'));
  const pin=old({frames:[leaf]});
  const cached=old({design:true});
  const orphan=old({unused:true});
  const fresh=store.put('image/png',Buffer.from('new')).sha256;
  const link=path.join(root,'f'.repeat(64));
  if(process.platform!=='win32')fs.symlinkSync(path.join(root,leaf),link);
  db.prepare("INSERT INTO svg_compiled VALUES ('owner',?,NULL,NULL)").run(cached);
  const run=phase=>db.prepare('UPDATE runs SET data=?').run(JSON.stringify({phase,pin}));
  db.exec("INSERT INTO runs VALUES ('{}')");
  run('awaiting_acceptance');
  const cfg={id:'local',state};
  const invoke=(action,revision)=>manage({resolve:async()=>({info:{workspaceKey:'owner'}}),
    registeredConfigs:()=>[cfg]},{projectId:'local',action,revision});
  let report=await invoke();
  assert.equal(report.unused,1);
  assert.equal(report.busy,true);
  await assert.rejects(invoke('orphans',report.revision),/运行中/);
  run('complete');
  report=await invoke();
  await assert.rejects(invoke('orphans','stale'),/重新预览/);
  assert.equal((await invoke('cache',report.revision)).cleared,1);
  await assert.rejects(invoke('orphans',report.revision),/重新预览/);
  report=await invoke();
  assert.equal(report.unused,2);
  cfg.artifacts=root;
  await assert.rejects(invoke('orphans',report.revision),/外部管理/);
  delete cfg.artifacts;
  assert.equal((await invoke('orphans',report.revision)).removed,2);
  for(const id of [leaf,pin,fresh]) assert.ok(fs.existsSync(path.join(root,id)));
  for(const id of [cached,orphan])assert.ok(!fs.existsSync(path.join(root,id)));
  if(process.platform!=='win32')assert.ok(fs.lstatSync(link).isSymbolicLink());
});

test('preview registries without project storage cannot inspect or delete real artifacts',async()=>{
  const registry={resolve:async()=>({info:{profile:'local'},preview:true})};
  assert.deepEqual(await manage(registry,{projectId:'preview'}),{available:false,reason:'preview'});
  for(const action of ['cache','orphans']){
    await assert.rejects(manage(registry,{projectId:'preview',action}),/未开放/);
  }
});

test('single-provider discovery avoids unrelated CLI probes and reports unverified local settings',async()=>{
  const calls=[];
  const probeImpl=async cmd=>{calls.push(cmd);return {code:0,stdout:'one\tName\ntwo\tName'};};
  const agy=await discover({probeImpl},'agy-cli');
  assert.deepEqual(calls,['agy']);
  assert.deepEqual(Object.keys(agy),['agy-cli']);
  assert.equal(agy['agy-cli'].models.length,2);
  await assert.rejects(discover({probeImpl},'constructor'),/未知模型来源/);
  const env={ANTHROPIC_AUTH_TOKEN:'secret-987',ANTHROPIC_MODEL:'model-local'};
  const {claude}=await discover({env,settingsPath:'nonexistent',probeImpl,fetchImpl:async(_,opts)=>{
    assert.equal(opts.redirect,'error');
    throw Error('network unavailable: secret-987');
  }},'claude');
  assert.equal(claude.source,'settings');
  assert.equal(claude.loggedIn,null);
  assert.deepEqual(claude.models,[{id:'model-local'}]);
  assert.ok(!JSON.stringify(claude).includes('secret-987'));
  assert.deepEqual(calls,['agy']);
});

test('ArkUI targets share the same checks and declare device family explicitly',async()=>{
  const {validate}=require('../delivery/verify/board.cjs');
  const {deviceProfile}=require('../delivery/verify/arkui-device.cjs');
  const cfg={bundle:'com.example.demo',ability:'Main',hap:'demo.hap',
    cases:[{id:'demo',steps:[{action:'text',testId:'save',value:'OK'}]}]};
  assert.equal(deviceProfile(cfg).system,'openharmony');
  for(const system of ['openharmony','harmonyos']){
    validate({...cfg,system});
    assert.throws(()=>validate({...cfg,system,cases:[]}));
  }
  assert.throws(()=>validate({...cfg,system:'unknown'}),/系统/);
});
