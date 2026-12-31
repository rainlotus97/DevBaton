'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {buildSync}=require('esbuild');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const build = contents => buildSync({
  stdin:{loader:'tsx',resolveDir:process.cwd(),contents}, logLevel:'silent',
  bundle:true,write:false,outfile:'shell.js',define:{'process.env.NODE_ENV':'"production"'}
}).outputFiles;
async function pageOf(t){
  const browser = await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const p=await browser.newPage();
  p.setDefaultTimeout(3500);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  return p;
}

test('custom settings controls support keyboard selection and explicit cancellation',async t=>{
  const assets=build(`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {StudioSelect,StudioSwitch} from './web/src/components/StudioControls';
    function App(){
      const [value,change]=useState('dark'),[on,toggle]=useState(false);
      return <><StudioSelect label="Theme" testId="theme" value={value} onChange={change} items={[{value:"dark",label:"Dark"},{value:"light",label:"Light"}]}/>
      <StudioSwitch testId="cross" checked={on} onChange={toggle} label="Review"/></>}
    createRoot(document.body).render(<App/>);`);
  const p=await pageOf(t);
  await p.setContent('<!doctype html><html><body></body></html>');
  for(const asset of assets) if(asset.path.endsWith('.css'))await p.addStyleTag({content:asset.text});
  await p.addScriptTag({content:assets.find(a=>a.path.endsWith('.js')).text});
  const selector=p.getByTestId('theme');
  await selector.click();
  await p.keyboard.press('End');await p.keyboard.press('Escape');
  assert.equal(await selector.textContent(),'Dark');
  await selector.press('Enter');await p.keyboard.press('End');await p.keyboard.press('Enter');
  assert.equal(await selector.textContent(),'Light');
  assert.equal(await p.locator('select').count(),0);
  await p.getByTestId('cross').press('Space');
  assert.equal(await p.getByTestId('cross').getAttribute('aria-checked'),'true');
});

test('C03 C05 reconnect reuses a known project, access denial does not apply',async t=>{
  const p=await pageOf(t);
  const {once}=require('node:events');
  const path=require('node:path');
  const {bridge}=require('../delivery/desktop.cjs');
  const {projects}=require('../delivery/desktop/projects.cjs');
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'db-reconnect-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'registry.json');
  const directory=path.join(root,'目录 项目');
  fs.mkdirSync(directory);
  fs.writeFileSync(file,'{"projects":[]}');
  const registry=projects(file);
  const {project}=registry.manage({action:'create',label:'DevBaton'});
  registry.bindings.set({directory,projectId:project.id});
  // Substitute only the native picker. Run inspection and reconnection against
  // a real registered local directory, without accessing a user's projects.
  let forbidden=true;
  registry.chooseDirectory=async()=>{
    if(forbidden)throw Error('拒绝访问');
    return directory;
  };
  const server=bridge(registry,0);
  t.after(()=>{server.closeAllConnections();server.close()});
  await once(server,'listening');
  const posts=[];
  p.on('request',req=>{
    if(new URL(req.url()).pathname==='/onboard-project')posts.push(req.postDataJSON());
  });
  await p.goto('http://127.0.0.1:'+server.address().port+'/?view=project-setup&projectId='+project.id);
  const choose=p.getByTestId('project.selectDirectory');
  await choose.click();
  await p.getByRole('alert').filter({hasText:'拒绝访问'}).waitFor();
  assert.deepEqual(posts,[{setup:'choose'}]);
  assert.equal(new URL(p.url()).searchParams.get('projectId'),project.id);
  forbidden=false;
  await choose.click();
  await p.getByTestId('project.deliveryMode').filter({hasText:'仅本地'}).waitFor({timeout:15000});
  await p.waitForURL('**/?projectId='+project.id+'&view=home');
  await p.getByTestId('workspace.home').waitFor();
  assert.deepEqual((await registry.list()).map(row=>row.id),[project.id]);
  assert.deepEqual(posts.map(x=>x.setup),['choose','choose','inspect','connect']);
  assert.ok(posts[2].selection && posts[2].selection===posts[3].selection);
  assert.ok(posts.every(x=>!x.apply&&!x.start&&!x.directory));
  assert.deepEqual(fs.readdirSync(directory),[]);
});
