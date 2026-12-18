'use strict';

// Local verification for an already installed, signed ArkUI entry HAP.
// No install, permission changes, upload or writes to the workflow database.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { hash, artifacts, requireThat } = require('../protocol.cjs');
const { runCases, validateNative } = require('../uitest.cjs');
const { checkedTrace } = require('../blackbox.cjs');

const {deviceProfile} = require('./arkui-device.cjs');
function validate(config) {
  deviceProfile(config);
  const { bundle, ability, hap, cases, module = 'entry', screenshots = 'checkpoints' } = config;
  requireThat([bundle,ability,module].every(s => typeof s === 'string' && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*$/.test(s)), '应用、模块或 Ability 标识无效');
  requireThat(typeof hap === 'string' && hap.endsWith('.hap'), '请指定本地签名 HAP');
  requireThat(['checkpoints','all'].includes(screenshots), '截图策略无效');
  requireThat(Array.isArray(cases) && cases.length && cases.length <= 100 &&
    new Set(cases.map(c=>c.id)).size === cases.length, '需要 1 到 100 条唯一用例');
  for (const c of cases) {
    requireThat(typeof c.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(c.id), '用例 ID 无效');
    validateNative(c);
    requireThat(c.steps.some(s => /^(text|value|enabled|checked|selected|assertText|assertValue|assertEnabled|assertChecked|assertSelected)$/.test(s.action)),
      c.id + ' 需有业务状态断言，仅检查可见性不足');
  }
}

function pickTarget(list, requested) {
  const targets = list.trim().split(/\s+/).filter(t=>/^[a-z0-9][a-z0-9.:_-]*$/i.test(t));
  const target = requested || (targets.length === 1 && targets[0]);
  requireThat(target && targets.includes(target), '未连接指定设备或存在多个设备，请用 HDC_TARGET 指定');
  return target;
}

function hdc(...args) {
  return execFileSync('hdc',args,{encoding:'utf8', windowsHide:true, timeout:30000, maxBuffer:8*1024*1024});
}

function verifyInstalled(target, config, expected, tmp) {
  const remote = '/data/app/el1/bundle/public/' + config.bundle + '/' + (config.module || 'entry') + '.hap';
  const local = path.join(tmp, 'installed.hap');
  try {
    try { hdc('-t',target,'file','recv',remote,local); }
    catch { throw Error(deviceProfile(config).name + ' 无法读回安装包，请使用受信构建安装流程核验用户签名的 HAP'); }
    requireThat(fs.existsSync(local), '无法核对已安装 HAP，请通过受信构建安装流程验证候选');
    requireThat(hash(fs.readFileSync(local)) === expected, '设备 HAP 与本地签名包不一致');
  } finally { fs.rmSync(local,{force:true}); }
}

async function run(file, execute = false) {
  const config = JSON.parse(fs.readFileSync(file,'utf8'));
  validate(config);
  const candidateSha = hash(fs.readFileSync(path.resolve(path.dirname(file),config.hap)));
  const target = pickTarget(hdc('list','targets'),process.env.HDC_TARGET);
  const lock = path.join(os.tmpdir(),'devbaton-board-'+hash(target).slice(0,20));
  try { fs.mkdirSync(lock,{mode:0o700}); }
  catch (e) { if (e.code === 'EEXIST') throw Error('已有验收进程持有设备锁'); throw e; }
  try {
    verifyInstalled(target,config,candidateSha,lock);
    const base = { system:deviceProfile(config).system, verification:"installed_sha256", candidateSha, bundle:config.bundle, ability:config.ability,
      caseCount:config.cases.length, suiteSha:hash(JSON.stringify(config.cases)) };
    if (!execute) return {...base, status:'NOT_RUN', preflight:'PASS'};
    const root = path.resolve('output','board');
    fs.mkdirSync(root,{recursive:true});
    const dir = fs.mkdtempSync(path.join(root,'run-'));
    console.log(dir);
    const store = artifacts(path.join(dir,'artifacts'));
    const context = {candidateSha, signal:AbortSignal.timeout(300000),
      evidence:{screenshots:config.screenshots || 'checkpoints',screenshotUnavailable:'allow_verified_controls'}};
    const write = value => fs.writeFileSync(path.join(dir,'results.json'),JSON.stringify({...base,...value},null,2));
    let evidence = {};
    write({status:'NOT_RUN'});
    try {
      const started = hdc('-t',target,'shell','aa','start','-a',config.ability,'-b',config.bundle);
      requireThat(/\bsuccess(?:ful(?:ly)?)?\b/i.test(started) && !/fail|error/i.test(started), '启动应用未得到确认');
      const result = await runCases(target,config.bundle,config.ability,config.cases,context,dir,store);
      evidence = { cases:result.cases };
      for (const [i,row] of result.cases.entries()) {
        if (row.status === 'PASS') checkedTrace(config.cases[i],row,'arkui',store,candidateSha);
        const trace = row.trace && JSON.parse(store.get(row.trace));
        if (trace) fs.writeFileSync(path.join(dir,row.id+'.json'),JSON.stringify(trace,null,2));
        if (row.log) fs.writeFileSync(path.join(dir,row.id+'.log'),store.get(row.log));
        row.frames?.forEach((ref,index)=>fs.writeFileSync(path.join(dir,row.id+'-'+index+'.png'),store.get(ref)));
        console.log(row.id,row.status,row.assertions,row.capture?.status,row.summary || '');
      }
      verifyInstalled(target,config,candidateSha,lock);
      write(result);
      return {...base,status:result.status,dir};
    } catch (e) { write({...evidence,status:'INVALID',reason:e.message}); throw e; }
  } finally { fs.rmdirSync(lock); }
}

if (require.main === module) {
  const [, , file, mode, ...extra] = process.argv;
  if (!file || extra.length || (mode && mode !== '--run')) {
    console.error('npm run verify:board -- <local.json> [--run]');
    process.exitCode=2;
  } else run(file,mode === '--run').then(result=>{
    console.log(JSON.stringify(result));
    if (mode && result.status !== 'PASS') process.exitCode=1;
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={validate,pickTarget,run};
