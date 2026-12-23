const net = require('node:net');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { requireThat } = require('./protocol.cjs');
const { worktree, removeWorktree } = require('./git.cjs');
const { runProcess } = require('./jobs.cjs');

async function freePort() {
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

function previews(config) {
  const active = new Map();
  const spec = config.preview || Object.values(config.checks || {}).find(check => check.mode === 'web');
  const available = !!(config.repo && config.platform === 'web' && spec?.start?.some(arg => arg.includes('{port}')));
  async function stop(id) {
    const item = active.get(id);
    if (!item) return;
    item.controller.abort();
    await item.done;
  }

  async function start(run) {
    requireThat(available, 'Configure preview.start using {port}');
    const previous = active.get(run.id);
    if (previous) {
      requireThat(!previous.controller.signal.aborted && previous.sha === run.candidateSha && previous.round === run.round,
        'Previous preview is closing. Retry after cleanup.');
      return previous.ready;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let resolve, reject;
    const ready = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    const item = { ready, controller, sha: run.candidateSha, round: run.round };
    active.set(run.id, item);
    item.done = (async () => {
      let cwd, processDone;
      try {
        const port = await freePort();
        cwd = await worktree(config.repo, path.join(config.state, 'previews'), randomUUID(), run.candidateSha, signal);
        const url = 'http://127.0.0.1:' + port + '/';
        const [command, ...args] = spec.start.map(arg => arg.replaceAll('{port}', String(port)));
        let failure;
        processDone = runProcess(command === 'node' ? process.execPath : command, args, {
          cwd, signal, timeout: spec.timeoutMs ?? 1800000
        }).then(result => { failure = result.stderr.slice(-500) || 'Preview exited'; },
          error => { failure = error.message; });
        const until = Date.now() + 25000;
        while (!failure && Date.now() < until) {
          signal.throwIfAborted();
          const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(400) }).catch(() => null);
          if (response) {
            await response.body?.cancel();
            requireThat(!failure && response.status < 400, failure || 'Preview HTTP ' + response.status);
            const demo = response.headers.get('x-devbaton-preview-project');
            const simulation = !!demo && /^[a-zA-Z0-9_-]+$/.test(demo);
            const entry = simulation ? url + '?view=home&projectId=' + encodeURIComponent(demo) : url;
            const csp = response.headers.get('content-security-policy') || '';
            requireThat(!/frame-ancestors\s+'(?:self|none)'\s*(;|$)/i.test(csp) &&
              !/^(deny|sameorigin)$/i.test(response.headers.get('x-frame-options') || ''),
              '此候选版本禁止嵌入预览，请在当前验收页查看测试证据。');
            resolve({ url:entry, candidateSha:run.candidateSha, ...(simulation && {simulation:true}) });
            return await processDone;
          }
          await delay(100, undefined, { signal });
        }
        throw new Error(failure || 'Preview failed to start');
      } catch (error) { reject(error); }
      finally {
        controller.abort();
        await processDone;
        if (cwd) await removeWorktree(config.repo, cwd).catch(error => console.error(error.message));
        active.delete(run.id);
      }
    })();
    return ready;
  }

  return { available, start, stop, close: () => Promise.all([...active.keys()].map(stop)) };
}

module.exports = { previews };
