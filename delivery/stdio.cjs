#!/usr/bin/env node
// Desktop hosts own this adapter, never the delivery process. stdout is JSON-RPC only.
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const path = require('node:path');

async function connect(filename) {
  const request = () => promisify(execFile)(process.execPath,
    [path.join(__dirname, 'cli.cjs'), 'up', '-c', filename], { timeout: 30000, windowsHide: true });
  // Two clients opening at the same time can race on the manager lock.
  const { stdout } = await request().catch(async () => {
    await require('node:timers/promises').setTimeout(500);
    return request();
  });
  return JSON.parse(stdout);
}

async function bridge(filename) {
  const { mcp, instance } = await connect(filename);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    let packet;
    try {
      packet = JSON.parse(line);
      const response = await fetch(mcp, { method: 'POST', redirect: 'error',
        headers: { 'X-Delivery-Instance': instance, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        signal: AbortSignal.timeout(60000), body: line });
      if (!response.ok) throw new Error('Workflow HTTP ' + response.status);
      if (response.status !== 202) console.log(JSON.stringify(await response.json()));
    } catch (error) {
      if (packet && packet.id === undefined) continue;
      console.log(JSON.stringify({ jsonrpc: '2.0', id: packet?.id ?? null,
        error: { code: packet ? -32603 : -32700, message: error.message } }));
    }
  }
}

if (require.main === module) bridge(path.resolve(process.argv[2] || 'project.yaml'))
  .catch(error => { console.error(error.message); process.exit(1); });
