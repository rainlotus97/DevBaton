'use strict';
// Start an opt-in Web overlay. Keep existing user patch files untouched.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,sync:spawnSync}=require('cross-spawn');
const plugin=fs.realpathSync(path.resolve(__dirname,'../extensions/dsh'));
function link(home,remove=false,profile='web'){
  const modules=path.join(home,'profiles',profile,'node_modules');
  const target=path.join(modules,'devbaton-dsh');
  const old=fs.lstatSync(target,{throwIfNoEntry:false});
  if(old){
    if(!old.isSymbolicLink()||fs.realpathSync(target)!==plugin)throw Error('保留已有同名插件，请核对 DSH Profile');
    if(remove)fs.unlinkSync(target);
  }else if(!remove){
    fs.mkdirSync(modules,{recursive:true});
    fs.symlinkSync(plugin,target,'junction');
  }
  return target;
}
function launch(env,overlay=path.join(plugin,'cordis.patch.yml'),port=0,stdio='inherit'){
  const prep=spawnSync('dsh',['--profile','web','--help'],{env,windowsHide:true,timeout:60000});
  if(prep.status!==0)throw Error('无法初始化 DSH Web，请确认已安装 dsh');
  link(env.DSH_HOME);
  return spawn('dsh',['--profile','web','--patch',overlay,'--host','127.0.0.1','--port',String(port),'--no-open'],{env,stdio,windowsHide:true});
}
if(require.main===module){
  const env={...process.env,DSH_HOME:path.resolve(process.env.DSH_HOME||path.join(os.homedir(),'.devbaton','dsh'))};
  if(process.argv[2]==='--unlink')link(env.DSH_HOME,true);
  else launch(env).on('exit',code=>process.exitCode=code??1);
}
module.exports={launch,link,plugin};
