// Exercise the actual desktop bridge and persistence layer in a disposable registry.
// No project state, CLI prompts or live workflow endpoints are used by this host.
const {bridge}=require('../desktop.cjs');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-center-'));
const project={id:'shop',label:'DevBaton 验收',online:true,profile:'local'};
const server=bridge({
  list:async()=>[project],
  async resolve(id){
    if(id!==project.id)throw Error('未知验收项目');
    return {id,info:{...project,modelPolicyFile:path.join(dir,'models.json')},async call(action){
      if(action==='list_runs')return {runs:[]};
      if(action==='list_drafts')return {drafts:[]};
      if(action==='list_briefs')return {briefs:[]};
      throw Error('不支持的验收操作');
    }};
  },
  tasks:{call:()=>({items:[],total:0})}
},Number(process.argv[2]));
function close(){
  server.close();
  server.closeAllConnections();
  fs.rmSync(dir,{recursive:true,force:true});
}
process.once('SIGINT',close);
process.once('SIGTERM',close);
