const test=require('node:test');
const assert=require('node:assert/strict');
const {checkUpdate}=require('../scripts/check-update.cjs');
function simulate({branch='dev',dirty=false,tip='b',behind=false,ahead=false}={}){
  const commands=[];
  const result=checkUpdate((exe,args,opts)=>{
    assert.equal(exe,'git');
    assert.equal(opts.env.GIT_TERMINAL_PROMPT,'0');
    commands.push(args[0]);
    const ok=stdout=>({status:0,stdout});
    const fail={status:1};
    switch(args[0]){
      case 'rev-parse':return ok('a'.repeat(40));
      case 'status':return ok(dirty?' M file':'');
      case 'symbolic-ref':return ok(branch);
      case '-c':
        assert.deepEqual(args.slice(-4),['ls-remote','--exit-code','https://github.com/rainlotus97/DevBaton.git','refs/heads/dev']);
        return tip?ok(tip.repeat(40)+'\trefs/heads/dev'):fail;
      case 'merge-base':return (args[2].startsWith('a')?behind:ahead)?ok(''):fail;
      default:throw Error('unexpected git action');
    }
  });
  assert.ok(commands.length<=6);
  return result;
}
test('checking updates never writes a checkout, never claims unknown history is safe to install',()=>{
  assert.match(simulate({tip:''}),/离线/);
  assert.match(simulate({tip:'a'}),/一致/);
  assert.match(simulate({ahead:true}),/保留本地/);
  assert.match(simulate({behind:true}),/可快进/);
  assert.match(simulate({behind:true,dirty:true}),/不会自动覆盖/);
  assert.match(simulate({behind:true,branch:'topic'}),/不会自动覆盖/);
  assert.match(simulate(),/核对分支历史/);
});
test('dedicated install preflights, fast-forwards and rolls back without replacing user state',t=>{
  const {update}=require('../scripts/update.cjs');
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'baton-update-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'remote'),dir=path.join(root,'install');
  const git=(cwd,...args)=>require('node:child_process').execFileSync('git',args,{cwd,stdio:'pipe'}).toString().trim();
  git(root,'init','-b','dev',source);
  fs.writeFileSync(path.join(source,'.gitignore'),'node_modules/\nweb/dist/\nstate/\n');
  fs.mkdirSync(path.join(source,'web'));
  function commit(value){
    fs.writeFileSync(path.join(source,'web','entry'),value);
    git(source,'add','.');
    git(source,'-c','user.name=Pilot','-c','user.email=pilot@example.org','commit','-m',value);
  }
  commit('v1');
  git(root,'clone',source,dir);
  commit('v2');
  const read=(cwd,name)=>fs.readFileSync(path.join(cwd,name),'utf8');
  const build=cwd=>{
    for(const output of ['node_modules','web/dist']){
      fs.mkdirSync(path.join(cwd,output),{recursive:true});
      fs.writeFileSync(path.join(cwd,output,'version'),read(cwd,'web/entry'));
    }
  };
  build(dir);
  fs.mkdirSync(path.join(dir,'state'));
  fs.writeFileSync(path.join(dir,'state/data'),'keep');
  const options={dir,source,build,guard:()=>{}};
  assert.throws(()=>update('apply',{...options,build:()=>{throw Error('failed build')}}),/failed build/);
  assert.equal(read(dir,'web/entry'),'v1');
  update('apply',options);
  assert.equal(read(dir,'web/dist/version'),'v2');
  fs.writeFileSync(path.join(dir,'untracked'),'keep');
  assert.throws(()=>update('rollback',options),/干净/);
  fs.unlinkSync(path.join(dir,'untracked'));
  update('rollback',options);
  assert.equal(read(dir,'web/entry'),'v1');
  assert.equal(read(dir,'node_modules/version'),'v1');
  assert.equal(read(dir,'state/data'),'keep');
  assert.equal(git(dir,'status','--porcelain'),'');
});
