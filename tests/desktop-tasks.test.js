const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { once } = require('node:events');
const { tasks } = require('../delivery/desktop/tasks.cjs');

const workflow = {id:'web', info:{workspaceKey:'work-one', profile:'local'}};
const inbox = {id:'svg-abcd', info:{workspaceKey:'design-one',profile:'inbox'}};
const create = {action:'create',kind:'bug',note:'  Return 键重复提交\n  复现步骤一  ',expected:'只提交一次'};
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'uiforge-tasks-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const store = tasks(root);
  return {root,call:(args,p=workflow)=>store.call(p,args)};
}

test('UI task can start with a design alone and survive restart without compiling or calling another service', t => {
  const {call,root} = setup(t);
  const design = {id:'S-abcd123456',name:'登录表单',use:'component'};
  for (const kind of ['bug','tech']) {
    assert.throws(() => call({action:'create',kind,designs:[design]},inbox), /说明/);
  }
  const first = call({action:'create',kind:'ui',designs:[design],requestId:'ui-1'},inbox);
  assert.match(first.taskId,/^T-[a-f0-9]{10}$/);
  assert.equal(first.title,design.name);
  assert.equal(first.note,'');
  assert.equal(first.version,1);
  assert.equal(first.status,'open');
  assert.equal(first.expected,'');
  assert.deepEqual(first.designs,[design]);
  assert.deepEqual(first.history,[{action:'create',at:first.createdAt,version:1,status:'open',expected:''}]);
  assert.equal(first.createdAt,first.updatedAt);
  const same = call({action:'create',kind:'ui',designs:[{...design,name:'新名字'}],requestId:'ui-1'},inbox);
  assert.deepEqual(same,first);
  const restarted = tasks(root);
  assert.deepEqual(restarted.call(inbox,{action:'get',taskId:first.taskId}),first);
  const list = restarted.call(inbox,{action:'list',query:'登录'});
  assert.equal(list.total,1);
  assert.equal(list.items[0].designCount,1);
  assert.equal(call({action:'list',query:design.id},inbox).total,1);
  assert.equal(call({action:'list',query:'name'},inbox).total,0);
  assert.ok(!('history' in list.items[0]) && !('designs' in list.items[0]));
  assert.doesNotMatch(JSON.stringify(first),/design-one|work-one|ui-1/);
});

test('each version preserves the original report, changing acceptance criteria and explicit evidence', t => {
  const {call} = setup(t);
  const first = call({...create,requestId:'report'});
  const {taskId} = first;
  assert.equal(first.note,create.note);
  assert.equal(first.title,'Return 键重复提交');
  const update = {taskId, action:'update',version:1, status:'doing',requestId:'start'};
  const second = call(update);
  assert.equal(second.version,2);
  const third = call({action:'update',taskId,version:2,message:'修复提交 c71d',expected:'连续按键只发送 1 次'});
  assert.equal(third.status,'doing');
  assert.equal(third.history[2].message,'修复提交 c71d');
  const fourth = call({action:'update',taskId,version:3,status:'verify'});
  assert.equal(fourth.expected,third.expected);
  assert.throws(()=>call({action:'update',taskId,version:4,status:'done',message:'  '}),/处理结果|证据/);
  assert.deepEqual(call({action:'get',taskId}),fourth);
  const done = call({action:'update',taskId,version:4,status:'done',message:'复现用例已过，网络记录 1 次'});
  assert.equal(done.history[0].expected,create.expected);
  assert.equal(done.history.at(-1).message,'复现用例已过，网络记录 1 次');
  assert.deepEqual(done.history.map(e=>e.version),[1,2,3,4,5]);
  assert.deepEqual(done.history.map(e=>e.status),['open','doing','doing','verify','done']);
  assert.deepEqual(call(update),second);
  assert.deepEqual(call({...create,requestId:'report'}),first);
  assert.throws(()=>call({...update, message:'另一个更新'}),/请求编号/);
  assert.throws(()=>call({...create,requestId:'report',note:'另一件事'}),/请求编号/);
  assert.throws(()=>call({...update,requestId:'not-retry'}),/最新版本/);
  assert.deepEqual(call({action:'get',taskId}),done);
  assert.equal(done.note,create.note);
});

test('same alias with another workspace and another alias with the same workspace cannot see or update this task', t => {
  const {call} = setup(t);
  const {taskId} = call({...create,requestId:'shared'});
  for (const p of [inbox,{...workflow,id:'shop'},{...workflow,info:{workspaceKey:'replacement'}}]) {
    assert.deepEqual(call({action:'list'},p),{items:[],total:0});
    assert.throws(()=>call({action:'get',taskId},p),/没有此任务/);
    assert.throws(()=>call({action:'update',taskId,version:1,message:'修改'},p),/没有此任务/);
    assert.throws(()=>call({action:'link',taskId,version:1,draftId:'d'},p),/没有此任务/);
    assert.notEqual(call({...create,requestId:'shared'},p).taskId,taskId);
  }
  assert.throws(()=>call(create,{id:'missing'}),/绑定/);
  assert.equal(call({action:'list'}).total,1);
});

test('one durable draft link is allowed per task and only the internal link action can assign it', t => {
  const {call} = setup(t);
  const a = call(create);
  const b = call({action:'create',kind:'tech',note:'拆分构建阶段'});
  const link = {action:'link',taskId:a.taskId,version:1,draftId:'sample-draft'};
  assert.throws(()=>call({...link,version:2}),/最新版本/);
  const linked = call({...link,requestId:'draft-1'});
  assert.equal(linked.draftId,link.draftId);
  assert.equal(linked.status,'open');
  assert.equal(linked.version,2);
  assert.equal(linked.history[1].draftId,link.draftId);
  assert.deepEqual(call(link),linked);
  assert.deepEqual(call({...link,version:2}),linked);
  assert.throws(()=>call({...link,draftId:'another',version:2}),/已关联/);
  assert.throws(()=>call({...link,taskId:b.taskId}),/已关联/);
  const updated = call({action:'update',taskId:a.taskId,version:2,message:'后续讨论'});
  assert.equal(updated.draftId,link.draftId);
  assert.deepEqual(call({...link,requestId:'draft-1'}),linked);
  assert.deepEqual(call({action:'get',taskId:a.taskId}),updated);
  assert.equal(call({action:'list',query:'sample-draft'}).items[0].draftId,link.draftId);
});

test('list searches by literal text, reports total before limit and orders by most recent event', t => {
  const {call} = setup(t);
  assert.deepEqual(call({action:'list'}),{items:[],total:0});
  const one = call(create);
  const two = call({...create,kind:'tech',note:'排查 CPU 80% 使用率'});
  assert.equal(call({action:'list',query:'%'}).items[0].taskId,two.taskId);
  assert.equal(call({action:'list',query:'%'}).total,1);
  assert.equal(call({action:'list',query:'cpu'}).total,1);
  assert.equal(call({action:'list',query:'return'}).total,1);
  assert.equal(call({action:'list',query:one.taskId}).total,1);
  assert.equal(call({action:'list',query:'只提交'}).total,2);
  const updated = call({action:'update',taskId:one.taskId,version:1,status:'doing'});
  const list = call({action:'list',limit:1});
  assert.equal(list.total,2);
  assert.equal(list.items.length,1);
  assert.equal(list.items[0].taskId,updated.taskId);
  assert.equal(list.items[0].version,updated.version);
  assert.equal(call({action:'list',status:'open'}).total,1);
  assert.equal(call({action:'list',status:'verify'}).total,0);
});

test('invalid requests cannot erase original input, override links or bypass optimistic versions', t => {
  const {call} = setup(t);
  const first = call(create);
  const update = {action:'update',taskId:first.taskId,version:1,message:'记录'};
  for (const version of [undefined,null,0,-1,1.2,'1',Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>call({...update,version}),/版本/);
    assert.throws(()=>call({action:'link',taskId:first.taskId,version,draftId:'doc'}),/版本/);
  }
  for (const field of ['note','draftId','kind','designs','history','title','projectId']) {
    assert.throws(()=>call({...update,[field]:'overwrite'}),/字段/);
  }
  for (const args of [{...create,kind:'other'},{...create,note:'  '},{...create,requestId:''},
    {...create,designs:[{id:'S-1'},{id:'S-1'}]},{...create,designs:[{id:'S-1',use:'other'}]},
    {...create,note:'a'.repeat(64001)},{...update,status:'closed'},{...update,message:''},
    {...update,expected:null},{action:'list',limit:0},{action:'list',limit:101},{action:'list',status:'x'}]) {
    assert.throws(()=>call(args));
  }
  assert.deepEqual(call({action:'get',taskId:first.taskId}),first);
  assert.equal(call({action:'list'}).total,1);
});

test('independent SQLite connections serialize duplicate create requests and competing edits', async t => {
  const {call,root} = setup(t);
  const invoke = async args => {
    const worker = new Worker(`
      const {parentPort,workerData:d} = require('node:worker_threads');
      try { parentPort.postMessage(require(d.module).tasks(d.root).call(d.project,d.args)); }
      catch (error) { parentPort.postMessage({error:error.message}); }
    `, {eval:true,workerData:{root,args,project:workflow,module:require.resolve('../delivery/desktop/tasks.cjs')}});
    const [result] = await once(worker,'message');
    return result;
  };
  const [first,duplicate] = await Promise.all([1,2].map(()=>invoke({...create,requestId:'same'})));
  assert.ok(first.taskId,first.error);
  assert.deepEqual(first,duplicate);
  const {taskId} = first;
  const results = await Promise.all(['A','B'].map(message=>invoke({action:'update',taskId,version:1,message})));
  assert.equal(results.filter(r=>r.version===2).length,1);
  assert.match(results.find(r=>r.error).error,/最新版本/);
  assert.equal(call({action:'get',taskId}).history.length,2);
  assert.equal(call({action:'list'}).total,1);
});
