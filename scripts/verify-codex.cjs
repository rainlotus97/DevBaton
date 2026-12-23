'use strict';
// Exercise the installed plugin with the Codex runtime itself. No model turn,
// message, persistent thread, binding or publication.
const assert=require('node:assert/strict');
const {createInterface}=require('node:readline');
const spawn=require('cross-spawn');
async function verify(directory=process.cwd()){
  const cli=spawn('codex',['app-server'],{cwd:directory,windowsHide:true,stdio:['pipe','pipe','ignore']});
  const pending=new Map();
  let serial=0;
  const lines=createInterface({input:cli.stdout});
  lines.on('line',line=>{
    const {id,error,result}=JSON.parse(line);
    if(pending.has(id))pending.get(id)(error,result);
  });
  function call(method,params){
    const id=++serial;
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>finish(Error('Codex timeout: '+method)),30000);
      function finish(error,result){
        pending.delete(id);clearTimeout(timeout);
        if(error)reject(Error(error.message));else resolve(result);
      }
      pending.set(id,finish);
      cli.stdin.write(JSON.stringify({id,method,params})+'\n');
    });
  }
  try{
    await call('initialize',{clientInfo:{name:'devbaton_check',version:'1.0.0'},capabilities:{experimentalApi:true}});
    cli.stdin.write('{"method":"initialized"}\n');
    const {data}=await call('skills/list',{cwds:[directory],forceReload:true});
    const skill=data.flatMap(x=>x.skills).find(s=>s.name.endsWith('devbaton-panel')&&s.enabled);
    assert.ok(skill,'DevBaton skill unavailable');
    const {thread}=await call('thread/start',{cwd:directory,ephemeral:true,approvalPolicy:'never',sandbox:'read-only'});
    async function invoke(tool,args){
      const r=await call('mcpServer/tool/call',{threadId:thread.id,server:'devbaton_panel',tool,arguments:{directory,...args}});
      if(r.isError)throw Error(r.content[0].text);
      return r.structuredContent??JSON.parse(r.content[0].text);
    }
    const {panelId,url,projectId}=await invoke('open_panel',{});
    assert.ok(url.startsWith('http://127.0.0.1:47653/codex/#')&&panelId);
    const context=await invoke('panel_context',{panelId});
    assert.equal(context.projectId,projectId);
    assert.equal(context.display.state,'waiting');
    assert.deepEqual(context.annotations,[]);
    console.log({skill:skill.name,projectId,unbound:context.unbound,annotations:context.annotations.length});
    if(process.argv.includes('--browser')){
      // Only use a temporary thread's in-memory note. Never touch a project
      // requirement, binding, review decision or dispatch during this check.
      assert.ok(projectId,'Open the check from an already connected project');
      const browser=await require('../packages/verifier/playwright-collector').launchBrowser(require('playwright-core').chromium);
      try{
        const page=await browser.newPage({viewport:{width:466,height:840}});
        page.setDefaultTimeout(12000);
        await page.goto(url);
        await page.getByRole('button',{name:'测试与评审',exact:true}).click();
        const run=page.locator('.db-box').filter({has:page.getByTestId('baton.runView')}).first();
        await run.getByTestId('baton.quote').first().click();
        const note='在临时会话中核对这次运行的证据';
        await page.getByLabel('批注内容').fill(note);
        await page.getByRole('button',{name:'关联到当前会话'}).click();
        await page.getByText(/已关联 1 条批注/).waitFor();
        const result=await invoke('panel_context',{panelId});
        assert.equal(result.display.state,'visible');
        assert.equal(result.display.tab,'测试与评审');
        assert.equal(result.annotations[0].text,note);
        assert.ok(result.annotations[0].reference.startsWith('运行 '));
        const next=await invoke('panel_context',{panelId,after:result.through});
        assert.deepEqual(next.annotations,[]);
        await page.getByText('当前会话已收到批注').waitFor();
        await page.getByRole('button',{name:'关闭',exact:true}).click();
        console.log('Codex tool → browser annotation → same Codex thread; no duplicate notes');
        const rows=page.getByTestId('baton.runView');
        for(let i=0;i<await rows.count();i++){
          await rows.nth(i).click();
          const dialog=page.getByRole('dialog');
          await dialog.locator('[aria-busy=false]').waitFor();
          const trace=dialog.getByTestId('baton.trace').first();
          if(!await trace.isVisible()){await page.keyboard.press('Escape');continue}
          await trace.click();
          const img=dialog.locator('.db-frame img').first();
          const skip=dialog.getByRole('button',{name:'跳到下一张截图'});
          await skip.or(img).first().waitFor();
          if(await skip.isVisible())await skip.click();
          await img.waitFor();
          assert.ok(await img.evaluate(async el=>{await el.decode();return el.naturalWidth>0}));
          assert.equal(page.url(),url);
          console.log('Decoded real evidence in shared dialog without navigation');
          return;
        }
        throw Error('当前项目最近的运行没有可回放的证据');
      }finally{await browser.close()}
    }
  }finally{lines.close();cli.stdin.end();cli.kill()}
}
verify().catch(e=>{console.error(e);process.exitCode=1});
