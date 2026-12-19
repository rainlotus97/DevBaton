'use strict';
const {promptHistory,summarizeTokens}=require('./context.cjs');
const {revisionFor}=require('./protocol.cjs');

// The service owns one project's DB. Never send prompts, file names or raw
// event bodies to the chart. Read attempts, not repeated evidence snapshots.
function ownerFor(config){return revisionFor([config.project,config.repo,config.platform])}
function init(db,config){
  db.exec('CREATE TABLE IF NOT EXISTS assistant_usage(at TEXT, provider TEXT, model TEXT, promptBytes INTEGER, input INTEGER, output INTEGER, cacheRead INTEGER)');
  const columns=db.prepare('PRAGMA table_info(assistant_usage)').all();
  for(const [key,type] of Object.entries({cacheWrite:'INTEGER',owner:'TEXT',role:'TEXT',modelSource:'TEXT',receipt:'TEXT'})){
    if(!columns.some(col=>col.name===key))db.exec('ALTER TABLE assistant_usage ADD COLUMN '+key+' '+type);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS desktop_usage_once ON assistant_usage(owner,receipt) WHERE receipt IS NOT NULL');
  if(config)db.prepare('UPDATE assistant_usage SET owner=? WHERE owner IS NULL').run(ownerFor(config));
}
// Persist routing and counters only, including failed and interrupted turns.
// A fallback receipt includes the final attempt: never add its parent twice.
function record(db,config,role,ctx){
  const rows=ctx.modelAttempts?.some(a=>a.promptBytes!=null)?ctx.modelAttempts:[ctx];
  const at=new Date().toISOString();
  const insert=db.prepare('INSERT INTO assistant_usage(at,provider,model,promptBytes,input,output,cacheRead,cacheWrite,owner,role,modelSource) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  for(const row of rows){
    const t=summarizeTokens([row]).total;
    insert.run(at,row.provider||'unknown',row.model||null,row.promptBytes??null,t.hasUsage?t.input:null,
      t.hasUsage?t.output:null,t.hasUsage?t.cacheRead:null,t.hasUsage?t.cacheWrite:null,ownerFor(config),role,row.modelSource||null);
  }
  return summarizeTokens(rows).total;
}
// Native desktop events have no CLI job ID. Their opaque idempotency key
// survives reconnects and process restarts. Never persist chat identifiers.
function desktopReceipt(db,config,{host,role,receipt,usage}){
  const {requireThat}=require('./protocol.cjs');
  const {desktopContext}=require('./usage.cjs');
  requireThat(['dsh','codex'].includes(host)&&['developer','desktop','planner'].includes(role)&&
    /^[a-f0-9]{64}$/.test(receipt),'无效的桌面计量来源');
  const {tokens:t,model}=desktopContext(usage);
  requireThat(t&&t.input+t.output>0,'缺少本次桌面计数');
  const info=db.prepare(`INSERT INTO assistant_usage(at,provider,model,input,output,cacheRead,cacheWrite,owner,role,receipt)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(new Date().toISOString(),host+'-desktop',model||null,
      t.input,t.output,t.cacheRead??0,t.cacheWrite??0,ownerFor(config),role,receipt);
  return {recorded:info.changes===1};
}
function ledger(){
  const buckets=new Map(),models=new Map(),stages=new Map();
  const empty=()=>({input:0,output:0,cacheRead:0,cacheWrite:0,total:0,attempts:0,unknownAttempts:0});
  const total=empty();
  function bucket(map,key){
    if(!map.has(key))map.set(key,empty());
    return map.get(key);
  }
  function add(context,when){
    const time=new Date(when);
    const date=!when||isNaN(time)?'undated':[time.getFullYear(),String(time.getMonth()+1).padStart(2,'0'),String(time.getDate()).padStart(2,'0')].join('-');
    const day=bucket(buckets,date);
    day.stages??={};
    const role=['assistant','planner','developer','qa','review','desktop'].includes(context.role)?context.role:'other';
    const provider=context.desktopHost?context.desktopHost+'-desktop':context.provider||context.agent||'unknown';
    const model=[provider,context.model].filter(Boolean).join(' · ');
    const row=summarizeTokens([context]).total;
    const stage=bucket(stages,role);
    stage.models??=Object.create(null);
    for(const b of [total,day,day.stages[role]??=empty(),stage,stage.models[model]??=empty(),bucket(models,model)]){
      for(const key of ['input','output','cacheRead','cacheWrite','total','attempts','unknownAttempts'])b[key]+=row[key];
      if(context.modelSource==='default')b.defaultModelCalls=(b.defaultModelCalls||0)+1;
    }
  }
  return {add,report:()=>({total,days:Object.fromEntries(buckets),models:Object.fromEntries(models),stages:Object.fromEntries(stages)})};
}
function projectUsage(db,config){
  const {add,report}=ledger();
  const events=new Map();
  for(const {at,key} of db.prepare("SELECT at,json_extract(data,'$.key') AS key FROM events WHERE kind='ATTEMPT_FINISHED'").iterate()){
    if(key)events.set(key,at);
  }
  // Project only the fields needed for counting. Iterate rather than
  // retaining every report and screenshot index in memory.
  for(const row of db.prepare("SELECT json_extract(data,'$.units') units,json_extract(data,'$.stageAttempts') stages FROM runs WHERE json_extract(data,'$.project')=?").iterate(config.project)){
    const run={units:JSON.parse(row.units),stageAttempts:JSON.parse(row.stages)};
    for(const a of promptHistory(run))add(a,a.at||events.get(a.jobId));
  }
  const owner=ownerFor(config);
  for(const {usage,at,agent} of db.prepare(`SELECT json_extract(m.value,'$.usage') usage,json_extract(m.value,'$.at') at,
    json_extract(m.value,'$.agent') agent FROM planning p,json_each(p.body,'$.messages') m
    WHERE p.owner=? AND json_extract(m.value,'$.role')='agent'`).iterate(owner)){
    const ctx=JSON.parse(usage);
    if(!ctx?.logged)add({...ctx,agent,provider:ctx?.provider||(agent==='desktop'?'desktop':undefined),role:'planner'},at);
  }
  for(const row of db.prepare('SELECT * FROM assistant_usage WHERE owner=?').iterate(owner)){
    // assistant_usage stores normalized input (including cache) for all providers.
    add({role:row.role||'assistant',provider:row.provider,model:row.model,modelSource:row.modelSource,normalized:true,
      tokens:row.input==null||row.output==null?undefined:row},row.at);
  }
  return report();
}
module.exports={desktopReceipt,projectUsage,ledger,init,record,ownerFor};
