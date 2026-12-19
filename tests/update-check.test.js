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
