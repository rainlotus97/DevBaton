'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {run}=require('../delivery/verify/endurance.cjs');
test('real browser catches a dropped save after a healthy round and stops at first failure',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'baton-soak-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const repo=path.join(root,'repo');
  fs.mkdirSync(repo);
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8'});
  git('init','-q');
  const source=fs.readFileSync(require.resolve('../delivery/examples/demo/host.cjs'),'utf8')
    .replace('let revision = 1;', 'let revision = 1, writes = 0;')
    .replace('mode = update.mode;', 'if(++writes===1)mode = update.mode;');
  fs.writeFileSync(path.join(repo,'host.cjs'),source);
  fs.copyFileSync(require.resolve('../delivery/examples/demo/delivery-options.json'),path.join(repo,'delivery-options.json'));
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgSign=false','commit','-qm','mutant');
  const suite=structuredClone(require('../delivery/examples/demo/page-cases.json'));
  suite.cases.length=1;
  suite.cases[0].steps.unshift({action:'response',method:'PATCH',path:'/fixture/reset',body:{mode:'off',revision:1},status:200},{action:'reload'});
  const config={repo,platform:'web',checks:{functional:{mode:'web',origin:'http://127.0.0.1:0',start:['node','host.cjs','{port}'],stepTimeoutMs:1600}}};
  const result=await run(config,suite,4,path.join(root,'logs'),AbortSignal.timeout(90000));
  const report=JSON.parse(fs.readFileSync(result.report));
  assert.equal(result.status,'FAIL',report.reason);
  assert.equal(result.completed,2);
  assert.equal(report.firstFailure.before[0].status,'PASS');
  assert.ok(report.firstFailure.current[0].trace);
  assert.ok(report.firstFailure.current[0].frames.length);
  assert.equal(report.modelCalls,0);
});
test('heap warning requires sustained growth across five observations',()=>{
  const {trend}=require('../delivery/verify/endurance.cjs');
  assert.ok(trend([1,2,3,4,5].map(n=>n*10000000)));
  assert.equal(trend([1,2,3,2,60000000]),false);
  assert.equal(trend([1,2,3,undefined,60000000]),false);
});
