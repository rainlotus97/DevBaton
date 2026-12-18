'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const yaml=require('yaml');
const {link,plugin}=require('./dsh-web.cjs');
const block='\n# devbaton-begin\n'+fs.readFileSync(path.join(plugin,'cordis.patch.yml'),'utf8').trimEnd()+'\n# devbaton-end\n';
function configure(home,action='status'){
  const profile=path.join(home,'profiles/desktop');
  const file=path.join(profile,'cordis.patch.yml');
  const target=path.join(profile,'node_modules/devbaton-dsh');
  if(!fs.existsSync(file)||!fs.lstatSync(file).isFile())throw Error('请先在本机启动一次 DSH Desktop，检查 Profile 文件');
  const src=fs.readFileSync(file,'utf8');
  const installed=src.includes(block);
  const old=fs.lstatSync(target,{throwIfNoEntry:false});
  if(old&&(!old.isSymbolicLink()||fs.realpathSync(target)!==plugin))throw Error('已存在其他同名插件，保持原状');
  if(!installed&&/devbaton-begin|devbaton-dsh|devbaton-end/.test(src))throw Error('已有自定义接入，请手动核对');
  if(action==='status')return installed&&old?'已安装':installed||old?'配置不完整':'未安装';
  if(!['install','remove'].includes(action))throw Error('请选择 status、install 或 remove');
  if(!installed&&action==='remove')return '无托管配置';
  if(!installed&&old)throw Error('已有手动安装的插件，保持原状');
  const doc=yaml.parseDocument(src);
  if(doc.errors.length||!yaml.isSeq(doc.contents)||doc.contents.flow)throw Error('请使用标准列表格式的 Desktop Profile');
  const next=action==='remove'?src.replace(block,''):installed?src:src+block;
  const check=yaml.parseDocument(next);
  if(check.errors.length||!yaml.isSeq(check.contents)||check.contents.items.length!==doc.contents.items.length+
    (action==='remove'?-1:installed?0:1))throw Error('无法安全合并配置，保持原状');
  const tmp=file+'.'+randomUUID();
  try{
    if(action==='install')link(home,false,'desktop');
    if(next!==src){
      fs.writeFileSync(tmp,next,{mode:0o600,flag:'wx'});
      if(fs.readFileSync(file,'utf8')!==src)throw Error('Profile 已变化，请重试');
      fs.renameSync(tmp,file);
    }
  }catch(e){
    if(action==='install'&&!old&&fs.existsSync(target))link(home,true,'desktop');
    throw e;
  }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
  if(action==='remove')link(home,true,'desktop');
  return action==='install'?'已安装，请重启 DSH Desktop':'已移除，请重启 DSH Desktop';
}
if(require.main===module)console.log(configure(path.resolve(process.env.DSH_HOME||path.join(os.homedir(),'.dsh')),process.argv[2]));
module.exports={configure};
