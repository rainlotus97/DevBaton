'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {launchBrowser}=require('../packages/verifier/browser');
const {encodePng}=require('../packages/verifier/png-diff.js');

test('P15 inspector retains zoom and focus, suppresses heatmaps when actual selection differs',async t=>{
 const browser=await launchBrowser(require('playwright-core').chromium);
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1000,height:700}});
 page.setDefaultTimeout(4000);
 const bundle=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
   import React from 'react';
   import {createRoot} from 'react-dom/client';
   import {VisualDiffCard} from './web/src/components/VisualDiffCard';
   import './web/src/styles/visual-proof.css';
   import './web/src/styles/capture.css';
   const root=createRoot(document.querySelector('main'));
   const expected={state:'inspect',testId:'tab',selected:[['base']],box:{x:20,y:30,width:900,height:600}};
   window.mount=invalid=>root.render(<VisualDiffCard key={String(invalid)} visualDiff={{
     scope:{testId:'tab',theme:'light',scene:'详情',sourceSha:'abcdef12345',component:true,
       expected,observed:{...expected,selected:invalid?[['heat']]:expected.selected}},
     status:'PASS',truthDataUrl:window.png,actualDataUrl:window.png,diffDataUrl:window.png
   }}/>);
   window.mount(true);
 `},bundle:true,write:false,outfile:'app.js'}).outputFiles;
 await page.setContent('<main></main>');
 await page.evaluate(src=>window.png=src,'data:image/png;base64,'+encodePng(900,600,Buffer.alloc(900*600*4,255)).toString('base64'));
 for(const f of bundle)if(f.path.endsWith('.css'))await page.addStyleTag({content:f.text});
 await page.addScriptTag({content:bundle.find(f=>f.path.endsWith('.js')).text});
 const open=()=>page.locator('button[aria-expanded]').click();
 await open();
 assert.match(await page.getByTestId('visual.scope').innerText(),/base.*|heat/);
 assert.equal(await page.getByText('PASS').count(),0);
 assert.equal(await page.getByRole('button',{name:/热力图|Heatmap/}).count(),0);
 await page.evaluate(()=>window.mount(false));await open();
 await page.getByRole('button',{name:/热力图|Heatmap/}).click();
 const heat=page.getByRole('button',{name:/像素差异|Pixel differences/});
 await heat.click();
 const zoom=page.getByTestId('capture.zoomIn');
 await zoom.click();await zoom.click();
 const scale=await page.locator('output').textContent();
 await page.getByTestId('capture.select.actual').click();
 assert.equal(await page.locator('output').textContent(),scale);
 await page.getByTestId('capture.close').click();
 await page.waitForFunction(()=>document.activeElement?.querySelector('img'));
 assert.equal(await heat.evaluate(e=>e===document.activeElement),true);
});
