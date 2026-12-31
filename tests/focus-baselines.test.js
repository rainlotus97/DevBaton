'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {git}=require('../delivery/git.cjs');
const {createBaselines}=require('../delivery/verify/theme-baselines.cjs');
const {encodePng}=require('../packages/verifier/png-diff.js');
const mgr={actor:'owner',canManage:true};
const capturer={actor:'worker',canStage:true};
const image=(shade,theme)=>({theme,observedTheme:theme,png:encodePng(4,3,Buffer.alloc(4*3*4,shade))});
const pair=(n=0)=>[image(16+n,'dark'),image(220+n,'light')];
async function setup(t){
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'baselines-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const repo=path.join(state,'repo');fs.mkdirSync(repo);
 await git(repo,['init','-q']);await git(repo,['commit','--allow-empty','-qm','source']);
 const sourceSha=await git(repo,['rev-parse','HEAD']);
 const context={state,project:'demo',repo};
 const service=createBaselines(context);
 const input={sourceSha,route:'/?view=factory',scene:'工厂'};
 const stage=(images=pair(),extra={})=>service('baseline.stage',{...input,images,...extra},capturer);
 await stage();
 await service('baseline.confirm',{id:'B1',revision:1},mgr);
 return {context,service,stage,input};
}
test('C34 C37 approved pairs survive a restart and rollback keeps both receipts',async t=>{
 const {context,service,stage}=await setup(t);
 const second=await stage(pair(1));
 assert.equal(second.active,'B1');
 const preview=await service('baseline.preview',{id:'B2'});
 assert.match(preview.preview.light,/^data:image\/png;base64,/);
 assert.equal(preview.active,'B1');
 await service('baseline.confirm',{id:'B2',revision:second.revision},mgr);
 const reload=createBaselines(context);
 const read=await reload('baseline.list',{},mgr);
 assert.equal(read.active,'B2');
 assert.equal(read.previous,'B1');
 assert.equal(read.history.at(-1).actor,'owner');
 assert.equal(JSON.stringify(read).includes('base64'),false);
 const back=await reload('baseline.restore',{id:'B1',revision:read.revision},mgr);
 assert.equal(back.active,'B1');assert.equal(back.previous,'B2');
 assert.deepEqual(back.history.map(x=>x.id),['B1','B2','B1']);
 assert.equal((await createBaselines({...context,project:'other'})('baseline.list')).active,null);
});
test('C35 C38 missing, identical, or relabelled frames never replace the confirmed baseline',async t=>{
 const {service,stage}=await setup(t);
 for(const images of [[image(16,'dark')], [image(17,'light'),{...image(9,'light'),theme:'dark'}],
   [image(16,'dark'),image(16,'light')],[image(16,'dark'),{...image(220,'light'),png:encodePng(2,2,Buffer.alloc(16))}]]){
    const {revision,selected}=await stage(images);
    assert.ok(selected.issue);
    await assert.rejects(service('baseline.confirm',{id:selected.id,revision},mgr));
    assert.equal((await service('baseline.list')).active,'B1');
 }
});
test('C36 read-only, forged roles and stale clients cannot change the active version',async t=>{
 const {service,stage,input}=await setup(t);
 const second=await stage(pair(1));
 await assert.rejects(service('baseline.stage',{...input,images:pair()},mgr),/权限/);
 await assert.rejects(service('baseline.confirm',{id:'B2',revision:second.revision,canManage:true}),/权限/);
 await assert.rejects(service('baseline.restore',{id:'B2',revision:second.revision},mgr),/历史/);
 await stage(pair(2));
 await assert.rejects(service('baseline.confirm',{id:'B2',revision:second.revision},mgr),/版本冲突/);
 assert.equal((await service('baseline.list')).active,'B1');
});
test('separate routes and measurement sizes cannot overwrite each other',async t=>{
 const {service,stage}=await setup(t);
 const b=await stage(pair(3),{route:'/?view=tests'});
 assert.equal(b.active,null);
 await service('baseline.confirm',{id:b.selected.id,revision:b.revision},mgr);
 assert.equal((await service('baseline.list',{id:'B1'})).active,'B1');
 assert.equal((await service('baseline.list',{id:'B2'})).active,'B2');
});

test('C34–C38 browser confirms, reopens and restores a real pair without overwriting a valid baseline',async t=>{
 const {service,stage}=await setup(t);
 await stage(pair(1));
 const browser=await require('../packages/verifier/playwright-collector').launchBrowser(require('playwright-core').chromium);
 t.after(()=>browser.close());
 const page=await browser.newPage({reducedMotion:'reduce'});
 page.setDefaultTimeout(4000);
 let access=mgr;
 const app=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:path.resolve(__dirname,'..'),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ThemeBaselines} from './web/src/components/ThemeBaselines.tsx';
    createRoot(document.querySelector('main')).render(<ThemeBaselines projectId="demo"/>);
 `},bundle:true,write:false}).outputFiles[0].text;
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/studio/project'){
     const {projectId,action,args}=route.request().postDataJSON();
     assert.equal(projectId,'demo');
     await route.fulfill({json:await service(action,args,access)});return;
   }
   await route.fulfill(url.pathname==='/app.js'?{contentType:'text/javascript',body:app}:
     {contentType:'text/html',body:'<main></main><script src="/app.js"></script>'});
 });
 await page.goto('http://localhost/');
 const el=k=>page.getByTestId('baseline.'+k),click=k=>el(k).click();
 const expect=(k,value)=>el(k).filter({hasText:value}).waitFor();
 await click('open');
 await expect('active','B1');
 assert.equal(await el('B2').getAttribute('aria-selected'),'false');
 await click('B2');await click('confirm');await expect('active','B2');
 await page.reload();await expect('dark','B2');await expect('light','B2');
 assert.equal(await el('B2').getAttribute('aria-selected'),'true');
 await click('restore');await click('confirm');await expect('active','B1');await expect('previous','B2');
 await page.addStyleTag({content:'.db-badge{display:inline-flex;gap:5px}'});
 await stage([image(16,'dark')]);await click('preview');
 await expect('missing','浅色');assert.equal(await el('missing').textContent(),'浅色');assert.ok(await el('confirm').isDisabled());
 await stage([image(16,'light'),{...image(222,'light'),theme:'dark'}]);await click('verify');
 await expect('error','缺少深色');assert.equal((await el('error').innerText()).replace(/\s+/g,' '),'缺少深色');assert.ok(await el('confirm').isDisabled());
 access={};await page.reload();await expect('access','只读');await expect('active','B1');
 assert.ok(await el('confirm').isDisabled());
});
test('a separate candidate compares against both immutable source images',async t=>{
 const {context,service,input}=await setup(t);
 const {history}=await service('baseline.list');
 const compare=(src,images,digest=history[0].digest)=>service('baseline.compare',
    {...input,sourceSha:src,images,digest,id:'B1'},capturer);
 await assert.rejects(compare(input.sourceSha,pair()),/同一/);
 await git(context.repo,['commit','--allow-empty','-qm','candidate']);
 const sha=await git(context.repo,['rev-parse','HEAD']);
 await assert.rejects(compare(sha,pair(),'wrong'),/版本冲突/);
 const pass=await compare(sha,pair());
 assert.equal(pass.status,'PASS');
 assert.deepEqual(pass.comparisons.map(c=>c.metrics.theme),['dark','light']);
 const fail=await compare(sha,[image(16,'dark'),image(70,'light')]);
 assert.equal(fail.status,'FAIL');
 assert.equal(fail.comparisons[1].status,'FAIL');
 assert.equal((await service('baseline.list')).versions.length,1);
});
