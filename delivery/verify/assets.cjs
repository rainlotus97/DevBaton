'use strict';
const { revisionFor, id, isRecord, requireThat, SHA } = require('../protocol.cjs');
const { normalized, controls, isBlackbox } = require('../blackbox.cjs');
const { parseCases } = require('../page-cases.cjs');

const version = 'uiforge/page-cases/v1';
const limit = 512 * 1024;
const size = value => Buffer.byteLength(JSON.stringify(value));
const metadata = ['sr','title','precondition','priority','stepsText','type','category','verifyMode'];

function compile(suite,platform) {
  requireThat(isRecord(suite) && suite.version === version && (suite.platform || 'web') === platform &&
    Array.isArray(suite.cases) && suite.cases.length && size(suite) <= limit, '需要与平台一致的 v1 用例库，最大 512 KiB');
  const cases = parseCases(Buffer.from(JSON.stringify(suite)),platform);
  for (const [i,row] of cases.entries()) {
    const source = suite.cases[i];
    for (const name of metadata) if (typeof source[name] === 'string') row[name] = source[name];
  }
  requireThat(size({version,platform,cases}) <= limit, '展开后的用例库不能超过 512 KiB');
  return cases;
}

function audit(row) {
  const {steps} = normalized(row);
  const warnings = [];
  const add = (code, message, step) => warnings.push({code,message,step});
  for (const client of new Set(steps.map(s=>s.client || 'main'))) {
    const onClient = s => (s.client || 'main') === client;
    const mutation = steps.findLastIndex(s => onClient(s) &&
      (['click','select','fill'].includes(s.action) || s.method === 'PATCH'));
    if (mutation < 0) {
      const observed = steps.filter(s => onClient(s) && controls.includes(s.action));
      if (observed.length && observed.every(s => s.action === 'visible')) {
        add('VISIBILITY_ONLY','仅检查了控件可见性。若预期包含业务结果，请核对文字、值或选中状态。',steps.findIndex(s=>s===observed[0])+1);
      }
      continue;
    }
    const after = steps.slice(mutation+1).filter(onClient);
    if (!after.some(s => controls.includes(s.action) && s.action !== 'visible')) {
      add('VISIBILITY_ONLY','操作后只验证可见性，无法证明业务状态变化。建议核对实际文字、值或选中状态。',mutation+1);
    }
    const last = steps.findLastIndex(s => onClient(s) && ['reload','relaunch'].includes(s.action));
    if (/持久|重启|刷新后|重新打开|重新进入|persist|after reload/i.test(row.expected) &&
        (last <= mutation || !steps.slice(last+1).some(s => onClient(s) && controls.includes(s.action) && s.action !== 'visible'))) {
      add('PERSISTENCE','预期包含持久化，请在操作后刷新或重启，再核对保存的值。',mutation+1);
    }
  }
  // A successful response on a different request cannot prove the expected failure.
  for (const match of String(row.expected).matchAll(/\bHTTP\s*([1-5]\d\d)\b/gi)) {
    if (!steps.some(s => s.action === 'response' && s.status === Number(match[1])) &&
        !warnings.some(w => w.code==='HTTP_STATUS' && w.message.includes(match[1]))) {
      add('HTTP_STATUS','预期中的 HTTP '+match[1]+' 缺少对应的响应状态断言。');
    }
  }
  for (const code of new Set(String(row.expected).match(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]{1,63}\b/g)?.slice(0,10))) {
    if (!steps.some(s => (s.action === 'text' || s.action === 'response') && String(s.value).split(/[^A-Za-z0-9_]+/).includes(code))) {
      add('ERROR_CODE','预期中的 ' + code + ' 没有对应的文字或响应值断言。');
    }
  }
  return {id:row.id,assertions:steps.filter(s=>controls.includes(s.action)).length,warnings};
}

function manage(db,config,args,run) {
  const {project,platform} = config;
  const {action='summary'} = args;
  const describe = cases => ({suite:{version,platform,cases},audit:cases.map(audit),coverage:require('./coverage.cjs').coverage(cases)});
  if (action === 'inspect') return describe(compile(args.suite,platform));
  db.exec('CREATE TABLE IF NOT EXISTS test_assets (project TEXT, platform TEXT, revision INTEGER, data TEXT, PRIMARY KEY(project,platform))');
  db.exec('CREATE TABLE IF NOT EXISTS test_import_undo (project TEXT, platform TEXT, revision INTEGER, data TEXT, PRIMARY KEY(project,platform))');
  const undo=()=>db.prepare('SELECT revision,data FROM test_import_undo WHERE project=? AND platform=?').get(project,platform);
  const read = () => db.prepare('SELECT revision,data FROM test_assets WHERE project=? AND platform=?').get(project,platform);
  const current = read();
  const revision = current?.revision ?? 0;
  const cases = current ? JSON.parse(current.data) : [];
  const runnable = Boolean(config.repo && config.v3?.testing?.functional?.enabled !== false && isBlackbox(config.checks?.functional,platform));
  if (action === 'summary') {
    const offset = args.offset ?? 0;
    requireThat(Number.isSafeInteger(offset) && offset>=0,'无效的分页位置');
    const items = cases.slice(offset,offset+25).map(row=>({
      id:row.id, steps:row.steps.length, warnings:audit(row).warnings.map(w=>w.code)
    }));
    return {revision,runnable,platform,total:cases.length,items,next:offset+25<cases.length?offset+25:null};
  }
  const list = () => ({revision,runnable,canUndo:undo()?.revision===revision,...describe(cases)});
  if (action === 'list') return list();
  requireThat(args.revision === revision,'项目用例已变化，请重新打开后核对');
  const ids = args.ids;
  if(action==='undo_import'){
    const backup=undo();
    requireThat(backup?.revision===revision,'没有可撤回的导入');
    cases.splice(0,cases.length,...JSON.parse(backup.data));
  }else if (action === 'save') {
    const incoming = compile(args.suite,platform);
    const byId = new Map(cases.map(row=>[row.id,row]));
    for (const row of incoming) {
      requireThat(!byId.has(row.id) || args.replace === true,'存在同名用例，请确认替换 · ' + row.id);
      byId.set(row.id,row);
    }
    const merged = [...byId.values()];
    if(revisionFor(merged)===revisionFor(cases))return {...list(),unchanged:true};
    compile({version,platform,cases:merged},platform);
    cases.splice(0,cases.length,...merged);
  } else {
    requireThat(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length,'请选择不重复的用例');
    const byId = new Map(cases.map(row=>[row.id,row]));
    requireThat(ids.every(key=>byId.has(key)), '找不到所选用例');
    if (action === 'read') return describe(ids.map(key=>byId.get(key)));
    if (action === 'run') {
      requireThat(runnable && SHA.test(args.baseSha || ''),'请接入功能执行器并核对当前提交');
      const selected = compile({version,platform,cases:ids.map(key=>byId.get(key))},platform);
      return run(selected,args.baseSha,revision,()=>requireThat(read()?.revision === revision,'项目用例已变化，请重新核对'))
        .then(({id,phase,round,testOnly,requiredChecks,draftId})=>({id,phase,round,testOnly,requiredChecks,draftId}));
    }
    requireThat(action === 'remove','不支持的项目用例操作');
    ids.forEach(key=>byId.delete(key));
    cases.splice(0,cases.length,...byId.values());
  }
  db.exec('SAVEPOINT import_cases');
  try{
    const result = db.prepare(`INSERT INTO test_assets VALUES(?,?,?,?)
      ON CONFLICT(project,platform) DO UPDATE SET revision=excluded.revision,data=excluded.data WHERE revision=?`)
      .run(project,platform,revision+1,JSON.stringify(cases),revision);
    requireThat(result.changes === 1,'项目用例已变化，请重新打开后核对');
    db.prepare('DELETE FROM test_import_undo WHERE project=? AND platform=?').run(project,platform);
    if(action==='save')db.prepare('INSERT INTO test_import_undo VALUES(?,?,?,?)').run(project,platform,revision+1,current?.data||'[]');
    db.exec('RELEASE import_cases');
  }catch(error){
    db.exec('ROLLBACK TO import_cases; RELEASE import_cases');
    throw error;
  }
  return {...list(),revision:revision+1,canUndo:action==='save'};
}

module.exports = {manage,compile,audit};
