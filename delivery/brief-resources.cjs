const {requireThat,json,isRecord,revisionFor}=require('./protocol.cjs');
const {git}=require('./git.cjs');
const {readLibrary}=require('./page-cases.cjs');

const sourcesOf=item=>[...item.original.sources,...(item.addedDesigns||[]),...(item.supplements||[])];
function componentsOf(item) {
  const parts=[...(item.plan?.components ?? item.original.components)];
  for(const part of item.extraComponents||[]) if(!parts.some(p=>p.id===part.id)) parts.push(part);
  return parts;
}

function resources({config,blobs,service,read,importComponent,irSource,db,owner,inbox}) {
  const design = require('../packages/ir2-core/design-context');
  const options = config.v3?.design || {};
  const cache = new Map();
  db.exec(`CREATE TABLE IF NOT EXISTS design_reads (
    owner TEXT NOT NULL, brief TEXT NOT NULL, source TEXT NOT NULL, revision TEXT NOT NULL, detail TEXT NOT NULL,
    reads INTEGER NOT NULL, text_bytes INTEGER NOT NULL, image_bytes INTEGER NOT NULL, cache_hits INTEGER NOT NULL,
    PRIMARY KEY (owner,brief,source,revision,detail))`);
  const record = db.prepare(`INSERT INTO design_reads VALUES (?,?,?,?,?,1,?,?,?)
    ON CONFLICT(owner,brief,source,revision,detail) DO UPDATE SET
      reads=reads+1, text_bytes=text_bytes+excluded.text_bytes, image_bytes=image_bytes+excluded.image_bytes,
      cache_hits=cache_hits+excluded.cache_hits`);

  function pinned(item, sourceId) {
    const source = sourcesOf(item).find(s => s.root && s.id === sourceId);
    requireThat(source, '请指定此需求已绑定的设计');
    // Original sources stay readable even if omitted from a later task plan.
    const part = [...item.original.components, ...componentsOf(item)].find(c => c.id === source.id);
    requireThat(part, '找不到关联设计');
    const { files } = JSON.parse(blobs.get(part.ref));
    requireThat(files.ir.sha256 === source.raw.sha256, '设计版本不一致，请刷新引用');
    return { source, files };
  }

  function designUsage(item) {
    const usage = { sources: 0, svgBytes: 0, irBytes: 0, textBytes: 0, imageBytes: 0, reads: {}, cacheHits: 0 };
    for (const source of sourcesOf(item).filter(s => s.root)) {
      const { files } = pinned(item, source.id);
      usage.sources++;
      usage.svgBytes += source.svgBytes ?? (files.svg ? blobs.get(files.svg).length : 0);
      usage.irBytes += source.irBytes ?? blobs.get(files.ir).length;
    }
    usage.sources+=sourcesOf(item).filter(s=>!s.root && /\.png$/i.test(s.name)).length;
    const rows = db.prepare(`SELECT detail,sum(reads) n,sum(text_bytes) t,sum(image_bytes) i,sum(cache_hits) h
      FROM design_reads WHERE owner=? AND brief=? GROUP BY detail`).all(owner, item.briefId);
    for (const row of rows) {
      usage.reads[row.detail] = row.n;
      usage.textBytes += row.t;
      usage.imageBytes += row.i;
      usage.cacheHits += row.h;
    }
    return usage;
  }

  function recordRead(item, source, detail, text, imageBytes = 0, cacheHit = false) {
    if (config.v3?.usage?.enabled === false || (!source.root && !/\.png$/i.test(source.name))) return;
    record.run(owner, item.briefId, source.id, source.raw.sha256, detail,
      Buffer.byteLength(text || ''), imageBytes, Number(cacheHit));
  }

  function readDesign(item, { sourceId, detail, node, compareSourceId, offset = 0, maxChars }) {
    if (detail === 'metrics') return designUsage(item);
    const { files, source } = pinned(item, sourceId);
    const id = node || source.root;
    const info = { sourceId, revision: files.ir.sha256, detail };
    const parse = () => JSON.parse(blobs.get(files.ir));
    if (detail === 'crop') {
      requireThat(files.baseline, '该设计缺少原始 PNG，不能用直出效果替代');
      const { box, png } = design.crop(parse(), id, blobs.get(files.baseline));
      requireThat(png.length <= 12 * 1024 * 1024, '原图读取过大，请指定较小的设计区域');
      recordRead(item, source, detail, '', png.length);
      return { ...info, type: 'image/png', node: id, box, base64: png.toString('base64') };
    }

    let text, cacheHit = false, budget = 4000;
    if (detail === 'region' || detail === 'summary') {
      const key = json([files.ir.sha256, detail, id, options]);
      cacheHit = cache.has(key);
      if (cacheHit) text = cache.get(key);
      else {
        const result = detail === 'region' ? design.region(parse(), id, options) : design.summary(parse(), options);
        text = JSON.stringify(result);
        if (text.length <= 65536) {
          if (cache.size >= 48) cache.delete(cache.keys().next().value);
          cache.set(key, text);
        }
      }
      budget = detail === 'region' ? options.budget?.componentTokens ?? 1500 : options.budget?.summaryTokens ?? 600;
    } else if (detail === 'delta') {
      const old = pinned(item, compareSourceId).files.ir;
      info.previousRevision = old.sha256;
      text = JSON.stringify(design.delta(JSON.parse(blobs.get(old)), parse()));
    } else {
      requireThat(['ir', 'svg', 'starter'].includes(detail), '不支持该设计读取层级');
      const starter = files.code?.[config.platform === 'arkui' ? 'arkui' : 'html'] || Object.values(files.code || {})[0];
      const ref = detail === 'starter' ? starter : files[detail];
      requireThat(ref, '该设计没有对应的工件');
      text = blobs.get(ref).toString();
    }
    const page = design.textPage(text, offset, budget);
    if (maxChars && page.text.length > maxChars) {
      const end = maxChars - Number(/[\uD800-\uDBFF]/.test(page.text[maxChars - 1]));
      page.text = page.text.slice(0, end);
      page.next = offset + end;
    }
    recordRead(item, source, detail, page.text, 0, cacheHit);
    return { ...info, ...page };
  }

  let lastLibrary, lastIR;
  async function lookupLibrary(){
    const head=await git(config.repo,['rev-parse','HEAD']);
    if(lastLibrary?.head===head && lastLibrary.expires>Date.now())return lastLibrary.value;
    const value=readLibrary(config,head);
    lastLibrary={head,value,expires:Date.now()+60000};
    try{return await value;}catch(e){lastLibrary=null;throw e;}
  }
  const entries=source=>blobs.get(source.ref).toString().split('\n').map(line=>JSON.parse(line));
  async function search({briefId,version,kind='assets',query='',parent,limit=24,projectOnly=false}) {
    const item=briefId ? read({briefId,version}) : null;
    const sources=item ? sourcesOf(item) : [];
    const rows=[],warnings=[];
    const normalize=s=>s.normalize('NFKC').toLowerCase();
    const words=normalize(query).trim().split(/\s+/);
    const add=(ref,name,detail,extra='')=>{
      const hay=normalize([name,detail,extra].join(' '));
      if(words.every(word=>hay.includes(word))) rows.push({ref,name,detail});
    };
    requireThat(limit>=1 && limit<=60,'limit 需为 1 到 60');
    requireThat(['assets','design','document','ir','work','case','task'].includes(kind),'未知资源类型');
    if(kind==='ir') {
      requireThat(parent,'请选择一份设计');
      let source,ref;
      if(parent.sourceId) {
        source=sources.find(s=>s.id===parent.sourceId && s.root);
        ref={sourceId:parent.sourceId};
      } else {
        const key=json([parent.bundleId,parent.itemId]);
        if(lastIR?.key===key && lastIR.expires>Date.now()) source=lastIR.source;
        else {
          const part=await importComponent(parent.bundleId,parent.itemId);
          source=irSource({id:'preview',name:part.manifest.name,ref:part.ref});
          lastIR={key,source,expires:Date.now()+15000};
        }
        ref={bundleId:parent.bundleId,itemId:parent.itemId};
      }
      requireThat(source,'设计已不可用');
      for(const [node,parentId,type,name,text] of entries(source)) {
        add({kind:'ir',...ref,node,sha256:source.raw.sha256},text||name||node,[type,node,parentId].filter(Boolean).join(' · '),name);
      }
    }
    if(kind==='assets'||kind==='design'){
      for(const s of sources.filter(s=>s.root)) add({kind:'design',sourceId:s.id},s.name,'当前讨论 · '+s.id);
      for(const b of inbox?.bundles()||[]) for(const s of b.items){
        add({kind:'design',bundleId:b.id,itemId:s.id},s.name,b.title+' · '+s.id);
      }
      if(!projectOnly)try {
        const result=await service('ui').call('app_list_bundles',{});
        for(const b of result.bundles) for(const s of b.items||[]) {
          add({kind:'design',bundleId:b.id,itemId:s.id},s.name,b.title,[b.shortId,s.id,s.notes].join(' '));
        }
      } catch {warnings.push('设计归档暂不可用');}
    }
    if(kind==='assets'||kind==='document'){
      const seen=new Set();
      const append=(source,from,title)=>{
        if(source.type!=='document'||seen.has(source.raw.sha256)) return;
        seen.add(source.raw.sha256);
        add({kind:'document',sourceId:source.id,...(from?{fromBriefId:from}:{})},source.name,title);
      };
      for(const s of sources) append(s,null,'当前讨论');
      // Restrict lookup to this project, never enumerate arbitrary local files.
      const docs=db.prepare(`SELECT id,json_extract(body,'$.title') title,json_extract(body,'$.original.sources') docs,
        json_extract(body,'$.supplements') extra FROM planning WHERE owner=? ORDER BY rowid DESC`);
      for(const row of docs.iterate(owner)){
        if(row.id===briefId) continue;
        for(const s of [...JSON.parse(row.docs),...JSON.parse(row.extra||'[]')]) append(s,row.id,row.title);
      }
    }
    if(kind==='task'||kind==='work') {
      for(const task of item?.plan?.tasks||[]) add({kind:'task',id:task.id,sha256:revisionFor(task)},task.title,task.id);
    }
    if(kind==='case'||kind==='work') {
      for(const t of item?.plan?.cases||[]) add({kind:'planCase',id:t.id,sha256:revisionFor(t)},t.expected,'当前计划 · '+t.id);
      if(config.caseLibrary) {
        try {
          let library;
          if(item) {
            requireThat(item.original.library && (!item.plan||item.plan.baseSha===item.original.baseSha),'用例库基线不匹配');
            library=JSON.parse(blobs.get(item.original.library));
          } else library=await lookupLibrary();
          for(const t of library.cases) add({kind:'case',id:t.id,sha256:library.source.sha256},t.expected,t.id,t.steps.map(s=>s.testId).join(' '));
        } catch {warnings.push('当前基线的用例库不可用');}
      }
    }
    if(query) rows.sort((a,b)=>Number(normalize(b.name).startsWith(words[0]))-Number(normalize(a.name).startsWith(words[0])));
    return {items:rows.slice(0,limit),total:rows.length,warnings};
  }

  // Resolve submitted keys again on the server. The client cannot supply artifact paths or case steps.
  async function attach(item,refs=[],initial=false,uploads=[]) {
    requireThat(Array.isArray(refs)&&refs.length<=48,'一次最多引用 48 项');
    const sources=initial?item.original.sources:(item.supplements??=[]);
    const parts=initial?item.original.components:(item.extraComponents??=[]);
    function next(prefix) {
      const used=new Set(sourcesOf(item).map(s=>s.id));
      let i=1;
      while(used.has(prefix+i)) i++;
      return prefix+i;
    }
    const resolved=[];
    for(const ref of refs) {
      requireThat(isRecord(ref),'引用格式有误');
      const {kind,id}=ref;
      let result;
      if(kind==='case') {
        requireThat(item.original.library && (!item.plan || item.plan.baseSha===item.original.baseSha),'项目用例库已变更，请重新选择');
        const library=JSON.parse(blobs.get(item.original.library));
        const test=library.cases.find(t=>t.id===id);
        requireThat(test && (!ref.sha256||library.source.sha256===ref.sha256),'验收用例已变化，请重新选择');
        result={kind,id,name:test.expected.slice(0,100)};
      } else if(kind==='task'||kind==='planCase'){
        const row=item.plan?.[kind==='task'?'tasks':'cases'].find(r=>r.id===id);
        requireThat(row && (!ref.sha256 || ref.sha256===revisionFor(row)),'计划引用已失效，请打开最新版后重新选择');
        result={kind,id,name:(row.title||row.expected).slice(0,100),revision:revisionFor(row).slice(0,12)};
      } else if(kind==='document'){
        const from=ref.fromBriefId?read({briefId:ref.fromBriefId}):item;
        let source=Number.isInteger(ref.fileIndex)?uploads[ref.fileIndex]:sourcesOf(from).find(s=>s.id===ref.sourceId);
        requireThat(source?.type==='document','未找到当前项目文档');
        const existing=sourcesOf(item).find(s=>s.raw.sha256===source.raw.sha256);
        if(existing) source=existing;
        else {source={...source,id:next('doc')};sources.push(source);}
        result={kind,sourceId:source.id,name:source.name};
      } else if(kind==='design'||kind==='ir') {
        let source;
        if(ref.sourceId) source=sourcesOf(item).find(s=>s.id===ref.sourceId && s.root);
        else {
          const part=await importComponent(ref.bundleId,ref.itemId);
          let component=componentsOf(item).find(p=>p.ref.sha256===part.ref.sha256);
          if(!component) {
            component={id:next('ui'),name:part.manifest.name,ref:part.ref,use:'auto'};
            parts.push(component);
            sources.push(irSource(component));
          }
          source=sourcesOf(item).find(s=>s.id===component.id);
        }
        requireThat(source?.root && (!ref.sha256||source.raw.sha256===ref.sha256),'设计已变化，请重新选择');
        result={kind,sourceId:source.id,name:source.name};
        if(kind==='ir'){
          const row=entries(source).find(n=>n[0]===ref.node);
          requireThat(row,'未找到该设计的 IR 节点');
          result.node=ref.node;
          result.label=row[4]||row[3]||row[0];
        }
      } else throw new Error('未知引用类型');
      if(ref.token!==undefined){
        requireThat(typeof ref.token==='string' && /^[@$]【[^【】\r\n]{1,90}】$/.test(ref.token),'无效的引用标记');
        result.token=ref.token;
      }
      if(!resolved.some(r=>json(r)===json(result))) resolved.push(result);
    }
    requireThat(sourcesOf(item).length<=64,'每组资料最多 64 份');
    return resolved;
  }
  return {search,attach,readDesign,designUsage,recordRead};
}
module.exports={resources,sourcesOf,componentsOf};
