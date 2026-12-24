'use strict';
// One bounded, per-user bundle across restarts. Never cache the request,
// selection, user configuration or dynamic content. Treat any miss as cold.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const digest=data=>createHash('sha256').update(data).digest('hex');
function fingerprint(root,options,inputs){
  const hash=createHash('sha256').update(JSON.stringify([root,options,require('esbuild').version]));
  const dirs=new Set();
  const modules=path.join(root,'node_modules');
  const shared=fs.existsSync(modules)?fs.realpathSync(modules):modules;
  hash.update(shared);
  for(const name of inputs){
    const file=path.resolve(root,name);
    const boundary=file.startsWith(root+path.sep)?root:shared;
    if(!file.startsWith(boundary+path.sep))throw Error('External dependency');
    hash.update(name).update(digest(fs.readFileSync(file)));
    for(let dir=path.dirname(file);dir!==boundary&&!dirs.has(dir);dir=path.dirname(dir)){
      dirs.add(dir);
      if(!dir.includes(path.sep+'node_modules'))hash.update(JSON.stringify(fs.readdirSync(dir).sort()));
      const pkg=path.join(dir,'package.json');
      if(fs.existsSync(pkg))hash.update(digest(fs.readFileSync(pkg)));
    }
  }
  for(const name of ['package.json','package-lock.json','tsconfig.json','jsconfig.json']){
    const file=path.join(root,name);
    if(fs.existsSync(file))hash.update(digest(fs.readFileSync(file)));
  }
  return hash.digest('hex');
}
const defaultPrebuiltDir=path.join(__dirname,'dist');
function readPrebuilt(name,dir=process.env.DEVBATON_PREBUILT_DIR||defaultPrebuiltDir){
  if(process.env.DEVBATON_NO_PREBUILT==='1'||!dir)return null;
  if(!/^[a-z0-9-]+$/i.test(name))return null;
  try{
    const base=path.resolve(dir);
    const file=path.join(base,name+'.bundle.js');
    const manifestFile=path.join(base,'manifest.json');
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.size>16*1024*1024)return null;
    const code=fs.readFileSync(file);
    if(fs.existsSync(manifestFile)){
      const mstat=fs.lstatSync(manifestFile);
      if(!mstat.isFile()||mstat.size>65536)return null;
      const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
      const entry=manifest?.bundles?.[name];
      if(!entry||entry.file!==name+'.bundle.js'||entry.sha256!==digest(code))return null;
    }
    return code.toString('utf8');
  }catch{return null;}
}
function bundle(root,options,cache=path.join(os.homedir(),'.uiforge','cache','card-v1.json')){
  const opts={...options,absWorkingDir:root,write:false,metafile:true};
  try{
    const stat=fs.lstatSync(cache);
    if(stat.isFile()&&stat.size<8*1024*1024&&(!process.getuid||stat.uid===process.getuid())){
      const hit=JSON.parse(fs.readFileSync(cache,'utf8'));
      if(hit.root===root&&digest(hit.code)===hit.sha&&fingerprint(root,opts,hit.inputs)===hit.key)return hit.code;
    }
  }catch{}
  const result=require('esbuild').buildSync(opts);
  const code=result.outputFiles[0].text;
  const tmp=cache+'.'+randomUUID();
  try{
    const inputs=Object.keys(result.metafile.inputs);
    const key=fingerprint(root,opts,inputs);
    fs.mkdirSync(path.dirname(cache),{recursive:true,mode:0o700});
    fs.writeFileSync(tmp,JSON.stringify({root,key,inputs,code,sha:digest(code)}),{flag:'wx',mode:0o600});
    fs.renameSync(tmp,cache);
  }catch{try{fs.unlinkSync(tmp)}catch{}}
  return code;
}
module.exports={bundle,readPrebuilt,defaultPrebuiltDir};
