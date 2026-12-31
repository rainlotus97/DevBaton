#!/usr/bin/env node
'use strict';
// No package dependencies until bootstrap finishes. All writes use the
// checkout or the current user's existing desktop and Codex configuration.
const fs=require('node:fs'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
function prepare(dir=root, run=spawnSync, platform=process.platform){
  if(Number(process.versions.node.split('.')[0])<24)throw Error('请先安装 Node.js 24 或更高版本');
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
  const modules=path.join(dir,'node_modules');
  const lock=fs.readFileSync(path.join(dir,'package-lock.json'));
  const hash=require('node:crypto').createHash('sha256').update(lock).digest('hex');
  const stamp=path.join(modules,'.devbaton-lock');
  const ready=Object.keys({...manifest.dependencies,...manifest.devDependencies}).every(
    name=>fs.existsSync(path.join(modules,name,'package.json')));
  if(ready && fs.existsSync(stamp) && fs.readFileSync(stamp,'utf8')===hash)return 'ready';
  // Preserve an existing developer installation. Do not delete node_modules.
  const args=[...(fs.existsSync(modules)?['install','--no-save']:['ci']),
    ...(manifest.name==='devbaton-pi-runtime'?['--ignore-scripts']:[]),'--include=dev','--prefer-offline','--no-audit','--no-fund'];
  const win=platform==='win32';
  const result=run(win?'cmd.exe':'npm',win?['/d','/s','/c','npm.cmd '+args.join(' ')]:args,
    {cwd:dir,stdio:'inherit',windowsHide:true});
  if(result.status!==0)throw Error('依赖安装失败，请检查 npm、公司镜像和网络。');
  fs.writeFileSync(stamp,hash);
  return 'installed';
}
async function install(){
  process.chdir(root);
  const args=process.argv.slice(2);
  if(args.some(a=>!['--no-open','--no-codex','--connect-codex','--with-pi'].includes(a)))throw Error('可选参数 --no-open --connect-codex --with-pi');
  console.log('准备本机依赖…');
  prepare();
  if(args.includes('--with-pi'))try{prepare(path.join(root,'delivery','pi'))}
  catch{console.warn('Pi 依赖未安装。仍可使用本地规则、桌面协同或已有 CLI。')}
  const service=require('../delivery/desktop/service.cjs');
  const file=service.activeRegistry()||process.env.UIFORGE_PROJECTS||require('../delivery/desktop/projects.cjs').defaultFile;
  const cli=path.join(root,'delivery/desktop.cjs');
  const boot=spawnSync(process.execPath,[cli,'up','--registry',file],{cwd:root,stdio:'inherit',windowsHide:true});
  if(boot.status!==0)throw Error('工作台启动失败，请检查 47653 端口和本机项目配置。');
  await require('../delivery/desktop/setup.cjs').probe();
  if(args.includes('--connect-codex')&&!args.includes('--no-codex')){
    const result=require('../delivery/desktop/onboarding.cjs').connectCodex(true);
    console.log('Codex MCP · '+result.mcp+' · Skills '+result.installed+' · 保留用户版本 '+result.preserved);
  }
  const url=require('../delivery/desktop/endpoint.cjs').origin+'/?setup=1';
  console.log(url);
  if(!args.includes('--no-open'))await require('../delivery/desktop/open.cjs').launch(url);
}
if(require.main===module)install().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={prepare};
