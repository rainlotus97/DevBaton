#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const {chromium}=require('playwright-core');
const {launchBrowser,parseSvgAndCaptureGroundTruth}=require('../packages/verifier/playwright-collector');
const {summary,region,textPage,tokenEstimate}=require('../packages/ir2-core/design-context');
async function inspect([svg,config,node,offset='0']){
  if(!svg)throw Error('用法 npm run design:inspect -- design.svg [config.yaml] [nodeId] [offset]');
  const file=config||'.devbaton/config.yaml';
  const yaml=config||fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
  if(Buffer.byteLength(yaml)>131072)throw Error('配置太大');
  const raw=yaml.trim()?require('yaml').parse(yaml,{maxAliasCount:0}):{};
  const {design}=require('../delivery/workflow-config.cjs').resolve(raw);
  const source=fs.readFileSync(svg,'utf8');
  const browser=await launchBrowser(chromium);
  try{
    const {irDoc:ir}=await parseSvgAndCaptureGroundTruth(browser,source,'svg',design.preprocess);
    const value=node?region(ir,node,design):summary(ir,design);
    const page=node?textPage(JSON.stringify(value),Number(offset),design.budget.componentTokens):null;
    const adapters=ir.meta.adapters;
    return {adapters,unmatched:Object.keys(adapters?.hits||{}).filter(k=>!adapters.hits[k]),
      svgBytes:Buffer.byteLength(source),estimatedContextTokens:tokenEstimate(page?.text??JSON.stringify(value)),
      ...(page?{page}:{summary:value})};
  }finally{await browser.close();}
}
if(require.main===module)inspect(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={inspect};
