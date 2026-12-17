// Design-only projects share the registered project's capture format, without requiring
// a Git repository, a running workflow, Chromium or an AI provider at collection time.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { requireThat, artifacts, isRecord } = require('../protocol.cjs');
const { inbox, workspaceKey } = require('../inbox.cjs');

function collections(root, reserved) {
  const filename = path.join(root, 'projects.sqlite');
  function open() {
    fs.mkdirSync(root, { recursive: true });
    const db = new DatabaseSync(filename);
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS design_projects(
        id TEXT PRIMARY KEY, label TEXT NOT NULL, removed TEXT
      );
      CREATE TABLE IF NOT EXISTS project_lifecycle(
        id TEXT NOT NULL, registered INTEGER NOT NULL, removed TEXT, generation TEXT NOT NULL,
        PRIMARY KEY(id,registered)
      )`);
    return db;
  }
  function config(id) {
    // Standalone collection identity is independent of the installation path.
    return { project: id, platform: 'svg', repo: null, state: 'inbox/'+id };
  }
  function info({ id, label }) {
    return { id, label, platform:'svg', profile:'inbox', online:true, binding: workspaceKey(config(id)) };
  }
  function read(db, id, deleted=false) {
    const row = db.prepare('SELECT * FROM design_projects WHERE id=?').get(id);
    requireThat(row && !!row.removed===deleted && !reserved.has(id), '设计项目已移除或不存在，请刷新后重新选择');
    return info(row);
  }
  // The registry file belongs to the user. Retire entries in a separate local
  // overlay, including offline entries with no readable workflow configuration.
  // Keep design_projects.removed authoritative for older collector clients.
  function states(db,only) {
    if (only!==undefined) {
      const state=reserved.has(only)
        ? db.prepare('SELECT removed,generation FROM project_lifecycle WHERE id=? AND registered=1').get(only)
        : db.prepare(`SELECT p.removed,l.generation FROM design_projects p
          LEFT JOIN project_lifecycle l ON l.id=p.id AND l.registered=0 WHERE p.id=?`).get(only);
      return new Map(state?[[only,state]]:[]);
    }
    const rows = db.prepare(`SELECT p.id,p.removed,l.generation,0 registered FROM design_projects p
      LEFT JOIN project_lifecycle l ON l.id=p.id AND l.registered=0
      UNION ALL SELECT id,removed,generation,registered FROM project_lifecycle WHERE registered=1`).all();
    const result = new Map();
    for (const row of rows) if (reserved.has(row.id)===Boolean(row.registered)) result.set(row.id,row);
    return result;
  }
  function lifecycle(only) {
    if (!fs.existsSync(filename)) return new Map();
    const db=open();
    try { return states(db,only); }
    finally { db.close(); }
  }
  function change(db,projectId,registered,action) {
    const removed=action==='remove'?new Date().toISOString():null;
    if(!registered)db.prepare('UPDATE design_projects SET removed=? WHERE id=?').run(removed,projectId);
    db.prepare(`INSERT INTO project_lifecycle VALUES(?,?,?,?)
      ON CONFLICT(id,registered) DO UPDATE SET removed=excluded.removed,generation=excluded.generation`)
      .run(projectId,Number(registered),removed,randomUUID());
  }
  function recycle(args) {
    requireThat(isRecord(args)&&['list','remove','restore','purge'].includes(args.action),'请选择项目回收站操作');
    const {action,projectId,confirm}=args;
    if(action==='list'&&!fs.existsSync(filename))return {projects:[]};
    const db=open();
    try {
      if(action==='list'){
        const projects=[];
        for(const row of db.prepare('SELECT id,label,removed FROM design_projects WHERE removed IS NOT NULL').all()){
          if(!reserved.has(row.id))projects.push({...row,registered:false});
        }
        for(const {id,removed} of db.prepare('SELECT id,removed FROM project_lifecycle WHERE registered=1 AND removed IS NOT NULL').all()){
          if(reserved.has(id)&&removed!=='detached')projects.push({id,label:reserved.get(id).label,removed,registered:true});
        }
        for(const p of projects)p.generation=states(db,p.id).get(p.id)?.generation||p.removed;
        return {projects:projects.sort((a,b)=>b.removed.localeCompare(a.removed))};
      }
      requireThat(typeof projectId==='string'&&typeof confirm==='string','请明确确认操作和项目名称');
      const registered=reserved.has(projectId);
      if(action==='purge')require('./cleanup.cjs').attachStores(db,root,registered);
      db.exec('BEGIN IMMEDIATE');
      const row=registered?reserved.get(projectId):read(db,projectId,action!=='remove');
      const state=states(db,projectId).get(projectId);
      requireThat(state?.removed!=='detached','项目已解除登记');
      if(action==='purge'){
        requireThat(state?.removed && args.generation===(state.generation||state.removed) &&
          args.registered===registered && row.label===confirm,'项目或删除批次已变化，请重新核对');
        return {ok:true,...require('./cleanup.cjs').purge(db,root,projectId,registered,row.binding)};
      }
      requireThat(row.label===confirm,'项目名称已改变，请刷新后确认');
      requireThat(Boolean(states(db,projectId).get(projectId)?.removed)===(action==='restore'),'项目状态已改变，请刷新后确认');
      change(db,projectId,registered,action);
      db.exec('COMMIT');
      return {ok:true};
    } finally { db.close(); }
  }
  function list() {
    if (!fs.existsSync(filename)) return [];
    const db = open();
    try {
      return db.prepare('SELECT id,label FROM design_projects WHERE removed IS NULL ORDER BY rowid DESC')
        .all().filter(row=>!reserved.has(row.id)).map(info);
    } finally { db.close(); }
  }
  function manage({action, projectId, binding, label}) {
    requireThat(['create','rename','remove','restore'].includes(action),'请选择设计项目操作');
    if (action==='create'||action==='rename') {
      requireThat(typeof label==='string' && label.trim() && label.trim().length<=80 &&
        !/[\x00-\x1f]/.test(label), '项目名应为 1 到 80 个字符');
      label=label.trim();
    }
    if (action!=='create') requireThat(typeof projectId==='string' && !reserved.has(projectId),
      '工作流项目只能解除页面关联');
    const db=open();
    try {
      db.exec('BEGIN IMMEDIATE');
      if (action==='create') {
        projectId='proj-'+randomUUID().replaceAll('-','').slice(0,16);
        requireThat(!reserved.has(projectId),'请重新创建项目');
        db.prepare('INSERT INTO design_projects(id,label) VALUES (?,?)').run(projectId,label);
      } else {
        const existing=read(db,projectId,action==='restore');
        requireThat(existing.binding===binding,'项目绑定已改变，请刷新后重试');
        if (action==='rename') db.prepare('UPDATE design_projects SET label=? WHERE id=?').run(label,projectId);
        else change(db,projectId,false,action);
      }
      const result=action==='remove'?{removed:true}:{project:read(db,projectId)};
      db.exec('COMMIT');
      return result;
    } finally { db.close(); }
  }
  function resolve(id) {
    requireThat(typeof id==='string' && /^(?:svg|proj)-[a-f0-9]{16}$/.test(id) && fs.existsSync(filename),
      '请明确指定已注册的 projectId');
    const db=open();
    let item;
    try { item=read(db,id); } finally { db.close(); }
    return { id, label:item.label, info:{...item,workspaceKey:item.binding},
      async call(name,args={}) {
        const db=open();
        try {
          read(db,id);
          const blobs=artifacts(path.join(root,id,'artifacts'));
          if(name==='create_brief'&&args.input?.designs?.length)inbox(db,config(id),blobs);
          if (['inbox_add','inbox_preview','inbox_manage','inbox_list'].includes(name))
            return await inbox(db,config(id),blobs).tools[name].call(args);
          return await require('./local-briefs.cjs').localBrief(db,item.binding,blobs,name,args);
        } finally { db.close(); }
      }
    };
  }
  return {list,manage,resolve,lifecycle,recycle};
}
module.exports={collections};
