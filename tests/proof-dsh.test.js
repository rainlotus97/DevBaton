// Operator opt-in: runs the packaged macOS Host with a temporary profile
// and uses the configured DSH API for a real multi-file workflow.
const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');

test('DSH live session from pinned discussion to reviewed multi-file candidate',{skip:!process.env.PROOF_RUN||process.env.DEVBATON_LIVE_DSH!=='1'},()=>{
  const log=execFileSync(process.execPath,['scripts/verify-dsh-desktop.cjs','--live','--plan','--local-decision'],{encoding:'utf8',timeout:450000});
  assert.match(log,/Verified isolated local acceptance and replay rejection/);
  assert.match(log,/Verified project settings preview and explicit save/);
  assert.match(log,/Cross-session ticket rejected/);
  assert.match(log,/Verified planning dsh .* 2 reused cases/);
  assert.match(log,/Confirmed displayed steps and expected results/);
  assert.match(log,/Pinned and rejected reuse/);
  assert.match(log,/Mixed-version reads and writes blocked/);
  assert.match(log,/Changed .*host.cjs.*page.cjs/);
  assert.match(log,/Host awaiting_acceptance [0-9a-f]{40}/);
  for(const check of ['build','functional','qa','review'])assert.ok(log.includes("'"+check+"', 'PASS'"));
  assert.equal(log.match(/assertions: [1-9]/g)?.length,4);
  assert.match(log,/Native evidence PNG [1-9]/);
  for(const line of log.split('\n').filter(s=>/^(Verified isolated|Verified project|Metered|Native evidence|Observed|Verified planning|Host awaiting|Changed|Phase|Cross-session)/.test(s)))console.log('observation '+line);
});

test('DSH native dialog, screenshots and case library in real host on open and reload',{skip:!process.env.PROOF_RUN||!process.env.DEVBATON_VERIFY_ROOT},()=>{
  const log=execFileSync(process.execPath,['scripts/verify-dsh.cjs'],{encoding:'utf8',timeout:410000});
  assert.equal(log.match(/Verified dialog PNG and trace without navigation/g)?.length,2);
  assert.match(log,/Pinned version in isolated session/);
  assert.match(log,/Reload devbaton/);
  console.log('observation Real DSH Web plugin: open and reload, existing project, pinned requirement, quote preserves input, native dialog no iframe or external anchor, prior run PNG decoded, Escape, library, unobstructed composer');
});

test('DSH first connection rejects a replaced Git directory then binds and resolves after reload',{skip:!process.env.PROOF_RUN||!process.env.DEVBATON_VERIFY_ROOT},()=>{
  const log=execFileSync(process.execPath,['scripts/verify-dsh.cjs','--bind'],{encoding:'utf8',timeout:410000});
  assert.match(log,/Stale confirmation rejected in DSH UI with visible error and no binding/);
  assert.match(log,/Native settings preview writes nothing until explicit save/);
  assert.match(log,/Bound from native confirmation in nested folder/);
  assert.match(log,/Auto resolved on reload in nested folder/);
  for(const s of log.split('\n').filter(s=>/^(Native settings|Stale confirmation|Bound from|Auto resolved)/.test(s)))console.log('observation '+s);
});
