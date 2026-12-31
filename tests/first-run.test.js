'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require('playwright-core');
const {launchBrowser,parseSvgAndCaptureGroundTruth}=require('../packages/verifier/playwright-collector');
const {prepare}=require('../scripts/install.cjs');
const {connectCodex,onboarding}=require('../delivery/desktop/onboarding.cjs');
const {configureClient,deviceFlow}=require('../delivery/github-auth.cjs');
const {resolve}=require('../delivery/workflow-config.cjs');
const {briefDocument,planGaps}=require('../delivery/panel/documents');
function temporary(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton fresh-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('clean Windows bootstrap hides npm, reuses an intact install and preserves custom skills',t=>{
  const dir=temporary(t);
  fs.writeFileSync(path.join(dir,'package.json'),'{"dependencies":{"a":"1"}}');
  fs.writeFileSync(path.join(dir,'package-lock.json'),'{}');
  const calls=[];
  const run=(cmd,args,options)=>{
    calls.push([cmd,args.at(-1)]);
    assert.equal(options.windowsHide,true);
    assert.equal(options.cwd,dir);
    fs.mkdirSync(path.join(dir,'node_modules/a'),{recursive:true});
    fs.writeFileSync(path.join(dir,'node_modules/a/package.json'),'{}');
    return {status:0};
  };
  assert.equal(prepare(dir,run,'win32'),'installed');
  assert.equal(prepare(dir,run,'win32'),'ready');
  fs.unlinkSync(path.join(dir,'node_modules/a/package.json'));
  assert.equal(prepare(dir,run,'win32'),'installed');
  assert.equal(calls.length,2);
  assert.equal(calls[0][0],'cmd.exe');
  assert.match(calls[0][1],/^npm.cmd ci /);
  assert.match(calls[1][1],/^npm.cmd install --no-save /);
  const env={CODEX_HOME:dir};
  const cli=args=>{assert.equal(args[1],'list');return '[{"name":"devbaton","enabled":false}]';};
  assert.equal(connectCodex(false,env,cli).installed,0);
  assert.equal(connectCodex(true,env,cli).mcp,'unconfirmed');
  const file=path.join(dir,'skills/devbaton-web/SKILL.md');
  fs.writeFileSync(file,'custom');
  assert.equal(connectCodex(true,env,cli).preserved,1);
  assert.equal(fs.readFileSync(file,'utf8'),'custom');
});
test('GitHub setup pins project, accepts only public client id and does not request access',async t=>{
  const config={state:temporary(t),github:{repository:'team/demo'},stages:{publish:'local:publish'}};
  const registry={resolve:async()=>({info:{workspaceKey:'one'},setupGithub:id=>configureClient(config,id)})};
  const input={action:'github',projectId:'demo',binding:'one',clientId:'0123456789abcdef1234'};
  await assert.rejects(onboarding(registry,{...input,binding:'old'}),/项目已变化/);
  if(process.env.DEVBATON_GITHUB_CLIENT_ID)return;
  await assert.rejects(onboarding(registry,{...input,clientId:'ghp_private_key'}));
  await onboarding(registry,input);
  assert.deepEqual(await deviceFlow(config,'status',()=>assert.fail()),{status:'disconnected',configured:true,editable:true,localPublisher:true});
});
test('GitHub status separates local credentials from the push destination without disclosing either',async t=>{
  const repo=temporary(t);
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:repo,stdio:'ignore'});
  git('init');
  git('remote','add','origin',repo);
  const config={repo,github:{repository:'team/demo',tokenEnv:'DEVBATON_TEST_CREDENTIAL'},stages:{publish:'local:publish'}};
  process.env.DEVBATON_TEST_CREDENTIAL='fixture-only';
  t.after(()=>{delete process.env.DEVBATON_TEST_CREDENTIAL;});
  const status=()=>deviceFlow(config,'status',()=>assert.fail('Unexpected network request'));
  const result=await status();
  assert.equal(result.localCredential,'environment');
  assert.equal(result.pushTarget,'local');
  assert.ok(!JSON.stringify(result).includes(repo));
  assert.ok(!JSON.stringify(result).includes('fixture-only'));
  git('remote','set-url','--push','origin','git@github.com:team/demo.git');
  assert.equal((await status()).pushTarget,'match');
  git('remote','set-url','--push','--add','origin','git@github.com:team/other.git');
  assert.equal((await status()).pushTarget,'mismatch');
  delete process.env.DEVBATON_TEST_CREDENTIAL;
  assert.equal((await status()).localCredential,'none');
});
test('design adapters preserve reference pixels, expose hits and flag disagreement without executing rules',async t=>{
  const {summary}=require('../packages/ir2-core/design-context');
  const cfg=require('yaml').parse(fs.readFileSync(path.resolve(__dirname,'../docs/examples/design-adapters.yaml'),'utf8'));
  const {preprocess}=resolve(cfg).design;
  const trend=preprocess.adapters[0];
  for(const row of [{...trend,run:'abc'},{...trend,match:{source:'svg'}},{...trend,match:{attribute:'href',equals:'abc'}}])
    assert.throws(()=>resolve({design:{preprocess:{adapters:[row]}}}),/适配/);
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="180" height="100"><rect id="signal" data-kind="trend" width="130" height="60" fill="navy"/><text x="12" y="90">保存</text></svg>';
  const parse=rules=>parseSvgAndCaptureGroundTruth(browser,svg,'svg',{adapters:rules});
  const original=await parse([]),adapted=await parse(preprocess.adapters);
  assert.deepEqual(original.groundTruthPng,adapted.groundTruthPng);
  assert.deepEqual(adapted.irDoc.meta.adapters.hits,{trend:1,'save-action':1});
  assert.ok(summary(adapted.irDoc).inferred.roles.some(r=>r.includes('TrendChart')));
  const {irDoc}=await parse([trend,{...trend,id:'conflict',kind:'gauge'}]);
  assert.equal(irDoc.meta.adapters.conflicts,1);
  assert.ok(summary(irDoc).inferred.roles.some(r=>r.includes('unresolved')));
});
test('Story and case downloads retain decisions, dependencies, preconditions and false assertions',()=>{
  const plan={title:'保存',behaviors:[{id:'A',requirement:'save',cases:['T'],architecture:'store',codeDesign:'saveSettings',flow:'persist',edgeCases:'offline',sources:['d']}],
    cases:[{id:'T',check:'functional',expected:'disabled',precondition:'signed in',steps:[{action:'assertChecked',testId:'alarm',expected:false}]}],
    tasks:[{id:'s',title:'wire',dependsOn:['setup'],behaviors:['A']}]};
  const item={plan,version:3};
  assert.match(briefDocument(item,'Story'),/store[\s\S]*saveSettings[\s\S]*setup/);
  assert.match(briefDocument(item,'用例'),/signed in[\s\S]*alarm · false/);
  assert.deepEqual(planGaps(plan),[]);
  const {normalizeRows}=require('../delivery/export-xlsx.cjs');
  assert.match(normalizeRows(plan)[0].steps,/alarm.*勾选状态为 false/);
  plan.cases[0].steps=[{action:'visible'}];
  assert.match(planGaps(plan).join(),/可见性/);
});
test('device setup selects a ready agent without requiring any account or project data',async t=>{
  const dir=temporary(t);
  const file=path.join(dir,'projects.json');
  fs.writeFileSync(file,'{"projects":[]}');
  const desk=require('../delivery/desktop.cjs').bridge(require('../delivery/desktop/projects.cjs').projects(file),0);
  await once(desk,'listening');
  t.after(()=>{desk.closeAllConnections();desk.close();});
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const home='http://127.0.0.1:'+desk.address().port;
  for(const scenario of ['agy','offline','slow']){
    const page=await browser.newPage({viewport:{width:1280,height:760},colorScheme:scenario==='agy'?'dark':'light'});
    const errors=[],actions=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.route('**/onboarding',route=>{
      actions.push(route.request().postDataJSON().action);
      if(scenario==='slow')return;
      if(scenario==='offline')return route.abort();
      return route.fulfill({json:{runners:[{engine:'agy',ready:true,resume:true}],defaultEngine:'agy'}});
    });
    await page.goto(home+(scenario==='agy'?'/?setup=1':'/'));
    const welcome=page.getByTestId('device.welcome');
    await welcome.waitFor();
    if(scenario!=='slow')await page.locator('.dv-welcome:not([data-state="checking"])').waitFor();
    assert.equal(await welcome.locator('li').count(),2);
    assert.equal(await welcome.locator('input,select,textarea').count(),0);
    assert.equal(await page.locator('#setupPanel[open],#bindings[open]').count(),0);
    await page.getByTestId('device.start').click();
    await page.getByTestId('workspace.empty').waitFor();
    assert.match(await page.getByTestId('workspace.empty').innerText(),/添加项目|Add project/);
    assert.equal(await page.evaluate(()=>localStorage.getItem('devbaton.device.engine')),scenario==='agy'?'agy':null);
    await page.reload();
    await page.getByTestId('workspace.empty').waitFor();
    assert.equal(await welcome.count(),0);
    assert.deepEqual(actions,['runners']);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('isolated workbench opens the guide and real read-only project standards from More', {timeout:45000},async t=>{
  const port=await new Promise(resolve=>{
    const server=require('node:net').createServer().listen(0,'127.0.0.1',()=>{
      const port=server.address().port;
      server.close(()=>resolve(port));
    });
  });
  const close=await require('../delivery/examples/independent-pilot.cjs').start(port,'');
  t.after(close);
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  const onboarding=[];
  page.on('request',r=>{if(r.url().endsWith('/onboarding'))onboarding.push(r.url());});
  await page.goto('http://127.0.0.1:'+port+'/');
  for(const name of ['setup','standards']){
    await page.getByTestId('workspace.more').click();
    await page.getByTestId(name+'.open').click();
    await page.getByTestId(name+'.panel').waitFor();
    if(name==='setup'){
      await page.getByText('桌面客户端与技能',{exact:true}).waitFor();
      assert.equal(await page.locator('#setupSteps button').count(),0);
    }else{
      await page.locator('#standardsBody').waitFor();
      assert.equal(await page.getByTestId('standards.save').isDisabled(),true);
      assert.equal(await page.getByTestId('standards.story').inputValue(),'off');
      for (const name of ['story','cases']) {
        const trigger=page.getByTestId('standards.'+name+'.trigger');
        await trigger.waitFor();
        assert.equal(await trigger.innerText(),'关闭');
        assert.ok(await trigger.isDisabled());
      }
      await page.getByTestId('standards.svg').click();
      await page.getByTestId('standards.adapters').waitFor();
    }
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(onboarding,[]);
});

test('release settings explain all four choices and only confirmed repair sets the runner push URL',async t=>{
  const dir=temporary(t),repo=path.join(dir,'runner'),source=path.join(dir,'source');
  const exec=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8',windowsHide:true}).trim();
  for(const folder of [repo,source])exec('init','-q',folder);
  exec('-C',source,'remote','add','origin','git@github.com:team/demo.git');
  const git=(...args)=>exec('-C',repo,...args);
  git('remote','add','origin',source);
  const config={project:'example',repo,platform:'web',profile:'delivery',state:path.join(dir,'state'),
    agents:{},requiredChecks:[],github:{repository:'team/demo',target:'dev',tokenEnv:'DEVBATON_FIXTURE_EMPTY'},
    stages:{publish:'local:publish'}};
  const {serve,tool,record}=require('../delivery/mcp.cjs');
  const workspaceKey=require('../delivery/inbox.cjs').workspaceKey(config);
  const info={...config,workspaceKey,agents:[],git:await require('../delivery/git-config.cjs').inspectGit(config)};
  const handlers={
    project_info:()=>info,list_runs:()=>({runs:[]}),list_drafts:()=>({drafts:[]}),
    list_briefs:()=>({briefs:[]}),list_components:()=>({bundles:[]}),
    github_device_auth:({action})=>deviceFlow(config,action,()=>assert.fail('No network expected'))
  };
  const tools=Object.fromEntries(Object.entries(handlers).map(([n,fn])=>[n,tool(n,record,fn)]));
  const wf=serve('release-test',tools,{port:0,workspaceKey,panel:require('../delivery/panel.cjs').panel(config)});
  await once(wf,'listening');
  t.after(()=>{wf.closeAllConnections();wf.close();});
  const file=path.join(dir,'projects.json');
  fs.writeFileSync(file,JSON.stringify({projects:[{id:'example',label:'Example',config:'project.json'}]}));
  fs.writeFileSync(path.join(dir,'project.json'),JSON.stringify({...config,port:wf.address().port}));
  const registry=require('../delivery/desktop/projects.cjs').projects(file);
  const desk=require('../delivery/desktop.cjs').bridge(registry,0);
  await once(desk,'listening');
  t.after(()=>{desk.closeAllConnections();desk.close();});
  const input={projectId:'example',binding:workspaceKey,action:'githubPush',confirmed:true,protocol:'https',remote:'origin',repository:'team/demo'};
  for(const change of [{binding:'wrong'},{repository:'someone/else'},{confirmed:false},{protocol:'file'}]){
    await assert.rejects(onboarding(registry,{...input,...change}));
  }
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1220,height:860}});
  page.setDefaultTimeout(10000);
  await page.goto('http://127.0.0.1:'+desk.address().port+'/?view=home&projectId=example&setup=release');
  const modal=page.getByRole('dialog',{name:/Git 与发布策略配置|Git & Release Policy/});
  const change=modal.getByRole('button',{name:/修改推送地址|Change push URL/});
  await change.waitFor();
  assert.equal(await modal.locator('input[name=release-mode]').count(),4);
  await modal.locator('input[value=local_branch]').check();
  assert.equal(await change.count(),0);
  await modal.locator('input[value=push]').check();
  await change.click();
  await modal.getByRole('button',{name:/暂不修改|Keep current URL/}).click();
  assert.equal(git('remote','get-url','--push','origin'),source);
  await change.click();
  assert.ok(await modal.locator('input[value=ssh]').isChecked());
  await modal.locator('input[value=https]').check();
  await modal.getByText('https://github.com/team/demo.git',{exact:true}).waitFor();
  await modal.locator('input[value=ssh]').check();
  await modal.getByText('git@github.com:team/demo.git',{exact:true}).waitFor();
  await modal.getByRole('button',{name:/确认修改推送地址|Confirm push URL/}).click();
  await modal.getByText(/推送地址已匹配|Push URL matches/).waitFor();
  assert.equal(git('remote','get-url','origin'),source);
  assert.equal(git('remote','get-url','--push','--all','origin'),'git@github.com:team/demo.git');
  await assert.rejects(onboarding(registry,input),/推送地址已变化/);
  await page.reload();
  await modal.getByText(/推送地址已匹配|Push URL matches/).waitFor();
});
