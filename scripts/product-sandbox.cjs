'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
function sandbox(){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-clean-')));
 const make=name=>{const p=path.join(dir,name);fs.mkdirSync(p,{mode:0o700});return p};
 const home=make('home'),state=make('state'),repo=make('project'),storage=make('browser');
 const env={HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',DEVBATON_STATE:state};
 return {dir,home,state,repo,storage,env,port:0,close:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
module.exports={sandbox};
