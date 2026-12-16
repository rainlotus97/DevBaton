const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { tool, object, string, integer } = require('./mcp.cjs');
const { hash, revisionFor, requireThat, json } = require('./protocol.cjs');

const workspaceKey = c => revisionFor([c.project, c.platform, c.repo, c.state]);
const INBOX = '@project-inbox';

function inbox(db, config, blobs) {
  const owner = workspaceKey(config);
  // Existing rows point to immutable component manifests. New rows pin only
  // the source and share a separately cached snapshot by source hash.
  db.exec(`CREATE TABLE IF NOT EXISTS svg_inbox (
    owner TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, collection TEXT NOT NULL, name TEXT NOT NULL,
    ref TEXT NOT NULL, root TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(owner,id));
    CREATE INDEX IF NOT EXISTS svg_inbox_label ON svg_inbox(owner,collection,name);
    CREATE TABLE IF NOT EXISTS svg_catalog (
      owner TEXT NOT NULL, id TEXT NOT NULL, metadata TEXT NOT NULL, PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS svg_compiled (
      owner TEXT NOT NULL, source TEXT NOT NULL, lease TEXT, expires INTEGER, ref TEXT, root TEXT,
      PRIMARY KEY(owner,source))`);
  const row = id => db.prepare('SELECT * FROM svg_inbox WHERE owner=? AND id=?').get(owner, id);
  const summary = ({ id, name, collection, created }) => ({ id, name, collection, created });
  // New rows store only the normalized source digest. Moving large designs
  // then touches metadata alone, even inside a batch write transaction.
  function sourceDigest(item) {
    if (!item.root) return item.digest;
    const source = JSON.parse(blobs.get(JSON.parse(item.ref))).files.svg;
    return hash(blobs.get(source).toString().trim());
  }
  function duplicateOf(name, collection, item) {
    const candidates = db.prepare('SELECT * FROM svg_inbox WHERE owner=? AND collection=? AND name=? AND id<>?')
      .all(owner, collection, name, item.id || '');
    if (!candidates.length) return;
    const digest = sourceDigest(item);
    return candidates.find(other => sourceDigest(other) === digest);
  }
  function find(id) {
    const item = row(id);
    requireThat(item, '当前项目没有这张设计，请确认项目与编号');
    return item;
  }
  function labels(name, collection) {
    requireThat(typeof name === 'string' && name.trim() && name.trim().length <= 100 &&
      typeof collection === 'string' && collection.trim() && collection.trim().length <= 80 &&
      !/[\x00-\x1f]/.test(name + collection), '请检查设计名称和收集组');
    return { name: name.trim(), collection: collection.trim() };
  }
  function transaction(update) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = update();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function add(input) {
    const { name, collection } = labels(input.name, input.collection);
    const { svg } = input;
    const { catalog } = require('./svg-capture.cjs').validateSvg(svg);
    const digest = hash(svg.trim());
    return transaction(() => {
      const existing = duplicateOf(name, collection, { digest });
      if (existing) return { ...summary(existing), duplicate: true };
      // A rename keeps the short ID, so its previous name can be reused.
      const seed = [owner, collection, name, digest];
      let id = 'S-' + revisionFor(seed).slice(0, 10);
      for (let n = 1; row(id); n++) id = 'S-' + revisionFor([...seed, n]).slice(0, 10);
      const ref = blobs.put('image/svg+xml', Buffer.from(svg));
      const created = new Date().toISOString();
      db.prepare('INSERT INTO svg_inbox (owner,id,digest,collection,name,ref,root,created) VALUES (?,?,?,?,?,?,?,?)')
        .run(owner, id, digest, collection, name, json(ref), '', created);
      db.prepare('INSERT INTO svg_catalog VALUES (?,?,?)').run(owner, id, json(catalog));
      return { id, name, collection, created, duplicate: false };
    });
  }
  function manage({ id, ids, name, collection, remove = false }) {
    requireThat((id === undefined) !== (ids === undefined), '请指定 id 或 ids');
    const selected = id === undefined ? ids : [id];
    requireThat(Array.isArray(selected) && selected.length && selected.every(key => typeof key === 'string' && key) &&
      new Set(selected).size === selected.length, '请选择不重复的设计编号');
    requireThat(typeof remove === 'boolean' && (remove ? name === undefined && collection === undefined :
      name !== undefined || collection !== undefined), '请选择重命名、移组或移除');
    requireThat(name === undefined || selected.length === 1, '只能重命名单张设计');
    return transaction(() => {
      for (const key of selected) {
        const current = find(key);
        if (remove) {
          // Snapshots referenced by existing conversations and runs stay pinned.
          db.prepare('DELETE FROM svg_catalog WHERE owner=? AND id=?').run(owner, key);
          db.prepare('DELETE FROM svg_inbox WHERE owner=? AND id=?').run(owner, key);
          continue;
        }
        const next = labels(name === undefined ? current.name : name, collection === undefined ? current.collection : collection);
        requireThat(!duplicateOf(next.name, next.collection, current), '目标组已有同名且内容相同的设计');
        db.prepare('UPDATE svg_inbox SET name=?,collection=? WHERE owner=? AND id=?')
          .run(next.name, next.collection, owner, key);
      }
      return { updated: selected.length };
    });
  }

  function preview({ id }) {
    const ref = JSON.parse(find(id).ref);
    if (ref.type === 'image/svg+xml') return { id, svg: blobs.get(ref).toString() };
    const files = JSON.parse(blobs.get(ref)).files;
    return { id, png: blobs.get(files.preview || files.baseline).toString('base64') };
  }

  const pending = new Map();
  let queue = Promise.resolve();
  async function compile(source, name) {
    // Keep historical pinned manifests readable, but never silently reuse
    // an IR compiled by an older pipeline or under other project settings.
    const design = require('./workflow-config.cjs').current(config).design;
    const key = revisionFor(['design/3.3', source.sha256, config.platform, design]);
    const lease = randomUUID();
    // Serialize identical requests across processes, without holding a write
    // transaction while Chromium is running. A crashed compiler expires.
    const claim = db.prepare(`INSERT INTO svg_compiled(owner,source,lease,expires) VALUES(?,?,?,?)
      ON CONFLICT(owner,source) DO UPDATE SET lease=excluded.lease,expires=excluded.expires
      WHERE ref IS NULL AND expires <= ?`);
    for (;;) {
      const cached = db.prepare('SELECT ref,root FROM svg_compiled WHERE owner=? AND source=?').get(owner, key);
      if (cached?.ref) return { ref: JSON.parse(cached.ref), rootId: cached.root };
      if (!claim.run(owner, key, lease, Date.now() + 60000, Date.now()).changes) {
        await wait(150);
        continue;
      }
      try {
        const svg = blobs.get(source).toString();
        const { ref, rootId } = await require('./svg-capture.cjs').captureSvg({ svg, name, platform: config.platform, design }, blobs);
        const saved = db.prepare(`UPDATE svg_compiled SET ref=?,root=?,lease=NULL,expires=NULL
          WHERE owner=? AND source=? AND lease=?`).run(json(ref), rootId, owner, key, lease);
        if (saved.changes) return { ref, rootId };
      } catch (error) {
        db.prepare('DELETE FROM svg_compiled WHERE owner=? AND source=? AND lease=?').run(owner, key, lease);
        throw error;
      }
    }
  }
  async function get(id) {
    const item = find(id);
    let ref = JSON.parse(item.ref), rootId = item.root;
    if (ref.type === 'image/svg+xml') {
      const source = ref;
      if (!pending.has(source.sha256)) {
        const task = queue.then(() => compile(source, item.name)).finally(() => pending.delete(source.sha256));
        pending.set(source.sha256, task);
        queue = task.catch(() => {});
      }
      ({ ref, rootId } = await pending.get(source.sha256));
    }
    const current = find(id);
    requireThat(current.ref === item.ref, '设计已变化，请重新选择');
    const manifest = JSON.parse(blobs.get(ref));
    if (manifest.name !== current.name) {
      manifest.name = current.name;
      ref = blobs.put('ui-forge/component', manifest);
    }
    return { ref, manifest, rootId };
  }
  function list({ collection, query = '', offset = 0, limit = 24 } = {}) {
    requireThat(limit > 0 && limit <= 64 && offset >= 0, '请检查分页范围');
    const all = db.prepare('SELECT id,name,collection,created FROM svg_inbox WHERE owner=? ORDER BY rowid DESC').all(owner);
    const matches = all.filter(r => (!collection || collection === r.collection) &&
      [r.name, r.collection, r.id].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
    const queryMetadata = db.prepare('SELECT metadata FROM svg_catalog WHERE owner=? AND id=?');
    const items = matches.slice(offset, offset + limit).map(row => ({
      ...row, ...JSON.parse(queryMetadata.get(owner, row.id)?.metadata || '{}')
    }));
    return { total: matches.length, items, collections: [...new Set(all.map(r => r.collection))] };
  }
  function bundles() {
    const groups = new Map();
    for (const r of db.prepare('SELECT id,name,collection FROM svg_inbox WHERE owner=? ORDER BY rowid DESC').iterate(owner)) {
      if (!groups.has(r.collection)) groups.set(r.collection, { id: INBOX, title: r.collection, items: [] });
      groups.get(r.collection).items.push({ id: r.id, name: r.name });
    }
    return [...groups.values()];
  }
  return { get, bundles, tools: {
    inbox_add: tool('Store a static SVG source in this project without rendering or generating code.',
      object({ name: string, collection: string, svg: string }, ['name', 'collection', 'svg']), add),
    inbox_list: tool('List project-local design IDs, newest first.',
      object({ collection: string, query: string, offset: integer, limit: integer }), list),
    inbox_preview: tool('Read a static SVG for display as an image, or a legacy PNG. Do not embed markup in the page.',
      object({ id: string }, ['id']), preview),
    inbox_manage: tool('Rename one design, move designs to a collection or remove from this list. Pinned snapshots are retained.',
      object({ id: string, ids: { type: 'array', items: string }, name: string, collection: string, remove: { type: 'boolean' } }), manage)
  } };
}
module.exports = { inbox, workspaceKey, INBOX };
