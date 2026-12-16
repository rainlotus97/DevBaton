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
    const target=path.join(folder,'SKILL.md');
    const next=fs.readFileSync(path.join(source,name,'SKILL.md'));
    const marker=path.join(folder,'.devbaton.sha256');
    if(fs.existsSync(folder)){
      requireThat(!fs.lstatSync(folder).isSymbolicLink(),'技能目录不可为链接');
      if(!fs.existsSync(target)||!fs.existsSync(marker)||hash(fs.readFileSync(target))!==fs.readFileSync(marker,'utf8')){
        preserved.push(name); continue;
      }
    }
    writeAtomic(target,next);
    writeAtomic(marker,hash(next));
    installed.push(name);
  }
  return { installed,preserved };
}
module.exports={installSkills};
