const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { validateArkUI, deviceWarning, visualPins } = require('./plan.cjs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { id, requireThat, hash, revisionFor, executionRequest, evidence, existingInside, verifyGate, missingFunctionalCases } = require('./protocol.cjs');
const jobs = require('./jobs.cjs');
const { createBrowserSession } = require('../packages/verifier/browser');
const { git, worktree, removeWorktree, commitExists } = require('./git.cjs');
const { invokeAgent } = require('./worker.cjs');
const { quality } = require('./quality.cjs');
const { journal, blockCase } = require('./verify/steps.cjs');
const { validateContract, contractLog, normalized, controls, brief, caseRecord, isBlackbox, validBlackboxEvidence, validateWeb } = require('./blackbox.cjs');
const { qaPrompt } = require('./context.cjs');

// Visual requirements can be stated in any language. Offer the same
// read-only frame index to QA regardless of the wording of a functional case.
function qaFrames(rows,root){
  if(!root)return [];
  return rows.flatMap(row=>{
    const files=(row.frames||[]).filter(f=>f.type==='image/png'&&/^[a-f0-9]{64}$/.test(f.sha256))
      .map(f=>f.sha256);
    return files.length?[{id:row.id,png:[...new Set(files)]}]:[];
  });
}

function qaScreenshots(rows,artifacts){
  const frames=qaFrames(rows,artifacts.root);
  if(!frames.length)return {images:false,externalIndex:false,
    guidance:'No functional screenshots. Audit control assertions separately. Report missing evidence for any unsupported visual claim.'};
  const index=JSON.stringify({directory:artifacts.root,cases:frames});
  const externalIndex=Buffer.byteLength(index)>8192;
  const source=externalIndex?'Screenshot index: '+path.join(artifacts.root,
    artifacts.put('qa/frames',frames.map(r=>({...r,directory:artifacts.root}))).sha256):index;
  return {images:true,externalIndex,guidance:
    'For visual claims inspect relevant images by joining directory and png filename. If unavailable report missing evidence. Do not infer fidelity from text.\n'+source};
}

function execute(command, context, variables = {}) {
  requireThat(Array.isArray(command) && command.length && command.every(part => typeof part === 'string'), 'Trusted command configuration is missing');
  const [exe, ...args] = command.map(part => part.replace(/\{([a-zA-Z]+)\}/g, (pattern, name) =>
    Object.hasOwn(variables, name) ? variables[name] : pattern));
  return jobs.runProcess(exe === 'node' ? process.execPath : exe, args, { maxCapture: 64 * 1024, ...context });
}

// Only pass explicitly public test names to QA. This is untrusted context
// from a successful build, never an alternative to browser evidence.
function publicChecks(command,data) {
  if(data.code!==0||!['node',process.execPath].includes(command[0])||!command.includes('--test'))return [];
  const names=[];
  for(const line of data.stdout.split(/\r?\n/)){
    const match=/^(?:✔|ok \d+ -) \[public\] ([^\x00-\x1f#]{1,180}?)?(?: \([\d.]+ms\))?$/.exec(line);
    if(match?.[1])names.push(match[1]);
    if(names.length>=12)break;
  }
  return names;
}

// Inspect identity, visibility and value in one DOM snapshot. Resolving the
// first matching control would let an invisible duplicate pass the assertion.
function inspectControl(nodes, action) {
  if (nodes.length !== 1) return { reason: nodes.length ? '匹配到 ' + nodes.length + ' 个同 ID 控件' : '未找到控件' };
  const node = nodes[0];
  // During a pending update the previous value may accidentally satisfy a
  // check. Keep visibility and action probes available for loading states.
  if (['text','value','selected','checked'].includes(action) && node.closest('[aria-busy="true"]'))
    return {reason:'控件正在更新，等待最终值'};
  const box = node.getBoundingClientRect();
  if (!node.isConnected || box.width <= 0 || box.height <= 0 ||
      !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) {
    return { reason: '控件不可见' };
  }
  const flag = (name, fallback) => {
    const aria = node.getAttribute('aria-' + name);
    return aria == null ? fallback : ['true','false'].includes(aria) ? aria === 'true' : undefined;
  };
  const checked = flag('checked', node.matches('input[type=checkbox],input[type=radio]') && !node.indeterminate ? node.checked : undefined);
  const selected = flag('selected', node.matches('option') ? node.selected : undefined);
  const enabled = !node.matches(':disabled') && !node.closest('[aria-disabled=true],[inert]');
  const control = { unique: true, visible: true, type: node.localName, role: node.getAttribute('role')?.slice(0,50),
    enabled, checked, selected };
  // Opt-in, static public help text only. Collect in the assertion's DOM
  // snapshot. Never infer success from associated text or read form values.
  const ref=node.getAttribute('aria-describedby');
  if(['text','enabled','checked','selected','visible'].includes(action) && ref && /^[\w-]{1,96}$/.test(ref)){
    const matches=document.querySelectorAll('#'+CSS.escape(ref));
    const help=matches[0];
    if(matches.length===1 && help.matches('p[data-public-description="true"],span[data-public-description="true"]') &&
        !help.isContentEditable && !help.children.length && !help.closest('[aria-hidden=true],[aria-busy=true],[inert]') &&
        help.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true})){
      const area=help.getBoundingClientRect();
      if(area.width>0 && area.height>0 && area.bottom>0 && area.right>0 && area.top<innerHeight && area.left<innerWidth)
        control.publicDescription=help.innerText.trim().slice(0,320);
    }
  }
  const detail = { control, path: location.pathname, bounds: [box.left, box.top, box.right, box.bottom] };
  if (action === 'text') return typeof node.innerText === 'string'
    ? { ...detail, value: node.innerText.trim().slice(0, 8193) } : { reason: '控件无可读文字' };
  if (action === 'value') {
    if (node.type === 'password') return { masked: true };
    if (!node.matches('input,select,textarea')) return { reason: '不是表单控件' };
    return { ...detail, value: node.value.slice(0, 8193) };
  }
  if (['enabled','checked','selected'].includes(action)) return control[action] === undefined
    ? { reason: '控件缺少对应属性' } : { ...detail, value: String(control[action]) };
  return { ...detail, value: '唯一可见' };
}

async function webControl(page, step, signal, timeout, baseline = false, controlIds) {
  // Migrations can rename a stable control. The same frozen set is used on
  // both revisions. Multiple matches remain an error, even on the red run.
  const ids = controlIds && Object.hasOwn(controlIds,step.testId) && controlIds[step.testId];
  let locator = page.getByTestId(step.testId);
  if (ids) {
    requireThat(Array.isArray(ids) && ids.length && ids.every(id=>typeof id==='string' && /^[a-zA-Z0-9_.-]{1,120}$/.test(id)), 'Invalid control alias');
    for(const id of ids) locator=locator.or(page.getByTestId(id));
  }
  const end = performance.now() + timeout;
  const comparing = controls.includes(step.action) && step.action !== 'visible';
  let previous, stableSince;
  for (;;) {
    signal.throwIfAborted();
    const { masked, reason, value, ...detail } = await locator.evaluateAll(inspectControl, step.action);
    if (masked) throw Object.assign(new Error('密码字段不可作为值断言'), { masked: true });
    const remaining = Math.ceil(end - performance.now());
    if (!reason && (!comparing || value === step.value)) {
      const options = { timeout: Math.max(remaining, 1) };
      try {
        if (step.action === 'click') {
          await locator.click(options);
          return { observed: '已点击', ...detail };
        }
        if (step.action === 'fill') {
          await locator.fill(step.value, options);
          return { observed: '已输入', ...detail };
        }
        if (step.action === 'select') {
          await locator.selectOption({ value: step.value }, options);
          return { observed: '已选择', ...detail };
        }
        if (step.action === 'scroll') {
          await locator.hover(options);
          await page.mouse.wheel(0, step.direction === 'up' ? -400 : 400);
          return { observed: '已滚动', ...detail };
        }
        return { observed: value, ...detail };
      } catch (error) { throw Object.assign(error, { detail }); }
    }
    // Only the pre-development measurement distinguishes a stable observed
    // mismatch from an absent, ambiguous or still-changing control.
    if (baseline && comparing && !reason && value !== undefined) {
      if (previous !== value) stableSince = performance.now();
      previous = value;
    } else previous = undefined;
    if (remaining <= 0) {
      const mismatch = previous !== undefined && performance.now() - stableSince >= 100;
      throw Object.assign(new Error(mismatch ? '基线断言不符' : '等待控件超时'), {
        name: mismatch ? 'AssertionError' : 'TimeoutError', observed: reason ?? value, detail
      });
    }
    await delay(Math.min(remaining, 60), undefined, { signal });
  }
}

async function webStep(page, step, url, signal, timeout, baseline, controlIds) {
  if (step.action === 'back') {
    const before = page.url();
    const response = await page.goBack();
    requireThat(response?.ok() || (!response && page.url() !== before), '无法返回上一页');
    return { observed: '已返回' };
  }
  if (step.action === 'reload' || step.action === 'go') {
    const response = step.action === 'go' ? await page.goto(url(step.path)) : await page.reload();
    requireThat(!response || response.ok(), 'HTTP ' + response?.status());
    return { observed: step.action === 'go' ? '页面已打开' : '页面已刷新' };
  }
  if (step.action !== 'response') return webControl(page, step, signal, timeout, baseline, controlIds);
  const response = await page.request.fetch(url(step.path), { method: step.method || 'GET',
    ...(step.body !== undefined ? { data: step.body } : {}), maxRedirects: 0, timeout });
  try {
    let observed = 'HTTP ' + response.status();
    requireThat(response.status() === step.status, observed);
    if (step.field) {
      let body;
      try { body = await response.json(); } catch { throw new Error(observed + ' · 非 JSON 响应'); }
      requireThat(body != null && Object.hasOwn(body, step.field), observed + ' · 缺少响应字段 ' + step.field);
      observed += ' · ' + step.field + '=' + brief(body[step.field]);
      requireThat(body[step.field] === step.value, observed);
    }
    return { observed };
  } finally { await response.dispose(); }
}

// Bind only the selected typed scalar and the response digest. Never copy
// response bodies, unrelated fields or query strings into the evidence store.
async function httpContract(test, context, url, timeout, artifacts) {
  const step = validateContract(test);
  const started = Date.now();
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(timeout)]);
  const response = await fetch(url(step.path), {signal, redirect:'error', headers:{Accept:'application/json'}});
  const chunks = [];
  let length = 0;
  for await (const bytes of response.body || []) {
    length += bytes.length;
    requireThat(length <= 1024 * 1024, '接口响应过大');
    chunks.push(bytes);
  }
  requireThat(response.status === step.status, '接口状态码不符合契约，HTTP ' + response.status);
  const body = Buffer.concat(chunks);
  let data;
  try { data = JSON.parse(body); } catch { throw Error('接口未返回有效 JSON'); }
  const value = data?.[step.field];
  requireThat(data && typeof data === 'object' && !Array.isArray(data) && Object.hasOwn(data,step.field) &&
    (value === null || ['string','boolean'].includes(typeof value) || Number.isFinite(value)),
    '接口未返回约定的标量字段');
  const status = value === step.value ? 'PASS' : 'FAIL';
  const lastAssertion = { id:test.id, candidateSha:context.candidateSha, step:1, action:'response', method:'GET',
    at:new Date(started).toISOString(), durationMs:Date.now()-started, requestHash:revisionFor(step),
    httpStatus:response.status, bodyHash:hash(body), expected:revisionFor(step.value), observed:revisionFor(value), status };
  return {id:test.id,status,steps:1,assertions:1,lastAssertion,
    ...(status === 'FAIL' && {category:'ASSERTION',step:1,action:'response',summary:'接口字段值与获批预期不符'}),
    capture:{status:'contract',candidateSha:context.candidateSha},
    trace:artifacts.put('api/steps',[lastAssertion]),log:artifacts.put('test/log',contractLog(lastAssertion))};
}

async function webCases(spec, cases, context, artifacts, fixture, capture) {
  // Only the standalone isolated pilot supplies a fixture. No JSON plan or
  // worker command can request setup hooks, and they never receive assertions.
  if (fixture) requireThat(!context.tddBaseline && cases.length === 1 &&
    spec.start?.[1] === 'delivery/examples/independent-pilot.cjs', 'Invalid pilot environment');
  const origin = new URL(spec.origin);
  requireThat(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname), 'Use a loopback test origin');
  requireThat(cases.length || capture, 'No approved Web cases');
  if(origin.port==='0'){
    requireThat(spec.start?.some(arg=>arg.includes('{port}')),'动态端口需要 {port} 占位符');
    const socket=require('node:net').createServer();
    const ready=require('node:events').once(socket,'listening');
    socket.listen(0,origin.hostname);
    await ready;
    origin.port=String(socket.address().port);
    await new Promise(resolve=>socket.close(resolve));
  }
  const contractOnly = !capture && cases.every(test => test.contractOnly === true);
  cases.forEach(contractOnly ? validateContract : validateWeb);
  context.signal.throwIfAborted();
  const reachable = () => fetch(origin, { redirect: 'manual', signal: AbortSignal.timeout(750) })
    .then(response => { void response.body?.cancel().catch(() => {}); return true; }, () => false);
  requireThat(!(await reachable()), 'Test port is already occupied');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  context.signal.addEventListener('abort', cancel, { once: true });
  let stopped;
  const probe = require('./pilot-evidence.cjs').probe(spec,context);
  const server = execute(probe.command, { ...probe.context, signal: controller.signal, timeout: context.endurance?86400000:600000 }, { port: origin.port })
    .then(value => { stopped = brief(value.stderr || 'Web process exited', 400); }).catch(error => { stopped = error.message; });
  const session = context.browserSession ?? createBrowserSession();
  function url(relative) {
    const target = new URL(relative, origin);
    requireThat(target.origin === origin.origin, 'Test must use the configured origin');
    return target.href;
  }
  try {
    for (let retry = 0; !(await reachable()); retry++) {
      requireThat(!stopped && retry < 49, stopped || 'Web server did not become ready');
      await delay(200, undefined, { signal: context.signal });
    }
    requireThat(!stopped, stopped);
    if (contractOnly) {
      const reports = [];
      for (const test of cases)
        reports.push(await httpContract(test,context,url,spec.stepTimeoutMs ?? 10000,artifacts));
      requireThat(!stopped, stopped);
      return {status:reports.every(row => row.status === 'PASS') ? 'PASS' : 'FAIL',cases:reports};
    }
    const browser = await session.get(spec.browserExecutable);
    if(capture){
      const result=await capture(browser,url);
      requireThat(!stopped,stopped);
      return result;
    }
    const reports = [];
    let screenshotAttempts = 0;
    const normalizedCases=cases.map(normalized);
    for(let iteration=1;iteration<=(context.endurance?.rounds??1);iteration++){
    reports.length=0;
    for (const test of normalizedCases) {
      const started=Date.now();
      const timeout = spec.stepTimeoutMs ?? 5000;
      const record = caseRecord(test, 'web/steps', artifacts);
      const clients = new Map(), network = [];
      let page, pageError = false;
      const trail = journal(test, context, artifacts, () => page.screenshot({ timeout: 5000, scale: 'css',
        mask: [page.locator('input:not([type=checkbox],[type=radio],[type=button],[type=submit]),textarea,[contenteditable=true]')] }));
      async function openClient(name, relaunch = false) {
        if (!clients.has(name)) {
          const client=await browser.newContext({serviceWorkers:'block',viewport:fixture?.viewport,reducedMotion:fixture?.reducedMotion});
          clients.set(name,client);
          if (fixture?.prepare && name==='main') {
            const prior=await client.newPage();
            prior.setDefaultTimeout(timeout);
            try { await fixture.prepare(prior,origin.href); } finally { await prior.close(); }
          }
        }
        const client = clients.get(name);
        const current = client.pages()[0];
        if (current && !relaunch) return current;
        if (current) await current.close();
        const fresh = await client.newPage();
        fresh.setDefaultTimeout(timeout);
        fresh.setDefaultNavigationTimeout(spec.navigationTimeoutMs ?? 15000);
        await fresh.route('**/*', route => {
          const request = route.request();
          if (request.isNavigationRequest() && new URL(request.url()).origin !== origin.origin) return route.abort();
          return route.continue();
        });
        fresh.on('pageerror', () => { pageError = true; trail.log(name + ' pageerror'); });
        fresh.on('console', entry => trail.log(name + ' console/' + entry.type()));
        fresh.on('response', response => {
          if (context.traceOnFailure && network.length < 250) {
            const request = response.request();
            network.push([new Date().toISOString(), name, request.method(), request.resourceType(), response.status()].join(' '));
          }
          if (response.status() >= 400) trail.log(name + ' HTTP ' + response.status());
        });
        return fresh;
      }
      async function navigate(client) {
        const response = await client.goto(origin.href);
        requireThat(response?.ok(), 'Web 起始页面不可用，HTTP ' + response?.status());
      }
      page = await openClient('main');
      const witness=require('./pilot-evidence.cjs').watch(page,test,probe.log,artifacts);
      const reads=[];
      let writes=0,stepNumber=0;
      // A second client can answer a brief while the observed page stays open.
      // Keep only numeric metadata. Never attach a response body to the report.
      if (test.steps.some(s=>s.testId==='brief.pendingCount')) page.on('response', response=>{
        if (reads.length>=24 || !response.ok() || new URL(response.url()).origin!==origin.origin ||
            !new URL(response.url()).pathname.endsWith('/mcp')) return;
        try {
          const op=response.request().postDataJSON()?.params?.name;
          if(op==='brief_turn') writes++;
          if(op!=='get_brief') return;
          const duringStep=stepNumber;
          reads.push(response.json().then(body=>{
            const row=body?.result?.structuredContent;
            if(!Number.isSafeInteger(row?.version) || typeof row.briefId!=='string')return;
            return {duringStep,id:row.briefId,version:row.version,pending:row.openQuestions?.length||0,answered:row.decisions?.length||0};
          }).catch(()=>undefined));
        } catch {}
      });
      let current;
      try {
        await navigate(page);
        await trail.initial();
        for (const step of test.steps) {
          context.signal.throwIfAborted();
          current = step;
          trail.begin(stepNumber++);
          const name = step.client || 'main';
          const opening = !clients.has(name) || step.action === 'relaunch';
          page = await openClient(name, step.action === 'relaunch');
          if (opening) await navigate(page);
          if (fixture?.advance && step.action==='click' && step.testId==='events.sync') await fixture.advance();
          const observation = step.action === 'relaunch' ? { observed: '应用已重启' }
            : await webStep(page, step, url, context.signal, timeout, context.tddBaseline, spec.controlIds);
          requireThat(new URL(page.url()).origin === origin.origin, '页面离开了受测站点');
          const inspect = controls.includes(step.action) && spec.screenHealth !== false
            ? (bytes, capture, log) => require('./verify/health.cjs').screenHealth(
                page, step, observation, bytes, capture, context.signal, log)
            : undefined;
          record.record(await trail.end(observation, false, inspect));
          await witness?.step(step.testId);
        }
        const report=trail.finish(record.pass());
        if(witness)report.supplement=await witness.end();
        const versions=(await Promise.all(reads)).filter(Boolean);
        if(versions.length && versions.every(v=>v.id===versions[0].id)){
          report.briefReads=versions.map(({duringStep,version,pending,answered})=>({duringStep,version,pending,answered}));
          report.pageAnswerWrites=writes;
        }
        if(current?.testId==='evidence.toggle' && test.steps.some(s=>s.testId==='evidence.redactedTrace')){
          const panel=page.getByTestId(current.testId);
          report.disclosure={open:await panel.evaluate(n=>n.closest('details')?.open),
            traceVisible:await page.getByTestId('evidence.redactedTrace').isVisible(),
            reasonVisible:await page.getByTestId('evidence.repairReason').isVisible()};
        }
        if(current?.testId==='run.acceptance' && test.steps.some(s=>s.action==='reload')){
          const target=page.url();
          await page.close();
          const observer=await browser.newPage({serviceWorkers:'block'});
          try {
            await observer.route('**/*',route=>new URL(route.request().url()).origin===origin.origin?route.continue():route.abort());
            const response=await observer.goto(target,{timeout:spec.navigationTimeoutMs??15000});
            const final=await webControl(observer,current,context.signal,timeout,false,spec.controlIds);
            report.observer={firstPageClosed:page.isClosed(),newBrowserContext:true,http:response?.status(),
              sameUrl:target===observer.url(),control:current.testId,observed:final.observed};
          } catch {report.observer={failed:true};}
          finally {await observer.close();}
        }
        if(context.endurance){
          report.durationMs=Date.now()-started;
          report.heap=await page.evaluate(()=>performance.memory?.usedJSHeapSize).catch(()=>undefined);
        }
        reports.push(report);
      } catch (error) {
        if (stopped || !current || !browser.isConnected() || page.isClosed() || context.signal.aborted ||
          /net::ERR_CONNECTION_(REFUSED|RESET)|Target page, context or browser has been closed/.test(error.message)) throw error;
        if (['fill', 'select'].includes(current.action)) error.observed = '输入或选择失败，请检查控件状态';
        if (context.traceOnFailure) network.forEach(line => trail.log('network ' + line));
        if (context.tddBaseline && pageError) error.category = 'PAGE_ERROR';
        await trail.failed(error);
        const row = trail.finish(record.fail(error));
        // Legacy consumers show the first two failure thumbnails. The timeline
        // keeps every case's original images, including successful cases.
        if (screenshotAttempts++ < 2 && row.frame != null) row.screenshot = row.frames[row.frame];
        reports.push(row);
      } finally { await Promise.all([...clients.values()].map(client => client.close())); }
    }
    if(context.endurance){
      await context.endurance.onRound(iteration,reports.slice());
      if(reports.some(r=>r.status!=='PASS'))break;
    }
    }
    requireThat(!stopped, stopped);
    const status = ['FAIL','NOT_RUN'].find(status => reports.some(row => row.status === status)) || 'PASS';
    return { status, cases: reports };
  } finally {
    controller.abort();
    context.signal.removeEventListener('abort', cancel);
    await Promise.all([server, context.browserSession ? undefined : session.close()]);
  }
}

// Check the ZIP directory, not just a .hap suffix or a successful compiler
// exit. The device, when available, is responsible for signature validation.
function hasHapManifest(bytes) {
  const end = bytes.lastIndexOf(Buffer.from('PK\x05\x06'));
  if (end < 0 || end + 22 > bytes.length || bytes.readUInt32LE(0) !== 0x04034b50) return false;
  let offset = bytes.readUInt32LE(end + 16);
  while (offset + 46 <= end && bytes.readUInt32LE(offset) === 0x02014b50) {
    const length = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + length);
    if (['module.json', 'config.json'].includes(name) && bytes.readUInt32LE(offset + 24) > 0) return true;
    offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
  return false;
}

async function buildArkUI(spec, context, output, artifacts) {
  const target = path.join(context.cwd, spec.hap);
  const invalid = (summary, log) => ({ status: 'FAIL', category: 'INVALID_HAP', summary, log });
  if (fs.lstatSync(target, { throwIfNoEntry: false })) return invalid('构建前已存在目标 HAP，无法验证本次产物。');
  const built = await execute(spec.build, context, { output });
  const log = artifacts.put('test/log', Buffer.from(built.stdout + '\n' + built.stderr));
  if (built.code !== 0) return { status: 'FAIL', summary: 'HAP build failed', exitCode: built.code, log };
  if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) return invalid('构建完成但未生成 HAP 文件 ' + spec.hap, log);
  const bytes = fs.readFileSync(existingInside(context.cwd, spec.hap));
  if (!hasHapManifest(bytes)) return invalid('HAP 归档无效或缺少应用描述文件 ' + spec.hap, log);
  const hap = artifacts.put('application/vnd.openharmony.hap', bytes);
  if (!spec.buildReport) return { status: 'PASS', hap, log };
  const file = existingInside(output, spec.buildReport);
  requireThat(fs.statSync(file).size < 1024 * 1024, 'HAP 构建报告超过限制');
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { durationMs, peakRssMiB, size } = report;
  if (report.sha256 !== hap.sha256 || size !== bytes.length ||
      ![durationMs, peakRssMiB].every(value => Number.isFinite(value) && value > 0)) {
    return invalid('HAP 构建报告与归档包不匹配，或缺少真实构建测量。', log);
  }
  return { status: 'PASS', hap, log, metrics: { durationMs, peakRssMiB, size }, report: artifacts.put('arkui/build-report', report) };
}

async function installArkUI(spec, context, hapRef) {
  const hap = existingInside(context.cwd, spec.hap);
  requireThat(createHash('sha256').update(fs.readFileSync(hap)).digest('hex') === hapRef.sha256,
    '待安装 HAP 与归档的构建产物不同');
  const installed = await execute(['hdc', '-t', spec.device, 'install', '-r', hap], context);
  const profile = require('./verify/arkui-device.cjs').deviceProfile(spec);
  const hint = profile.system === 'harmonyos' ? '请核对签名、调试授权及设备兼容性。' : '';
  requireThat(installed.code === 0 && /\bsuccess(?:ful(?:ly)?)?\b/i.test(installed.stdout) && !/\b(?:fail(?:ed|ure)?|unsuccessful)\b/i.test(installed.stdout),
    profile.name + ' HAP install failed: ' + hint + installed.stdout + ' ' + installed.stderr);
  const launched = await execute(['hdc', '-t', spec.device, 'shell', 'aa', 'start', '-a', spec.ability, '-b', spec.bundle], context);
  requireThat(launched.code === 0 && /success/i.test(launched.stdout), `Ability start failed: ${launched.stdout} ${launched.stderr}`);
  return { hap: hapRef, device: spec.device, system:profile.system };
}

function withCaseReport(result, approved, rows) {
  const cases = approved.map(({ id }) => {
    const matches = rows.filter(row => row?.id === id);
    if (matches.length !== 1 || !['PASS', 'FAIL', 'BLOCK'].includes(matches[0].status)) {
      return { id, status: 'NOT_RUN', summary: 'Expected exactly one PASS, FAIL or BLOCK result for the approved case' };
    }
    if (matches[0].status === 'BLOCK') {
      return { id, status: 'NOT_RUN', summary: 'Blocked case requires independent environment proof' };
    }
    return { id, status: matches[0].status, summary: matches[0].summary };
  });
  let status = result.status;
  if (cases.some(row => row.status === 'FAIL')) status = 'FAIL';
  else if (status === 'PASS' && cases.some(row => row.status === 'NOT_RUN')) status = 'NOT_RUN';
  return { ...result, status, cases };
}

// Observe the rendered scene, never the label entered in the registry.
function observeScene(el){
  const visible=e=>e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&e.getClientRects().length;
  const identify=e=>e.dataset.testid||e.id||e.getAttribute('aria-label')||e.getAttribute('role')||e.tagName;
  const find=selector=>Array.from(document.querySelectorAll(selector)).filter(visible);
  const selected=find('[aria-selected="true"],[aria-current]:not([aria-current="false"]),[aria-pressed="true"],[role="tab"][data-state="active"],select')
    .map(e=>[identify(e),e.tagName==='SELECT'?e.value:e.innerText?.trim().slice(0,100)]);
  const dialogs=find('dialog[open],[role="dialog"],[aria-modal="true"],[role="menu"],[popover]:popover-open').map(identify);
  const loading=find('[aria-busy="true"],[data-loading="true"],[data-skeleton],.skeleton,[role="progressbar"]:not([aria-valuenow])').length>0;
  const r=el.getBoundingClientRect();
  const box=Object.fromEntries(['x','y','width','height'].map(k=>[k,Math.round(r[k]*devicePixelRatio)]));
  return {observedTheme:el.dataset.appearance,scheme:getComputedStyle(el).colorScheme,
    width:innerWidth,height:innerHeight,dpr:devicePixelRatio,locale:navigator.language,
    fixedTime:new Date().toISOString(),route:location.pathname+location.search+location.hash,
    testId:el.dataset.testid,box,visible:!!visible(el),loading,dialogs,selected,
    state:el.dataset.visualState||el.dataset.layout||selected[0]?.[0]||null,
    fixture:el.dataset.visualFixture||null,project:el.dataset.project||null,
    overflow:document.documentElement.scrollWidth>innerWidth||document.body.scrollHeight>innerHeight||
      document.documentElement.scrollHeight>innerHeight};
}

async function captureTheme(browser,url,pin,signal){
  const {sceneMismatch}=require('./verify/theme-baselines.cjs');
  const {decodePng,cropCapture}=require('../packages/verifier/png-diff.js');
  const {testId,theme,route}=pin;
  const recipe=pin.reference?.recipe??{width:pin.width,height:pin.height,dpr:pin.dpr??1,
    locale:pin.locale??'zh-CN',fixedTime:pin.fixedTime??'2025-01-01T00:00:00.000Z',
    actions:pin.actions??[],component:pin.component===true,regions:pin.regions??[]};
  const {width,height,dpr,locale,fixedTime,actions,component}=recipe;
  requireThat(width>0&&height>0&&dpr>0&&width*height*dpr*dpr<=16777216&&Array.isArray(actions)&&actions.length<=32,
    '截图范围或操作无效');
  async function shoot(attempt){
    signal?.throwIfAborted();
    const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr,locale,timezoneId:'UTC',
      colorScheme:theme,reducedMotion:'reduce',serviceWorkers:'block'});
    const stop=()=>page.close().catch(()=>{});
    signal?.addEventListener('abort',stop,{once:true});
    try{
      page.setDefaultTimeout(10000);
      const target=url(route);
      await page.clock.setFixedTime(new Date(fixedTime));
      await page.context().route('**/*',r=>new URL(r.request().url()).origin===new URL(target).origin?r.continue():r.abort());
      await page.context().routeWebSocket('**/*',ws=>ws.close());
      const responses=[];
      page.on('response',r=>{
        if(['fetch','xhr'].includes(r.request().resourceType()))
          responses.push(r.body().then(body=>[new URL(r.url()).pathname,r.status(),hash(body)]).catch(()=>null));
      });
      await page.addInitScript(value=>{
        localStorage.setItem('devbaton.factory.theme',value);
        localStorage.setItem('devbaton.theme',value);
      },theme);
      const response=await page.goto(target);
      requireThat(response?.ok(),'无法打开基准页面');
      for(const id of actions){
        requireThat(typeof id==='string'&&id.trim(),'需要稳定的操作标识');
        await page.getByTestId(id).click();
      }
      const panel=page.getByTestId(testId);
      await panel.waitFor({state:'visible'});
      await page.evaluate(()=>document.fonts.ready);
      async function inspect(){
        const result=await panel.evaluate(observeScene);
        const data=await Promise.all(responses);
        requireThat(data.every(Boolean),'场景数据未就绪');
        result.data=revisionFor(data.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
        return result;
      }
      let previous;
      for(let i=0;i<8;i++){
        await delay(i===0?250:120,undefined,{signal});
        const before=await inspect();
        const raw=await page.screenshot({animations:'disabled',caret:'hide'});
        const after=await inspect();
        requireThat(page.url()===target,'实测页面已跳转');
        if(previous?.equals(raw)&&revisionFor(before)===revisionFor(after)){
          const png=component?cropCapture(decodePng(raw),before.box):raw;
          const snapshot={platform:'web',hostPlatform:process.platform,browser:browser.version(),recipe,
            theme,before,after,attempt,stateName:before.state,locale:before.locale,sha256:hash(png)};
          return {png,snapshot,theme,observedTheme:before.observedTheme};
        }
        previous=raw;
      }
      throw Error('双主题实测外观不符或页面未稳定');
    }finally{signal?.removeEventListener('abort',stop);await page.close()}
  }
  // A fresh context also resets browser storage and deterministic inputs.
  for(let attempt=1;attempt<=2;attempt++){
    try {
      const frame=await shoot(attempt);
      if(attempt===2||!sceneMismatch(pin,frame.snapshot,frame.png))return frame;
    } catch(error){signal?.throwIfAborted();if(attempt===2)throw error;}
  }
}

async function registeredVisual(config,spec,context,artifacts,request,cases){
  const {themePin,themeComparison}=require('./verify/theme-baselines.cjs');
  const pin=themePin(config,spec,request.candidateSha);
  requireThat(cases.length<=1,'每个视觉状态仅可关联一个用例');
  await require('./verify/theme-baselines.cjs').verifyThemeHistory(context.cwd,pin.sourceSha,request.candidateSha,config.release?.sourceSha,context.signal);
  const store=require('./protocol.cjs').artifacts(path.join(config.state,'theme-baselines',config.project,'images'));
  const truth=store.get(pin.truth);
  const frame=await webCases(config.checks.functional,[],context,artifacts,undefined,
    (browser,url)=>captureTheme(browser,url,pin,context.signal));
  requireThat(revisionFor(themePin(config,spec,request.candidateSha))===revisionFor(pin),'基准审批在采集期间变化');
  return {...themeComparison(pin,truth,frame.png,frame.snapshot,cases,artifacts),baseline:pin};
}

async function visual(spec, context, output, artifacts, device, request, cases) {
  const candidate = context.cwd;
  const pins = await visualPins(candidate, request.baseSha, spec, context.signal);
  const proposed = await visualPins(candidate, request.candidateSha, spec, context.signal);
  const baseline = {};
  const inputs = path.join(output, 'baseline');
  fs.mkdirSync(inputs, { recursive: true });
  for (const key of ['ir', 'truth']) {
    const bytes = fs.readFileSync(existingInside(candidate, spec[key]));
    const hash = createHash(pins[key].length === 64 ? 'sha256' : 'sha1')
      .update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (pins[key] !== proposed[key] || hash !== pins[key]) {
      return { status: 'REVIEW', category: 'BASELINE_CHANGED', summary: 'Visual baseline differs from approved commit: ' + spec[key] };
    }
    baseline[key] = artifacts.put(key === 'ir' ? 'ir2/document' : 'image/png', bytes);
    fs.writeFileSync(path.join(inputs, key === 'ir' ? 'ir.json' : 'truth.png'), bytes, { flag: 'wx' });
  }
  if (spec.mode === 'builtin-visual' || !spec.verifier) {
    return require('./verify/visual-capture.cjs').captureVisual({
      spec, context, output, artifacts, device, request, cases, baseline, inputs, execute
    });
  }
  if (cases.length > 1) return { status: 'NOT_RUN', baseline, summary: '每个视觉状态需要独立的检查项和截图' };
  const args = [spec.verifier, '--platform', device ? 'ohos' : 'web',
    '--ir', path.join(inputs, 'ir.json'), '--truth', path.join(inputs, 'truth.png'), '--out', output, '--midscene', 'off',
    ...(device ? ['--device', device.device] : ['--html', existingInside(candidate, spec.html)])];
  const data = await execute(['node', ...args], context);
  requireThat(fs.existsSync(path.join(output, 'report.json')), data.stderr || 'Visual verifier emitted no report');
  const report = JSON.parse(fs.readFileSync(path.join(output, 'report.json'), 'utf8'));
  requireThat(['PASS', 'REVIEW', 'FAIL'].includes(report.status) &&
    data.code === ({ PASS: 0, FAIL: 1, REVIEW: 3 })[report.status], 'Visual report and exit code disagree');
  const images = Object.fromEntries(['actual', 'diff', 'truth'].filter(name => fs.existsSync(path.join(output, `${name}.png`)))
    .map(name => [name, artifacts.put('image/png', fs.readFileSync(path.join(output, `${name}.png`)))]));
  images.truth = baseline.truth;
  const result = { status: report.status, report: artifacts.put('visual/report', report), baseline, images };
  if (context.evidence && !images.actual && report.status === 'PASS') {
    return { ...result, status: 'NOT_RUN', summary: '外部视觉检查未提供本次实际截图' };
  }
  // A single comparison can attest to one case. Never fan out a global PASS to unrelated cases.
  if (cases.length === 1 && report.cases === undefined) {
    return { ...result, cases: [{ id: cases[0].id, status: report.status }] };
  }
  return withCaseReport(result, cases, Array.isArray(report.cases) ? report.cases : []);
}

// One service shares its configured browser ports and physical device across runs.
function resourceQueue() {
  const waiting = new Set();
  let busy = false;
  function release() {
    const next = waiting.values().next().value;
    if (next) next();
    else busy = false;
  }
  return async signal => {
    signal.throwIfAborted();
    if (!busy) { busy = true; return release; }
    return new Promise((resolve, reject) => {
      const grant = () => {
        waiting.delete(grant);
        signal.removeEventListener('abort', cancel);
        resolve(release);
      };
      const cancel = () => { waiting.delete(grant); reject(signal.reason); };
      waiting.add(grant);
      signal.addEventListener('abort', cancel, { once: true });
    });
  };
}

function testing(config, stateDir, artifacts, reserve = resourceQueue()) {
  return async (raw, { key, signal, onTool }) => {
    const request = executionRequest(raw, true);
    requireThat(request.project === config.project && request.platform === config.platform, 'Project/platform mismatch');
    const usesDevice = request.platform === 'arkui';
    let directory;
    let finalResult;
    const checks = [];
    const requested = request.checks || Object.keys(config.checks || {});
    requireThat(Array.isArray(requested) && requested.length && new Set(requested).size === requested.length, 'Choose distinct test checks');
    const cases = request.cases ?? [];
    requireThat(Array.isArray(cases) && new Set(cases.map(test => id(test.id, 'case'))).size === cases.length, 'Choose distinct test cases');
    let device, build, unavailable;
    const qaAgent = request.qaAgent ?? config.qaAgent;
    const includeQA = request.includeQA ?? !!qaAgent;
    const shared = usesDevice || requested.some(check => config.checks?.[check]?.themeBaseline || ['web', 'quality'].includes(config.checks?.[check]?.mode));
    const browserSession = createBrowserSession();
    const release = shared ? await reserve(signal) : null;
    try {
      directory = await worktree(config.repo, path.join(stateDir, 'candidates'), key, request.candidateSha, signal);
      const web = config.v3?.platforms?.web;
      const context = { cwd: directory, signal, browserSession, candidateSha: request.candidateSha,
        tddBaseline: request.operation === 'tdd-red' && request.mergeVerification?.stage === 'red' &&
          request.baseSha === request.candidateSha,
        evidence: config.v3 ? { ...config.v3.testing?.evidence,
          ...(request.platform === 'web' && web?.screenshots && { screenshots: web.screenshots }) } : null,
        traceOnFailure: request.platform === 'web' && web?.trace === 'on_failure' };
      requireThat(await git(directory, ['rev-parse', 'HEAD'], signal) === request.candidateSha &&
        !(await git(directory, ['status', '--porcelain'], signal)), 'Test checkout is not the clean candidate');
      // Compile once before any check that needs to install the package, even
      // if the project lists its functional checks before its build check.
      const isBuild = key => config.checks?.[key]?.mode === 'arkui-build';
      const ordered = [...requested.filter(isBuild), ...requested.filter(key => !isBuild(key))];
      for (const check of ordered) {
        id(check, 'check');
        const spec = Object.hasOwn(config.checks || {}, check) ? config.checks[check] : null;
        const needsDevice = usesDevice && ['arkui', 'visual', 'builtin-visual'].includes(spec?.mode);
        const approved = cases.filter(test => test.check === check);
        // A broken build stops dependent device operations. Independent
        // visual, functional and quality gates must still collect evidence.
        if (needsDevice && build && build.status !== 'PASS') {
          checks.push(evidence(request, check, 'NOT_RUN', { summary: '构建未通过，无法安装和验证应用' }));
          continue;
        }
        const output = path.join(stateDir, 'reports', key, check);
        fs.mkdirSync(output, { recursive: true });
        try {
          let result;
          if (check === 'functional') requireThat(isBlackbox(spec, request.platform),
            '功能验收需要 Web 或 ArkUI 设备的真实页面断言，命令报告不能替代');
          if (!spec) result = { status: 'NOT_RUN', summary: 'No configured executor' };
          else if (spec.mode === 'arkui-build') {
            validateArkUI(config, false);
            requireThat(!approved.length && check !== 'functional' && !spec.installOnly, 'HAP build cannot attest to an approved case');
            build ??= await buildArkUI(config.arkui, context, output, artifacts);
            result = build;
          }
          else if (spec.mode === 'quality') {
            requireThat(!approved.length && check !== 'functional', 'Quality metrics cannot attest to an approved case');
            if (spec.command?.some(part => part.includes('{baseSha}'))) {
              await commitExists(directory, request.baseSha, signal);
              await git(directory, ['merge-base', '--is-ancestor', request.baseSha, request.candidateSha], signal);
            }
            result = await quality(spec, check, { ...context, baseSha: request.baseSha }, output, artifacts, execute);
          }
          else if (spec.mode === 'web') {
            requireThat(request.platform === 'web' && approved.length, 'No approved Web cases');
            result = await webCases(spec, approved, context, artifacts);
          } else {
            if (spec.mode === 'arkui') {
              requireThat(usesDevice && !(spec.uiTest === true && spec.installOnly), 'Invalid ArkUI check configuration');
              if (spec.uiTest === true) {
                requireThat(approved.length, 'ArkUI UI Test requires approved cases');
                approved.forEach(require('./uitest.cjs').validateNative);
              }
            }
            if (needsDevice && !device && !unavailable) {
              validateArkUI(config, true);
              const warning = await deviceWarning(config.arkui, signal);
              if (warning) unavailable = { category: 'DEVICE_UNAVAILABLE', summary: warning };
              else {
                build ??= await buildArkUI(config.arkui, context, output, artifacts);
                if (build.status === 'PASS') device = await installArkUI(config.arkui, context, build.hap);
              }
            }
            if (needsDevice && unavailable) {
              const missingTarget = config.v3 && unavailable.summary.startsWith('指定的 OpenHarmony 设备 ') && approved.length &&
                (spec.uiTest === true || ['visual', 'builtin-visual'].includes(spec.mode) && approved.length === 1);
              result = missingTarget ? { status: 'BLOCK', ...unavailable,
                cases: approved.map(test => blockCase(artifacts, request.candidateSha, test.id, unavailable.category, unavailable.summary))
              } : { status: 'UNAVAILABLE', ...unavailable };
            }
            else if (needsDevice && build.status !== 'PASS') result = build;
            else if (spec.mode === 'arkui' && spec.uiTest === true) {
              result = await require('./uitest.cjs').runCases(device.device, config.arkui.bundle, config.arkui.ability,
                approved, context, output, artifacts, jobs.runProcess);
              if (result.status === 'UNAVAILABLE') {
                unavailable = { category: 'DEVICE_UNAVAILABLE', summary: result.summary || 'ArkUI UI Test 不可用' };
                Object.assign(result, unavailable);
              }
            }
            else if (spec.mode === 'visual' && Object.hasOwn(spec,'themeBaseline'))
              result=await registeredVisual(config,spec,context,artifacts,request,approved);
            else if (spec.mode === 'visual' || spec.mode === 'builtin-visual') result = await visual(spec, context, output, artifacts,
              device && { ...device, bundle: config.arkui.bundle, ability: config.arkui.ability }, request, approved);
            else if (spec.mode === 'arkui' && spec.installOnly === true) result = { status: 'PASS', hap: device.hap };
            else {
              const data = await execute(spec.command, context, { output, device: device?.device || '' });
              result = { status: data.code === 0 ? 'PASS' : 'FAIL', exitCode: data.code,
                log: artifacts.put('test/log', Buffer.from(`${data.stdout}\n${data.stderr}`)) };
              const publicNames=publicChecks(spec.command,data);
              if(publicNames.length)result.publicChecks=publicNames;
              if (approved.length) {
                requireThat(spec.report, 'Approved cases and an executor report are required');
                const report = JSON.parse(fs.readFileSync(existingInside(output, spec.report), 'utf8'));
                requireThat(Array.isArray(report.cases), 'Executor report has no cases');
                result = withCaseReport(result, approved, report.cases);
              }
            }
          }
          if (check === 'functional' && result.status === 'PASS' &&
            (missingFunctionalCases(approved, [{ check, cases: result.cases }]).length ||
             approved.some(test => !validBlackboxEvidence(test, result.cases.find(row => row.id === test.id), request.platform)))) {
            result = { ...result, status: 'NOT_RUN', summary: 'Approved functional case evidence is missing' };
          }
          const contractOnly = approved.some(c => c.contractOnly === true);
          if(check==='functional' && (request.mergeVerification?.stage==='green' ||
            (contractOnly && request.baseSha !== request.candidateSha))){
            // Read both pinned trees. Never accept a path summary supplied by the developer.
            const changedPaths=await require('./verification-scope.cjs').changedFiles(directory,request.baseSha,request.candidateSha,signal);
            if (contractOnly) requireThat(require('./verification-scope.cjs').classify(changedPaths) === 'service',
              '候选改动超出纯接口验证范围');
            result={...result,changedPaths};
          }
          checks.push(evidence(request, check, result.status, { ...result, ...(needsDevice && device?.hap ? device : {}) }));
        } catch (error) {
          if (signal.aborted) throw error;
          const category = /timeout|timed out/i.test(error.message) ? 'ENVIRONMENT_TIMEOUT' : 'EXECUTOR_UNAVAILABLE';
          checks.push(evidence(request, check, 'UNAVAILABLE', { category, summary: brief(error.message, 500) }));
        }
      }
      await browserSession.close();
      let modelError;
      if (includeQA && qaAgent && !verifyGate(request, checks, requested).length) {
        const beforeQA = await git(directory, ['status', '--porcelain', '-z'], signal, true);
        const functional=checks.find(c=>c.check==='functional')?.cases||[];
        const qaProvider=require('./agents.cjs').assertAgentRole(config,qaAgent,'qa').provider;
        const perCase=functional.length>0 && ['codex','agy-cli','pi','dsh'].includes(qaProvider)
          && functional.every(c=>c.status === 'PASS' && c.lastAssertion?.testId);
        const qaRequest = { ...request, cases: cases.map(test => test.steps ? normalized(test) : test) };
        const {images,externalIndex,guidance}=qaScreenshots(functional,artifacts);
        const instructions = [
          ['pi','dsh'].includes(qaProvider)?'Only audit functional controls. Screenshots stay local. Reject unsupported visual claims. Return only JSON {"cases":[{"id":"...","lastControl":"...","status":"PASS|FAIL","reason":"..."}],"status":"PASS|FAIL","summary":"...","caseId":null}.':guidance,
          'checked, selected and enabled are read-only control assertions. Verify the result on the same client as the action.',
          ...functional.filter(row => row.capture?.status === 'unavailable' && row.status === 'PASS')
            .map(row => row.id + ' has verified device screenshot restrictions. Audit the fresh control evidence and operations.'),
          ...checks.flatMap(item => item.cases || []).filter(row => row.status === 'BLOCK')
            .map(row => row.id + ' is environment-blocked with proof. Do not claim it passed. Audit remaining cases only.')
        ].join('\n');
        const contractOnly = functional.length && functional.every(c => c.capture?.status === 'contract');
        const prompt = contractOnly ? [
          'Independently assess only the approved read-only API contracts. No UI claims or screenshots.',
          'Check each case goal against the HTTP status, selected field, typed expected value and measured evidence.',
          'Reject unsupported claims. Return only JSON {"status":"PASS|FAIL","summary":"...","caseId":null}.',
          JSON.stringify(functional.map(({id,lastAssertion})=>{
            const test = cases.find(c => c.id === id);
            const {field,status,value} = validateContract(test);
            const publicField = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(field) && !/token|auth|password|key|cookie|secret|credential/i.test(field);
            return {id,goal:test.expected,method:'GET',status,observedStatus:lastAssertion.httpStatus,
              ...(publicField && {field,expectedValue:value}), valueType:value===null?'null':typeof value,
              typedValueMatched:lastAssertion.expected===lastAssertion.observed};
          }))
        ].join('\n') : qaPrompt(qaRequest, checks, artifacts, instructions, perCase);
        // External evidence and visual checks can require tools. Never put them
        // into a text-only session or equate a screenshot digest with an image.
        const packetOnly = perCase && !externalIndex && !prompt.includes('"details":') &&
          cases.every(test=>test.check==='functional') &&
          !checks.some(row=>config.checks?.[row.check]?.mode==='visual');
        const qa = await invokeAgent(config, qaAgent, prompt, {
          packetOnly, qaImages:images,
          ...(perCase && {schema:path.join(__dirname,'qa.schema.json')}),
          cwd: directory, signal, onTool, readOnly: true, role: 'qa'
        }).catch(error => {
          signal.throwIfAborted();
          return { code: 1, context: error.context, log: error.message, message: '' };
        });
        const unchanged = request.candidateSha === await git(directory, ['rev-parse', 'HEAD'], signal) &&
          beforeQA === await git(directory, ['status', '--porcelain', '-z'], signal, true);
        let report;
        try { report = JSON.parse(qa.message); } catch { report = {}; }
        const linked = report?.caseId && cases.some(test => test.id === report.caseId);
        const accounted = !perCase || require('./qa-report.cjs').accounted(report,functional);
        const valid = accounted && unchanged && qa.code === 0 && typeof report?.summary === 'string' && report.summary.trim() &&
          (report.status === 'PASS' ? !report.caseId : report.status === 'FAIL' && (!report.caseId || linked));
        const log = artifacts.put('test/qa-log', Buffer.from(qa.log.slice(-65536)));
        if (qa.failure) modelError = { code: qa.limited ? 'QUOTA' : qa.failure.code,
          message: qa.failure.message, failure: qa.failure, agent: qaAgent, log };
        if(perCase&&!valid&&!modelError&&qa.code===0&&unchanged){
          const message=require('./qa-report.cjs').invalidReason(report,functional);
          modelError={code:'QA_RECEIPT',message,failure:{code:'QA_RECEIPT',message,retryable:false},agent:qaAgent,log};
        }
        const qaCases = valid && perCase
          ? report.cases.filter(c => c.status === 'FAIL' || c.status === 'BLOCK').map(c => ({ id: c.id, status: c.status, summary: brief(c.reason, 350) }))
          : valid && linked ? [{ id: report.caseId, status: 'FAIL' }] : [];
        const verdict=!valid?'UNAVAILABLE':perCase?require('./qa-report.cjs').gateStatus(report,functional):report.status;
        checks.push(evidence(request, 'qa', verdict, {
          agent: qaAgent, log, context: qa.context, ...modelError,
          ...(valid && perCase && {assessments:require('./qa-report.cjs').assessments(report,functional)}),
          summary: !unchanged ? '只读 QA 修改了工作区' : modelError ? modelError.message
            : valid && perCase ? require('./qa-report.cjs').summary(report)
            : valid ? brief(report.summary, 500) : 'QA 未提供有效的独立验收结论，请查看日志',
          cases: qaCases
        }));
      }
      requireThat(await git(directory, ['rev-parse', 'HEAD'], signal) === request.candidateSha &&
        !(await git(directory, ['diff', '--name-only', 'HEAD'], signal)), 'A test command modified the tracked candidate');
      const missing = verifyGate(request, checks, [...requested, ...(includeQA ? ['qa'] : [])]);
      const rejected = checks.find(check => check.status === 'FAIL') || checks.find(check => !['PASS','BLOCK'].includes(check.status));
      const deviceHold = unavailable && rejected?.status === 'UNAVAILABLE'
        ? { code: unavailable.category, message: unavailable.summary } : undefined;
      finalResult = { status: missing.length ? rejected?.status || 'NOT_RUN' : checks.some(check => check.status === 'BLOCK') ? 'BLOCK' : 'PASS', checks, missing, ...deviceHold, ...modelError };
      if (request.mergeVerification) finalResult.mergeProof = require('./merge-checks.cjs').proof(request, checks);
      return finalResult;
    } finally {
      try {
        try { await browserSession.close(); }
        finally { if (directory) await removeWorktree(config.repo, directory); }
      } catch (error) {
        if (finalResult) finalResult.cleanupWarning = error.message;
        else process.stderr.write(`Test checkout cleanup: ${error.message}\n`);
      }
      finally { release?.(); }
    }
  };
}

module.exports = { testing, webCases, captureTheme, resourceQueue, publicChecks, qaFrames, qaScreenshots };
