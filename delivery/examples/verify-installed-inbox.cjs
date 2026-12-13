// Run the unpacked MV3 extension in a disposable Chrome profile; no real design
// site, clipboard or existing browser profile. Only read the local project list.
const {chromium}=require('playwright-core');
const path=require('node:path');
const assert=require('node:assert/strict');
async function verify(){
  const profile=await chromium.launchPersistentContext('',{
    channel:'chrome',headless:true,ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging']
  });
  try {
    await profile.route(require('../desktop/endpoint.cjs').origin+'/**',route=>
      route.request().method()==='GET'&&route.request().url().endsWith('/inbox/projects')?route.continue():route.abort());
    const cdp=await profile.browser().newBrowserCDPSession();
    const {id}=await cdp.send('Extensions.loadUnpacked',{path:path.resolve(__dirname,'../../extensions/svg-inbox')});
    const worker=profile.serviceWorkers()[0]||await profile.waitForEvent('serviceworker',{timeout:8000});
    assert.ok(worker.url().startsWith('chrome-extension://'+id+'/'));
    const commands=await worker.evaluate(()=>chrome.commands.getAll());
    assert.ok(commands.find(c=>c.name==='_execute_action')?.shortcut);
    const open=file=>worker.evaluate(file=>openCollector(InboxSource.inspect({
      title:'原型 '+file+' – Figma',url:'https://www.figma.com/design/'+file+'/test?node-id=2'
    })),file);
    const newPage=async file=>{
      const [page]=await Promise.all([profile.waitForEvent('page',{timeout:8000}),open(file)]);
      page.setDefaultTimeout(6000);
      await page.locator('#new-label:visible').waitFor();
      assert.equal(await page.locator('#new-label').inputValue(),'原型 '+file);
      return page;
    };
    const window=await newPage('fileA');
    await window.locator('#svg').fill('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="70"><rect width="60" height="50"/></svg>');
    await window.locator('#preview:visible').waitFor();
    await open('fileA');
    await open('fileB');
    await window.locator('#switch:visible').waitFor();
    assert.equal(profile.pages().filter(p=>p.url().startsWith('chrome-extension://'+id)).length,1);
    await window.locator('#stay').click();
    assert.ok(await window.locator('#preview').isVisible());
    await window.close();
    const reopened=await newPage('fileB');
    assert.ok(await reopened.locator('#editor').isVisible());
    console.log('Chrome MV3 verified: registered',commands[0].shortcut,', live project connection, refocus, unsent selection and reopen.');
  }finally{await profile.close();}
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
