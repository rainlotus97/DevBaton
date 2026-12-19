// Operator opt-in: runs the packaged macOS Host with a temporary profile
// and uses the configured DSH API for a real multi-file workflow.
const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');

test('DSH live session from pinned discussion to reviewed multi-file candidate',{skip:!process.env.PROOF_RUN||process.env.DEVBATON_LIVE_DSH!=='1'},()=>{
  const log=execFileSync(process.execPath,['scripts/verify-dsh-desktop.cjs','--live','--plan'],{encoding:'utf8',timeout:450000});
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
  for(const line of log.split('\n').filter(s=>/^(Metered|Native evidence|Observed|Verified planning|Host awaiting|Changed|Phase|Cross-session)/.test(s)))console.log('observation '+line);
});

test('DSH native dialog, screenshots and case library in real host on open and reload',{skip:!process.env.PROOF_RUN||!process.env.DEVBATON_VERIFY_ROOT},()=>{
  const log=execFileSync(process.execPath,['scripts/verify-dsh.cjs'],{encoding:'utf8',timeout:410000});
  assert.equal(log.match(/Verified dialog PNG and trace without navigation/g)?.length,2);
  assert.match(log,/Pinned version in isolated session/);
  assert.match(log,/Reload devbaton/);
  console.log('observation Real DSH Web plugin: open and reload, existing project, pinned requirement, quote preserves input, native dialog no iframe or external anchor, prior run PNG decoded, Escape, library, unobstructed composer');
});
