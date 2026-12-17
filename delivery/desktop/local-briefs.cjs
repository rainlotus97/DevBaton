// Input-only discussions. No Git or runner dependency, IR compilation, draft or approval.
const { randomUUID } = require('node:crypto');
const { requireThat, isRecord, id, json } = require('../protocol.cjs');
const { INBOX } = require('../inbox.cjs');

function slice(text, offset=0, size=6000) {
  requireThat(Number.isSafeInteger(offset) && offset>=0 && offset<=text.length, '区段超出范围');
  let end=offset+size;
  if (/[\uD800-\uDBFF]/.test(text[end-1])) end--;
  return {text:text.slice(offset,end),next:end<text.length?end:null};
}

async function documents(files, blobs, start) {
  requireThat(Array.isArray(files)&&start+files.length<=64, '需求资料最多 64 份');
  let size=0;
  const sources=[];
  for(const file of files){
    requireThat(isRecord(file)&&typeof file.name==='string'&&file.name.trim()&&file.name.length<=255&&
      (typeof file.text==='string'||typeof file.base64==='string'),'请检查文档名和内容');
    const bytes=typeof file.text==='string'?Buffer.from(file.text):Buffer.from(file.base64,'base64');
    size+=bytes.length;
    requireThat(size<=15*1024*1024,'每组原始文档合计最多 15 MiB');
    const text=await require('../planning.cjs').extract(file.name,bytes);
    sources.push({id:'doc'+(start+sources.length+1),name:file.name,type:'document',
      raw:blobs.put('planning/original',bytes),ref:blobs.put('planning/text',Buffer.from(text))});
  }
  return sources;
}

function context(item, blobs) {
  const {briefId,title,version,original,messages,decisions}=item;
  const pinned=[...original.sources,...item.added];
  const sources=pinned.map(({ref,raw,...meta})=>{
    // SVG is opt-in via read_reference and is never sent in the initial prompt.
    if(meta.type==='svg')return {...meta,more:'read_brief_source',offset:0};
    const chunk=slice(blobs.get(ref).toString(),0,Math.floor(6000/pinned.length));
    return {...meta,preview:chunk.text,...(chunk.next?{more:'read_brief_source',offset:chunk.next}:{})};
  });
  const compact=(name,value)=>json(value).length>5000?
    {preview:slice(name==='note'?value:value.at(-1).text,0,900).text,more:{tool:'read_brief_section',name}}:value;
  return {local:true,briefId,title,version,decisions,sources,note:compact('note',original.note),
    messages:compact('messages',messages.slice(-8)),...(messages.length>8?{history:true}:{}),
    rules:['本地需求仅保存资料与讨论。可用 design_turn 追加说明、文档和已确认决定。接入仓库前不可采纳计划或启动交付。']};
}

async function localBrief(db,owner,blobs,name,args) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_briefs (
    owner TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, version INTEGER NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(owner,id))`);
  if(name==='list_briefs')return {briefs:db.prepare(
    'SELECT id,title,version,json_extract(body,\'$.createdAt\') createdAt,json_extract(body,\'$.updatedAt\') updatedAt FROM local_briefs WHERE owner=? ORDER BY rowid DESC').all(owner).map(({createdAt,updatedAt,...row})=>({
      ...row, ...(createdAt && { createdAt }), ...(updatedAt && { updatedAt })
    }))};
  if(name==='create_brief'){
    const {note='',files=[],designs=[]}=args.input;
    requireThat(typeof note==='string'&&note.length<100000&&Array.isArray(designs)&&
      Array.isArray(files)&&files.length+designs.length<=64,'请检查需求说明和资料数量');
    const sources=await documents(files,blobs,0);
    for(const {bundleId,itemId,use='auto'} of designs){
      requireThat(bundleId===INBOX&&/^S-[a-f0-9]{10}$/.test(itemId)&&!sources.some(s=>s.id===itemId),
        '请使用不重复的本项目设计稿');
      const row=db.prepare('SELECT name,collection,ref FROM svg_inbox WHERE owner=? AND id=?').get(owner,itemId);
      requireThat(row,'当前项目找不到该设计稿');
      const original=JSON.parse(row.ref);
      const ref=original.type==='image/svg+xml'?original:JSON.parse(blobs.get(original)).files.svg;
      sources.push({id:itemId,name:row.name,collection:row.collection,type:'svg',use,ref});
    }
    requireThat(note.trim()||sources.length,'请先描述需求或添加资料');
    const title=(note.trim().split('\n')[0]||sources[0].name).slice(0,80);
    const now=new Date().toISOString();
    const item={local:true,briefId:randomUUID(),title,version:1,original:{note,sources},added:[],messages:[],decisions:[],createdAt:now,updatedAt:now};
    db.prepare('INSERT INTO local_briefs(owner,id,title,version,body) VALUES(?,?,?,1,?)')
      .run(owner,item.briefId,title,json(item));
    return item;
  }
  requireThat(['get_brief','brief_context','read_brief_source','read_brief_section','brief_turn'].includes(name),
    '本地需求仅保存资料和讨论，请接入工作流后再规划、采纳或执行');
  const row=db.prepare('SELECT body,version FROM local_briefs WHERE owner=? AND id=?').get(owner,id(args.briefId));
  requireThat(row,'找不到这份需求资料');
  requireThat(row.version===args.version||(name==='get_brief'&&args.version===undefined),'需求对话已更新，请重新打开');
  const item=JSON.parse(row.body);
  if(name==='get_brief')return item;
  if(name==='brief_context')return context(item,blobs);
  if(name==='read_brief_source'){
    const source=[...item.original.sources,...item.added].find(s=>s.id===args.sourceId);
    requireThat(source,'找不到指定资料');
    if(args.detail==='image')return require('../planning.cjs').readImage(source,blobs);
    return slice(blobs.get(source.ref).toString(),args.offset);
  }
  if(name==='read_brief_section'){
    requireThat(['note','messages'].includes(args.name),'只能读取需求说明或讨论记录');
    return slice(args.name==='note'?item.original.note:json(item.messages),args.offset);
  }
  const {message,files=[],decisions,references=[]}=args;
  requireThat(typeof message==='string'&&message.trim()&&message.length<100000&&!references.length,
    '请填写补充说明。本地对话仅支持追加文字和文档');
  if(decisions!==undefined){
    requireThat(Array.isArray(decisions)&&decisions.length<=20&&decisions.every(v=>typeof v==='string'&&v.trim()&&v.length<=300),
      '已确认决定最多 20 条，每条 1 至 300 字');
    item.decisions=decisions;
  }
  const added=await documents(files,blobs,item.original.sources.length+item.added.length);
  item.added.push(...added);
  item.messages.push({role:'user',text:message,sourceIds:added.map(s=>s.id)});
  item.updatedAt=new Date().toISOString();
  item.version++;
  const saved=db.prepare('UPDATE local_briefs SET body=?, version=? WHERE owner=? AND id=? AND version=?')
    .run(json(item),item.version,owner,item.briefId,row.version);
  requireThat(saved.changes===1,'需求对话已更新，请重新打开');
  return item;
}
module.exports={localBrief};
