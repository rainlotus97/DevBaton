const { randomUUID } = require('node:crypto');
const { VERSION, SHA, PLATFORMS, id, requireThat, isRecord, artifactRef, revisionFor, json } = require('./protocol.cjs');
const { object, record, string, integer, tool } = require('./mcp.cjs');

function distinctList(value, label) {
  requireThat(Array.isArray(value) && new Set(value).size === value.length, label + ' must be a list with no duplicates');
  return value;
}

function validateBaseline(draft) {
  const saved = draft;
  requireThat(isRecord(draft) && draft.version === VERSION, 'Unsupported requirements contract');
  id(draft.project, 'project');
  requireThat(PLATFORMS.includes(draft.platform) && SHA.test(draft.baseSha || ''), 'Choose one platform and pin baseSha');
  requireThat(Array.isArray(draft.behaviors) && draft.behaviors.length &&
    Array.isArray(draft.cases) && draft.cases.length && Array.isArray(draft.tasks) && draft.tasks.length, 'Behaviors, cases and tasks must be defined');
  draft = require('./scheduling.cjs').selectTasks(draft).draft;
  function unique(rows, kind) {
    requireThat(Array.isArray(rows), kind + ' list is required');
    const ids = new Set();
    for (const row of rows) {
      requireThat(isRecord(row), 'Expected an object for ' + kind);
      id(row.id, kind);
      requireThat(!ids.has(row.id), `Duplicate ${kind}: ${row.id}`);
      ids.add(row.id);
    }
    return ids;
  }
  const behaviorIds = unique(draft.behaviors, 'behavior');
  const caseIds = unique(draft.cases, 'case');
  const taskIds = unique(draft.tasks, 'task');
  const components = unique(draft.components || [], 'component instance');
  for (const component of draft.components || []) {
    requireThat(artifactRef(component.ref).type === 'ui-forge/component', 'Expected a DevBaton component');
  }
  const operations = new Set();
  for (const endpoints of Object.values(draft.openapi?.paths || {})) {
    requireThat(isRecord(endpoints), 'Invalid OpenAPI path');
    for (const [method, operation] of Object.entries(endpoints)) {
      if (!['get','put','post','delete','options','head','patch','trace'].includes(method)) continue;
      if (operation?.operationId !== undefined) {
        requireThat(typeof operation.operationId === 'string' && operation.operationId.trim(), 'Invalid OpenAPI operationId');
        requireThat(!operations.has(operation.operationId), `Duplicate operationId: ${operation.operationId}`);
        operations.add(operation.operationId);
      }
    }
  }
  for (const behavior of draft.behaviors) {
    requireThat(typeof behavior.requirement === 'string' && behavior.requirement.trim() &&
      typeof behavior.flow === 'string' && behavior.flow.trim(), `${behavior.id}: requirement and flow are required`);
    for (const field of ['architecture', 'codeDesign']) {
      if (behavior[field] !== undefined) {
        const valid = (typeof behavior[field] === 'string' && behavior[field].trim()) || isRecord(behavior[field]);
        requireThat(valid, `${behavior.id}: ${field} must be a non-empty string or object`);
      }
    }
    if (behavior.flows !== undefined) {
      const valid = Array.isArray(behavior.flows) || isRecord(behavior.flows) ||
        (typeof behavior.flows === 'string' && behavior.flows.trim());
      requireThat(valid, `${behavior.id}: flows must be an array, object, or non-empty string`);
    }
    distinctList(behavior.cases, behavior.id + ': cases');
    requireThat(behavior.cases.length && behavior.cases.every(key => caseIds.has(key)), `${behavior.id}: missing acceptance case`);
    requireThat(['none', 'reuse', 'add', 'change'].includes(behavior.api?.decision), `${behavior.id}: choose an API decision`);
    const uses = distinctList(behavior.api.operations ?? [], behavior.id + ': API operations');
    distinctList(behavior.api.enums ?? [], behavior.id + ': API enums');
    requireThat(behavior.api.decision === 'none' ? !uses.length :
      uses.length && uses.every(use => operations.has(use)), `${behavior.id}: invalid OpenAPI operation`);
    requireThat(['none', 'component', 'new_page', 'modify_page'].includes(behavior.ui?.kind), `${behavior.id}: choose a UI kind`);
    if (['new_page', 'modify_page'].includes(behavior.ui.kind)) {
      requireThat(typeof behavior.ui.route === 'string' && behavior.ui.route.trim(), `${behavior.id}: UI route is required`);
    }
    const bindings = behavior.ui.bindings ?? [];
    requireThat(Array.isArray(bindings) && (behavior.ui.kind !== 'none' || !bindings.length),
      behavior.id + ': invalid UI bindings');
    for (const binding of bindings) {
      requireThat(isRecord(binding) && components.has(binding.instance) && typeof binding.node === 'string' && binding.node.trim() &&
        typeof binding.event === 'string' && binding.event.trim(), `${behavior.id}: invalid component binding`);
    }
    for (const enumName of behavior.api.enums || []) {
      requireThat(Array.isArray(draft.openapi?.components?.schemas?.[enumName]?.enum) &&
        draft.openapi.components.schemas[enumName].enum.length, `${behavior.id}: unknown OpenAPI enum ${enumName}`);
    }
  }
  for (const test of draft.cases) {
    id(test.check, 'check');
    requireThat(typeof test.expected === 'string' && test.expected.trim() && taskIds.has(test.owner), `${test.id}: expected outcome and task owner are required`);
    if (test.priority !== undefined) {
      requireThat(['L0', 'L1', 'L2', 'P0', 'P1', 'P2', 'P3'].includes(test.priority), `${test.id}: invalid priority`);
    }
    if (test.category !== undefined) {
      requireThat(['functional', 'ui_visual', 'boundary_error'].includes(test.category), `${test.id}: invalid category`);
    }
    if (test.verifyMode !== undefined) {
      requireThat(['auto_ui', 'auto_func', 'manual'].includes(test.verifyMode), `${test.id}: invalid verifyMode`);
    }
  }
  const byId = new Map(draft.tasks.map(task => [task.id, task]));
  for (const task of draft.tasks) {
    distinctList(task.behaviors, task.id + ': behaviors');
    distinctList(task.paths, task.id + ': paths');
    distinctList(task.dependsOn ?? [], task.id + ': dependencies');
    requireThat(task.behaviors.length && task.behaviors.every(behavior => behaviorIds.has(behavior)), `${task.id}: unknown behavior`);
    requireThat(typeof task.title === 'string' && task.title.trim(), `${task.id}: title is required`);
    requireThat(task.paths?.length, `${task.id}: write scope is required`);
    requireThat((task.dependsOn || []).every(dep => taskIds.has(dep)), `${task.id}: unknown dependency`);
  }
  const visiting = new Set();
  const done = new Set();
  function visit(key) {
    if (done.has(key)) return;
    requireThat(!visiting.has(key), `Task dependency cycle at ${key}`);
    visiting.add(key);
    for (const dep of byId.get(key).dependsOn || []) visit(dep);
    visiting.delete(key);
    done.add(key);
  }
  draft.tasks.forEach(task => visit(task.id));
  const ancestors = new Map();
  function ancestorsOf(key) {
    if (ancestors.has(key)) return ancestors.get(key);
    const set = new Set();
    for (const dep of byId.get(key)?.dependsOn || []) {
      set.add(dep);
      for (const grand of ancestorsOf(dep)) set.add(grand);
    }
    ancestors.set(key, set);
    return set;
  }
  function dependsTransitively(a, b) {
    return ancestorsOf(a).has(b);
  }
  const paths = [];
  for (const task of draft.tasks) {
    for (const scope of task.paths || []) {
      requireThat(typeof scope === 'string' && scope.length &&
        (!scope.startsWith('.') || /^\.github\/workflows\/[a-z0-9_-]+\.ya?ml$/.test(scope) ||
          /^\.agents\/skills\/[a-z0-9_-]+\/(?:SKILL\.md|agents\/openai\.yaml)$/.test(scope)) &&
        !/^[/]|[\\:\x00]/.test(scope) &&
        !scope.split('/').some(part => !part || part === '.' || part === '..'), `${task.id}: invalid write scope`);
      const folded = scope.normalize('NFC').toLowerCase();
      requireThat(!paths.some(([other, owner]) => owner !== task.id &&
        !dependsTransitively(task.id, owner) && !dependsTransitively(owner, task.id) &&
        (folded === other || folded.startsWith(`${other}/`) || other.startsWith(`${folded}/`))), `${task.id}: overlapping write ownership for ${scope}`);
      paths.push([folded, task.id]);
    }
  }
  requireThat([...behaviorIds].every(behavior => draft.tasks.some(task => task.behaviors.includes(behavior))), 'Some behaviors have no development task');
  for (const test of draft.cases) {
    const linked = draft.behaviors.filter(behavior => behavior.cases.includes(test.id));
    requireThat(linked.length, test.id + ': orphan acceptance case');
    requireThat(linked.every(behavior => byId.get(test.owner).behaviors.includes(behavior.id)),
      test.id + ': case owner must implement the linked behavior');
  }
  return { order: [...done], revision: revisionFor(saved) };
}

function requirementTools(db, artifacts) {
  db.exec(`CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL, createdAt TEXT, updatedAt TEXT);
    CREATE TABLE IF NOT EXISTS draft_revisions (id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, createdAt TEXT,
      PRIMARY KEY(id,version));`);
  const draftCols = new Set(db.prepare('PRAGMA table_info(drafts)').all().map(r => r.name));
  if (!draftCols.has('createdAt')) db.exec('ALTER TABLE drafts ADD COLUMN createdAt TEXT');
  if (!draftCols.has('updatedAt')) db.exec('ALTER TABLE drafts ADD COLUMN updatedAt TEXT');
  const revCols = new Set(db.prepare('PRAGMA table_info(draft_revisions)').all().map(r => r.name));
  if (!revCols.has('createdAt')) db.exec('ALTER TABLE draft_revisions ADD COLUMN createdAt TEXT');
  function read(draftId, version) {
    id(draftId, 'draft ID');
    const row = version === undefined ? db.prepare('SELECT id, version, body, createdAt, updatedAt FROM drafts WHERE id=?').get(draftId)
      : db.prepare('SELECT r.id, r.version, r.body, COALESCE(d.createdAt, r.createdAt) AS createdAt, COALESCE(r.createdAt, d.updatedAt) AS updatedAt FROM draft_revisions r LEFT JOIN drafts d ON d.id=r.id WHERE r.id=? AND r.version=?').get(draftId, version);
    requireThat(row, 'Unknown draft/version');
    return { draftId: row.id, draftVersion: row.version, draft: JSON.parse(row.body),
      ...(row.createdAt && { createdAt: row.createdAt }), ...(row.updatedAt && { updatedAt: row.updatedAt }) };
  }
  return {
    list_drafts: tool('List saved draft summaries, most recently edited first.', object(), () => ({
      drafts: db.prepare('SELECT d.id, d.version, d.body, d.createdAt, d.updatedAt FROM drafts d LEFT JOIN draft_revisions r ' +
        'ON r.id=d.id AND r.version=d.version ORDER BY r.rowid DESC').all().map(({ id, version, body, createdAt, updatedAt }) => {
        const { title, project, platform, baseSha, origin } = JSON.parse(body);
        return { id, version, title: typeof title === 'string' && title.trim() ? title : id, project, platform, baseSha,
          ...(origin?.briefId && { briefId:origin.briefId }),
          ...(createdAt && { createdAt }), ...(updatedAt && { updatedAt }) };
      })
    })),
    create_draft: tool('Create an independently editable requirement draft.', object({ draft: record, createdAt: string }, ['draft']), ({ draft, createdAt }) => {
      const draftId = randomUUID();
      if (createdAt !== undefined) requireThat(typeof createdAt === 'string' && Number.isFinite(Date.parse(createdAt)), 'Invalid createdAt');
      const now = new Date().toISOString();
      const created = createdAt || now;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO drafts(id, version, body, createdAt, updatedAt) VALUES (?, 1, ?, ?, ?)').run(draftId, json(draft), created, created);
        db.prepare('INSERT INTO draft_revisions(id, version, body, createdAt) VALUES (?, 1, ?, ?)').run(draftId, json(draft), created);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return read(draftId);
    }),
    get_draft: tool('Read the current or a previous draft revision.', object({ draftId: string, version: integer }, ['draftId']),
      ({ draftId, version }) => read(draftId, version)),
    update_draft: tool('Replace a draft using optimistic version locking.', object({ draftId: string, version: integer, draft: record }, ['draftId', 'version', 'draft']),
      ({ draftId, version, draft }) => {
        const now = new Date().toISOString();
        db.exec('BEGIN IMMEDIATE');
        try {
          const update = db.prepare('UPDATE drafts SET version=version+1, body=?, updatedAt=? WHERE id=? AND version=?').run(json(draft), now, draftId, version);
          requireThat(update.changes === 1, 'Draft changed; reload before editing');
          db.prepare('INSERT INTO draft_revisions(id, version, body, createdAt) VALUES (?, ?, ?, ?)').run(draftId, version + 1, json(draft), now);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        return read(draftId, version + 1);
      }),
    validate_draft: tool('Validate a draft and return the task order and exact revision hash.', object({ draft: record }, ['draft']),
      ({ draft }) => validateBaseline(draft)),
    freeze_draft: tool('Freeze the exact human-approved draft version and return its portable baseline.',
      object({ draftId: string, version: integer, approval: string }, ['draftId', 'version', 'approval']),
      ({ draftId, version, approval }) => {
        const current = read(draftId);
        requireThat(current.draftVersion === version, 'Draft has changed since approval');
        const { draft } = current;
        const compiled = validateBaseline(draft);
        requireThat(approval === compiled.revision, 'Approval must equal the current revision hash');
        const ref = artifacts.put('requirements/baseline', draft);
        return { ref, baseline: draft, ...compiled };
      })
  };
}

module.exports = { validateBaseline, requirementTools };
