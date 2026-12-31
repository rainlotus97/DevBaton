'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function atomic(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+crypto.randomUUID();
  try{fs.writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx',flush:true});
  fs.renameSync(tmp,file)}finally{fs.rmSync(tmp,{force:true})}
}
function projects(root){
  const file=path.join(root,'workspace.json');
  const data=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{version:1,projectList:[],theme:'auto'};
  if(data.version!==1||!Array.isArray(data.projectList))throw Error('工作区版本不兼容，未修改已有资料');
  const save=()=>atomic(file,data);
  function get(id=data.active){return data.projectList.find(p=>p.id===id)}
  function open(dir){
    const directory=fs.realpathSync(dir);
    fs.accessSync(directory,fs.constants.R_OK|fs.constants.X_OK);
    if(!fs.statSync(directory).isDirectory())throw Error('请选择项目目录');
    let item=data.projectList.find(p=>p.directory===directory);
    if(!item){
      item={directory,id:crypto.randomUUID(),name:path.basename(directory)||directory,created:Date.now(),
        members:[],threads:[],tasks:[],delivery:{policy:'local'}};
      data.projectList.push(item);
    }
    data.active=item.id;
    save();
    return item;
  }
  return {data,get,open,save};
}
module.exports={atomic,projects};
