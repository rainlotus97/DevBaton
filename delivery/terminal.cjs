const { createInterface } = require('node:readline/promises');
const { requireThat } = require('./protocol.cjs');

async function interactive(client, command, id, candidateSha, dashboard) {
  requireThat(id, 'Specify the draft or run ID');
  const output = process.stdout;
  const prompt = async question => {
    requireThat(process.stdin.isTTY && output.isTTY, 'Interactive confirmation needs a terminal');
    const input = createInterface({ input: process.stdin, output });
    try { return (await input.question(question)).trim(); }
    finally { input.close(); }
  };
  if (['plan', 'start'].includes(command)) {
    const { draft, draftVersion } = await client.call('get_draft', { draftId: id });
    const plan = await client.call('validate_draft', { draft, candidateSha });
    console.log([draft.title, draft.project, draft.platform, 'v' + draftVersion, draft.baseSha].join(' · '));
    if (candidateSha) console.log('待验证提交', candidateSha);
    const { draft: selected, excluded } = require('./scheduling.cjs').selectTasks(draft);
    if (excluded.length) console.log('本次不执行', excluded.join('、'));
    for (const item of selected.behaviors) console.log('\n' + item.requirement + '\n' + item.flow);
    console.table(selected.tasks.map(task => ({ 任务: task.id, 启动: candidateSha ? '仅验证' :
      ({ manual: '手动放行', scheduled: task.execution?.notBefore })[task.execution?.mode] || '自动', 内容: task.title, 依赖: task.dependsOn?.join(', '), 范围: task.paths.join(', ') })));
    console.table(selected.cases.map(item => ({ 用例: item.id, 责任任务: item.owner, 检查: item.check, 预期: item.expected })));
    console.log('必验项', plan.requiredChecks.join(' / '), '\n预算与接力', plan.policy);
    console.log('执行器', [plan.defaultAgent, plan.qaAgent, plan.reviewAgent].filter(Boolean).join(' / '));
    console.log(plan.repository ? '可选发布目标 ' + plan.repository + ' → ' + plan.target : '仅本地');
    console.log('计划', plan.planHash);
    if (command === 'plan') return;
    if (await prompt('确认以上计划并开始？输入 start 继续  ') !== 'start') return;
    const run = await client.call('approve_and_start', { draftId: id, version: draftVersion,
      approval: plan.revision, planHash: plan.planHash, candidateSha });
    console.log('运行', run.id, new URL('?run=' + run.id, dashboard || new URL('/', client.endpoint)).href);
    return;
  }
  const result = await client.call('acceptance_packet', { runId: id });
  const key = { runId: id, candidateSha: result.candidateSha, acceptanceKey: result.acceptanceKey };
  console.log('待验收', result.candidateSha, '第 ' + result.round + ' 轮');
  console.table(result.cases);
  console.log('检查', result.checks.map(row => row.check + ' ' + row.status).join(' / '));
  for (const item of result.behaviors) console.log(item.flow);
  if (command === 'preview') {
    console.log((await client.call('start_preview', key)).url);
    return;
  }
  console.log('local 保留本地，return 按用例退回，其他输入退出');
  if (result.actions.includes('draft_pr')) console.log('draft_pr 推送并创建草稿 PR', result.repository, '→', result.target);
  const action = await prompt('验收决定  ');
  let state;
  if (action === 'return') {
    const caseId = await prompt('用例 ID  ');
    const feedback = await prompt('请描述问题  ');
    state = await client.call('request_changes', { ...key, caseId, feedback });
  } else if (result.actions.includes(action)) {
    state = await client.call('accept_candidate', { ...key, action });
  } else return;
  console.log(state.phase, state.candidateRef || '');
}

module.exports = { interactive };
