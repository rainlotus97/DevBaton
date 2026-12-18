'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {packet,binary}=require('../delivery/dsh-packet.cjs');

test('DSH checks credentials, cancellation and obvious secrets before any tool or request',async t=>{
  const before=process.env.DEEPSEEK_API_KEY;
  t.after(()=>{if(before===undefined)delete process.env.DEEPSEEK_API_KEY;else process.env.DEEPSEEK_API_KEY=before});
  delete process.env.DEEPSEEK_API_KEY;
  await assert.rejects(packet('demo'),/DEEPSEEK_API_KEY/);
  process.env.DEEPSEEK_API_KEY='not-used';
  await assert.rejects(packet('password=example_secret'),/脱敏/);
  await assert.rejects(packet('doc'.repeat(45000)),/过大/);
  await assert.rejects(packet('demo',{signal:AbortSignal.abort()}),{name:'AbortError'});
});
test('installed headless profile terminates on timeout and cancellation',async t=>{
  try{binary()}catch{return t.skip('requires DSH headless')}
  const before=process.env.DEEPSEEK_API_KEY;
  t.after(()=>{if(before===undefined)delete process.env.DEEPSEEK_API_KEY;else process.env.DEEPSEEK_API_KEY=before});
  process.env.DEEPSEEK_API_KEY='not-used';
  await assert.rejects(packet('demo',{timeout:1}),/超时/);
  const ctrl=new AbortController();
  const run=packet('demo',{signal:ctrl.signal});
  ctrl.abort();
  await assert.rejects(run,/取消/);
});
