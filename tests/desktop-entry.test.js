const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {chromium}=require('playwright-core');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const {bridge}=require('../delivery/desktop.cjs');
const {destination}=require('../delivery/desktop/open.cjs');
const {online}=require('../delivery/desktop/online.cjs');

async function fixture(t) {
  const project={id:'shop',label:'Shop',online:true,profile:'local'};
  const calls=[];
  const registry={
    bindings:{match:()=>({directory:process.cwd(),projectId:project.id,identity:'shop-binding'})},
    isInbox:()=>false,
    async list(){return [project];},
    async resolve(id){
      assert.equal(id,project.id);
      return {id,info:{...project,workspaceKey:'shop-binding'},async call(name,args){
        if(name==='list_runs')return {runs:[]};
        if(name==='inbox_list')return {items:[],collections:[],total:0};
        if(name==='list_briefs')return {briefs:[]};
        if(name==='create_brief') {
          calls.push(args.input);
          return {briefId:'B-1',version:1,original:{sources:[]}};
        }
        throw Error(name);
      }};
    }
  };
  const server=bridge(registry,0);
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const base='http://127.0.0.1:'+server.address().port;
  const open=async(...args)=>(await destination([...args,'--print'],base)).url;
  return {base,open,calls};
}

test('the launcher uses one origin, preserves filters, and rejects unknown pages before opening a browser',async t=>{
  const {open,base}=await fixture(t);
  assert.equal(await open('full'),base+'/?view=factory&projectId=shop');
  assert.equal(await open('demo'),base+'/demo/');
  assert.equal(await open('workflow'),base+'/?view=factory&projectId=shop');
  assert.equal(await open('workflow','web'),base+'/?view=factory&projectId=web');
  const settings=new URL(await open('settings','--directory',process.cwd()));
  assert.equal(settings.href,base+'/?view=factory&projectId=shop&settings=appearance');
  assert.equal(await open('brief'),base+'/?view=factory&projectId=shop&compose=brief');
  const panel=new URL(await open('ui','--collection','A & B'));
  assert.equal(panel.origin,base);
  assert.equal(panel.searchParams.get('collection'),'A & B');
  assert.equal(panel.searchParams.get('mode'),'ui');
  assert.match(panel.hash,/^#selection=[a-f0-9]{32}$/);
  await assert.rejects(open('ui','--link','https://example.org/'));
  await assert.rejects(open('workflow','../'));
  await assert.rejects(open('unknown'));
  const response=await fetch(base+'/demo/',{headers:{Origin:'chrome-extension://'+'a'.repeat(32)}});
  assert.equal(response.status,403);
});

test('demo, UI-only note and requirements with an attachment work in a browser without starting delivery',async t=>{
  const {open,base,calls}=await fixture(t);
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:820}});
  page.setDefaultTimeout(7500);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(await open('full'));
  assert.equal(await page.locator('a[href*="demo"]').count(),0);
  await page.goto(await open('demo'));
  await page.frameLocator('iframe').getByTestId('theme-dark').click();
  assert.match(await page.locator('#hint').innerText(),/深色/);
  await page.click('[data-mode="compare"]');
  assert.ok(await page.locator('#split').isVisible());
  assert.equal(await page.locator('a.brand').getAttribute('href'),'/');
  for (const mode of ['ui','brief']){
    const url=await open(mode,'--collection','designs');
    await page.goto(url);
    await page.waitForSelector('[data-mode="'+(mode==='ui'?'task':mode)+'"][aria-pressed="true"]');
    assert.equal(await page.locator('#workspaceNav').isVisible(),false);
    await page.fill('#note','Switch the theme');
    if(mode==='brief')await page.setInputFiles('#files',{name:'spec.md',mimeType:'text/markdown',buffer:Buffer.from('Require dark mode')});
    await page.click('#handoff');
    await page.locator('#state').filter({hasText:'读取右侧选择'}).waitFor();
    const selectionId=new URLSearchParams(new URL(url).hash.slice(1)).get('selection');
    const data=await online('read_selection',{selectionId},base+'/mcp');
    assert.equal(data.mode,mode);
    if(mode==='ui'){
      assert.deepEqual(data.designs,[]);
      assert.equal(data.note,'Switch the theme');
      assert.equal(calls.length,0);
    }else{
      assert.equal(data.briefId,'B-1');
      assert.equal(calls.length,1);
      assert.equal(calls[0].files[0].name,'spec.md');
      assert.equal(data.note,undefined);
    }
  }
  assert.deepEqual(errors,[]);
});

test('desktop links point directly to a project board, including a scoped human review',()=>{
  const {workspacePath}=require('../delivery/desktop/endpoint.cjs');
  for(const view of ['','home','plan','tasks','delivery','factory']){
    assert.equal(workspacePath('demo',new URLSearchParams({view})), '/?view=factory&projectId=demo');
  }
  assert.equal(workspacePath('demo',new URLSearchParams({runId:'R-2',accept:'T19'})),
    '/?view=factory&projectId=demo&run=R-2&accept=T19');
  assert.equal(workspacePath('demo',new URLSearchParams({draftId:'D1',accept:'T19'})),
    '/?view=factory&projectId=demo&draft=D1');
  assert.equal(workspacePath('demo',new URLSearchParams({view:'assets'})), '/?view=assets&projectId=demo');
});
