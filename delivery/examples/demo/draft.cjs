const { VERSION } = require('../../protocol.cjs');

const operation = { decision: 'change', operations: ['getSettings', 'saveSettings'], enums: ['AlertMode'] };
const ui = { kind: 'modify_page', route: '/' };

function drafts(baseSha, {probeConflict=false}={}) {
  const original = {
    version: VERSION, project: 'alert-settings-demo', platform: 'web', baseSha, title: '告警设置：保存模式',
    openapi: {
      openapi: '3.1.0', info: { title: '告警设置', version: '1.0.0' },
      components: { schemas: { AlertMode: { type: 'string', enum: ['off', 'local', 'all'] } } },
      paths: { '/api/settings': {
        get: { operationId: 'getSettings', responses: { 200: { description: '当前模式' } } },
        patch: {
          operationId: 'saveSettings',
          requestBody: { required: true, content: { 'application/json': {
            schema: { type: 'object', properties: { mode: { $ref: '#/components/schemas/AlertMode' } }, required: ['mode'] }
          } } },
          responses: { 200: { description: '设置已保存' }, 400: { description: '告警模式无效' } }
        }
      } }
    },
    behaviors: [{ id: 'save-mode', requirement: '用户可以修改告警模式并保存。', flow: '读取当前设置 → 选择模式 → 保存 → 重新打开页面，仍显示保存后的值。',
      api: { ...operation, decision: 'reuse' }, ui, cases: ['save-and-reopen'] }],
    cases: [{ ...structuredClone(require('./page-cases.json').cases[0]), check: 'functional', owner: 'settings' }],
    tasks: [{ id: 'settings', title: '交付告警设置保存流程', behaviors: ['save-mode'], paths: ['delivery-options.json'], dependsOn: [] }]
  };
  const evolved = structuredClone(original);
  evolved.title = '告警设置：防止两个客户端覆盖彼此修改';
  const save = evolved.openapi.paths['/api/settings'].patch;
  evolved.openapi.info.version = '2.0.0';
  evolved.openapi.paths['/api/settings'].get.responses['200'].description = '当前模式和版本号';
  const request = save.requestBody.content['application/json'].schema;
  request.properties.revision = { type: 'integer', minimum: 1 };
  request.required.push('revision');
  save.responses['409'] = { description: 'SETTINGS_CHANGED，所提交版本已过期，保留服务端已保存的值' };
  evolved.behaviors.push({
    id: 'reject-stale-save', requirement: '已有另一个客户端成功保存时，旧页面的保存请求应返回 409。保留用户尚未提交的选择，提示刷新。',
    flow: 'A 读取设置 → B 保存「仅本地告警」→ A 提交旧版本 → 保留 A 的本地选择 → A 刷新后读取 B 已保存的模式。',
    api: operation, ui, cases: ['stale-save-protected']
  });
  evolved.cases.push({ ...structuredClone(require('./page-cases.json').cases[1]), check: 'functional', owner: 'settings' });
  if (probeConflict) {
    // A UI text mismatch alone is disputed, so it must not auto-dispatch a
    // developer. The intentionally broken simulator also violates the API
    // contract. Check it independently before the UI and keep both checks.
    const conflict = evolved.cases.find(row=>row.id==='stale-save-protected');
    const reject = conflict.steps.find(step=>step.action==='response' && step.status===409);
    const select = conflict.steps.findIndex(step=>step.action==='select');
    conflict.steps.splice(select,0,structuredClone(reject));
  }
  evolved.tasks[0].title = '实现版本校验和页面冲突提示';
  evolved.tasks[0].behaviors.push('reject-stale-save');
  return { original, evolved };
}

function exampleTasks(baseSha) {
  const { evolved } = drafts(baseSha,{probeConflict:true});
  evolved.title = '多任务演练 · 操作指南与保存冲突保护';
  evolved.tasks[0].behaviors = ['reject-stale-save'];
  evolved.tasks[0].execution = { mode: 'manual' };
  evolved.tasks.unshift({ id: 'guide', title: '编写操作指南并验证保存后回显', paths: ['usage.md'],
    behaviors: ['save-mode'], dependsOn: [] });
  evolved.cases[0].owner = 'guide';
  return evolved;
}

module.exports = { drafts, exampleTasks };
