'use strict';
// Opt-in, read-only. Never send a private checkout name, branch or SHA to
// GitHub. Don't assume the user wants to replace a checkout with a release.
const {spawnSync}=require('node:child_process');
const path=require('node:path');
function checkUpdate(run=spawnSync){
  function git(...args){
    const result=run('git',args,{cwd:path.resolve(__dirname,'..'),windowsHide:true,encoding:'utf8',
      timeout:12000,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'}});
    return result.status===0?result.stdout.trim():null;
  }
  const head=git('rev-parse','--verify','HEAD');
  if(!head)return '当前目录缺少 Git 提交信息。请使用安装来源检查版本。';
  const status=git('status','--porcelain');
  const tip=git('-c','credential.helper=','-c','credential.interactive=false','ls-remote','--exit-code',
    'https://github.com/rainlotus97/DevBaton.git','refs/heads/dev');
  const remote=tip?.match(/^([a-f0-9]{40,64})\s+refs\/heads\/dev$/)?.[1];
  const label='本地 '+head.slice(0,10)+(status===''?'':'（工作区有改动或无法确认）');
  if(!remote)return label+' · 无法查询 GitHub dev，可继续离线使用。';
  const prefix=label+' · 远端 dev '+remote.slice(0,10)+' · ';
  if(head===remote)return prefix+'提交一致。';
  if(git('merge-base','--is-ancestor',remote,head)==='')return prefix+'本地已包含远端提交，请保留本地版本。';
  if(status!==''||git('symbolic-ref','--short','HEAD')!=='dev')return prefix+'请先核对本地分支及改动，不会自动覆盖。';
  if(git('merge-base','--is-ancestor',head,remote)==='')return prefix+'可快进。更新后请重启工作台和 DSH。';
  return prefix+'版本不同。请获取远端记录并核对分支历史。';
}
if(require.main===module)console.log(checkUpdate());
module.exports={checkUpdate};
