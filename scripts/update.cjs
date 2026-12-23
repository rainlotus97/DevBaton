'use strict';
// Explicit manual update for a dedicated source checkout. No checkout from a
// model tool, URL argument, postinstall or background timer.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const upstream='https://github.com/rainlotus97/DevBaton.git';
const root=path.resolve(__dirname,'..');
const valid=sha=>/^[a-f0-9]{40}$/.test(sha);
function run(cwd,command,args,verbose=false){
  const r=spawnSync(command,args,{cwd,windowsHide:true,encoding:'utf8',timeout:verbose?300000:60000,
    stdio:verbose?'inherit':'pipe',env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
  if(r.status!==0)throw Error('未完成 '+command+' '+args[0]+'。请检查网络、版本和工作区。');
  return r.stdout?.trim();
}
function verify(dir){
  require('./install.cjs').prepare(dir);
  for(const target of ['typecheck:web','build:web']){
    if(process.platform==='win32')run(dir,'cmd.exe',['/d','/s','/c','npm.cmd run '+target],true);
    else run(dir,'npm',['run',target],true);
  }
  run(dir,process.execPath,['--test','tests/dsh-native.test.js','tests/update-check.test.js'],true);
}
function idle(dir){
  function running(file){
    if(!fs.existsSync(file))return false;
    const {pid}=JSON.parse(fs.readFileSync(file));
    if(!Number.isSafeInteger(pid)||pid<1)throw Error('无法核对服务状态');
    try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}
  }
  if(running(path.join(os.homedir(),'.uiforge','desktop','service.json')))throw Error('请先等待任务完成并运行 npm run desktop:stop');
  const projects=require('../delivery/desktop/projects.cjs');
  const registry=process.env.UIFORGE_PROJECTS||projects.defaultFile;
  if(fs.existsSync(registry)&&projects.projects(registry).registeredConfigs().some(c=>c.state&&running(path.join(c.state,'manager.json'))))
    throw Error('仍有项目执行器运行，请在结束任务后停止执行器');
}
function update(mode,{dir=root,source=upstream,build=verify,guard=idle}={}){
  if(!['apply','rollback'].includes(mode))throw Error('请选择 apply 或 rollback');
  const git=(...args)=>run(dir,'git',args);
  const assertClean=()=>{
    if(git('symbolic-ref','--short','HEAD')!=='dev'||git('status','--porcelain','--untracked-files=all')!=='')
      throw Error('仅可更新干净的 dev 安装目录，已保留本地工作');
    const origin=git('remote','get-url','origin');
    if(![source,...(source===upstream?['git@github.com:rainlotus97/DevBaton.git',upstream.slice(0,-4)]:[])].includes(origin)||
      git('rev-parse','--abbrev-ref','@{upstream}')!=='origin/dev')throw Error('请核对官方 origin 和 dev 上游');
    guard(dir);
    return git('rev-parse','HEAD');
  };
  const from=assertClean();
  const meta=git('rev-parse','--absolute-git-dir');
  const lock=path.join(meta,'devbaton-update.lock'),record=path.join(meta,'devbaton-update.json');
  fs.mkdirSync(lock);
  let stage;
  try{
    let to;
    if(mode==='apply'){
      if(git('ls-remote','--get-url',source)!==source)throw Error('更新来源被 Git 重写');
      const tips=git('ls-remote','--exit-code',source,'refs/heads/dev');
      to=tips.split(/\s/)[0];
      if(!valid(to))throw Error('上游版本无效');
      if(to===from)return '当前已是最新版本';
      git('fetch','--no-tags','--no-write-fetch-head',source,'refs/heads/dev');
      git('merge-base','--is-ancestor',from,to);
    }else{
      const old=JSON.parse(fs.readFileSync(record,'utf8'));
      if(!valid(old.from)||old.to!==from)throw Error('没有匹配当前提交的回退记录');
      to=old.from;
      git('merge-base','--is-ancestor',to,from);
    }
    stage=path.join(lock,'source');
    git('worktree','add','--detach',stage,to);
    build(stage);
    if(run(stage,'git',['status','--porcelain'])||run(stage,'git',['rev-parse','HEAD'])!==to||assertClean()!==from)
      throw Error('校验过程中版本已变化，停止更新');
    const swaps=[];
    try{
      for(const rel of ['node_modules','web/dist']){
        const dest=path.join(dir,rel),backup=path.join(lock,rel.replace('/','-')),fresh=path.join(stage,rel);
        if(!fs.lstatSync(fresh).isDirectory()||fs.realpathSync(path.dirname(dest))!==path.dirname(dest)||
          git('ls-files','--',rel))throw Error('安装目录异常');
        if(fs.existsSync(dest))fs.renameSync(dest,backup);
        swaps.push({dest,backup,fresh});
        fs.renameSync(fresh,dest);
      }
      if(assertClean()!==from)throw Error('工作区发生变化');
      if(mode==='apply')git('merge','--ff-only','--no-overwrite-ignore',to);
      else git('reset','--keep',to);
      if(git('rev-parse','HEAD')!==to)throw Error('提交核对失败');
      fs.writeFileSync(path.join(lock,'record'),JSON.stringify({from,to,mode}));
      fs.renameSync(path.join(lock,'record'),record);
    }catch(e){
      if(git('rev-parse','HEAD')===to)git('reset','--keep',from);
      for(const {dest,backup,fresh} of swaps.reverse()){
        if(fs.existsSync(dest))fs.renameSync(dest,fresh);
        if(fs.existsSync(backup))fs.renameSync(backup,dest);
      }
      throw e;
    }
    for(const {backup} of swaps)fs.rmSync(backup,{recursive:true,force:true});
    return from.slice(0,10)+' → '+to.slice(0,10)+'。请重新启动项目服务、工作台和 DSH。';
  }finally{
    if(stage&&fs.existsSync(stage))git('worktree','remove','--force',stage);
    // Never discard a backup after an interrupted rollback.
    if(!fs.readdirSync(lock).length)fs.rmdirSync(lock);
  }
}
if(require.main===module){
  try{console.log(update(process.argv[2]))}catch(e){console.error(e.message);process.exitCode=1}
}
module.exports={update};
