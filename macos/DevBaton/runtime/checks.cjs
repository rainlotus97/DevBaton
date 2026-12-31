'use strict';
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const fs=require('node:fs'),path=require('node:path');
const {safe}=require('../../../delivery/studio/task-routing.cjs');
// Static checks only. Never execute a script from the selected directory.
async function checkChanges(t){
  const files=[];
  for(const f of t.result.changed){
    const filename=safe(t.lease.dir,f),extension=path.extname(f);
    if(!fs.existsSync(filename))throw Error('不支持自动删除，请单独核对 '+f);
    if(['.mjs','.cjs','.js'].includes(extension)){
      try{await promisify(execFile)(process.execPath,['--check',filename],{
        timeout:5000,cwd:t.lease.dir,maxBuffer:100000,env:{PATH:process.env.PATH}})}
      catch{throw Error('JavaScript 语法检查未通过 · '+f)}
      files.push({file:f,check:'JavaScript 语法'});
    }else if(extension==='.json'){
      try{JSON.parse(fs.readFileSync(filename,'utf8'))}catch{throw Error('JSON 格式检查未通过 · '+f)}
      files.push({file:f,check:'JSON 格式'});
    }else files.push({file:f,check:'文件摘要'});
  }
  return files;
}
module.exports={checkChanges};
