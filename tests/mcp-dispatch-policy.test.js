const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { workspaceTools } = require('../delivery/desktop/tools.cjs');
const { focusedTools } = require('../delivery/desktop/focus.cjs');
const { projects } = require('../delivery/desktop/projects.cjs');

test('workflow tool exposes session-run actions alongside CLI actions', () => {
  const tools = workspaceTools({
    list: async () => [],
    resolve: async () => { throw new Error('unused'); }
  });
  const enumActions = tools.workflow.inputSchema.properties.action.enum;
  assert.ok(enumActions.includes('approve_and_start'));
  assert.ok(enumActions.includes('start_session_run'));
  assert.ok(enumActions.includes('record_session_task'));
  assert.ok(enumActions.includes('submit_session_candidate'));
});

test('focused open_workspace advertises tiered dispatch policy only for bound online workflow projects', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'uiforge-policy-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const wfDir = path.join(root, 'bound-wf');
  const inboxDir = path.join(root, 'bound-inbox');
  const unboundDir = path.join(root, 'unbound-repo');
  fs.mkdirSync(wfDir);
  fs.mkdirSync(inboxDir);
  fs.mkdirSync(unboundDir);

  const file = path.join(root, 'registry.json');
  fs.writeFileSync(file, JSON.stringify({ projects: [] }));
  const registry = projects(file);
  const wfProject = registry.manage({ action: 'create', label: 'WF Project' }).project;
  const inboxProject = registry.manage({ action: 'create', label: 'Inbox Project' }).project;
  registry.bindings.set({ directory: wfDir, projectId: wfProject.id });
  registry.bindings.set({ directory: inboxDir, projectId: inboxProject.id });

  const projectRows = [
    { id: wfProject.id, label: 'WF Project', profile: 'local', online: true },
    { id: inboxProject.id, label: 'Inbox Project', profile: 'inbox', online: true }
  ];
  const fakeRegistry = {
    root,
    bindings: registry.bindings,
    isInbox: id => id === inboxProject.id,
    manage: opts => registry.manage(opts),
    async list(id) {
      return id ? projectRows.filter(p => p.id === id) : projectRows;
    },
    async resolve(id) {
      return {
        id,
        info: projectRows.find(p => p.id === id),
        async call(action) {
          if (action === 'list_runs') return { runs: [] };
          return {};
        }
      };
    }
  };

  const wfClient = focusedTools(fakeRegistry, null, 'http://127.0.0.1:47653');
  const desc = wfClient.open_workspace.description;
  assert.ok(desc.includes('lookupOnly'));
  assert.ok(desc.includes('approve_and_start'));
  assert.ok(desc.includes('start_session_run'));

  assert.deepEqual(await wfClient.open_workspace.call({ directory: unboundDir, lookupOnly: true }), { projectId: null });
  assert.deepEqual(await wfClient.open_workspace.call({ directory: wfDir, lookupOnly: true }), { projectId: wfProject.id });

  const firstProbe = await wfClient.check_workspace.call({ directory: unboundDir });
  assert.equal(firstProbe.bound, false);
  assert.equal(firstProbe.projectId, null);
  assert.equal(firstProbe.skipSession, true);
  assert.equal(firstProbe.sessionCached, undefined);

  const secondProbe = await wfClient.check_workspace.call({ directory: unboundDir });
  assert.equal(secondProbe.bound, false);
  assert.equal(secondProbe.projectId, null);
  assert.equal(secondProbe.sessionCached, true);

  const boundProbe = await wfClient.check_workspace.call({ directory: wfDir });
  assert.equal(boundProbe.bound, true);
  assert.equal(boundProbe.projectId, wfProject.id);
  assert.equal(boundProbe.dispatchPolicy?.bound, true);
  assert.equal(boundProbe.dispatchPolicy?.tracks?.cli, 'approve_and_start');

  const openedWf = await wfClient.open_workspace.call({ directory: wfDir });
  assert.equal(openedWf.focused, true);
  assert.equal(openedWf.dispatchPolicy?.bound, true);
  assert.equal(openedWf.dispatchPolicy?.tracks?.cli, 'approve_and_start');
  assert.deepEqual(openedWf.dispatchPolicy?.tracks?.session, [
    'start_session_run',
    'record_session_task',
    'submit_session_candidate'
  ]);

  const inboxClient = focusedTools(fakeRegistry, null, 'http://127.0.0.1:47653');
  const inboxProbe = await inboxClient.check_workspace.call({ directory: inboxDir });
  assert.equal(inboxProbe.bound, true);
  assert.equal(inboxProbe.projectId, inboxProject.id);
  assert.equal(inboxProbe.dispatchPolicy, undefined);
  const openedInbox = await inboxClient.open_workspace.call({ directory: inboxDir });
  assert.equal(openedInbox.focused, true);
  assert.equal(openedInbox.dispatchPolicy, undefined);
});
