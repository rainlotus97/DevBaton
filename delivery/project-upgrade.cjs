'use strict';
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { artifacts, hash, json, requireThat, revisionFor } = require('./protocol.cjs');
const { inbox, workspaceKey } = require('./inbox.cjs');
const { tasks } = require('./desktop/tasks.cjs');

// Never infer the source from a recently viewed project or from the remote URL.
function snapshot(registry, detected, sourceId) {
  const binding = registry.bindings?.forUpgrade
    ? registry.bindings.forUpgrade(detected.directory,sourceId)
    : registry.bindings?.match(detected.directory);
  const id = sourceId || binding?.projectId;
  if (!id) return null;
  requireThat(!binding || binding.projectId === id, '目录已绑定其他项目，请核对迁移来源');
  requireThat(registry.isInbox?.(id), '来源必须是未移除的独立项目，请先核对目录绑定');
  const source = require('./desktop/collections.cjs').collections(registry.root,new Map()).resolve(id);
  const owner = source.info.workspaceKey;
  const db = new DatabaseSync(path.join(registry.root,'projects.sqlite'), {readOnly:true});
  try {
    db.exec('BEGIN');
    const rows = table => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
      ? db.prepare('SELECT * FROM '+table+' WHERE owner=? ORDER BY rowid').all(owner) : [];
    const designs = rows('svg_inbox');
    const briefs = rows('local_briefs').map(row => JSON.parse(row.body));
    const items = tasks(registry.root).exportSnapshot(source);
    const ids=new Set(items.map(item=>item.taskId));
    const linked=new Map(briefs.map(item=>[item.briefId,item.version]));
    const designIds=new Set(designs.map(item=>item.id));
    for(const item of items){
      requireThat(!item.draftId && (!item.briefId || linked.get(item.briefId)>=item.briefVersion) &&
        (item.dependsOn||[]).every(id=>ids.has(id)), item.taskId+' 的需求、草案或依赖无法完整迁移，已保留原项目');
      requireThat(item.designs.every(d=>designIds.has(d.id)),item.taskId+' 引用的设计已移除，请先核对原件');
    }
    const docs = briefs.flatMap(item => [...item.original.sources,...item.added]).filter(s => s.type==='document');
    const digest = revisionFor([binding?.identity || null, id, source.label, designs, briefs, items,
      detected.directory, detected.config, detected.git.baseSha]);
    const preview = {changedCheckout:!!binding?.stale,sourceId:id, sourceLabel:source.label, digest, tasks:items.length, designs:designs.length,
      briefs:briefs.length, documents:docs.length, events:items.reduce((n,t)=>n+t.history.length,0)};
    return {source, designs, briefs, items, preview};
  } finally { db.close(); }
}

// Only called inside the newly reserved, still unpublished workflow directory.
async function copyAssets(root, config, data, baseSha) {
  const { source, designs, briefs } = data;
  const input = artifacts(path.join(root,source.id,'artifacts'));
  const output = artifacts(config.artifacts || path.join(config.state,'artifacts'));
  const copy = ref => {
    const saved = output.put(ref.type,input.get(ref));
    requireThat(saved.sha256===ref.sha256,'资料校验失败');
    output.get(saved);
    return saved;
  };
  const db = require('./jobs.cjs').database(path.join(config.state,'workflow'),'delivery');
  try {
    const gallery = inbox(db,config,output), key = workspaceKey(config);
    const owner = revisionFor([config.project,config.repo,config.platform]);
    db.exec('CREATE TABLE IF NOT EXISTS planning (id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL)');
    const installed = new Map();
    function install({id,ref,name,collection,created}) {
      const raw = ref.type==='image/svg+xml' ? ref : JSON.parse(input.get(ref)).files.svg;
      const bytes = output.get(copy(raw));
      const svg = bytes.toString();
      const {catalog} = require('./svg-capture.cjs').validateSvg(svg);
      db.prepare('INSERT INTO svg_inbox(owner,id,digest,collection,name,ref,root,created) VALUES (?,?,?,?,?,?,?,?)')
        .run(key,id,hash(svg.trim()),collection,name,json(raw),'',created);
      db.prepare('INSERT INTO svg_catalog VALUES (?,?,?)').run(key,id,json(catalog));
      installed.set(id,raw.sha256);
    }
    for (const row of designs) install({...row,ref:JSON.parse(row.ref)});
    const document = s => ({...s,raw:copy(s.raw),ref:copy(s.ref)});
    for (const old of briefs) {
      const components=[], sources=[];
      for (const s of old.original.sources) {
        if (s.type==='document') { sources.push(document(s)); continue; }
        requireThat(s.type==='svg','存在无法识别的设计资料，已停止迁移');
        // A brief can still pin a design deleted from the gallery.
        const temporary = !installed.has(s.id);
        if (temporary) install({...s,created:old.createdAt});
        requireThat(installed.get(s.id)===s.ref.sha256,'设计版本冲突，请核对原件');
        const {ref} = await gallery.get(s.id);
        const part = {id:s.id,name:s.name,use:s.use,ref};
        components.push(part);
        sources.push(require('./planning.cjs').designSource(output,part));
        if (temporary) {
          await gallery.tools.inbox_manage.call({id:s.id,remove:true});
          installed.delete(s.id);
        }
      }
      const {local,added,...item}=old;
      item.original={...old.original,title:old.title,baseSha,sources,components};
      item.supplements=added.map(document);
      item.digest=revisionFor(item.original);
      const body=json(item);
      db.prepare('INSERT INTO planning VALUES (?,?,?,?)').run(item.briefId,owner,item.version,body);
      requireThat(db.prepare('SELECT body FROM planning WHERE id=? AND owner=?').get(item.briefId,owner).body===body,'需求写入校验失败');
    }
    requireThat(db.prepare('SELECT count(*) n FROM svg_inbox WHERE owner=?').get(key).n===designs.length,'设计数量不一致');
  } finally { db.close(); }
}

function finish(registry, detected, config, data, publish) {
  const latest = snapshot(registry, detected, data.source.id);
  requireThat(latest.preview.digest===data.preview.digest,'资料或绑定已变化，请重新预览');
  const target={id:config.project,info:{workspaceKey:workspaceKey(config)}};
  return tasks(registry.root).copyToNewProject(data.source,target,data.items,publish);
}
module.exports={snapshot,copyAssets,finish};
