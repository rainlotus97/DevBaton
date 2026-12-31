const test = require('node:test');
const assert = require('node:assert/strict');
const { launchBrowser } = require('../packages/verifier/playwright-collector');

const { outputFiles } = require('esbuild').buildSync({
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {FactoryPanel} from './web/src/components/FactoryPanel';
    createRoot(document.getElementById('app')).render(<FactoryPanel source={window.source}/>);
  ` },
  bundle: true, write: false, outfile: 'factory.js', define: { 'process.env.NODE_ENV': '"production"' }
});

async function board(t, setup, reducedMotion = 'reduce') {
  const browser = await launchBrowser(require('playwright-core').chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:820},offline:true,reducedMotion});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(3500);
  await page.setContent('<!doctype html><html lang="zh-CN"><body><div id="app"></div></body></html>');
  const start = Date.now();
  await page.clock.install({time: new Date(start)});
  await page.clock.pauseAt(new Date(start+1000));
  if (setup) await page.evaluate(setup);
  await page.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
  await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
  // Allow for browser startup on a busy host. Playback is controlled by the test clock.
  await page.getByTestId('factory.all').click({timeout:15000});
  return page;
}

test('factory follows a brief into its draft and delivery even when another run is first', async t => {
  const page = await board(t, () => {
    window.current = {briefs:[{id:'b',version:2,title:'导出订单'}],drafts:[],runs:[{id:'other',phase:'develop'}]};
    window.source = {initial:current,project:{id:'p'},wf:{
      snapshot: async () => structuredClone(current),
      async invoke(project,action,input) {
        if(action==='get_brief') return {briefId:'b',version:2,original:{note:'按月导出'}};
        if(action==='get_draft') return {draftId:'d',draftVersion:3,draft:{tasks:[{title:'下载 CSV'}]}};
        return {...current.runs.find(r=>r.id===input.runId),events:[{kind:'验收下载结果'}]};
      }
    }};
  });
  const tracking = page.getByTestId('factory.tracking');
  await page.locator('[data-card]').filter({hasText:'导出订单'}).click();
  await tracking.getByText('按月导出').waitFor();
  await page.evaluate(()=>current.drafts=[{id:'d',version:3,briefId:'b',title:'导出订单'}]);
  await page.clock.fastForward(4000);
  await tracking.getByText('下载 CSV').waitFor();
  await page.evaluate(()=>{
    const run={draftId:'d',draftVersion:3,phase:'test'};
    current.runs.push({...run,id:'check',testOnly:true},{...run,id:'delivery'});
  });
  await page.clock.fastForward(4000);
  await tracking.getByText('验收下载结果').waitFor();
  assert.equal(await tracking.getAttribute('data-id'),'delivery');
  assert.equal(await page.locator('[data-card]').count(),3);
  await page.evaluate(()=>current.runs.unshift({...current.runs.at(-1),id:'repeat'}));
  await page.clock.fastForward(4000);
  await page.locator('[data-card]').filter({hasText:'repeat'}).waitFor();
  assert.equal(await tracking.getAttribute('data-id'),'delivery');
});

test('factory rejects stale details, retries, and reads external visual evidence on demand', async t => {
  const page = await board(t, () => {
    const run={id:'run1',phase:'test',candidateSha:'candidate',updatedAt:'a'};
    const initial={briefs:[{id:'note',version:3}],drafts:[],runs:[run]};
    window.calls=[];
    window.source={initial,project:{id:'p'},wf:{
      snapshot:async()=>initial,
      async invoke(project,action,input) {
        if(action==='get_brief') return {briefId:'note',version:2,note:'过期内容'};
        if(action==='read_run_artifact') {
          calls.push([input.runId,input.ref.sha256]);
          return {base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',nextOffset:null};
        }
        if (!window.ready) return {...run,candidateSha:'old'};
        return {...run,revision:'r',requiredChecks:['external','functional'],evidence:[
          {check:'external',status:'FAIL',candidateSha:'candidate',revision:'r',
            images:{truth:{sha256:'ref'},actual:{sha256:'capture'}}},
          {check:'functional',status:'PASS',candidateSha:'candidate',revision:'stale'}
        ]};
      }
    }};
  });
  const tracking = page.getByTestId('factory.tracking');
  await tracking.getByText(/无法核对/).waitFor();
  await page.evaluate(()=>window.ready=true);
  await tracking.getByRole('button',{name:'重试'}).click();
  await tracking.getByText('external · FAIL').waitFor();
  assert.doesNotMatch(await tracking.innerText(),/PASS/);
  assert.deepEqual(await page.evaluate(()=>calls),[]);
  await tracking.getByRole('button',{name:/查看截图/}).click();
  await tracking.locator('img').nth(1).waitFor();
  assert.deepEqual((await page.evaluate(()=>calls)).sort(),[['run1','capture'],['run1','ref']]);
  await tracking.getByRole('button',{name:'放大截图'}).click();
  await tracking.getByRole('dialog').locator('img').nth(1).waitFor();
  await page.keyboard.press('Escape');
  await tracking.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>calls.length),2);
  await page.locator('[data-lane=plan] [data-card]').click();
  await tracking.getByText(/无法核对/).waitFor();
  assert.doesNotMatch(await tracking.innerText(),/过期内容|external/);
  assert.equal(await tracking.locator('img').count(),0);
});

test('factory keeps same-case repair history distinct from TDD and filters unrelated captures', async t => {
  const page = await board(t, () => {
    const run={id:'run2',phase:'complete',candidateSha:'current',platform:'web',revision:'plan'};
    const initial={briefs:[],drafts:[],runs:[run]};
    const check={check:'functional',status:'FAIL',revision:'plan',platform:'web'};
    const test=(candidateSha,changes)=>({stage:'test',result:{checks:[
      {...check,candidateSha,cases:[{id:'lock',status:'FAIL',capture:{candidateSha},
        screenshot:{type:'image/png',sha256:candidateSha+'-frame'}}],...changes}
    ]}});
    window.reads=[];
    window.source={initial,project:{id:'p'},wf:{
      snapshot:async()=>initial,
      async invoke(project,action,input){
        if(action==='read_run_artifact'){
          reads.push([input.runId,input.ref.sha256]);
          return {base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',nextOffset:null};
        }
        return {...run,caseExpectations:[{id:'lock',check:'functional',expected:'HTTP 409'}],
          stageAttempts:[test('earlier',{}),test('oldPlan',{revision:'other'}),test('oldOS',{platform:'other'}),
            test('otherCheck',{check:'unit'}),test('current',{})],
          evidence:[{...check,status:'PASS',candidateSha:'current',cases:[
            {id:'lock',status:'PASS',capture:{candidateSha:'current'},frames:[{type:'image/png',sha256:'ok'}]},
            {id:'skip',status:'PASS',capture:{candidateSha:'old'},screenshot:{type:'image/png',sha256:'old'}}
          ]}]};
      }
    }};
  });
  const tracking=page.getByTestId('factory.tracking');
  await tracking.getByText('返修 · lock').waitFor();
  const body=await tracking.innerText();
  assert.match(body,/此前 earlier · FAIL/);
  assert.match(body,/当前 current · PASS/);
  assert.match(body,/TDD 前后对照未核验/);
  assert.match(body,/用例截图/);
  assert.equal(await tracking.getByRole('button',{name:/查看截图/}).count(),1);
  assert.deepEqual(await page.evaluate(()=>reads),[]);
  await tracking.getByRole('button',{name:/查看截图/}).click();
  await tracking.locator('img').nth(1).waitFor();
  assert.deepEqual((await page.evaluate(()=>reads)).sort(),[['run2','earlier-frame'],['run2','ok']]);
  await tracking.getByRole('button',{name:'放大截图'}).click();
  assert.match(await tracking.getByRole('dialog').innerText(),/此前 earlier\s+当前 current/);
});

test('demo keeps its selected card in sync through a resize, pause and resume', async t => {
  const page=await board(t,undefined,'no-preference');
  const tracking=page.getByTestId('factory.tracking');
  const selected=page.locator('[data-card][aria-pressed=true]');
  const id=await tracking.getAttribute('data-id');
  await page.locator('.ff-zoom').evaluate(el=>el.getAnimations().forEach(a=>a.finish()));
  // Viewport changes are delivered by Chromium, not by the Playwright clock.
  // Wait for the real resize handler before advancing its measurement frame.
  await page.evaluate(()=>{
    window.resized=new Promise(resolve=>window.addEventListener('resize',()=>resolve(),{once:true}));
  });
  await page.setViewportSize({width:1320,height:860});
  await page.evaluate(()=>window.resized);
  await page.clock.runFor(64);
  // The compositor uses wall time. Hold an actual animated card at mid-flight
  // so even a busy runner must exercise cancellation before natural completion.
  await page.evaluate(()=>{
    const observer=new MutationObserver(()=>{
      const card=document.querySelector('.ff-flight');
      const animation=card?.getAnimations()[0];
      if (!animation) return;
      observer.disconnect();
      animation.pause();
      animation.currentTime=animation.effect.getTiming().duration/2;
      card.dataset.midflight='true';
    });
    observer.observe(document.body,{childList:true,subtree:true});
  });
  await page.clock.fastForward(1550);
  await page.locator('.ff-flight[data-midflight]').waitFor();
  await page.getByTestId('factory.pause').click();
  assert.equal(await page.locator('.ff-flight').count(),0);
  await page.clock.fastForward(1550);
  assert.equal(await tracking.getAttribute('data-lane'),'build');
  await page.getByTestId('factory.pause').click();
  assert.equal(await page.locator('.ff-zoom').evaluate(e=>e.getAnimations().length),0);
  await page.clock.fastForward(1550);
  await page.locator('[data-testid="factory.tracking"][data-lane="verify"]').waitFor();
  assert.equal(await tracking.getAttribute('data-id'),id);
  assert.equal(await selected.getAttribute('data-card'),id);
  assert.ok((await tracking.innerText()).includes(await selected.locator('strong').innerText()));
});

test('factory follows system appearance and exposes scoped red/green, diff heatmap and merge state', async t => {
  const page=await board(t,()=>{
    const run={id:'run-proof',phase:'complete',candidateSha:'new',round:2,revision:'plan',platform:'web'};
    const image=sha256=>({type:'image/png',sha256});
    const initial={runs:[run],briefs:[],drafts:[]};
    window.loads=[];
    window.source={initial,project:{id:'p'},wf:{
      snapshot:async()=>initial,
      async invoke(project,action,input) {
        if(action==='read_run_artifact'){
          window.loads.push(input.ref.sha256);
          return {base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',nextOffset:null};
        }
        const functional={check:'functional',revision:'plan',platform:'web'};
        return {...run,requiredChecks:['functional','night'],gitHandoff:{baseSha:'base'},
          mergeChecks:{candidateSha:'new',baseSha:'base',revision:'plan',round:2,eligible:true,
            tdd:{status:'PASS',cases:2,redIds:['C01']},visual:{status:'PASS'}},
          stageAttempts:[{stage:'tdd-red',result:{checks:[{...functional,candidateSha:'base',
            cases:[{id:'C01',status:'FAIL',frames:[image('before')]}]}]}}],
          evidence:[{...functional,candidateSha:'new',status:'PASS',cases:[{id:'C01',status:'PASS',frames:[image('after')]}]},
            {check:'night',status:'PASS',candidateSha:'new',visualDiff:{theme:'dark',diffPercent:0.12,maxDiffPercent:0.5,
              images:{truth:image('truth'),actual:image('actual'),diff:image('heat')}}}]};
      }
    }};
  });
  const panel=page.getByTestId('factory.panel');
  const bg=()=>panel.evaluate(el=>getComputedStyle(el).backgroundColor);
  assert.equal(await panel.getAttribute('data-appearance'),'dark');
  await page.getByTestId('factory.theme.auto').click();
  await page.emulateMedia({colorScheme:'dark'});
  const dark=await bg();
  await page.emulateMedia({colorScheme:'light'});
  assert.notEqual(dark,await bg());
  await page.getByTestId('factory.theme.dark').click();
  assert.equal(dark,await bg());
  const checks=page.getByTestId('factory.checks');
  await checks.getByText('TDD · 红 → 绿').click();
  const dialog=page.getByRole('dialog',{name:'测试证据'});
  assert.match(await dialog.innerText(),/C01 · FAIL → PASS/);
  // A restricted preview cannot write the clipboard. Its fallback must be the
  // same scoped read-only instruction as a normal browser would copy.
  await dialog.getByTestId('factory.copyReview').click({ timeout:2000 });
  const prompt=await dialog.getByRole('textbox').inputValue();
  assert.match(prompt,/^\$devbaton-factory/);
  assert.match(prompt,/只读/);
  assert.match(prompt,/projectId=p&run=run-proof/);
  assert.match(prompt,/candidateSha.*new/);
  assert.match(prompt,/round.*2/);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copied=text}}));
  await dialog.getByTestId('factory.copyReview').click();
  assert.equal(await page.evaluate(()=>window.copied),prompt);
  assert.equal(await dialog.getByRole('textbox').count(),0);
  assert.deepEqual(await page.evaluate(()=>loads),[]);
  await dialog.getByRole('button',{name:/查看截图对照/}).click();
  await dialog.locator('img').nth(1).waitFor();
  assert.deepEqual((await page.evaluate(()=>loads)).sort(),['after','before']);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await checks.getByText('视觉 · 通过').click();
  const visual=page.getByRole('dialog',{name:'视觉差异'});
  assert.match(await visual.innerText(),/深色 · 阈值 0.5%/);
  await visual.getByRole('button',{name:/查看截图/}).click();
  await visual.getByAltText('差异热力图').waitFor();
  assert.deepEqual((await page.evaluate(()=>loads)).sort(),['actual','after','before','heat','truth']);
  await visual.getByRole('button',{name:'关闭证据'}).click();
  assert.equal(await panel.isVisible(),true);
});

test('run detail offers one scoped PR confirmation only after both checks and ignores canceled actions', async t=>{
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true,reducedMotion:'reduce'});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<html lang="zh-CN"><div id="app"></div></html>');
  const bundle=require('esbuild').buildSync({
    stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {RunDetail} from './web/src/views/RunDetail';
      const root=createRoot(document.getElementById('app'));
      window.writes=[];
      window.show=(status)=>{
        const run={id:'run',title:'任务明细',phase:'complete',candidateSha:'c'.repeat(40),platform:'web',profile:'delivery',
          repository:'demo/app',target:'dev',pr:{number:18},round:2,revision:'r',decision:{action:'draft_pr',acceptanceKey:'key'},
          mergeBase:'b'.repeat(40),requiredChecks:['functional','visual'],tasks:[],jobs:{},evidence:[],events:[],
          mergeChecks:{round:status==='STALE'?1:2,baseSha:'b'.repeat(40),candidateSha:'c'.repeat(40),revision:'r',
            eligible:status!=='FAIL',visual:{status:status==='FAIL'?'FAIL':'PASS'},tdd:{status:'PASS',redIds:['save']}}};
        const wf={invoke:async(project,action,args)=>{
          if(action==='run_delta')return {run};
          if(action!=='merge_pr')throw Error(action);
          writes.push({project,action,args});
          run.mergeResult={status:'merged'};
          delete run.mergeBase;
        }};
        root.render(<RunDetail key={status} runId="run" project={{id:'p'}} info={null} draftsMeta={[]} runsMeta={[]}
          deps={{wf,store:{state:{view:'plan'}}}} onReload={()=>{}} onFallbackDraft={()=>{}}/>);
      };
      show('FAIL');
    `},write:false,bundle:true,define:{'process.env.NODE_ENV':'"production"'}
  });
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const merge=page.getByTestId('run.merge');
  const checks=page.getByTestId('run.mergeChecks');
  await checks.getByText('禁止自动合入').waitFor();
  assert.equal(await merge.count(),0);
  await page.evaluate(()=>show('STALE'));
  await checks.waitFor({state:'hidden'});
  assert.equal(await merge.count(),0);
  await page.evaluate(()=>show('PASS'));
  await merge.click();
  const modal=page.getByTestId('run.confirm');
  assert.match(await modal.innerText(),/demo\/app #18/);
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>writes),[]);
  await merge.click();
  await page.getByTestId('run.approve').click();
  await checks.getByText('已合入').waitFor();
  assert.equal(await merge.count(),0);
  assert.deepEqual(await page.evaluate(()=>writes),[{project:'p',action:'merge_pr',args:{
    runId:'run',repository:'demo/app',target:'dev',number:18,sha:'c'.repeat(40),baseSha:'b'.repeat(40),
    acceptanceKey:'key',confirm:true}}]);
  assert.deepEqual(errors,[]);
});
