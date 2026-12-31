'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {artifacts,hash}=require('../delivery/protocol.cjs');
const {captureTheme}=require('../delivery/testing.cjs');
const {themeComparison}=require('../delivery/verify/theme-baselines.cjs');
const {launchBrowser}=require('../packages/verifier/browser');
const {decodePng}=require('../packages/verifier/png-diff.js');

test('P03 stable component pairs reject wrong state, data, loading, geometry and historical images before comparing pixels',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fixed-scene-'));
 const store=artifacts(dir);
 const browser=await launchBrowser(require('playwright-core').chromium);
 const state={tab:'base',fixture:'V1',loading:'false',x:10,icon:true};
 let visits=0;
 const server=require('node:http').createServer((req,res)=>{
   if(req.url==='/panel')visits++;
   res.setHeader('Content-Type','text/html; charset=utf-8');
   res.end(`<style>html{color-scheme:light}main{position:absolute;left:${state.x}px;top:20px;width:200px;height:200px;background:white}
     @media(prefers-color-scheme:dark){html{color-scheme:dark}main{background:#111}}</style>
     <main data-testid="panel" data-visual-state="details" data-visual-fixture="${state.fixture}" aria-busy="${state.loading}">
     <span data-testid="${state.tab}" aria-selected="true"></span>${state.icon?'<b style="display:block;width:6px;height:6px;background:red"></b>':''}
     </main><script>document.querySelector('main').dataset.appearance=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'</script>`);
 });
 t.after(async()=>{server.close();await browser.close();fs.rmSync(dir,{recursive:true,force:true})});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=route=>'http://127.0.0.1:'+server.address().port+route;
 for(const theme of ['dark','light']){
   const pin={testId:'panel',width:1000,height:700,route:'/panel',scene:'组件详情',component:true,theme,
     regions:[{id:'icon',x:0,y:0,width:6,height:6}],maxDiffPercent:10,criticalDiffPercent:0.2};
   const shoot=()=>captureTheme(browser,url,pin,AbortSignal.timeout(9000));
   const base=await shoot();
   pin.reference=base.snapshot;
   const compare=frame=>themeComparison(pin,base.png,frame.png,frame.snapshot,[],store);
   const correct=await shoot();
   assert.equal(decodePng(correct.png).width,200);
   assert.equal(compare(correct).status,'PASS');
   const before=visits;
   state.tab='heatmap';
   const mismatch=compare(await shoot());
   assert.equal(visits-before,2);
   assert.equal(mismatch.status,'REVIEW');
   assert.match(mismatch.summary,/选中项/);
   assert.equal(mismatch.images.diff,undefined);
   state.tab='base';
   state.icon=false;
   const wrongIcon=compare(await shoot());
   assert.ok(wrongIcon.metrics.diffPercent<0.1);
   assert.equal(wrongIcon.status,'FAIL');
   assert.equal(wrongIcon.metrics.regions[0].passed,false);
   assert.equal(hash(store.get(wrongIcon.images.diff)),wrongIcon.visualDiff.diffSha);
   state.icon=true;
   for(const [field,value] of [['fixture','V2'],['loading',true],['box',{x:11,y:20,width:200,height:200}]]){
     const snapshot=structuredClone(correct.snapshot);
     snapshot.before[field]=snapshot.after[field]=value;
     const report=compare({...correct,snapshot});
     assert.equal(report.status,'REVIEW');assert.equal(report.images.diff,undefined);
   }
   delete pin.reference;
   assert.match(compare(correct).summary,/历史参考/);
 }
});
