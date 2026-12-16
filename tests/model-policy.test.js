const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { invokeAgent } = require('../delivery/worker.cjs');
const { assertAgentRole } = require('../delivery/agents.cjs');
const { defaultRoles, validateRoles, resolveAgent, classifyModelError } = require('../delivery/model-policy.cjs');

test('four effort defaults are independent and malformed policies cannot reach dispatch', () => {
  const initial = require('../delivery/model-store.cjs').initialRoles({
    reviewAgent:'audit', agents:{audit:{provider:'agy-cli',model:'example-low'}}
  });
  assert.equal(initial.review.effort,'low');
  assert.equal(initial.modes.review,'cli');
  const roles = defaultRoles();
  assert.deepEqual(Object.values(roles).map(r => r.effort), ['high', 'medium', 'high', 'high']);
  roles.developer.model = '  gpt-example  ';
  assert.equal(validateRoles(roles).developer.model, 'gpt-example');
  assert.equal(defaultRoles().developer.model, '');
  for (const patch of [{provider:'agy'}, {provider:'unknown'}, {model:'--other'}, {model:'a\nb'},
    {model:'a'.repeat(129)}, {effort:'unbounded'}, {args:['-c']}, {command:'script'}]) {
    assert.throws(() => validateRoles({...roles,qa:{...roles.qa,...patch}}));
  }
  assert.throws(() => validateRoles({ ...roles, extra:roles.qa }));
  assert.throws(() => validateRoles({ ...roles, review:null }));
});

test('model settings apply to the correct provider and do not cross into a custom desktop relay', () => {
  const roles = defaultRoles();
  roles.review = {provider:'claude', model:'sonnet', effort:'medium'};
  const spec = {provider:'codex',role:'review',command:'codex-path',args:['--skip-git-repo-check']};
  const resolved = resolveAgent(spec,'review',roles);
  assert.deepEqual(resolved, {provider:'claude',role:'review',args:['--model','sonnet','--effort','medium']});
  assert.equal(spec.command, 'codex-path');
  const relay = {command:'node',args:['relay.cjs']};
  assert.deepEqual(resolveAgent(relay,'developer',roles), relay);
  assert.throws(() => resolveAgent({provider:'codex',args:['--model','old']},'developer',roles), /冲突/);
});

for (const [role, alias] of Object.entries({ developer:'defaultAgent', qa:'qaAgent', review:'reviewAgent' })) {
  test(role + ' primary policy cannot silently redirect a fallback or manual reassignment', () => {
    const modelRoles = defaultRoles();
    modelRoles[role].model = 'main-model';
    const alternate = { role, provider:'claude', command:'custom-claude', args:['--model','alternate-model','--effort','medium'] };
    const config = { modelRoles, [alias]:'main', agents:{
      main:{provider:'codex', role}, manual:alternate, blocked:{provider:'agy', role}
    }};
    if (role === 'developer') {
      config.agents.backup = alternate;
      config.fallbackAgents = ['backup'];
      assert.deepEqual(assertAgentRole(config,'backup',role),alternate);
    }
    const primary = assertAgentRole(config,'main',role);
    assert.equal(primary.provider,'codex');
    assert.deepEqual(primary.args.slice(0,2),['--model','main-model']);
    assert.deepEqual(assertAgentRole(config,'manual',role,{manual:role}),alternate);
    assert.throws(() => assertAgentRole(config,'blocked',role), /已禁用/);
  });
}

test('a planner without a named profile still resolves the active role model', () => {
  const modelRoles = defaultRoles();
  modelRoles.planner = {provider:'claude', model:'planner-model', effort:'high'};
  const turn = {modelRoles,agents:{claude:{provider:'claude',role:'planner'}}};
  assert.deepEqual(assertAgentRole(turn,'claude','planner').args,['--model','planner-model','--effort','high']);
});

test('the disabled provider, shims and aliases are rejected before spawning any process', async () => {
  for (const spec of [{provider:'agy',command:'other'}, {provider:'codex',command:'/opt/bin/agy'},
    {command:'C:\\Tools\\AGY.CMD'}, {command:'Antigravity.exe'}, {command:'node',args:['/tmp/agy.js']}]) {
    await assert.rejects(invokeAgent({agents:{dev:spec}},'dev','input',{}),/已禁用 Antigravity/);
  }
});

test('role settings reach actual CLI arguments, including resume and read-only mode', {skip:process.platform==='win32'}, async t => {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-model-'));
  t.after(()=>fs.rmSync(cwd,{force:true,recursive:true}));
  const command=path.join(cwd,'offline-fixture');
  fs.writeFileSync(command,'#!/usr/bin/env node\nconsole.log(JSON.stringify({result:JSON.stringify(process.argv.slice(2))}));',{mode:0o755});
  const modelRoles=defaultRoles();
  modelRoles.developer.model='dev-model';
  modelRoles.qa={provider:'claude',model:'qa-model',effort:'medium'};
  const config={modelRoles,agents:{dev:{provider:'codex',command},qa:{provider:'claude',command}}};
  const dev=await invokeAgent(config,'dev','input',{cwd,sessionId:'prior'});
  assert.deepEqual(JSON.parse(dev.message), ['exec','--json','--sandbox','workspace-write','--model','dev-model',
    '-c','model_reasoning_effort="medium"','resume','prior','-']);
  const qa=await invokeAgent(config,'qa','input',{cwd,role:'qa',readOnly:true});
  assert.deepEqual(JSON.parse(qa.message), ['-p','--output-format','json','--permission-mode','plan','--model','qa-model',
    '--effort','medium','input']);
});

test('offline error samples from Codex, Claude, DeepSeek and Antigravity normalize to actionable, sanitized categories', () => {
  for(const [sample,code,retryable] of [
    ['Codex: hit your limit', 'QUOTA',false],
    ['Claude Code: authentication_error', 'AUTH',false],
    ['DeepSeek: 402 Insufficient Balance','QUOTA',false],
    ['Antigravity: RESOURCE_EXHAUSTED','RATE_LIMIT',true],
    ['context_length_exceeded','CONTEXT_LIMIT',false],
    ['permission_denied','PERMISSION',false],
    ['model_not_found','MODEL_UNAVAILABLE',false],
    ['ETIMEDOUT','TIMEOUT',true],
    ['ECONNRESET','NETWORK',true],
    ['overloaded_error','SERVICE_BUSY',true],
    ['invalid_request_error','INVALID_REQUEST',false],
    ['unknown','AGENT_EXIT',false]
  ]) {
    const error=classifyModelError({error:{message:sample,debug:'private-phrase'},usage:{output_tokens:429}});
    assert.equal(error.code,code,sample);
    assert.equal(error.retryable,retryable);
    assert.doesNotMatch(JSON.stringify(error),/private-phrase/);
  }
});

test('a failed JSON terminal envelope overrides process success without leaking prompt or raw output',async()=>{
  for (const terminal of [{type:'error',message:'quota exceeded'}, {type:'turn.failed',error:{code:'insufficient_quota'}},
    {type:'result',is_error:true,result:'usage limit reached'}]) {
    const source='console.log(JSON.stringify({...JSON.parse(process.argv[1]),raw:"private-phrase"}))';
    const result=await invokeAgent({agents:{dev:{command:process.execPath,args:['-e',source,JSON.stringify(terminal)]}}},
      'dev','sensitive-input',{cwd:process.cwd()});
    assert.equal(result.code,1);
    assert.equal(result.failure.code,'QUOTA');
    assert.equal(result.limited,true);
    assert.doesNotMatch(JSON.stringify(result),/sensitive-input|private-phrase/);
  }
});

test('C04 the pilot relay waits for a desktop host; only explicit CLI binding replaces it',async t=>{
  const root=path.resolve(__dirname,'../.delivery-state/self');
  if(fs.existsSync(path.join(root,'desktop.heartbeat')))return t.skip('desktop currently active');
  const relay={command:process.execPath,args:[path.join(root,'relay.cjs'),'developer']};
  const roles=defaultRoles();
  const result=await invokeAgent({modelRoles:roles,agents:{dev:relay}},'dev','test',{cwd:process.cwd()});
  assert.equal(result.failure.code,'DESKTOP_OFFLINE');
  assert.equal(result.failure.retryable,false);
  roles.developer.binding='cli';
  roles.developer.model='explicit';
  const selected=resolveAgent(relay,'developer',roles);
  assert.equal(selected.provider,'codex');
  assert.equal(selected.command,undefined);
  assert.deepEqual(selected.args.slice(0,2),['--model','explicit']);
});

test('a standalone planning turn advances only through explicitly configured models', {skip:process.platform==='win32'}, async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-planning-model-'));
  t.after(()=>fs.rmSync(cwd,{force:true,recursive:true}));
  const command=path.join(cwd,'fixture');
  fs.writeFileSync(command,'#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.includes("A")?{type:"turn.failed",error:{code:"insufficient_quota"}}:{result:"ok"}));',{mode:0o755});
  const modelRoles=defaultRoles();
  const choice=model=>({provider:'codex',model,effort:'medium'});
  modelRoles.planner={...choice('A'),fallbacks:[choice('B'),choice('C')]};
  const result=await invokeAgent({modelRoles,agents:{plan:{provider:'codex',command,role:'planner'}}},'plan','test',{cwd,role:'planner',readOnly:true});
  assert.equal(result.code,0);
  assert.deepEqual(result.context.modelAttempts.map(row=>row.model),['A','B']);
});

test('official AGY adapter sends exactly one stdin task and reads only terminal metrics', {skip:process.platform==='win32'}, async t => {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-agy-'));
  const old=process.env.PATH;
  t.after(()=>{process.env.PATH=old;fs.rmSync(cwd,{recursive:true,force:true});});
  fs.writeFileSync(path.join(cwd,'agy'),`#!/usr/bin/env node
const fs=require('fs'), input=fs.readFileSync(0,'utf8');
fs.writeFileSync('invocation',JSON.stringify({input:JSON.parse(input),args:process.argv.slice(2)}));
console.log(JSON.stringify({event:'user',message:{content:'private'}}));
const structured_output=process.argv.includes('--json-schema')?{message:'completed',plan:{detail:'hidden'}}:undefined;
console.log(JSON.stringify({event:'step',message:'private'}));
console.log(JSON.stringify({event:'result',result:{conversation_id:'new-1',status:'SUCCESS',response:'done',structured_output,usage:{input_tokens:1100,output_tokens:150,cache_read_tokens:500}}}));`,{mode:0o700});
  process.env.PATH=cwd+path.delimiter+old;
  const modelRoles=defaultRoles();
  modelRoles.developer={provider:'agy-cli',model:'example',effort:'high'};
  const config={agents:{dev:{provider:'codex',command:'custom',args:['--old']}},modelRoles};
  const r=await invokeAgent(config,'dev','example\nsecond line',{cwd});
  assert.equal(r.code,0);
  assert.equal(r.message,'done');
  assert.equal(r.sessionId,'new-1');
  assert.deepEqual(r.tokens,{input:1100,output:150,cacheRead:500});
  assert.ok(!r.log.includes('private'));
  const {input,args}=JSON.parse(fs.readFileSync(path.join(cwd,'invocation')));
  assert.deepEqual(input,{event:'user',message:{content:'example\nsecond line'}});
  assert.deepEqual(args,['--input-format','stream-json','--output-format','stream-json','--sandbox','--mode','accept-edits','--disable-slash-commands','--effort','high','--model','example']);
  for(const extra of [{command:'wrapper'},{args:['--other']},{resumeArgs:['{session}']},{readOnly:true}])
    assert.throws(()=>assertAgentRole({agents:{dev:{provider:'agy-cli',...extra}}},'dev','developer'));
  for(const role of ['planner','qa','review']){
    const roles=validateRoles({...modelRoles,[role]:{provider:'agy-cli',model:'model-low',effort:'high',binding:'cli'}});
    const cfg={modelRoles:roles,agents:{role:{role,readOnly:true,command:'old-relay'}}};
    const events=[];
    const report=await invokeAgent(cfg,'role','audit',{cwd,role,readOnly:true,schema:'schema.json',onEvent:e=>events.push(e)});
    const invocation=JSON.parse(fs.readFileSync(path.join(cwd,'invocation')));
    assert.equal(JSON.parse(report.message).message,'completed');
    assert.deepEqual(events,[{type:'text',text:'completed'}]);
    assert.equal(report.sessionId,undefined);
    assert.equal(report.context.mode,'fresh');
    assert.equal(report.context.provider,'agy-cli');
    assert.equal(invocation.args[invocation.args.indexOf('--mode')+1],'plan');
    assert.equal(invocation.args[invocation.args.indexOf('--effort')+1],'low');
    assert.ok(invocation.args.includes('--json-schema') && invocation.args.includes('--sandbox'));
    assert.ok(!invocation.args.some(a=>['--conversation','--disable-slash-commands','accept-edits','--dangerously-skip-permissions'].includes(a)));
    await assert.rejects(invokeAgent(cfg,'role','audit',{cwd,role,readOnly:true,sessionId:'new-1'}),/Only development/);
  }
  const info=await require('../delivery/model-catalog.cjs').discoverAgy(async()=>({code:0,stdout:'Fetching available models...\nalpha-1\tAlpha\n--unsafe\tbad\nalpha-1\tAlpha'}));
  assert.deepEqual(info.models,[{id:'alpha-1'}]);
});
