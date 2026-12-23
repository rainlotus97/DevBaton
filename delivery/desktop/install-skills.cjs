'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {hash,writeAtomic,requireThat}=require('../protocol.cjs');

function installSkills(destination) {
  const source=path.resolve(__dirname,'../../skills');
  const entries=fs.readdirSync(source).filter(name=>/^devbaton-[a-z]+$/.test(name));
  const installed=[],preserved=[];
  for(const name of entries){
    const folder=path.join(destination,name);
    const files=['SKILL.md'];
    for(const sub of ['references','scripts']){
      const dir=path.join(source,name,sub);
      if(!fs.existsSync(dir))continue;
      for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
        if(entry.isFile()&&/\.(md|py)$/.test(entry.name))files.push(path.join(sub,entry.name));
      }
    }
    const digest=dir=>{
      const hashes=files.map(file=>hash(fs.readFileSync(path.join(dir,file))));
      return hashes.length===1?hashes[0]:hash(JSON.stringify(hashes));
    };
    const marker=path.join(folder,'.devbaton.sha256');
    if(fs.existsSync(folder)){
      requireThat(!fs.lstatSync(folder).isSymbolicLink(),'技能目录不可为链接');
      const managed=fs.existsSync(marker)&&fs.lstatSync(marker).isFile()&&files.every(file=>{
        const target=path.join(folder,file);
        return fs.existsSync(target)&&fs.lstatSync(path.dirname(target)).isDirectory()&&fs.lstatSync(target).isFile();
      });
      if(!managed||digest(folder)!==fs.readFileSync(marker,'utf8')){
        preserved.push(name); continue;
      }
    }
    for(const file of files)writeAtomic(path.join(folder,file),fs.readFileSync(path.join(source,name,file)));
    writeAtomic(marker,digest(path.join(source,name)));
    installed.push(name);
  }
  return { installed,preserved };
}
module.exports={installSkills};
