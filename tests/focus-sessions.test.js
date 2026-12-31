'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {openSessions}=require('../delivery/studio/sessions.cjs');

function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'db-focus-')), repo=path.join(dir,'目录 A'),state=path.join(dir,'state');
  fs.mkdirSync(repo);
  const all=new Set();
  const open=(project='A',options={})=>{
    const db=openSessions({repo,state,project,...options}); all.add(db);return db;
  };
  t.after(()=>{for(const db of all)db.close();fs.rmSync(dir,{force:true,recursive:true});});
  const db=open(),s=db.create({title:'需求',engine:'codex'});
  return {db,s,dir,repo,state,open};
}

test('C07 草稿重开、项目隔离、版本冲突和迟到回复',t=>{
  const {db,s,open,repo}=setup(t);
  const a=db.save(s.id,{version:s.version,draft:'保留任务筛选'});
  assert.throws(()=>open().save(s.id,{version:s.version,draft:'覆盖'}),/版本/);
  db.close();const again=open();assert.equal(again.get(s.id).draft,'保留任务筛选');
  const turn=again.begin(s.id,{version:a.version});
  assert.equal(turn.text,'保留任务筛选');
  assert.throws(()=>again.begin(s.id,{version:a.version}),/版本|运行/);
  const b=open('B');assert.deepEqual(b.list(),[]);
  assert.throws(()=>b.finish(s.id,{turnId:turn.turnId,thread:'x',text:'late'}),/会话/);
  assert.deepEqual(open('A',{repo:path.dirname(repo)}).list(),[]);
  const failed=again.fail(s.id,{turnId:turn.turnId,error:'连接失败'});
  assert.equal(failed.draft,a.draft);
  const retry=again.begin(s.id,{version:failed.version});
  assert.throws(()=>again.finish(s.id,{turnId:turn.turnId,thread:'x',text:'迟到'}),/过期/);
  assert.equal(again.finish(s.id,{turnId:retry.turnId,thread:'ok',text:'完成'}).messages.length,2);
});
test('C08 原始目录、软链越界，发送前文件替换均拒绝',t=>{
  const {db,s,repo,dir}=setup(t);
  const outside=path.join(dir,'test.txt');fs.writeFileSync(outside,'不应复制');
  assert.throws(()=>db.attach(s.id,{version:s.version,path:outside}),/拒绝访问/);
  if(process.platform!=='win32'){
    fs.symlinkSync(outside,path.join(repo,'link.txt'));
    assert.throws(()=>db.attach(s.id,{version:s.version,path:'link.txt'}),/拒绝访问/);
  }
  assert.deepEqual(db.get(s.id).files,[]);
  fs.writeFileSync(path.join(repo,'a.txt'),'test');
  const a=db.attach(s.id,{version:s.version,path:'a.txt'});fs.writeFileSync(path.join(repo,'a.txt'),'other');
  assert.throws(()=>db.begin(s.id,{version:a.version}),/变更/);
  assert.equal(db.get(s.id).status,'idle');
  assert.equal(db.get(s.id).messages.length,0);
});
test('C09 图片只在首次写入，发送文件引用并可复用，预览按当前会话隔离',t=>{
  const {db,s,open}=setup(t);
  const png=Buffer.from('89504e470d0a1a0a','hex');
  const a=db.attach(s.id,{version:s.version,bytes:png,name:'设计稿.png'});
  const other=db.create({engine:'agy'});
  assert.throws(()=>db.preview(other.id,a.files[0].id),/附件/);
  assert.throws(()=>db.attach(s.id,{version:a.version,bytes:png,name:'../escape.png'}),/文件名/);
  const turn=db.begin(s.id,{version:a.version});
  assert.equal(turn.files.length,1);
  assert.equal('bytes' in turn.files[0],false);
  assert.deepEqual(fs.readFileSync(turn.files[0].path),png);
  assert.equal(JSON.stringify(turn).includes(png.toString('base64')),false);
  const done=db.finish(s.id,{turnId:turn.turnId,thread:'S28',text:'好'});
  assert.equal(done.messages[0].files[0].name,'设计稿.png');
  assert.equal(done.files.length,0);
  assert.deepEqual(open().preview(s.id,a.files[0].id).bytes,png);
  const b=db.save(s.id,{version:done.version,fileIds:[a.files[0].id,a.files[0].id]});
  const c=db.attach(s.id,{version:b.version,name:'设计稿.png',bytes:Buffer.from('not an image')});
  assert.notEqual(c.files[0].id,c.files[1].id);
  assert.notEqual(c.files[0].mime,c.files[1].mime);
  const d=db.save(s.id,{version:c.version,fileIds:[a.files[0].id]});
  assert.throws(()=>db.preview(s.id,c.files[1].id),/附件/);
  assert.equal(d.files.length,1);
});
test('100 轮增量会话不发送历史，由执行器核对线程，拒绝将密钥和内联图片写入日志',t=>{
  const {db,s}=setup(t);
  let saved=s;
  for(let i=0;i<100;i++){
    const draft=db.save(s.id,{version:saved.version,draft:'问题'+i});
    const turn=db.begin(s.id,{version:draft.version});
    assert.equal(turn.text,'问题'+i);assert.equal('messages' in turn,false);assert.equal('history' in turn,false);
    if(i){
      assert.equal(turn.thread,'S28');
      assert.throws(()=>db.finish(s.id,{turnId:turn.turnId,thread:'new',text:'断线'}),/线程/);
    }
    saved=db.finish(s.id,{turnId:turn.turnId,thread:'S28',text:'答复'+i,summary:'已完成 '+i});
  }
  assert.equal(saved.messages.at(-1).seq,200);
  assert.equal(saved.summary,'已完成 99');
  assert.throws(()=>db.save(s.id,{version:saved.version,draft:'data:image/png;base64,AAA='}),/附件/);
  assert.throws(()=>db.save(s.id,{version:saved.version,draft:'api_key=sk-demo123456789012345678901'}),/密钥/);
});
test('正在运行的请求可取消，进程丢失时保留输入且不重放',t=>{
  const {s,db,repo,state,open}=setup(t);
  const drafted=db.save(s.id,{version:s.version,draft:'保留我'});
  const turn=db.begin(s.id,{version:drafted.version});
  const other=open();const running=other.get(s.id);
  assert.equal(running.status,'running');
  const cancelled=other.cancel(s.id,{version:running.version});
  assert.equal(cancelled.draft,'保留我');
  assert.throws(()=>db.finish(s.id,{turnId:turn.turnId,thread:'unexpected',text:'late'}),/过期/);
  const worker=require('node:child_process').spawnSync(process.execPath,['-e',`
    const s=require('./delivery/studio/sessions.cjs').openSessions(JSON.parse(process.argv[1]));
    s.begin(process.argv[2],{version:Number(process.argv[3])});
    s.close();
  `,JSON.stringify({project:'A',repo,state}),s.id,String(cancelled.version)]);
  assert.equal(worker.status,0,String(worker.stderr));
  const restored=open().get(s.id);
  assert.equal(restored.status,'failed');
  assert.equal(restored.draft,'保留我');
  assert.deepEqual(restored.messages,[]);
});

test('C08 重新关联时立即拦截失效、越界的曾授权文件，不泄露路径',t=>{
  const {db,s,repo,dir}=setup(t);
  const file=path.join(repo,'plan.txt');
  fs.writeFileSync(file,'原始');
  const a=db.attach(s.id,{version:s.version,path:'plan.txt'});
  const turn=db.begin(s.id,{version:a.version});
  const done=db.finish(s.id,{turnId:turn.turnId,thread:'S28',text:'已查看'});
  const reuse=()=>db.save(s.id,{version:done.version,fileIds:[a.files[0].id]});
  const moved=path.join(dir,'removed.txt');
  fs.renameSync(file,moved);
  assert.throws(reuse,e=>e.message.includes('拒绝访问')&&!e.message.includes(dir));
  if(process.platform!=='win32'){
    fs.symlinkSync(moved,file);
    assert.throws(reuse,/拒绝访问/);
    fs.unlinkSync(file);
  }
  fs.writeFileSync(file,'替换');
  assert.throws(reuse,/变更/);
  const blocked=db.get(s.id);
  assert.equal(blocked.version,done.version);
  assert.deepEqual(blocked.files,[]);
  assert.throws(()=>db.begin(s.id,{version:blocked.version}),/输入或附件/);
  fs.writeFileSync(file,'原始');
  assert.equal(reuse().files.length,1);
});

test('C07-1/2 重启后十轮提出变更可追溯，未决冲突、跨项目及过期资料阻断派发',t=>{
  let {db,s,open,repo}=setup(t);
  const source=path.join(repo,'初稿.txt');
  fs.writeFileSync(source,'图纸');
  s=db.attach(s.id,{version:s.version,path:'初稿.txt'});
  function turn(text){
    s=db.save(s.id,{version:s.version,draft:text});
    const next=db.begin(s.id,{version:s.version});
    assert.equal(next.text,text);
    s=db.finish(s.id,{turnId:next.turnId,text:'建议'+next.round,thread:'stay'});
  }
  turn('资料仅限本机');turn('使用旧版');turn('冲突：是否联网');turn('增加指引');
  turn('替换第2轮：统一新版');
  db.close();db=open();
  assert.deepEqual(db.scope(s.id).pending,[3]);
  assert.throws(()=>db.prepare(s.id,s.version),/未决冲突/);
  turn('解决冲突第3轮：不联网');turn('添加标志');turn('撤回第7轮');turn('确认：使用默认名称');turn('验收：无滚动条');
  const input=db.prepare(s.id,s.version);
  assert.deepEqual(input,db.prepare(s.id,s.version));
  assert.match(input.note,/资料仅限本机[\s\S]*第 5 轮 统一新版[\s\S]*第 10 轮 验收[\s\S]*初稿.txt/);
  assert.doesNotMatch(input.note,/使用旧版|添加标志|建议2/);
  assert.throws(()=>open('B').prepare(s.id,s.version),/会话/);
  fs.writeFileSync(source,'已修改');
  assert.throws(()=>db.prepare(s.id,s.version),/变更/);
});
