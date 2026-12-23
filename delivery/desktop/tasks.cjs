const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { id, isRecord, requireThat, revisionFor } = require('../protocol.cjs');

const fields = {
  create: ['kind','note','expected','designs','requestId','briefId','briefVersion','dependsOn'],
  list: ['query','status','limit'],
  get: ['taskId'],
  update: ['taskId','version','status','message','expected','requestId'],
  link: ['taskId','version','draftId','requestId']
};

function text(value, label, limit = 16000) {
  requireThat(typeof value === 'string' && value.length <= limit && !value.includes('\0'), '请检查' + label + '，最多 ' + limit + ' 个字符');
  return value;
}

function original({kind='task', note = '', designs = [],briefId,briefVersion,dependsOn=[]}) {
  requireThat(['task','ui','bug','tech'].includes(kind), '无效的任务类型');
  text(note, '任务说明', 64000);
  requireThat(Array.isArray(designs) && designs.length <= 64, '最多选择 64 张设计稿');
  const seen = new Set();
  const refs = designs.map(row => {
    requireThat(isRecord(row), '请检查设计引用');
    const {id: key, use = 'auto', name} = row;
    id(key, 'design ID');
    requireThat(!seen.has(key), '设计稿不能重复选择');
    seen.add(key);
    requireThat(['auto','page','component','existing'].includes(use), '请检查设计用途');
    return { id: key, use, ...(name === undefined ? {} : {name:text(name, '设计名称', 100)}) };
  });
  requireThat(note.trim() || (['task','ui'].includes(kind) && refs.length), ['task','ui'].includes(kind) ? '请写下任务说明或选择设计稿' : '请写下任务说明');
  const first = note.trim().split(/[\r\n]/, 1)[0] || refs[0].name || refs[0].id;
  const title = Array.from(first.replace(/\s+/g, ' ')).slice(0, 72).join('');
  const origin={};
  if(briefId!==undefined||briefVersion!==undefined){
    requireThat(Number.isSafeInteger(briefVersion)&&briefVersion>0,'请指定需求版本');
    origin.briefId=id(briefId,'brief ID');
    origin.briefVersion=briefVersion;
  }
  requireThat(Array.isArray(dependsOn)&&dependsOn.length<=64&&new Set(dependsOn).size===dependsOn.length&&
    dependsOn.every(key=>typeof key==='string'&&/^T-[a-f0-9]{10}$/.test(key)),'请检查前置任务编号');
  if(dependsOn.length)origin.dependsOn=dependsOn;
  return {kind, title, note, designs:refs,origin};
}

// The list uses a small projection of the latest state. The original input and
// append-only events also reconstruct the exact result of any retried write.
function read(db, owner, taskId, through = Number.MAX_SAFE_INTEGER) {
  const row = db.prepare('SELECT kind,title,note,designs,createdAt,updatedAt FROM tasks WHERE owner=? AND taskId=?').get(owner,taskId);
  requireThat(row, '当前项目中没有此任务');
  const history = db.prepare('SELECT event FROM task_history WHERE owner=? AND taskId=? AND version<=? ORDER BY version')
    .all(owner,taskId,through).map(r => JSON.parse(r.event));
  const {version,status,at} = history.at(-1);
  const { createdAt: storedCreatedAt, updatedAt: _u, ...taskFields } = row;
  const createdAt = storedCreatedAt || history[0].at;
  const updatedAt = history.length === 1 ? createdAt : at;
  const draftId = history.find(e => e.draftId)?.draftId;
  return {taskId,version,...taskFields,...history[0].origin, designs:JSON.parse(row.designs),status,
    expected:history.findLast(e => e.expected !== undefined).expected,
    ...(draftId ? {draftId} : {}), createdAt, updatedAt, history};
}

function list(db, owner, {query = '', status, limit = 24}) {
  requireThat(Number.isSafeInteger(limit) && limit > 0 && limit <= 100, '任务列表数量应为 1 到 100');
  const search = text(query, '搜索条件', 500).trim();
  if (!db) return {items:[],total:0};
  const rows = db.prepare(`SELECT taskId,version,kind,title,status,createdAt,updatedAt,draftId,
      json_array_length(designs) AS designCount, count(*) OVER() AS total,
      (SELECT json_extract(event,'$.origin') FROM task_history h
        WHERE h.owner=tasks.owner AND h.taskId=tasks.taskId AND h.version=1) AS origin
    FROM tasks WHERE owner=$owner AND ($status IS NULL OR status=$status)
      AND ($query='' OR instr(lower(taskId||' '||kind||' '||note||' '||expected||' '||ifnull(draftId,'')), lower($query))>0
        OR EXISTS (SELECT 1 FROM json_each(designs) WHERE
          instr(lower(json_extract(value,'$.id')||' '||ifnull(json_extract(value,'$.name'),'')),lower($query))>0))
    ORDER BY lastEvent DESC LIMIT $limit`).all({$owner:owner,$status:status ?? null,$query:search,$limit:limit});
  return {total:rows[0]?.total || 0, items:rows.map(({total,draftId,origin,...row}) =>
    ({...row,...JSON.parse(origin),...(draftId&&{draftId})}))};
}

function write(db, owner, args, meta) {
  const {action,requestId,version} = args;
  let taskId = args.taskId;
  const input = action === 'create' ? original(args) : null;
  let digest;
  if (requestId !== undefined) {
    requireThat(text(requestId, '请求编号', 160).trim(), '请求编号不能为空');
    // A later rename in the inbox must not alter the original design snapshot.
    digest = revisionFor(input ? {action,kind:input.kind,note:input.note,expected:args.expected ?? '',
      designs:input.designs.map(({id,use}) => ({id,use})),...input.origin} : args);
    const prior = db.prepare('SELECT taskId,version,digest FROM task_history WHERE owner=? AND requestId=?').get(owner,requestId);
    if (prior) {
      requireThat(prior.digest === digest, '请求编号已用于其他内容，请换用新的 requestId');
      return read(db,owner,prior.taskId,prior.version);
    }
  }

  const at = new Date().toISOString();
  const briefAt = input && typeof meta?.briefCreatedAt === 'string' && Number.isFinite(Date.parse(meta.briefCreatedAt)) ? meta.briefCreatedAt : null;
  const createdAt = briefAt || at;
  const event = {action,at};
  if (input) {
    // Only existing tasks can be predecessors. Immutable edges cannot form a cycle.
    for(const key of input.origin.dependsOn||[]){
      const parent=db.prepare('SELECT event FROM task_history WHERE owner=? AND taskId=? AND version=1').get(owner,key);
      requireThat(parent&&JSON.parse(parent.event).origin?.briefId===input.origin.briefId,'前置任务必须属于同一项目和需求');
    }
    if(Object.keys(input.origin).length)event.origin=input.origin;
    do { taskId = 'T-' + randomBytes(5).toString('hex'); }
    while (db.prepare('SELECT 1 FROM tasks WHERE owner=? AND taskId=?').get(owner,taskId));
    Object.assign(event,{version:1,status:'open',expected:args.expected ?? ''});
    db.prepare('INSERT INTO tasks(owner,taskId,kind,title,note,designs,createdAt) VALUES (?,?,?,?,?,?,?)')
      .run(owner,taskId,input.kind,input.title,input.note,JSON.stringify(input.designs),createdAt);
  } else {
    requireThat(Number.isSafeInteger(version) && version > 0, '请提供任务版本 version');
    const current = db.prepare('SELECT version,status,expected,draftId FROM tasks WHERE owner=? AND taskId=?').get(owner,taskId);
    requireThat(current, '当前项目中没有此任务');
    if (action === 'link') {
      event.draftId = id(args.draftId,'draft ID');
      if (current.draftId === event.draftId && version <= current.version) return read(db,owner,taskId);
      requireThat(!current.draftId, '此任务已关联其他草案');
      requireThat(!db.prepare('SELECT 1 FROM tasks WHERE owner=? AND draftId=?').get(owner,event.draftId), '该草案已关联其他任务');
    }
    requireThat(version === current.version, '任务已更新，请重新读取最新版本');
    event.version = version + 1;
    event.status = args.status ?? current.status;
    if (action === 'update') {
      if (args.message !== undefined) event.message = text(args.message, '进展或验证记录').trim();
      if (args.expected !== undefined) event.expected = args.expected;
      requireThat(event.status !== 'done' || event.message, '完成任务需要写明验收结果或验证证据');
      requireThat(event.message || event.status !== current.status || (event.expected !== undefined && event.expected !== current.expected),
        '请补充进展、更新状态或修改验收条件');
    }
  }
  const {lastInsertRowid} = db.prepare('INSERT INTO task_history(owner,taskId,version,event,requestId,digest) VALUES (?,?,?,?,?,?)')
    .run(owner,taskId,event.version,JSON.stringify(event),requestId ?? null,digest ?? null);
  db.prepare(`UPDATE tasks SET version=?,status=?,updatedAt=?,lastEvent=?,
    expected=coalesce(?,expected),draftId=coalesce(?,draftId) WHERE owner=? AND taskId=?`)
    .run(event.version,event.status,input?createdAt:at,lastInsertRowid,event.expected ?? null,event.draftId ?? null,owner,taskId);
  return read(db,owner,taskId);
}

function tasks(root) {
  const filename = path.join(root, 'tasks.sqlite');
  function call(project, args, meta) {
    const key = project?.info?.workspaceKey;
    requireThat(typeof key === 'string' && key.trim(), '缺少项目绑定');
    const owner = revisionFor([id(project.id,'project ID'), key]);
    requireThat(isRecord(args) && typeof args.action === 'string' && Object.hasOwn(fields,args.action), '请选择任务操作');
    const {action,status} = args;
    requireThat(Object.keys(args).every(k => k === 'action' || fields[action].includes(k)), '请检查任务字段，原始说明和设计不可改写');
    if (status !== undefined) requireThat(['open','doing','verify','done'].includes(status), '请检查任务状态');
    if (args.expected !== undefined) text(args.expected,'验收条件');
    if (action !== 'create' && action !== 'list') requireThat(typeof args.taskId === 'string' && /^T-[a-f0-9]{10}$/.test(args.taskId), '请检查任务编号');
    if (action !== 'create' && !fs.existsSync(filename)) {
      if (action === 'list') return list(null,owner,args);
      throw new Error('当前项目中没有此任务');
    }
    fs.mkdirSync(root,{recursive:true,mode:0o700});
    const db = new DatabaseSync(filename);
    try {
      db.exec(`PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS tasks (
          owner TEXT, taskId TEXT, kind TEXT, title TEXT, note TEXT, designs TEXT, createdAt TEXT,
          version INTEGER, status TEXT, expected TEXT, updatedAt TEXT, lastEvent INTEGER, draftId TEXT,
          PRIMARY KEY(owner,taskId), UNIQUE(owner,draftId)
        );
        CREATE INDEX IF NOT EXISTS tasks_recent ON tasks(owner,lastEvent DESC);
        CREATE TABLE IF NOT EXISTS task_history (
          owner TEXT, taskId TEXT, version INTEGER, event TEXT, requestId TEXT, digest TEXT,
          PRIMARY KEY(owner,taskId,version), UNIQUE(owner,requestId)
        )`);
      if (action === 'list') return list(db,owner,args);
      if (action === 'get') return read(db,owner,args.taskId);
      db.exec('BEGIN IMMEDIATE');
      const result = write(db,owner,args,meta);
      db.exec('COMMIT');
      return result;
    } finally { db.close(); }
  }
  function ownerFor(project) {
    const key = project?.info?.workspaceKey;
    requireThat(typeof key === 'string' && key.trim(), '缺少项目绑定');
    return revisionFor([id(project.id, 'project ID'), key]);
  }
  function exportSnapshot(project, taskId) {
    const owner = ownerFor(project);
    if (!fs.existsSync(filename)) return [];
    const db = new DatabaseSync(filename);
    try {
      const ids = taskId
        ? [taskId]
        : db.prepare('SELECT taskId FROM tasks WHERE owner=? ORDER BY lastEvent DESC').all(owner).map(r => r.taskId);
      return ids.map(tid => read(db, owner, tid));
    } finally { db.close(); }
  }
  function importSnapshot(project, items = [], meta = {}) {
    if (!Array.isArray(items) || !items.length) return [];
    const owner = ownerFor(project);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(filename);
    try {
      db.exec(`PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS tasks (
          owner TEXT, taskId TEXT, kind TEXT, title TEXT, note TEXT, designs TEXT, createdAt TEXT,
          version INTEGER, status TEXT, expected TEXT, updatedAt TEXT, lastEvent INTEGER, draftId TEXT,
          PRIMARY KEY(owner,taskId), UNIQUE(owner,draftId)
        );
        CREATE INDEX IF NOT EXISTS tasks_recent ON tasks(owner,lastEvent DESC);
        CREATE TABLE IF NOT EXISTS task_history (
          owner TEXT, taskId TEXT, version INTEGER, event TEXT, requestId TEXT, digest TEXT,
          PRIMARY KEY(owner,taskId,version), UNIQUE(owner,requestId)
        )`);
      db.exec('BEGIN IMMEDIATE');
      const imported = [];
      for (const item of items) {
        if (!item?.taskId || !Array.isArray(item.history) || !item.history.length) continue;
        const existing = db.prepare('SELECT version,status,expected,draftId FROM tasks WHERE owner=? AND taskId=?').get(owner, item.taskId);
        if (!existing) {
          db.prepare('INSERT INTO tasks(owner,taskId,kind,title,note,designs,createdAt,version,status,expected,updatedAt,draftId) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(owner, item.taskId, item.kind || 'task', item.title || item.taskId, item.note || '',
              JSON.stringify(item.designs || []), item.createdAt || new Date().toISOString(),
              item.version, item.status || 'open', item.expected ?? '', item.updatedAt || new Date().toISOString(), item.draftId || null);
          let lastRowId = 0;
          for (const ev of item.history) {
            const res = db.prepare('INSERT INTO task_history(owner,taskId,version,event,requestId,digest) VALUES (?,?,?,?,?,?)')
              .run(owner, item.taskId, ev.version, JSON.stringify(ev), null, null);
            lastRowId = res.lastInsertRowid;
          }
          db.prepare('UPDATE tasks SET lastEvent=? WHERE owner=? AND taskId=?').run(lastRowId, owner, item.taskId);
        } else {
          let maxVer = existing.version;
          let lastRowId = null;
          for (const ev of item.history) {
            if (ev.version > maxVer) {
              const res = db.prepare('INSERT INTO task_history(owner,taskId,version,event,requestId,digest) VALUES (?,?,?,?,?,?)')
                .run(owner, item.taskId, ev.version, JSON.stringify(ev), null, null);
              lastRowId = res.lastInsertRowid;
              maxVer = ev.version;
            }
          }
          if (lastRowId !== null) {
            const lastEv = item.history.at(-1);
            db.prepare('UPDATE tasks SET version=?,status=?,updatedAt=?,lastEvent=?,expected=coalesce(?,expected) WHERE owner=? AND taskId=?')
              .run(maxVer, lastEv.status ?? existing.status, lastEv.at || new Date().toISOString(), lastRowId, lastEv.expected ?? null, owner, item.taskId);
          }
        }
        // Append handoff provenance event
        const cur = db.prepare('SELECT version,status FROM tasks WHERE owner=? AND taskId=?').get(owner, item.taskId);
        const nextVer = cur.version + 1;
        const at = new Date().toISOString();
        const tag = meta.mode === 'completed' ? '已完成待收尾' : '接力继续';
        const handoffEv = {
          action: 'update',
          version: nextVer,
          status: cur.status,
          at,
          message: `[交接(${tag}) · 来自 ${meta.sourceDevice || 'peer'} · ${meta.handoffId || ''}]${meta.note ? ' ' + meta.note : ''}`
        };
        const { lastInsertRowid } = db.prepare('INSERT INTO task_history(owner,taskId,version,event,requestId,digest) VALUES (?,?,?,?,?,?)')
          .run(owner, item.taskId, nextVer, JSON.stringify(handoffEv), null, null);
        db.prepare('UPDATE tasks SET version=?,updatedAt=?,lastEvent=? WHERE owner=? AND taskId=?')
          .run(nextVer, at, lastInsertRowid, owner, item.taskId);
        imported.push(read(db, owner, item.taskId));
      }
      db.exec('COMMIT');
      return imported;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    } finally { db.close(); }
  }
  // Unlike cross-device import this is a new owner in the same registry.
  // Keep the original revisions, event ordering and request deduplication keys.
  function copyToNewProject(source, target, expected, publish) {
    if (!fs.existsSync(filename)) {
      requireThat(!expected.length, '任务库已变化，请重新预览');
      return publish();
    }
    const from = ownerFor(source), to = ownerFor(target);
    const db = new DatabaseSync(filename);
    try {
      db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
      const snapshot = key => db.prepare('SELECT taskId FROM tasks WHERE owner=? ORDER BY lastEvent DESC')
        .all(key).map(row => read(db,key,row.taskId));
      requireThat(revisionFor(snapshot(from)) === revisionFor(expected), '临时任务已变化，请重新预览');
      const existing = snapshot(to);
      if (!existing.length) {
        db.prepare(`INSERT INTO task_history(owner,taskId,version,event,requestId,digest)
          SELECT ?,taskId,version,event,requestId,digest FROM task_history WHERE owner=? ORDER BY rowid`).run(to,from);
        db.prepare(`INSERT INTO tasks(owner,taskId,kind,title,note,designs,createdAt,version,status,expected,updatedAt,lastEvent,draftId)
          SELECT ?,taskId,kind,title,note,designs,createdAt,version,status,expected,updatedAt,
            (SELECT max(h.rowid) FROM task_history h WHERE h.owner=? AND h.taskId=t.taskId),draftId
          FROM tasks t WHERE owner=?`).run(to,to,from);
      }
      requireThat(revisionFor(snapshot(to)) === revisionFor(expected), '目标任务冲突或历史校验失败，未覆盖已有任务');
      const result=publish();
      db.exec('COMMIT');
      return result;
    } finally { db.close(); }
  }
  return {call, exportSnapshot, importSnapshot, copyToNewProject};
}

module.exports = {tasks};
