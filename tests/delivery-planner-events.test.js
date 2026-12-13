const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { plannerEvents } = require('../delivery/planner-events.cjs');
const { invokeAgent } = require('../delivery/worker.cjs');

function capture() {
  const events = [];
  const stream = plannerEvents(event => events.push(event));
  return { events, stream, line: value => stream.write(JSON.stringify(value) + '\r\n'),
    text: () => events.filter(e => e.type === 'text').map(e => e.text).join('') };
}
function temp(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-events-'));
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  return cwd;
}

test('Codex JSONL exposes tool names and user replies, never reasoning, commands, arguments or plan fields', () => {
  const { stream, events, text } = capture();
  const reply = { message: '确认范围', plan: { message: 'private', tasks: ['private'] } };
  const rows = [
    { type: 'item.started', item: { type: 'command_execution', id: 'private/path', command: 'private' } },
    { type: 'item.completed', item: { type: 'command_execution', id: 'private/path', exit_code: 1, aggregated_output: 'private' } },
    { type: 'item.started', item: { type: 'mcp_tool_call', id: 'call', tool: 'find_docs', arguments: 'private' } },
    { type: 'item.completed', item: { type: 'mcp_tool_call', id: 'call', tool: 'find_docs', result: 'private' } },
    { type: 'item.completed', item: { type: 'reasoning', text: 'private' } },
    { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(reply) } }
  ];
  const raw = 'private\n' + rows.map(row => JSON.stringify(row)).join('\r\n');
  for (let i = 0; i < raw.length; i += 5) stream.write(raw.slice(i, i + 5));
  assert.deepEqual(JSON.parse(stream.end()), reply);
  assert.deepEqual(events.slice(0, 4), [
    { type: 'tool', id: 'tool-1', name: 'command_execution', status: 'running' },
    { type: 'tool', id: 'tool-1', name: 'command_execution', status: 'failed' },
    { type: 'tool', id: 'tool-2', name: 'find_docs', status: 'running' },
    { type: 'tool', id: 'tool-2', name: 'find_docs', status: 'done' }
  ]);
  assert.equal(text(), reply.message);
  assert.doesNotMatch(JSON.stringify(events), /private|plan|tasks/);
});

test('Claude partial strings survive escaped quotes, Unicode and fenced JSON without replaying snapshots', () => {
  const { events, stream, line, text } = capture();
  const send = event => line({ type: 'stream_event', event });
  const delta = text => send({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
  const tool = { type: 'tool_use', name: 'Read', id: 'raw-id', input: { file_path: '/private' } };
  send({ type: 'content_block_start', content_block: tool });
  send({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'private' } });
  line({ type: 'assistant', message: { content: [tool, { type: 'thinking', thinking: 'private' }] } });
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'raw-id', content: 'private' }] } });
  send({ type: 'message_start', message: { role: 'assistant' } });
  send({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private' } });
  const reply = { message: '第一行\n第二行 "确定" 🌿', changes: { message: 'private' } };
  const body = '```json\n' + JSON.stringify(reply).replace('🌿', '\\ud83c\\udf3f') + '\n```';
  for (let i = 0; i < body.length; i++) {
    delta(body[i]);
    if (i === body.indexOf('行')) assert.equal(text(), '第一行');
  }
  line({ type: 'assistant', message: { content: [{ type: 'text', text: body }] } });
  line({ type: 'result', result: JSON.stringify(reply) });
  assert.deepEqual(JSON.parse(stream.end()), reply);
  assert.deepEqual(events.filter(e => e.type === 'tool').map(e => e.status), ['running', 'done']);
  assert.equal(text(), reply.message);
  assert.doesNotMatch(JSON.stringify(events), /private|changes|raw-id|\\ud83c/i);
});

test('untrusted tool metadata, nested keys, oversized lines and errors do not become chat content', () => {
  const { events, stream, line, text } = capture();
  stream.write('x'.repeat(1024 * 1024 + 1));
  line({ message: 'private' });
  line({ type: 'tool', id: '/private', name: 'cat /private', status: 'running' });
  line({ type: 'tool', id: '/private', name: 'cat /private', status: 'failed' });
  line({ type: 'tool', name: 'private', status: 'unknown' });
  line({ type: 'error', message: 'private' });
  line({ type: 'assistant', message: { content: [{ type: 'text', text: '```bash\nprivate\n```' }] } });
  line({ type: 'stream_event', event: { type: 'message_start' } });
  line({ type: 'text', text: '{"plan":{"message":"private"},' });
  assert.equal(text(), '');
  line({ type: 'text', text: '"message":"请确认"}' });
  assert.equal(JSON.parse(stream.end()).message, '请确认');
  assert.equal(text(), '请确认');
  assert.equal(events[0].name, 'tool');
  assert.doesNotMatch(JSON.stringify(events), /private|plan/);
});

test('custom planner receives live stdout before exit and returns one complete plan and usage counters', async t => {
  const cwd = temp(t);
  const events = [];
  const code = `
    const fs = require('node:fs');
    console.error('private stderr');
    console.log(JSON.stringify({ type:'tool', name:'read_file', id:'t1', status:'running' }));
    const timer = setInterval(() => {
      if (!fs.existsSync('ack')) return;
      clearInterval(timer);
      console.log(JSON.stringify({ type:'tool', name:'read_file', id:'t1', status:'done' }));
      const bytes = Buffer.from(JSON.stringify({type:'text',text:'先确认'})+'\\n');
      const index = bytes.indexOf('先')+1;
      process.stdout.write(bytes.subarray(0,index));
      setTimeout(() => {
        process.stdout.write(bytes.subarray(index));
        console.log(JSON.stringify({type:'text',text:'目标页'}));
        process.stdout.write(JSON.stringify({message:'先确认目标页',plan:{title:'private'},usage:{input_tokens:8,output_tokens:3}}));
      }, 5);
    }, 5);
  `;
  const config = { agents: { planner: { command: process.execPath, args: ['-e', code], readOnly: true, timeoutMs: 5000 } } };
  const answer = await invokeAgent(config, 'planner', 'prompt', { cwd, role: 'planner', readOnly: true, onEvent(event) {
    events.push(event);
    if (event.status === 'running') fs.writeFileSync(path.join(cwd, 'ack'), 'seen');
  } });
  assert.equal(answer.code, 0);
  assert.equal(JSON.parse(answer.message).plan.title, 'private');
  assert.deepEqual(answer.context.tokens, { input: 8, output: 3 });
  assert.deepEqual(events.map(e => e.status ?? e.text), ['running', 'done', '先确认', '目标页']);
  assert.doesNotMatch(JSON.stringify(events), /private|usage|plan/);
});

test('a failed terminal event cannot validate an earlier partial proposal even on process exit 0', async t => {
  const cwd = temp(t);
  for (const terminal of [
    { type: 'result', status: 'failed' },
    { type: 'result', status: 'ERROR', response: '{"message":"private"}' },
    { type: 'result', is_error: true, result: 'private error' },
    { type: 'result', subtype: 'error_max_turns' },
    { type: 'turn.failed' },
    { status: 'FAILED' }
  ]) {
    const code = `console.log(JSON.stringify({type:'text',text:JSON.stringify({message:'intermediate'})}));
      process.stdout.write(process.argv[1]);`;
    const config = { agents: { p: { command: process.execPath, args: ['-e', code, JSON.stringify(terminal)], readOnly: true } } };
    const events = [];
    const result = await invokeAgent(config, 'p', 'prompt', { cwd, role: 'planner', readOnly: true,
      onEvent: event => events.push(event) });
    assert.equal(result.code, 1);
    assert.equal(result.status, 'ERROR');
    assert.equal(result.message, '');
    assert.deepEqual(events, [{ type: 'text', text: 'intermediate' }]);
  }
});

test('stopping a turn suppresses later events even within the same stdout chunk', async t => {
  const controller = new AbortController();
  const events = [];
  const code = `process.stdout.write('{"type":"text","text":"first"}\\n{"type":"text","text":"stale"}\\n');
    setInterval(() => {}, 1000);`;
  const config = { agents: { p: { command: process.execPath, args: ['-e', code], readOnly: true, timeoutMs: 5000 } } };
  await assert.rejects(invokeAgent(config, 'p', 'prompt', { cwd: temp(t), signal: controller.signal,
    role: 'planner', readOnly: true, onEvent(event) {
      events.push(event);
      controller.abort();
    }
  }), /Canceled/);
  assert.deepEqual(events, [{ type: 'text', text: 'first' }]);
});

test('streaming is opt-in for provider CLI arguments and preserves final responses', { skip: process.platform === 'win32' }, async t => {
  const cwd = temp(t);
  const command = path.join(cwd, 'mock');
  fs.writeFileSync(command, `#!/usr/bin/env node
    const args = process.argv.slice(2);
    const format = args[args.indexOf('--output-format') + 1];
    const reply = {message:'完成',plan:{title:'private'}};
    if (format === 'stream-json') {
      console.log(JSON.stringify({type:'tool_use',tool_id:'a',tool_name:'Read'}));
      console.log(JSON.stringify({type:'tool_result',tool_id:'a',status:'success'}));
    }
    console.log(JSON.stringify({ type:'result',status:'SUCCESS',structured_output:reply,
      session_id:'session', response:'private', args }));
  `, { mode: 0o700 });
  const config = { agents: { local: { provider:'claude', command } } };
  const events = [];
  const result = await invokeAgent(config, 'local', 'prompt', {
    cwd, role: 'planner', readOnly: true, onEvent: e => events.push(e)
  });
  assert.equal(result.code, 0);
  assert.equal(result.sessionId, 'session');
  assert.equal(JSON.parse(result.message).plan.title, 'private');
  assert.match(result.log, /stream-json/);
  assert.match(result.log, /--verbose.*--include-partial-messages/);
  assert.deepEqual(events.map(e => e.status ?? e.text), ['running', 'done', '完成']);
  const standard = await invokeAgent(config, 'local', 'prompt', { cwd, role: 'qa', readOnly: true });
  assert.doesNotMatch(standard.log, /stream-json|--include-partial-messages/);
  assert.equal(standard.message, result.message);
});

test('delivery jobs expose bounded tool summaries before completion without changing result parsing',async t=>{
  const {stageJobs}=require('../delivery/jobs.cjs');
  const db=new (require('node:sqlite').DatabaseSync)(':memory:');
  const cwd=temp(t);
  const script=path.join(cwd,'runner.cjs');
  fs.writeFileSync(script,`
    console.log(JSON.stringify({type:'item.started',item:{type:'command_execution',id:'opaque',command:'private'}}));
    const poll=setInterval(()=>{
      if(!require('node:fs').existsSync('next'))return;
      clearInterval(poll);
      console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',id:'opaque',exit_code:0}}));
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'completed'}}));
    },10);
  `);
  const jobs=stageJobs(db,(_,ctx)=>invokeAgent({agents:{work:{command:process.execPath,args:[script]}}},'work','task',{...ctx,cwd}));
  t.after(async()=>{await jobs.close();db.close();});
  const started=jobs.start({jobKey:'one'});
  async function until(predicate) {
    for(let i=0;i<250;i++) {
      const row=jobs.status(started.jobId);
      if(predicate(row))return row;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail('timed out waiting for stage activity');
  }
  const live=await until(row=>row.tools?.length);
  assert.deepEqual(live.tools,[{name:'command_execution',id:'tool-1',status:'running'}]);
  assert.equal(live.state,'RUNNING');
  fs.writeFileSync(path.join(cwd,'next'),'');
  const done=await until(row=>row.state==='FINISHED');
  assert.equal(done.result.message,'completed');
  assert.equal(done.result.context.tools[0].status,'done');
});
