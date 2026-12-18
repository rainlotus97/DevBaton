'use strict';
const {readFileSync,writeFileSync}=require('node:fs');
const {resolve}=require('node:path');
const risks=require('../delivery/core/risks.cjs');
function sync(file,marker,text){
  const path=resolve(__dirname,'..',file);
  const src=readFileSync(path,'utf8');
  const start=src.indexOf(marker[0]),end=src.indexOf(marker[1],start);
  if(start<0||end<0)throw Error('缺少生成标记 '+file);
  const next=src.slice(0,start+marker[0].length)+'\n'+text+'\n'+src.slice(end);
  if(src===next)return;
  if(process.argv.includes('--check'))throw Error('请执行 node scripts/sync-rules.cjs 更新 '+file);
  writeFileSync(path,next);
}
sync('skills/devbaton-rules/references/verification.md',['<!-- rules -->','<!-- /rules -->'],risks.version+' · '+risks.guidance());
const registry=require('../delivery/core/executors.json');
sync('delivery/desktop/model-center.js',['// registry:begin','// registry:end'],
  'const registry='+JSON.stringify(registry,null,2)+';');
