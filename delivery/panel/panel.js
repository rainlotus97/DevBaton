'use strict';
const $ = key => document.getElementById(key);
const node = (tag, content, className) => {
  const value = document.createElement(tag);
  if (content !== undefined) value.textContent = content;
  if (className) value.className = className;
  return value;
};
const appleKeys = /Mac|iPhone|iPad/i.test(navigator.userAgentData?.platform || navigator.platform);
if ($('quick-find')) {
  const shortcut = appleKeys ? '⌘ K' : 'Ctrl + K';
  $('quick-find').title = '查找需求与运行 (' + shortcut + ')';
  $('quick-find').querySelector('kbd').textContent = shortcut;
}
const url = new URL(window.location.href);
const labels = {
  manual:'人工验收', preflight: '基线检查', awaiting_acceptance: '待人工验收', develop: '开发', integrate: '集成', test: '测试', review: '评审', publish: '发布', complete: '完成',
  PASS: '通过', FAIL: '失败', BLOCK: '阻塞', REVIEW: '待确认', NOT_RUN: '未执行', UNAVAILABLE: '环境或服务不可用',
  CANCELED: '已停止', READY: '就绪', RUNNING: '运行中', HELD: '等待处理', STOPPING: '停止中', QUEUED: '待派发'
};
const stages = { standards: '代码规范', performance: '性能', memory: '内存', quality: '质量检查', implement: '开发', build: '构建', functional: '功能验证', visual: '视觉比对', qa: '独立测试', review: '代码评审' };
const events = {
  RUN_CLOSED: '已终止归档',
  MANUAL_STARTED:'开始人工接管', MANUAL_EXITED:'退出人工接管', MANUAL_SAVED:'保存验证记录', MANUAL_ACCEPTED:'人工验收归档',
  SESSION_STARTED: '当前会话开始执行', SESSION_TASK_UPDATED: '当前会话更新任务', SESSION_TEST_FAILED: '当前会话测试未通过', SESSION_READY_FOR_ACCEPTANCE: '当前会话提交待验收',
  GITHUB_MERGE: '核对 GitHub 合并', QUOTA: '执行器额度不足', WAITING_FOR_TASKS: '等待任务放行或预约时间', TASK_SCHEDULED: '调整排期', AUTO_PR: '授权自动创建草稿 PR',
  APPROVED: '已确认开工', UNIT_QUEUED: '任务已入队', DISPATCH: '开始执行', ATTEMPT_FINISHED: '执行结束',
  STAGE_QUEUED: '阶段已入队', ACCEPTED: '已验收', PAUSED: '暂停派发', RESUMED: '恢复派发',
  UNIT_HELD: '任务需要处理', STOP_REQUESTED: '已请求停止', CHANGES_REQUESTED: '退回修复', REASSIGNED: '更换执行器',
  SERVICE_UNAVAILABLE: '服务不可用', WORKFLOW_ERROR: '调度异常', BUDGET_EXHAUSTED: '预算用完',
  BUDGET_EXTENDED: '已追加预算', PUBLISH_BLOCKED: '发布受阻', PLAN_CHANGED: '执行计划已变更'
};
const stateLabel = state => labels[state] || stages[state] || state;
function checkLabel(name) {
  if (project?.platform === 'arkui') {
    const mode = project.checkModes?.[name];
    if (mode === 'arkui-build') return 'HAP 构建';
    if (project.nativeCaseChecks?.includes(name) || (mode === 'arkui' && name === 'functional')) return '设备页面测试';
  }
  return stages[name] || name;
}
function missingDevice(run) {
  return run.platform === 'arkui' && (run.hold?.code === 'DEVICE_UNAVAILABLE' || run.reason === 'DEVICE_UNAVAILABLE' ||
    run.evidence?.some(check => check.status === 'UNAVAILABLE' && check.category === 'DEVICE_UNAVAILABLE'));
}
function checkOutcome(row) {
  return row?.status === 'UNAVAILABLE' && row.category === 'DEVICE_UNAVAILABLE' ?
    '设备不可用' : stateLabel(row?.status || 'NOT_RUN');
}
function hapMetrics(metrics) {
  const values = [];
  const format = number => number.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  if (Number.isFinite(metrics.durationMs)) values.push('Hvigor 构建耗时 ' + format(metrics.durationMs) + ' ms');
  if (Number.isFinite(metrics.peakRssMiB)) values.push('构建峰值 RSS ' + format(metrics.peakRssMiB) + ' MiB');
  if (Number.isFinite(metrics.size)) {
    const unit = metrics.size >= 1048576 ? 'MiB' : metrics.size >= 1024 ? 'KiB' : 'B';
    const amount = metrics.size / ({ MiB: 1048576, KiB: 1024, B: 1 })[unit];
    values.push('HAP 大小 ' + format(amount) + ' ' + unit);
  }
  return values.join(' · ');
}
const stageName = name => name === 'publish' ? '创建草稿 PR' : stateLabel(name);
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const formatDate = value => value ? new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const formatStamp = (createdAt, updatedAt) => [
  createdAt && '创建 ' + formatDate(createdAt),
  updatedAt && createdAt && updatedAt !== createdAt && '更新 ' + formatDate(updatedAt)
].filter(Boolean).join(' · ');
const executionLabels = { auto: '自动执行', manual: '等我放行', scheduled: '预约执行', skip: '本次跳过' };
function localTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function executionLabel(execution) {
  return execution?.mode === 'scheduled' ? '预约 ' + (localTimestamp(execution.notBefore).replace('T', ' ') || '待选时间') + ' · ' + timeZone
    : executionLabels[execution?.mode || 'auto'];
}
function timePicker(id, value, onChange) {
  const label = node('label', '本机时间 · ' + timeZone, 'local-time');
  const input = node('input');
  input.type = 'datetime-local';
  input.setAttribute('aria-label', id + ' 预约时间');
  input.value = localTimestamp(value);
  input.oninput = () => {
    const local = input.value;
    // Reject times inside a daylight-saving gap instead of silently shifting them.
    const valid = local && localTimestamp(local) === local;
    onChange(valid ? new Date(local).toISOString() : undefined);
    input.setCustomValidity(valid ? '' : '请选择有效的本机时间');
  };
  label.append(input);
  return label;
}
function hasPreflight(run) {
  return !!run.qualityChecks?.length && (run.profile !== 'candidate' || run.requiredChecks.includes('review'));
}
function runLabel(run) {
  if (run.phase==='manual') return '人工验收中';
  if (run.decision?.action === 'closed' || run.closed) return '已终止归档';
  if (run.decision?.manual || run.manualAccepted) return '已人工归档';
  if (run.paused && missingDevice(run)) return '设备不可用';
  if (run.paused) return run.hold?.code === 'QUOTA' || run.reason === 'QUOTA' ? '额度不足' :
    run.testOnly && run.canRetest ? '检查未通过' : '已暂停 · ' + stageName(run.phase);
  if (run.waiting?.manual?.length) return '等待放行';
  if (run.waiting?.scheduled?.length) return '等待预约时间';
  return stageName(run.phase);
}
function badge(status, label = stateLabel(status)) {
  return node('span', label, 'badge ' + status);
}
function roadmap(run) {
  const list = node('ol', undefined, 'roadmap');
  list.setAttribute('aria-label', '交付进度');
  const phases = ['preflight', 'develop', 'integrate', 'test', 'review', 'awaiting_acceptance', 'publish', 'complete'].filter(phase => {
    if (phase === 'preflight') return hasPreflight(run);
    if (phase === 'awaiting_acceptance' && run.autoDraftPR) return false;
    if (phase === 'review') return run.requiredChecks.includes('review');
    if (phase === 'publish') return run.autoDraftPR || run.decision?.action === 'draft_pr';
    return run.profile !== 'candidate' || ['test', 'complete'].includes(phase);
  });
  const step = phases.indexOf(run.phase);
  phases.forEach((phase, index) => {
    const item = node('li', phase === 'awaiting_acceptance' ? '人工验收' : stageName(phase));
    if (index <= step) item.classList.add('done');
    if (index === step) {
      item.setAttribute('aria-current', 'step');
      if (run.paused) item.classList.add('blocked');
    }
    list.append(item);
  });
  return list;
}
const drafts = new Map();
const responses = new Map();
let loadedDraft;
let queued = false;
let current = url.searchParams.get('run');
let project;
let draftVersion;
let approved;
let lastRuns, lastDetail;
let loading = false;
let sequence = 0;

async function call(name, args = {}) {
  const response = await fetch('./mcp', { method: 'POST', signal: AbortSignal.timeout(['create_brief','brief_turn'].includes(name) ? 120000 : 30000), headers: { 'Content-Type': 'application/json',
      ...(project?.binding && { 'X-UIForge-Project': project.binding }) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }) });
  const data = await response.json();
  if (!response.ok || data.error || data.result?.isError) throw new Error(data.result?.content?.[0]?.text || data.error?.message || data.error || '请求失败');
  return data.result.structuredContent;
}
function report(error) {
  $('error').hidden = !error;
  if (error) $('error').textContent = error.message || String(error);
}
function button(label, action, primary = false) {
  const element = node('button', label, primary ? 'primary' : undefined);
  element.type = 'button';
  element.addEventListener('click', async () => {
    element.disabled = true;
    try { await action(); report(null); } catch (error) { report(error); }
    finally { element.disabled = false; }
  });
  return element;
}
function choose(id) {
  const changed = current !== id;
  current = id;
  navigate('detail');
  if (changed) {
    $('detail').replaceChildren(node('p', '正在读取运行记录…', 'muted'));
    lastDetail = undefined;
  }
  lastRuns = undefined;
  void refresh();
}
function redactEvidence(value) {
  const sensitive = /^(?:authorization|password|passwd|secret|(?:refresh[_-]?|access[_-]?|id[_-]?)?token|api[_-]?key|access[_-]?key)$/i;
  const text = typeof value === 'string' ? value : JSON.stringify(value, (key, item) =>
    sensitive.test(key) ? '[已脱敏]' : item, 2);
  return (text ?? '暂无证据')
    .replace(/(authorization["']?\s*[:=]\s*)[^\r\n]+/gi, '$1[已脱敏]')
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1[已脱敏]')
    .replace(/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key)["']?\s*[:=]\s*)("(?:[^"\\\r\n]|\\.)*"?|'(?:[^'\\\r\n]|\\.)*'?|[^\s,"'}]+)/gi,
      (_, prefix, raw) => prefix + (raw[0] === '"' ? '"[已脱敏]"' : '[已脱敏]'));
}
function disclosure(title, value) {
  const element = node('details');
  element.append(node('summary', title), node('pre', redactEvidence(value), 'code'));
  return element;
}
function artifactButton(title, ref, target) {
  return button(title, async () => {
    const existing = [...target.querySelectorAll('.attachment')].find(item => item.dataset.ref === ref.sha256);
    if (existing) { existing.remove(); return; }
    const chunks = [];
    const runId = current;
    let offset = 0;
    do {
      const chunk = await call('read_run_artifact', { runId, ref, offset });
      chunks.push(Uint8Array.from(atob(chunk.base64), char => char.charCodeAt(0)));
      offset = chunk.nextOffset;
    } while (offset !== null);
    if (!target.isConnected || current !== runId) return;
    if (ref.type === 'application/vnd.openharmony.hap') {
      const data = new Blob(chunks, { type: ref.type });
      const checksum = new Uint8Array(await crypto.subtle.digest('SHA-256', await data.arrayBuffer()));
      if (Array.from(checksum, byte => byte.toString(16).padStart(2, '0')).join('') !== ref.sha256) {
        throw new Error('HAP 文件与构建摘要不同，已停止下载。');
      }
      const link = node('a');
      link.href = URL.createObjectURL(data);
      link.download = 'app-' + ref.sha256.slice(0, 12) + (project.isOpenHarmonyPilot ? '-unsigned' : '') + '.hap';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      return;
    }
    const figure = node('figure', undefined, 'attachment');
    figure.dataset.ref = ref.sha256;
    const caption = node('figcaption', title, 'section-head');
    caption.append(button('收起', () => figure.remove()));
    figure.append(caption);
    let gallery = target.querySelector('.gallery');
    if (!gallery) {
      gallery = node('div', undefined, 'gallery');
      target.append(gallery);
    }
    gallery.append(figure);
    if (ref.type === 'image/png') {
      const image = node('img');
      const address = URL.createObjectURL(new Blob(chunks, { type: ref.type }));
      image.alt = title;
      image.onload = image.onerror = () => URL.revokeObjectURL(address);
      image.src = address;
      figure.append(image);
      image.tabIndex = 0;
      image.title = '切换原始尺寸';
      image.onclick = () => image.classList.toggle('actual-size');
      image.onkeydown = event => { if (event.key === 'Enter') image.click(); };
    } else {
      const data = await new Blob(chunks).text();
      if (current !== runId || !figure.isConnected) return;
      figure.classList.add('wide');
      figure.append(node('pre', redactEvidence(data), 'code'));
    }
  });
}
function reassignment(run, unit) {
  const area = node('div', undefined, 'handoff');
  const form = node('div', undefined, 'actions');
  const select = node('select');
  select.setAttribute('aria-label', '接力 Agent');
  const key = run.id + ':' + unit;
  const reviewing = run.phase !== 'develop' && (unit === 'review' || unit === 'qa');
  const role = reviewing ? unit : 'developer';
  const choices = reviewing ? (role === 'qa' ? project.qaAgents : project.reviewAgents) : project.developmentAgents;
  const agents = (choices || project.agents || []).filter(name => !run.agentRoles?.[name] || run.agentRoles[name] === role);
  const assigned = reviewing ? (unit === 'review' ? run.reviewAgent : run.qaAgent) : run.units[unit]?.agent;
  if (assigned) area.append(node('small', '当前指定 · ' + assigned));
  for (const agent of agents) select.append(new Option(agent + (run.quotaAgents?.includes(agent) ? ' · 额度不足' : ''), agent));
  const selected = responses.get(key);
  if (agents.includes(selected || assigned)) select.value = selected || assigned;
  else if (run.hold?.code === 'QUOTA') select.value = agents.find(name => !run.quotaAgents?.includes(name)) || agents[0] || '';
  select.onchange = () => responses.set(key, select.value);
  const assign = button('指定接力', async () => {
    await call('reassign', { runId: run.id, unitId: unit, agent: select.value });
    await refresh();
  });
  assign.disabled = !agents.length;
  form.append(select, assign);
  const tip = (reviewing ? (unit === 'qa' ? '更换独立测试执行器。' : '用所选执行器重新评审同一提交。') :
    '交给所选执行器继续处理，保留之前的尝试记录。') + '指定后仍需手动恢复派发。';
  area.append(node('h3', '更换执行器'), node('p', agents.length ? tip : '请在项目配置中添加可用执行器。', 'muted'), form);
  return area;
}

function shortCandidate(run) {
  return run.candidateSha?.slice(0, 12) || '待生成';
}

function runProfile(run) {
  return run.testOnly ? 'candidate' : run.profile || project.profile;
}
function completedCheck(run, name) {
  return run.evidence.findLast(check => check.check === name)?.status === 'PASS';
}
function prEnabled(run) {
  return runProfile(run) === 'delivery' && run.acceptance?.actions.includes('draft_pr') &&
    !!run.acceptance.repository && !!run.acceptance.target && !run.paused &&
    run.requiredChecks.every(name => completedCheck(run, name));
}

function exhaustedGate(run) {
  return run.paused && ['test','review'].includes(run.phase) && run.hold?.stage===run.phase &&
    run.policy && run.attempts>=run.policy.maxAttempts && !Object.keys(run.jobs).length;
}
function nextAction(run) {
  if (exhaustedGate(run) && run.hold?.code !== 'REPAIR_BUDGET')
    return '本轮派发次数已用完。已保留候选和检查记录，不会自动重试。';
  if (run.paused && [run.hold?.code,run.hold?.reason].includes('DESKTOP_OFFLINE'))
    return '桌面接管离线，未启动 CLI。恢复会沿用本轮执行器。要改用 CLI，请在「Agent 与模型」绑定角色后从草案重新校验开工。';
  if (run.paused) {
    const message = {
      QA_DISAGREEMENT: '页面检查通过，QA 有异议。已保留当前提交，不自动返工。先展开证据核对，再决定是否复测。',
      PLAN_CHANGED: '执行配置有变，恢复原配置后再继续，或从需求草案重新校验并开工。',
      QUOTA: '执行器额度已用完。等待额度恢复，或更换执行器后点击「恢复派发」。不会自行重试。',
      BUDGET: '已达到本轮限制。检查派发记录，确认后可追加预算继续。',
      UNIT_HELD: '在「任务与接管」查看工作区，可切换执行器。恢复派发会用原执行器重试挂起任务。',
      SERVICE_UNAVAILABLE: '恢复阶段服务后再恢复派发，系统会核对现有任务的状态。'
    }[run.hold?.code];
    if (message) return message;
    if (['REPEATED_DEFECT','REPAIR_UNASSIGNED','REPAIR_LIMIT','REPAIR_BUDGET','TEST_TIMEOUT','PICK_TAKEOVER'].includes(run.hold?.code))
      return run.hold.message;
    if (missingDevice(run)) {
      const built = run.evidence.some(row => project.checkModes?.[row.check] === 'arkui-build' && row.status === 'PASS');
      return (built ? 'HAP 已构建。' : '') + '设备不可用，页面尚未验证。' +
        (project.isOpenHarmonyPilot ? '试点仅生成未签名包，接入签名的业务应用后再验证页面。' :
          configuredDevice() ? '检查原设备连接，恢复后点「重新测试此提交」。' : '请先配置目标设备，再重新核对测试计划。');
    }
    if (Object.values(run.units).some(unit => unit.state === 'HELD')) return '在「任务与接管」检查工作区。可直接恢复派发，或先更换执行器再恢复。';
    if (run.phase === 'preflight') return '开工前检查已暂停。请先查看基线证据，排除问题后恢复派发。';
    if (run.phase === 'publish') return '先检查远端分支和现有 PR，再决定是否重试。若目标分支已前移，请重新开工。';
    if (run.testOnly && run.canRetest && run.hold?.code === 'FAIL') return '';
    if (run.canRetest) return runProfile(run) === 'candidate' || run.retesting
      ? '查看失败证据。环境恢复后可重测当前提交，若要验证新提交，请从草案重新启动测试。'
      : '环境恢复后可重测当前提交。恢复派发会继续原流程，可能触发自动返修。';
    if (Object.keys(run.jobs).length) return '暂停只拦截新任务。已启动的尝试仍可能运行，接管前请先停止并等待状态更新。';
    return '已停止派发。排除问题后恢复，系统将从当前阶段继续。';
  }
  if (run.phase === 'complete') {
    if (runProfile(run) === 'candidate') return '仅测试模式只检查已选提交，不开发、不推送。';
    if (run.pr && project.simulatedPR) return '本机草稿 PR 演练已完成，没有向 GitHub 推送。';
    return run.pr ? '草稿 PR 已创建。请打开链接复核，合并与上线需要另行决定。' : '已验收并保留本地提交';
  }
  if (run.waiting) {
    const waiting = run.waiting;
    return [waiting.manual?.length && ('等待你放行 ' + waiting.manual.join('、') + '。'),
      waiting.nextAt && ('下一次预约 ' + localTimestamp(waiting.nextAt).replace('T', ' ') + ' · ' + timeZone + '。'),
      '可在「任务与接管」调整排期。'].filter(Boolean).join('');
  }
  const names = Object.values(run.jobs).map(job => run.tasks.find(task => task.id === job.unit)?.title).filter(Boolean);
  const repairing = Object.values(run.units).some(unit => unit.repairContext);
  const afterTest = run.requiredChecks.includes('review') ? '通过后自动评审。' :
    runProfile(run) === 'candidate' ? '通过后结束本次测试。' : '通过后等待人工验收。';
  return {
    preflight: run.profile === 'candidate' ? '正在检查基线，结束后验证候选提交。' : '正在检查开工基线，结束后按任务排期派发。',
    develop: (repairing ? '正在返修' : '正在开发') + (names.length ? '「' + names.join('、') + '」' : '') + '。任务完成后自动集成并运行测试。',
    integrate: '正在合并各任务的改动，生成候选提交后自动测试。',
    test: (run.testInfrastructureRetries ? '上一次检查超时或环境不可用，正在自动重试一次。下方保留上次的检查结果。' : run.retesting ? '正在重新检查同一提交，不会自动改代码。' : '正在按计划检查候选提交。') + afterTest,
    review: '正在独立评审代码与测试证据。通过后' + (runProfile(run) === 'candidate' ? '结束本次检查。' : run.autoDraftPR ? '自动创建草稿 PR。' : '等待你验收。'),
    awaiting_acceptance: '自动检查已通过。请按验收用例体验候选版本，再选择保留本地、退回修复' +
      (prEnabled(run) ? '或创建草稿 PR。' : '。'),
    publish: project.simulatedPR ? '正在本机模拟推送并创建草稿 PR，不会访问 GitHub。' : '已授权推送并创建草稿 PR，请等待远端确认。'
  }[run.phase] || stageName(run.phase);
}

function expectedResult(run, row) {
  return run.caseExpectations?.find(test => test.id === row.id)?.expected || row.id;
}
function failedStep(row) {
  const description = { go: '访问页面', select: '选择', click: '点击', fill: '填写', reload: '刷新', relaunch: '重启应用',
    visible: '检查可见性', text: '核对文字', value: '核对控件值', response: '检查接口响应' };
  const step = [row.step && '第 ' + row.step + ' 步', description[row.action], row.testId,
    row.timeout && '等待超时', row.observed !== undefined && '实际看到「' + row.observed + '」'].filter(Boolean);
  return step.join(' · ') || row.summary;
}
function runControls(run) {
  const block = node('section', undefined, 'run-controls');
  const heading = node('div', undefined, 'section-head');
  const mode = { local: '本地交付', delivery: project.simulatedPR ? '本机演练' : 'GitHub 交付', candidate: '仅测试' }[runProfile(run)];
  heading.append(node('h2', mode + ' · ' + runLabel(run)));
  const active = !['complete', 'awaiting_acceptance'].includes(run.phase);
  const holdCode = run.hold?.code;
  if (holdCode === 'REPAIR_BUDGET') {
    const attempts = Math.max(1, run.hold.needed - run.hold.remaining);
    heading.append(button('追加 '+attempts+' 次和 15 分钟并返修',async()=>{
      if (!confirm('将追加 '+attempts+' 次派发和 15 分钟，用于返修和复验。继续吗？')) return;
      await call('extend_budget',{runId:run.id,minutes:15,attempts});
      await refresh();
    }));
  } else if (holdCode === 'BUDGET') {
    heading.append(button('追加 30 分钟和 10 次派发', async () => {
      await call('extend_budget', { runId: run.id, minutes: 30, attempts: 10 });
      await refresh();
    }));
  } else if (active && !exhaustedGate(run) && !(run.testOnly && run.canRetest) &&
      !['REPEATED_DEFECT','QA_DISAGREEMENT','REPAIR_UNASSIGNED','REPAIR_LIMIT','TEST_TIMEOUT','PICK_TAKEOVER'].includes(holdCode)) {
    heading.append(button(run.paused ? '恢复派发' : '暂停后续派发', async () => {
      if (run.paused && run.phase === 'publish' &&
        !confirm(project.simulatedPR ? '确认继续本机 PR 演练？' : '恢复后可能推送至 ' + run.repository + ' 并创建 Draft PR。确认继续？')) return;
      await call(run.paused ? 'resume_run' : 'pause_run', { runId: run.id });
      await refresh();
    }));
  }
  if (run.paused && active && Object.values(run.jobs || {}).every(j => j.state === 'QUEUED')) {
    heading.append(button('终止并归档', async () => {
      const note = prompt('填写终止并归档的原因（保留历史记录与出处，不删除代码，不恢复派发）：', '已被新批次替代或不再继续');
      if (!note || !note.trim()) return;
      await call('close_run', { runId: run.id, reason: 'abandoned', note: note.trim(), confirmed: true });
      await refresh();
    }));
  }
  const candidate = runProfile(run) === 'candidate';
  const next = nextAction(run);
  block.append(heading);
  if (run.decision?.action === 'closed') {
    const reasons = { superseded: '已被替代', abandoned: '不再继续', config_changed: '配置或基线变更', cancelled: '已取消' };
    const summary = [
      '终止归档（' + (reasons[run.decision.reason] || run.decision.reason) + ' · 原阶段 ' + stageName(run.decision.previousPhase) + '）',
      run.decision.supersededBy ? '替代运行 ' + run.decision.supersededBy : '',
      run.decision.note
    ].filter(Boolean).join(' · ');
    block.append(node('p', summary, 'muted'));
  }
  if (next) block.append(node('p', next, 'next-step'));
  if (run.policy && (!candidate || run.hold?.code === 'BUDGET')) {
    const metrics = ['流程派发 ' + (run.attempts || 0) + ' / ' + run.policy.maxAttempts + ' 次'];
    if (run.promptHistory?.length) {
      const roles = [['developer','开发'],['qa','QA'],['review','评审']];
      const counts = roles.map(([role,label])=>label+' '+run.promptHistory.filter(p=>p.role===role).length);
      metrics.push('Agent 回执 '+run.promptHistory.length+' 次（'+counts.join(' / ')+'）');
    }
    const latest = run.repairBatches?.at(-1);
    if (latest) {
      const line = '上次返修 · '+latest.units.join('、')+(latest.reused.length?' · 复用 '+latest.reused.join('、'):'');
      block.append(traceId(node('small',line),'repair.batch'));
    }
    if (!candidate) {
      metrics.push('并发 ' + run.policy.concurrency, '每任务最多自动返修 ' + run.policy.maxRepairs + ' 次');
    }
    if (run.budgetPausedAt) metrics.push('等待期间暂停计时');
    block.append(node('small', metrics.join(' · ')));
  }
  if (run.phase === 'develop' && run.order.some(id => schedulable(run, id))) block.append(jumpTo('放行或调整任务排期', 'run-tasks'));
  if (run.quotaAgents?.length) block.append(node('p', '额度不足的执行器 · ' + run.quotaAgents.join('、'), 'warn'));
  if (run.hold) {
    const hold = node('section', undefined, 'notice');
    if (run.hold.code === 'QUOTA' && run.hold.units?.length) {
      hold.append(node('p', '受影响的任务 · ' + run.hold.units.map(id => run.phase === 'develop' ? id : checkLabel(id)).join('、')));
    }
    const failed = (run.hold.result?.checks || []).flatMap(check => check.cases || []).filter(row => row.status === 'FAIL');
    if (failed.length) {
      hold.classList.add('failure');
      const first = failed[0];
      hold.append(node('h3', failedStep(first) || first.id), node('p', '预期 · ' + expectedResult(run, first)));
      if (failed.length > 1) hold.append(jumpTo('查看全部 ' + failed.length + ' 条未通过用例', 'run-evidence'));
    } else if (run.hold.result?.findings?.some(f=>f.severity==='blocking')) {
      const count = run.hold.result.findings.filter(f=>f.severity==='blocking').length;
      hold.append(jumpTo('查看 '+count+' 项评审阻塞','review-findings'));
    } else {
      if (!next || next !== run.hold.message) hold.append(node('h3', run.hold.message || run.hold.result?.message ||
        (run.hold.code === 'DEVICE_UNAVAILABLE' ? '等待设备验证' : run.hold.code || stateLabel(run.hold.status))));
      for (const check of run.hold.result?.checks || []) {
        if (check.status !== 'PASS') hold.append(node('p', [checkLabel(check.check), checkOutcome(check), check.summary].filter(Boolean).join(' · ')));
      }
    }
    const disputes = run.hold.result?.checks?.find(c=>c.check==='qa')?.assessments?.filter(c=>c.status==='FAIL');
    if (disputes?.length) hold.append(disclosure('争议用例（'+disputes.length+'）',disputes));
    hold.append(disclosure('查看阻塞详情', run.hold));
    block.append(hold);
  }
  if (candidate && (run.paused || run.phase === 'complete')) {
    const actions = node('div', undefined, 'actions');
    const repair = run.hold?.code === 'FAIL';
    if (run.draftId && (project.profile !== 'candidate' || project.isOpenHarmonyPilot)) {
      actions.append(button('打开对应的需求计划', () => openDraft(run.draftId), repair));
      if (repair && project.profile !== 'candidate') actions.append(node('small', '确认开工后开始修复'));
    } else if (repair) actions.append(node('small', '修复并提交后，从「功能测试与 PR」验证新提交。'));
    block.append(actions);
  }
  if (run.phase === 'test' && run.hold?.code === 'QUOTA' && !Object.keys(run.jobs).length) block.append(reassignment(run, 'qa'));
  if (run.phase === 'review' && run.paused && !exhaustedGate(run) && !Object.keys(run.jobs).length && !['PLAN_CHANGED','REPAIR_BUDGET','REPEATED_DEFECT','PICK_TAKEOVER','REPAIR_UNASSIGNED','REPAIR_LIMIT'].includes(holdCode)) {
    block.append(reassignment(run, 'review'));
  }
  if (active && !run.paused) block.append(node('small', '暂停只拦截后续派发，正在运行的尝试会继续。', 'dispatch-note'));
  if (Object.values(run.units).some(unit => unit.state === 'HELD')) block.append(jumpTo('查看挂起任务', 'run-tasks'));
  for (const [jobId, job] of Object.entries(run.jobs)) {
    const row = node('div', undefined, 'job-row');
    const title = node('div', undefined, 'section-head');
    const what = job.unit || stageName(run.phase);
    title.append(node('h3', what + ' · ' + (job.state === 'STARTING' ? '启动中' : stateLabel(job.state))));
    if (job.state !== 'STOPPING') {
      title.append(button('停止当前尝试', async () => {
        const consequence = job.unit ? '停止后可在任务中查看工作区或更换执行器。' :
          run.phase === 'publish' ? '这不会撤销已推送的分支或已创建的 PR。' : '这会中断当前阶段，之后需要手动恢复。';
        if (!confirm('停止「' + what + '」的当前尝试？' + consequence)) return;
        await call('stop_attempt', { runId: run.id, jobId });
        await refresh();
      }));
    }
    row.append(title);
    if (job.error) row.append(node('small', job.error, 'warn'));
    if (job.unit) row.append(node('small', '要接管这个任务，请先停止尝试，等状态变成「等待处理」再编辑工作区。'));
    block.append(row);
  }
  return block;
}

function jumpTo(label, id) {
  const link = button(label, () => {
    const target = $(id);
    if (target) {
      if (target.tagName === 'DETAILS') target.open = true;
      for (let parent = target.parentElement; parent; parent = parent.parentElement)
        if (parent.tagName === 'DETAILS') parent.open = true;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
  });
  link.classList.add('jump');
  return link;
}

function runTesting(run) {
  const block = node('section', undefined, 'run-tests');
  const title = node('div', undefined, 'section-head');
  const retrying = run.phase === 'test' && !run.paused && run.testInfrastructureRetries;
  const passed = run.requiredChecks.filter(name => completedCheck(run, name)).length;
  title.append(node('h2', retrying ? '正在重试 · 上次结果' : run.requiredChecks.includes('review') ? '测试与评审' : '测试结果'),
    node('small', passed + ' / ' + run.requiredChecks.length + ' 已通过'));
  const markers = node('div', undefined, 'checks');
  for (const name of run.requiredChecks) {
    const row = run.evidence.findLast(entry => entry.check === name);
    markers.append(badge(row?.status || 'NOT_RUN', checkLabel(name) + ' · ' + checkOutcome(row)));
  }
  block.append(title);
  if (hasPreflight(run)) {
    const count = (run.preflightEvidence || []).filter(row => row.status === 'PASS').length;
    block.append(node('p', '基线质量检查 · ' + count + ' / ' + run.qualityChecks.length + ' 已通过'), node('small', '候选提交'));
  }
  block.append(markers);
  if (run.platform === 'arkui' && !project.isOpenHarmonyPilot) {
    if (missingDevice(run)) block.append(node('p', '本次设备验证未通过，不能作为验收依据。', 'warn'));
    const guide = node('details');
    guide.append(node('summary', '接入设备与复测'), deviceInstructions());
    block.append(guide);
  }
  const retest = run.canRetest && run.candidateSha && !exhaustedGate(run);
  if (retest) {
    const sideEffect = project.isOpenHarmonyPilot ? '重跑本地构建，试点仍无法验证设备页面。' :
      project.demo && run.requiredChecks.includes('review') ? '重跑浏览器测试和演练评审，不使用模型。' :
      run.requiredChecks.includes('review') ? '重跑测试和独立评审，可能消耗模型额度。' :
      run.requiredChecks.includes('qa') ? '重新运行测试和独立 QA，可能消耗模型额度。' : '重新运行原计划的测试。';
    const simple = runProfile(run) === 'candidate' && !run.requiredChecks.some(name => ['review', 'qa'].includes(name));
    block.append(node('p', simple ? (project.isOpenHarmonyPilot ? sideEffect : '复测沿用当前提交和测试范围，不修改代码。') :
      sideEffect + '保留历史证据，不自动改代码。', 'muted'));
    block.append(button('重新测试此提交', async () => {
      if (!confirm('重测 ' + shortCandidate(run) + '？' + sideEffect + (run.acceptance ? '当前验收将失效，预览将关闭。' : ''))) return;
      await call('retest_candidate', { runId: run.id, candidateSha: run.candidateSha, acceptanceKey: run.acceptance?.acceptanceKey });
      await refresh();
    }, simple && run.phase === 'complete'));
  } else {
    const notes = {
      preflight: '用配置的命令检查基线，候选提交会再次检查。',
      develop: '集成后自动触发。需要直接检查现有提交时，从草案发起单独测试。',
      integrate: '集成完成后自动触发，无需手动启动。',
      test: run.paused ? '测试已暂停。恢复派发前，请先查看阻塞详情。' : '自动测试已触发，完成后显示各项结果。',
      review: '评审针对本次测试的同一提交。'
    };
    if (runProfile(run) !== 'candidate') block.append(node('p', notes[run.phase] || '需要验证新改动时，请从草案发起新一轮测试。', 'muted'));
  }
  block.append(button('选择测试范围', () => navigate('tests', run.draftId)));
  if (run.evidence.length || run.preflightEvidence?.length) block.append(jumpTo('查看测试证据', 'run-evidence'));
  return block;
}

function prStatus(run) {
  const section = node('section', undefined, 'pr-status');
  if (project.isOpenHarmonyPilot) {
    section.append(node('p', '离线试点不发布 PR。设备验收需要已签名的业务 HAP 与测试设备。'),
      button('查看设备接入步骤', () => navigate('setup')));
    return section;
  }
  const heading = node('div', undefined, 'section-head');
  const mode = runProfile(run);
  const simulation = project.simulatedPR && mode === 'delivery';
  heading.append(node('h2', simulation ? '模拟 Draft PR' : 'GitHub Draft PR'));
  if (mode !== 'candidate') section.append(heading);
  if (mode !== 'delivery') {
    if (mode !== 'candidate') {
      heading.append(badge('NOT_RUN', '本次不可提交'));
      section.append(node('p', '本地模式只保留候选提交，不连接 GitHub。'));
    }
    const help = node('details');
    help.append(node('summary', mode === 'candidate' ? '仅测试，不发布 PR · 如何提交 PR？' : '如何提交 PR？'));
    if (project.profile === 'delivery' && project.simulatedPR) {
      help.append(node('p', '从需求计划确认开工，完成修复、测试与评审后，选择模拟创建 Draft PR。演练不会推送。'));
    } else if (project.profile === 'delivery') {
      help.append(node('p', '当前项目已启用 GitHub 交付。请从需求草案重新校验并确认开工，通过测试和评审后，在验收区选择创建 Draft PR。'));
    } else {
      help.append(node('p', '在业务项目清单中选择 delivery，配置 GitHub 仓库、目标分支和发布凭据。重启服务后重新校验并开工。已有运行不会自动切换模式。'),
        button('查看 GitHub 接入指引', () => navigate('setup')));
    }
    section.append(help);
    return section;
  }
  const ready = prEnabled(run);
  const published = run.pr?.url && /^https?:\/\//.test(run.pr.url);
  const keep = run.decision?.action === 'local';
  const status = published ? '已创建' : keep ? '已选择本地' : run.phase === 'publish' ?
    (run.paused ? '发布受阻' : '创建中') : ready ? '等待验收' : '尚未就绪';
  heading.append(badge(published ? 'PASS' : ready ? 'RUNNING' : 'NOT_RUN', status));
  if (simulation) {
    section.append(node('p', '仅本机演练，不会推送到 GitHub。', 'warn'),
      button('查看真实仓库接入指引', () => navigate('setup')));
  }
  if (run.autoDraftPR) section.append(node('p', (published ? '已自动创建草稿 PR。' : '已授权通过后自动创建草稿 PR。') +
    '请在 PR 中人工复核，不会自动合并。', 'warn'));
  const repository = run.repository || run.acceptance?.repository;
  const target = run.target || run.acceptance?.target;
  section.append(node('p', [repository, target].filter(Boolean).join(' → ') || '缺少仓库或目标分支', 'code'));
  if (run.mergeChecks) {
    const { tdd, visual } = run.mergeChecks;
    section.append(node('p', ['TDD · ' + (tdd.reason || tdd.status), '视觉差异 · ' + (visual.reason || visual.status)].join(' / ')));
  }
  if (published) {
    const link = node('a', (simulation ? '本机演练 ' : '') + 'Draft PR #' + run.pr.number);
    link.href = run.pr.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    section.append(link);
    if ((run.mergeBase || run.mergeResult) && run.decision?.action === 'draft_pr') {
      const receipt = run.mergeResult?.status;
      const labels = { 'return-to-developer':'合并冲突，请交回开发并重新验证', 'base-changed':'目标分支已有变更，请重新验证',
        'already-merged':'已合并', merged:'已合并', waiting:'等待退出草稿、通过检查和审批' };
      if (receipt) section.append(traceId(node('p',labels[receipt] || '等待人工核对'),'release.state'));
      if (run.mergeBase && run.mergeChecks?.eligible && !['merged','already-merged'].includes(receipt)) section.append(traceId(button('核对并合并 PR',async () => {
        if (!confirm(['仅在审批和检查通过后合并本次 GitHub PR，操作会修改目标分支。',repository+' #'+run.pr.number,
          '目标 '+target+' @ '+run.mergeBase,'候选 '+run.candidateSha].join('\n'))) return;
        await call('merge_pr',{runId:run.id,repository,target,number:run.pr.number,sha:run.candidateSha,
          baseSha:run.mergeBase,acceptanceKey:run.decision.acceptanceKey,confirm:true});
        await refresh();
      }), 'release.merge'));
    }
  } else if (keep) section.append(node('p', '本次交付已结束，没有推送。需要提交时请重新开工。'));
  else if (run.phase === 'publish') {
    section.append(node('p', '已获准创建草稿 PR，完成后这里将显示链接。'));
  } else {
    const missing = run.requiredChecks.filter(check => !completedCheck(run, check)).map(checkLabel);
    const reason = missing.length ? '还需通过' + missing.join('、') + (run.autoDraftPR ? '。' : '和人工验收。') :
      ready ? '在下方验收区选择创建草稿 PR，再确认提交和目标分支。不会自动合并。' :
        '等待可验收的候选版本。';
    section.append(node('p', reason));
    if (ready) section.append(jumpTo('前往验收选择', 'run-decisions'));
  }
  return section;
}

function candidateFrame(address,sha,run) {
  const target=new URL(address);
  if(target.protocol!=='http:'||target.hostname!=='127.0.0.1'||!target.port||
      target.origin===location.origin||target.username||target.password||(sha&&sha!==run.candidateSha))
    throw Error('预览地址或候选版本不匹配');
  const frame=traceId(node('iframe'),'preview.candidate');
  frame.title='候选应用';
  frame.referrerPolicy='no-referrer';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-forms');
  frame.src=target.href;
  return frame;
}

function traceId(el, id) {
  el.dataset.testid = id;
  return el;
}
function fold(label, id) {
  const box = node('details', undefined, 'decision-fold');
  box.append(traceId(node('summary', label), id));
  return box;
}
function publicationPreview(run, submit) {
  const preview = run.acceptance.releasePreview;
  const box = fold('发布预览', 'release.toggle');
  if (typeof releaseSubjectPreview==='function' && preview?.commit)
    box.append(releaseSubjectPreview(preview,subject=>call('release_preview',{runId:run.id,candidateSha:run.candidateSha,subject})));
  const results = node('div');
  const notes = { unknown:'未找到可验证记录', clean:'可拣选', conflict:'冲突待修复', unchanged:'无需重复拣选' };
  box.append(node('p', preview.source + ' → ' + preview.target, 'code'),
    traceId(button('核对提交与分支', async () => {
      submit.disabled = true;
      results.replaceChildren(node('small','正在检查本地引用…'));
      const row = await call('release_preview', { runId:run.id, candidateSha:run.candidateSha });
      results.replaceChildren();
      if (row.error) { results.append(node('p',row.error,'warn')); return; }
      if (row.invalid.length) results.append(traceId(node('p','提交格式不符合规则','warn'),'release.issue'),
        node('small',row.invalid.join(' · ')));
      if (!row.head) results.append(node('p','未缓存目标分支，将在推送前校验远端。','muted'));
      if (row.head && row.head !== row.base) results.append(traceId(node('p','目标与基线不同，请先处理历史差异。','warn'),'release.unrelatedChanges'));
      if (row.blocked && !results.childElementCount) results.append(node('p','候选未基于当前基线，或没有实际变更。','warn'));
      results.append(disclosure('变更文件 · ' + row.files.length,row.files));
      for (const pick of row.picks) results.append(node('p',pick.branch + ' · ' + notes[pick.status]));
      if (row.picks.length) results.append(node('small','按整批改动预演，仅创建草稿 PR，不写入同步分支。'));
      submit.disabled = row.blocked;
    }), 'release.preview'),results);
  if (preview.error) results.append(node('p',preview.error,'warn'));
  else results.append(node('small','先核对本地差异，再确认推送到 ' + preview.repository + '。'));
  submit.disabled = true;
  return box;
}

function takeoverChooser(run) {
  const card = node('section',undefined,'block manual-card');
  const heading=node('div',undefined,'section-head');
  const choices=node('div',undefined,'manual-choices');
  const loadChoices=async()=>{
    const packet=await call('manual_candidates',{runId:run.id});
    if(packet.previous!==run.candidateSha) return refresh();
    choices.replaceChildren();
    for(const option of packet.choices){
      const line=node('div',undefined,'manual-choice');
      const info=node('div');
      const fix=option.sha!==packet.previous;
      info.append(node('strong',(fix?'补修版 ':'原候选 ')+option.sha.slice(0,8)));
      if(fix) {
        const files=fold(option.branch+' · '+option.files.length+' 个文件','manual.files.'+option.sha);
        for(const file of option.files)files.append(node('p',file,'code'));
        info.append(files);
      }
      const select=button(fix?'接管补修版':'接管原候选',async()=>{
        await call('manual_takeover',{runId:run.id,previous:packet.previous,candidateSha:option.sha});
        await refresh();
      },fix || packet.choices.length===1);
      line.append(info,traceId(select,'manual.takeover.'+option.sha.slice(0,8)));
      choices.append(line);
    }
  };
  heading.append(node('h2','人工接管'),button('刷新版本',loadChoices));
  card.append(heading,node('small','仅本地预览和验收，不派发 Agent。可随时退出接管。'),choices);
  loadChoices().catch(e=>{choices.textContent=e.message;});
  return card;
}

function humanReview(run) {
  const m=run.manual, done=run.decision?.manual;
  const key={runId:run.id,candidateSha:run.candidateSha,acceptanceKey:m.key};
  const card=node('section',undefined,'block manual-card');
  const title=node('div',undefined,'section-head');
  title.append(node('h2',done?'人工验收已归档':'人工验收'),node('strong',shortCandidate(run),'code'));
  card.append(title,node('p','仅本地 · 未取得完整自动验收结论。','muted'));
  if(m.blockers.length){
    const prior=fold('原候选 '+m.previous.slice(0,8)+' · '+m.blockers.length+' 项评审阻塞','manual.blockers');
    for(const text of m.blockers) prior.append(node('p',redactEvidence(text),'item'));
    card.append(prior);
  }
  const links=[], boxes=[];
  const stage=node('div',undefined,'candidate-frame');
  const controls=node('div',undefined,'actions');
  if (!done && m.previewAvailable) {
    const close=button('关闭预览',async()=>{
      await call('stop_preview',{runId:run.id});
      stage.replaceChildren();
      for(const [link] of links)link.hidden=true;
      close.hidden=true;start.hidden=false;
    });
    const start=traceId(button('启动本地预览',async()=>{
      const {url,candidateSha}=await call('start_preview',key);
      const frame=candidateFrame(url,candidateSha,run);
      stage.replaceChildren(frame);
      for(const [link,path] of links){
        const target=new URL(path,url);
        if(target.origin!==new URL(url).origin) continue;
        link.onclick=()=>{frame.src=target.href;frame.scrollIntoView({block:"nearest"});};link.hidden=false;
      }
      start.hidden=true;close.hidden=false;
    },true),'manual.preview');
    close.hidden=true;
    controls.append(start,previewLink('回到首页','/'),close);
    card.append(controls,stage,node('small','启动后可展开各项验证，在本页切换预览内容。'));
  }
  function previewLink(label,path) {
    const link=node('button',label);
    link.type='button';link.hidden=true;
    links.push([link,path]);return link;
  }
  const counter=node('h3');
  card.append(counter);
  for(const step of m.steps){
    const row=node('div',undefined,'manual-step');
    const check=traceId(node('input'),'manual.check.'+step.id);
    check.type='checkbox';check.checked=m.checked.includes(step.id);check.disabled=!!done;
    check.setAttribute('aria-label','已验证 '+step.id);
    boxes.push([check,step.id]);
    const info=fold(step.id+' · '+step.requirement,'manual.step.'+step.id);
    info.append(node('p',step.flow,'muted'));
    for(const id of step.cases){
      const test=run.caseExpectations.find(t=>t.id===id);
      if(!test)continue;
      const line=node('p',id+' · '+test.expected,'item');
      if(!done && test.path?.startsWith('/'))line.append(' ',previewLink('预览页面',test.path));
      info.append(line);
    }
    row.append(check,info);card.append(row);
  }
  const count=()=>boxes.filter(([c])=>c.checked).map(([,id])=>id);
  const progress=()=>{counter.textContent='已验证 '+count().length+' / '+boxes.length+' 项';};
  progress();
  if(done){card.append(node('p',redactEvidence(m.note)));return card;}
  const note=traceId(node('textarea'),'manual.note');
  note.placeholder='记录验证结果或发现的问题，归档前必填';note.maxLength=3000;note.value=m.note;
  note.setAttribute('aria-label','人工验证记录');
  const actions=node('div',undefined,'actions');
  const record=async action=>{
    const input=action==='exit'?{}:{checked:count(),note:note.value,confirmed:action==='accept'};
    await call('manual_record',{...key,action,...input});
    await refresh();
  };
  const accept=traceId(button('人工验收并归档',async()=>{
    if(confirm('确认已核对原评审问题并自行验证 '+shortCandidate(run)+'？仅本地归档，不补记自动通过，不推送。'))await record('accept');
  },true),'manual.accept');
  const update=()=>{progress();accept.disabled=count().length!==boxes.length || !note.value.trim();};
  for(const [box] of boxes)box.onchange=update;
  note.oninput=update;update();
  actions.append(traceId(button('保存验证记录',()=>record('save')),'manual.save'),accept,
    button('退出接管',()=>{if(confirm('丢弃本次人工检查表并回到原暂停记录？不会恢复派发。'))return record('exit');}));
  card.append(note,actions);
  return card;
}

function acceptanceCard(run) {
  const packet = run.acceptance;
  const card = node('section', undefined, 'block acceptance');
  card.dataset.key = packet.acceptanceKey;
  const key = { runId: run.id, candidateSha: run.candidateSha, acceptanceKey: packet.acceptanceKey };
  const heading = node('div', undefined, 'section-head acceptance-meta');
  const version = packet.requirementVersion || run.draftVersion;
  if (version) heading.append(traceId(node('small', '需求 V' + version), 'run.requirementVersion'));
  heading.append(traceId(node('small', '第 ' + packet.round + ' 轮交付'), 'run.round'));
  const pass = run.requiredChecks.filter(name => completedCheck(run, name)).length;
  heading.append(badge(pass === run.requiredChecks.length ? 'PASS' : 'HELD', pass + '/' + run.requiredChecks.length + ' 项通过'));
  const experience = fold('验收要点 · ' + packet.behaviors.length, 'accept.cases');
  card.append(heading, experience);
  for (const behavior of packet.behaviors) {
    const item = node('div', undefined, 'item');
    item.append(node('h3', behavior.requirement), node('p', behavior.flow, 'muted'));
    for (const test of packet.cases.filter(test => behavior.cases.includes(test.id))) {
      const line = node('div', undefined, 'test-line');
      line.append(badge(test.status), node('span', test.expected));
      item.append(line);
    }
    experience.append(item);
  }
  if (packet.previewAvailable) {
    const actions = node('div', undefined, 'actions');
    const links = node('div', undefined, 'actions');
    const manage = fold('预览选项','preview.options');
    const open = async () => {
      const { url, candidateSha, simulation } = await call('start_preview', key);
      const frame=candidateFrame(url,candidateSha,run);
      links.replaceChildren(node('small',simulation?'模拟预览 · 数据隔离':'候选版本预览'),frame);
      start.hidden = true;
      manage.hidden = false;
    };
    const start = traceId(button('打开在线预览',open,true),'accept.preview');
    manage.hidden = true;
    manage.append(button('重置预览', async () => {
      await call('stop_preview', { runId: run.id });
      await open();
    }), button('关闭预览', async () => {
      await call('stop_preview', { runId: run.id });
      links.replaceChildren();
      manage.hidden = true;
      start.hidden = false;
    }), node('small','重置不会清空外部数据库。'));
    actions.append(start,manage);
    links.className='candidate-frame';
    heading.after(actions,links);
  } else if (run.platform === 'arkui') {
    const build = run.evidence.findLast(row => row.status === 'PASS' && row.candidateSha === run.candidateSha &&
      row.hap?.type === 'application/vnd.openharmony.hap');
    if (!build) heading.after(node('p','本次候选没有可下载的 HAP。','muted'));
    else {
      const artifact = fold('查看构建产物','accept.artifact');
      artifact.append(traceId(artifactButton(project.isOpenHarmonyPilot ? '下载未签名 HAP' : '下载 HAP',build.hap,artifact),'artifact.build'),
        traceId(node('p',project.isOpenHarmonyPilot ? '离线试点产物未经签名，无法直接安装。' :
          '请核对开发签名与设备兼容性，使用 DevEco Studio 或 hdc install 安装后体验。','muted'),'artifact.installGuide'));
      heading.after(artifact);
    }
  }
  const decisions = node('div', undefined, 'actions decisions');
  decisions.id = 'run-decisions';
  const accept = async action => {
    await call('accept_candidate', { ...key, action });
    await refresh();
  };
  const confirmLocal = node('div',undefined,'actions');
  const localButton = traceId(button('验收通过，保留本地', () => {
    confirmLocal.hidden = false;
    localButton.hidden = true;
    confirmLocal.querySelector('button').focus();
  },true),'accept.pass');
  confirmLocal.hidden = true;
  confirmLocal.append(node('small',prEnabled(run) ? '仅保留本地将结束交付，之后无法从此记录创建 PR。' :
    '验收后归档到本地，不推送远端。'),
    traceId(button('确认归档',() => accept('local'),true),'accept.confirm'),
    button('取消',() => { confirmLocal.hidden = true; localButton.hidden = false; localButton.focus(); }));
  decisions.append(localButton,confirmLocal);
  if (prEnabled(run)) {
    const target = packet.repository + ' → ' + packet.target;
    const label = project.simulatedPR ? '通过并模拟创建 Draft PR' : '通过并创建 Draft PR';
    const submit = traceId(button(label, async () => {
      const message = project.simulatedPR ? '仅在本机模拟创建 Draft PR，不会访问 GitHub。' :
        '确认后将推送候选提交到远端并创建 Draft PR。不会自动合并。';
      if (confirm([message, target, '分支 ' + (packet.releasePreview?.source || 'codex/' + run.id), run.candidateSha].join('\n'))) await accept('draft_pr');
    }), 'release.createDraft');
    if (packet.releasePreview) card.append(publicationPreview(run,submit));
    decisions.append(submit, node('small', target));
  }
  const change = node('details');
  const select = node('select');
  select.setAttribute('aria-label', '退回用例');
  for (const test of packet.cases) {
    const option = node('option', test.id + ' · ' + test.expected);
    option.value = test.id;
    select.append(option);
  }
  const feedback = node('textarea');
  feedback.setAttribute('aria-label', '退回原因');
  const cache = drafts.get(packet.acceptanceKey);
  if (cache) {
    change.open = true;
    select.value = cache.id;
    feedback.value = cache.text;
  }
  const remember = () => drafts.set(packet.acceptanceKey, { id: select.value, text: feedback.value });
  select.onchange = feedback.oninput = remember;
  feedback.placeholder = '描述你看到的问题和期望结果';
  feedback.rows = 3;
  change.append(node('summary', '退回修复或调整需求'),
    node('p', '退回会关闭预览，将问题交给用例所属任务，重新运行依赖任务和检查。若验收要求改变，请打开需求草案另行确认。', 'muted'),
    select, feedback,
    button('按用例退回修复', async () => {
      if (!feedback.value.trim()) throw new Error('请先描述实际问题');
      await call('request_changes', { ...key, caseId: select.value, feedback: feedback.value.trim() });
      drafts.delete(packet.acceptanceKey);
      await refresh();
    }), button('打开需求草案', async () => {
      if (!canReplaceDraft()) return;
      loadDraft(await call('get_draft', { draftId: run.draftId }));
      showDraft();
    }));
  change.className = 'return-form';
  card.append(decisions, change);
  return card;
}


function schedulable(run, id) {
  const state = run.units[id]?.state;
  return run.phase === 'develop' && (state === 'READY' || (state === 'RUNNING' &&
    Object.values(run.jobs).some(job => job.unit === id && job.state === 'QUEUED')));
}
function scheduleControls(run, id) {
  if (run.pool) {
    const group = run.pool.groups.find(g => g.ids.includes(id));
    if (group && group.ids.find(k => schedulable(run,k)) !== id) return node('small','随组执行 · ' + group.ids.join(' → '));
  }
  const box = node('div', undefined, 'reschedule');
  box.dataset.unit = id;
  const execution = run.units[id].execution || { mode: 'auto' };
  const key = JSON.stringify(['schedule', run.id, id, execution]);
  let time = responses.has(key) ? responses.get(key) : execution.notBefore;
  const save = async mode => {
    if (mode === 'scheduled' && !time) throw new Error('请选择有效的本机时间。');
    if (mode === 'scheduled' && Date.parse(time) <= Date.now() &&
      !confirm('预约时间已到，依赖满足后将尽快执行。确认保存？')) return;
    await call('schedule_task', { runId: run.id, unitId: id, mode, notBefore: mode === 'scheduled' ? time : undefined });
    responses.delete(key);
    await refresh();
  };
  box.append(node('small', executionLabel(execution) + (run.paused ? ' · 调整后仍需恢复派发' : ' · 仍需满足前置依赖')));
  const actions = node('div', undefined, 'actions');
  if (execution.mode !== 'auto') actions.append(button(execution.mode === 'manual' ? (run.pool ? '放行整组' : '放行此任务') : '取消预约并自动执行', () => save('auto'), true));
  if (execution.mode !== 'manual') actions.append(button('改为等我放行', () => save('manual')));
  const details = node('details');
  details.append(node('summary', execution.mode === 'scheduled' ? '调整预约' : '预约执行'),
    timePicker(id, time, value => { time = value; responses.set(key, time); }), button('保存预约', () => save('scheduled')));
  box.append(actions, details);
  return box;
}
function render(run) {
  const detail = $('detail');
  const packet = detail.querySelector('.acceptance');
  const opened = [...detail.querySelectorAll('details[open]')].map(item => item.dataset.key).filter(Boolean);
  const galleries = [...detail.querySelectorAll('.gallery')].map(el => [el.parentElement.dataset.source, el]);
  const previousId = detail.dataset.run;
  const focusedId = detail.contains(document.activeElement) ? document.activeElement?.dataset.testid : null;
  detail.dataset.run = run.id;
  detail.replaceChildren();
  if (run.releaseExercise && typeof showReleaseExercise==='function') {
    showReleaseExercise(detail,run);
    return;
  }
  const header = node('header', undefined, 'header-card');
  const title = node('div', undefined, 'section-head');
  title.append(node('h1', run.title || run.id),
    traceId(badge(run.paused || run.waiting ? 'HELD' : run.phase, runLabel(run)), 'run.acceptance'));
  const meta = node('p', [run.platform, run.target, run.id, formatStamp(run.createdAt, run.updatedAt)].filter(Boolean).join(' · '), 'muted code');
  header.append(meta, title, roadmap(run));
  if (run.manual) {
    const history=fold('流程记录 · '+run.events.length+' 条','manual.history');
    for(const event of run.events.slice().reverse())history.append(node('p',new Date(event.at).toLocaleString()+' · '+(events[event.kind]||event.kind)));
    detail.append(title,humanReview(run),history);
    return;
  }
  if (run.canTakeover) detail.append(takeoverChooser(run));
  const contexts = run.promptHistory || [...Object.values(run.units || {}).flatMap(unit => unit.attempts.map(row => row.result?.context)),
    ...(run.evidence || []).map(row => row.context)].filter(Boolean);
  const activeTools=Object.values(run.jobs||{}).filter(job=>job.tools?.length);
  for(const job of activeTools) {
    const caption=job.unit?'开发 · '+job.unit:job.stage==='test'?'QA':'评审';
    header.append(node('small',caption+' · 工具调用'),toolActivity(job.tools));
  }
  const fmtTokens = n => n >= 1000000 ? (n / 1000000).toFixed(2) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n || 0);
  const tokenSummary = run.tokenSummary;
  if (contexts.length || tokenSummary?.total?.attempts) {
    const byteCount = tokenSummary?.total?.promptBytes ?? contexts.reduce((n, row) => n + (row.promptBytes || 0), 0);
    const tTotal = tokenSummary?.total;
    const summaryText = tTotal?.hasUsage
      ? 'Agent 会话 · ' + tTotal.attempts + ' 次 · Token ' + fmtTokens(tTotal.total) + '（输入 ' + fmtTokens(tTotal.input) + ' / 输出 ' + fmtTokens(tTotal.output) + (tTotal.cacheRead ? ' / 缓存 ' + fmtTokens(tTotal.cacheRead) : '') + '）'
      : 'Agent 会话 · ' + contexts.length + ' 次 · 提示 ' + (byteCount / 1024).toFixed(1) + ' KiB';
    const sessions = node('details', undefined, 'run-context');
    sessions.dataset.key='run-agent-sessions';
    sessions.append(node('summary', summaryText));
    const roles = { planner:'需求规划', developer:'开发', qa:'测试', review:'评审' };
    if (tokenSummary?.byStage && Object.keys(tokenSummary.byStage).length && tTotal?.hasUsage) {
      const stageParts = Object.entries(tokenSummary.byStage).filter(([, row]) => row.hasUsage)
        .map(([k, row]) => (roles[k] || k) + ' ' + fmtTokens(row.total) + '（' + row.attempts + ' 次）');
      if (stageParts.length) sessions.append(node('p', '阶段分布 · ' + stageParts.join(' · '), 'muted'));
    }
    for (const hotspot of tokenSummary?.hotspots || []) {
      sessions.append(node('p', '异常提示 · ' + hotspot.message, 'warn'));
    }
    for (const row of contexts) {
      const parts = [(roles[row.role] || row.role) + (row.unit ? ' / ' + row.unit : ''), row.resumed ? '已续接' :
        row.resumeRequested ? '已请求续接' : row.mode === 'handoff' ? '新会话交接' : '新会话', row.promptBytes + ' B'];
      if (row.tokens) {
        parts.push('Token 输入 ' + row.tokens.input + ' / 输出 ' + row.tokens.output);
        if (row.tokens.cacheRead != null) parts.push('缓存读取 ' + row.tokens.cacheRead);
        if (row.tokens.cacheWrite != null) parts.push('缓存写入 ' + row.tokens.cacheWrite);
      }
      sessions.append(node('p', parts.join(' · ')));
      if(row.tools?.length)sessions.append(toolActivity(row.tools));
    }
    header.append(sessions);
  }
  const controls = node('div', undefined, 'actions run-refs');
  controls.append(node('span', '草案 ' + run.revision.slice(0, 12), 'code'));
  if (run.candidateSha) {
    controls.append(node('span', '候选 ' + shortCandidate(run), 'code'),
      button('复制候选 SHA', () => copyText(run.candidateSha)));
  }
  if (run.candidateRef) controls.append(button('复制本地引用', () => copyText(run.candidateRef)));
  controls.append(button('复制接管信息', async () => {
    const lines = [
      '请在 DevBaton 项目 ' + project.name + ' 中接管交付「' + run.title + '」。MCP 地址 ' + endpoint,
      workspaceHint + (desktopId ? '通过 workflow 的 action 调用 run_brief，input 中的 runId 为 ' : '先调用 run_brief，runId 为 ') +
        run.id + '。按需查看 run_status，不重复开工。',
      '当前页面 ' + new URL('./?run=' + encodeURIComponent(run.id), location.href).href,
      '阶段 ' + stageName(run.phase) + (run.paused ? '（暂停）' : ''),
      run.draftId && '草案 ' + run.draftId, run.candidateSha && '候选 ' + run.candidateSha,
      run.hold && '阻塞 ' + (run.hold.code || run.hold.status || '请读取运行详情'),
      missingDevice(run) && '设备页面测试尚无结果。请先运行 hdc list targets 核对设备，检查签名包和业务清单。离线试点包不能用于设备验收。',
      missingDevice(run) && configuredDevice() && '原设备 ' + configuredDevice() + ' 重连后可重新测试同一提交。更换配置时重新校验计划。',
      ...Object.entries(run.units).filter(([, unit]) => unit.state === 'HELD').map(([task, unit]) =>
        ['挂起任务 ' + task, unit.attempts.at(-1)?.result?.worktree].filter(Boolean).join(' · ')),
      '先说明下一步。不要直接修改运行中的工作区，未经我确认不要执行验收或推送。'
    ];
    await copyText(lines.filter(Boolean).join('\n'));
  }));
  header.append(controls);
  const candidate = runProfile(run) === 'candidate';
  const summary = node('div', undefined, candidate ? 'run-summary test-only' : 'run-summary');
  const testing = runTesting(run);
  summary.append(runControls(run), testing);
  (candidate ? testing : summary).append(prStatus(run));
  detail.append(header, summary);
  if (run.acceptance) detail.append(packet && packet.dataset.key === run.acceptance.acceptanceKey ? packet : acceptanceCard(run));
  const grid = node('div', undefined, candidate ? 'grid evidence-grid' : 'grid');
  const tasks = node('section', undefined, 'block');
  tasks.id = 'run-tasks';
  tasks.append(node('h2', '任务与接管'));
  if (run.excluded?.length) tasks.append(node('p', '本次跳过 ' + run.excluded.join('、'), 'muted'));
  if (!candidate) run.order.forEach(key => {
    const task = run.tasks.find(item => item.id === key);
    const unit = run.units[key];
    const item = node('section', undefined, 'item');
    const active = Object.values(run.jobs).find(job => job.unit === key);
    item.dataset.source = 'task:' + key;
    item.append(badge(unit.state), node('h3', task.title), node('p', task.paths.join(' · '), 'code muted'),
      node('p', [key, active?.agent || unit.agent || unit.previous?.agent, unit.failure?.code].filter(Boolean).join(' · ')),
      node('p', `依赖 ${(task.dependsOn || []).join(', ') || '无'} · 已尝试 ${unit.attempts.length} 次`, 'muted'));
    if (schedulable(run, key)) item.append(scheduleControls(run, key));
    const worktree = active?.worktree || unit.attempts.at(-1)?.result?.worktree;
    if (worktree) {
      item.append(node('p', active && !active.worktree ? '上次工作区' : '开发工作区', 'muted'),
        node('p', worktree, 'code worktree'),
        button('复制工作区路径', () => copyText(worktree)));
    } else if (active) item.append(node('small', '等待执行器返回工作区路径。'));
    if (unit.state === 'HELD') {
      if (worktree) item.append(node('p', '尝试已停止。可以在工作区内手动修复上方范围内的文件。恢复后执行器会继续编辑、检查并提交，请先保存好你的改动。', 'muted'));
      item.append(reassignment(run, key));
    }
    if (unit.state === 'HELD' && unit.failure?.code === 'QUOTA') item.append(node('p', '执行器额度已用完，请更换执行器或等待额度恢复。', 'warn'));
    if (unit.state === 'HELD' && unit.failure?.message) item.append(node('p', unit.failure.message, 'warn'));
    if (unit.attempts.length) item.append(disclosure('尝试和工作区', unit.attempts));
    tasks.append(item);
  });
  tasks.append(node('p', '更换对话时，复制顶部的接管信息给新客户端，继续查看同一次交付。', 'muted takeover-note'));
  const proof = node('section', undefined, 'block');
  proof.id = 'run-evidence';
  proof.append(node('h2', '执行与证据'));
  for (const component of run.componentChecks || []) {
    const item = node('div', undefined, 'item');
    item.dataset.source = 'component:' + component.instance;
    item.append(node('h3', `组件快照 · ${component.name || component.instance}`));
    for (const check of component.checks) {
      item.append(node('p', `${check.check} · ${labels[check.status] || check.status}`, 'muted'));
      if (check.report) item.append(artifactButton('查看组件报告', check.report, item));
    }
    proof.append(item);
  }
  // Surface the failing check and its artifacts first, without changing the plan order.
  const priority = row => ['FAIL', 'UNAVAILABLE', 'REVIEW'].includes(row?.status) ? 0 : 1;
  const checks = run.requiredChecks.map(check => ({ check, rows: run.evidence.filter(row => row.check === check) }));
  checks.sort((a, b) => priority(a.rows.at(-1)) - priority(b.rows.at(-1)));
  checks.forEach(({ check, rows }) => {
    const status = rows.at(-1)?.status ?? 'NOT_RUN';
    const item = node('div', undefined, 'item');
    const latest = rows.at(-1);
    item.dataset.source = check + ':' + (latest?.candidateSha || '');
    const title = node('div', undefined, 'section-head');
    title.append(node('h3', checkLabel(check)), badge(status, checkOutcome(latest)));
    item.append(title);
    if (run.platform === 'arkui' && latest?.hap?.sha256) {
      const hash = latest.hap.sha256;
      const metrics = latest.metrics && hapMetrics(latest.metrics);
      if (metrics) item.append(node('p', metrics, 'hap-metrics'),
        node('small', '以上为本机构建指标。应用启动耗时和设备内存需另行实测。'));
      item.append(node('p', 'HAP · SHA-256', 'muted'), node('p', hash, 'code hap-digest'),
        button('复制 HAP 摘要', () => copyText(hash)));
      if (latest.hap.type === 'application/vnd.openharmony.hap') {
        item.append(artifactButton(project.isOpenHarmonyPilot ? '下载未签名 HAP' : '下载 HAP', latest.hap, item));
      }
    }
    if (latest?.device) item.append(node('p', '实际设备 · ' + latest.device, 'code'));
    if (latest?.category === 'DEVICE_UNAVAILABLE') {
      item.append(node('p', 'UNAVAILABLE · 未验证设备页面，不计为通过。', 'warn'));
    }
    if (hasPreflight(run) && run.qualityChecks.includes(check)) {
      const baseline = run.preflightEvidence?.find(row => row.check === check);
      const comparison = node('section', undefined, 'comparison');
      comparison.append(node('h3', '开工基线 · ' + stateLabel(baseline?.status || 'NOT_RUN')));
      if (baseline?.summary) comparison.append(node('p', baseline.summary));
      if (baseline?.log) comparison.append(artifactButton('查看基线日志', baseline.log, item));
      if (baseline?.report) comparison.append(artifactButton('查看基线报告', baseline.report, item));
      comparison.append(node('h3', '候选提交 · ' + stateLabel(status)));
      item.append(comparison);
    }
    if (latest?.summary) item.append(node('p', latest.summary, 'muted'));
    if (latest?.findings?.length) {
      const blockers = latest.findings.filter(f=>f.severity==='blocking').length;
      const report = fold('评审记录 · '+blockers+' 项阻塞','evidence.findings');
      if (check==='review') report.id='review-findings';
      for (const finding of latest.findings) report.append(node('p',redactEvidence(finding.summary),finding.severity==='blocking'?'warn':'muted'));
      item.append(report);
    }
    const cases = [...(latest?.cases || [])].sort((a, b) => priority(a) - priority(b));
    for (const row of cases) {
      const example = node('div', undefined, 'test-line');
      if (row.status === 'FAIL') example.classList.add('failed-case');
      const outcome = node('span', expectedResult(run, row));
      const reason = row.status === 'FAIL' ? failedStep(row) : row.summary;
      if (reason) outcome.append(node('p', reason, 'muted'));
      example.append(badge(row.status), outcome);
      item.append(example);
    }
    if (rows.length) {
      const links = node('div', undefined, 'actions');
      if (latest.log) links.append(artifactButton('查看日志', latest.log, item));
      if (latest.report) links.append(artifactButton('查看报告', latest.report, item));
      const captions = { truth: '设计基准', actual: '运行截图', diff: '差异图' };
      for (const [name, caption] of Object.entries(captions)) {
        if (latest.images?.[name]) links.append(artifactButton(caption, latest.images[name], item));
      }
      for (const test of cases) {
        if (test.screenshot) links.append(artifactButton(test.id + ' 截图', test.screenshot, item));
        if (test.trace) links.append(artifactButton(test.id + ' 步骤轨迹', test.trace, item));
      }
      links.append(disclosure('证据和用例', rows));
      if (links.childNodes.length) item.append(links);
    }
    proof.append(item);
  });
  for (const attempt of (run.stageAttempts || []).filter(item => item.status !== 'PASS').slice(-10).reverse()) {
    const item = node('div', undefined, 'item');
    item.append(node('p', `历史尝试 · ${labels[attempt.stage] || attempt.stage} · ${labels[attempt.status] || attempt.status}`, 'warn'));
    item.dataset.source = attempt.jobId;
    if (attempt.candidateSha) item.append(node('small', attempt.candidateSha.slice(0, 12), 'code'));
    item.append(disclosure('上一次未通过的证据', attempt.result));
    const screenshots = (attempt.result.checks || []).flatMap(check => check.cases || []).filter(test => test.screenshot);
    for (const test of screenshots) item.append(artifactButton(`${test.id} 截图`, test.screenshot, item));
    proof.append(item);
  }
  const historyPanel = node('section', undefined, 'block');
  historyPanel.classList.add('timeline');
  historyPanel.append(node('h2', '时间线'));
  if(run.modelAttempts?.length){
    const byRole={developer:'开发',qa:'独立 QA',review:'独立评审'};
    const models=fold('CLI 派发记录 · '+run.modelAttempts.length+' 次','run.modelAttempts');
    for(const a of run.modelAttempts){
      models.append(node('p',['第 '+a.round+' 轮',a.unit,byRole[a.role]||a.role,
        a.provider,a.model||'CLI 默认',a.effort,stateLabel(a.status),a.reason,
        a.next && '下一项 '+a.next.provider+' '+a.next.model].filter(Boolean).join(' · ')));
    }
    historyPanel.append(models);
  }
  run.events.slice().reverse().forEach(event => {
    const item = node('div', undefined, 'item');
    item.dataset.source = 'event:' + event.seq;
    item.append(node('small', new Date(event.at).toLocaleString('zh-CN', { hour12: false }), 'code'));
    const eventName = events[event.kind] || ({ RETEST_REQUESTED: '重新测试', HEAD_TEST_REQUESTED: '测试当前提交' })[event.kind] || event.kind;
    item.append(node('p', [eventName, event.data.unit || stageName(event.data.stage || event.data.phase),
      stateLabel(event.data.status)].filter(Boolean).join(' · ')));
    if (event.data.repair) {
      const {units,reused,needed}=event.data.repair;
      item.append(node('p','返修 '+units.join('、')+(reused.length?' · 复用 '+reused.join('、'):'')+' · 预计至少 '+needed+' 次派发'));
    }
    if (event.data.feedback) item.append(node('p', event.data.feedback, 'warn'));
    if (Object.keys(event.data).length) item.append(disclosure('详细记录', event.data));
    historyPanel.append(item);
  });
  if (!candidate) grid.append(tasks);
  grid.append(proof, historyPanel);
  const archived = run.phase === 'complete' && !!run.decision && !run.paused;
  if (run.acceptance || archived) {
    const advanced = fold('展开证据', 'evidence.toggle');
    advanced.addEventListener('toggle', () => {
      advanced.firstChild.textContent = advanced.open ? '收起证据' : '展开证据';
    });
    const more = fold('时间线 · ' + run.events.length + ' 条', 'accept.timeline');
    historyPanel.querySelector('h2').remove();
    if (archived) traceId(historyPanel,'archive.timeline');
    more.append(historyPanel);
    const info = node('div',undefined,'review-summary');
    info.append(title);
    if (archived) {
      info.append(node('p', run.pr ? '已创建草稿 PR' : '已验收并保留本地提交', 'muted'));
      if (run.pr) info.append(prStatus(run));
    }
    if (runProfile(run) !== 'delivery' || run.pr) summary.querySelector('.pr-status')?.remove();
    const previous = run.acceptance?.previousFailures || 0;
    if (previous) {
      const previousAttempt = (run.stageAttempts || []).findLast(item => item.status !== 'PASS');
      const note = previousAttempt?.result?.findings?.[0]?.summary || previousAttempt?.result?.message || '请查看历史检查结果';
      advanced.append(traceId(node('p', '历史未通过 ' + previous + ' 次 · ' + redactEvidence(note)),'evidence.repairReason'));
    }
    const traces = fold('运行摘要', 'evidence.rawToggle');
    traces.append(traceId(node('pre',JSON.stringify(run.events.map(({ seq, at, kind }) => ({seq,at,kind})),null,2),'code'),'evidence.redactedTrace'));
    if (!run.events.length) traces.append(node('p', '暂无运行证据', 'muted'));
    advanced.append(traces);
    const files = run.acceptance?.changedFiles;
    if (files?.length) advanced.append(disclosure('改动文件 · ' + files.length, files));
    advanced.append(header, summary, grid);
    const compact = node('section',undefined,'review-detail');
    compact.append(info);
    if (run.acceptance) compact.append(detail.querySelector('.acceptance'));
    const passed = run.requiredChecks.filter(name => completedCheck(run, name)).length;
    const checks = fold('测试与评审 · ' + passed + '/' + run.requiredChecks.length + ' 通过', 'accept.checks');
    checks.append(testing);
    compact.append(checks,more,advanced);
    detail.replaceChildren(compact);
  } else detail.append(grid);
  if (typeof renderRunEvidence==='function') renderRunEvidence(run,detail);
  if (previousId === run.id) {
    for (const [source, gallery] of galleries) {
      const item = [...detail.querySelectorAll('[data-source]')].find(el => el.dataset.source === source);
      if (item) item.append(gallery);
    }
  }
  for (const item of detail.querySelectorAll('details')) {
    if (item.closest('.acceptance')) continue;
    const root = item.closest('.item, .notice');
    item.dataset.key = item.firstChild.dataset?.testid || (root?.dataset.source || root?.firstChild?.textContent || '') + ':' + item.firstChild.textContent;
    if (previousId === run.id && opened.includes(item.dataset.key)) item.open = true;
  }
  if (previousId === run.id && focusedId) {
    [...detail.querySelectorAll('[data-testid]')].find(item => item.dataset.testid === focusedId)?.focus();
  }
}
async function refresh() {
  if (loading) { queued = true; return; }
  loading = true;
  try {
    const response = await call('list_runs');
    const runKey = JSON.stringify([response.runs, current, view]);
    if (lastRuns !== runKey) {
      lastRuns = runKey;
      showRuns(response.runs);
    }
    if (view === 'detail' && current && response.runs.some(run => run.id === current)) {
      const run = await call('run_status', { runId: current });
      if (run.id !== current || view !== 'detail') return;
      const key = JSON.stringify(run);
      const editing = document.activeElement?.closest('#detail select, #detail textarea');
      const scheduling = document.activeElement?.closest('.reschedule input')?.closest('.reschedule');
      if (scheduling && schedulable(run, scheduling.dataset.unit) && !run.paused) return;
      if (key !== lastDetail && !(editing && run.acceptance && $('detail').querySelector('.acceptance')?.dataset.key === run.acceptance.acceptanceKey)) {
        render(run);
        lastDetail = key;
      }
    } else if (view === 'detail' && current) {
      $('detail').replaceChildren(node('p', '未找到这条交付记录，请检查运行编号。'));
      lastDetail = null;
    }
    if ($('connection').textContent === '连接异常') report(null);
    $('connection').textContent = '已连接';
    $('connection').className = 'online';
  } catch (error) { $('connection').textContent = '连接异常'; $('connection').className = 'offline'; report(new Error('暂时无法读取运行进度，正在自动重连。请检查工作台服务，避免重复开工。' + error.message)); }
  finally {
    loading = false;
    if (queued) { queued = false; void refresh(); }
  }
}
