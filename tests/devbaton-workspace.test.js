const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
const {bridge}=require('../delivery/desktop.cjs');
const {projects}=require('../delivery/desktop/projects.cjs');
const {overview}=require('../delivery/desktop/overview.cjs');

test('a single project overview reports real waiting states and excludes source and repository data',async()=>{
  const registry={
    tasks:{call:(_,args)=>args.status==='verify'?{total:0,items:[]}:
      {total:1,items:[{taskId:'T-1',status:'open',title:'Update',note:'private text'}]}},
    resolve:async()=>({info:{profile:'sample',repo:'private directory'},call:async name=>name==='list_runs'?
      {runs:[{phase:'complete'},{phase:'test',id:'r1',reason:'device_unavailable',message:'private error',paused:true}]}:{drafts:[]}})
  };
  const data=await overview(registry,'example');
  assert.equal(data.attention,1);
  assert.equal(data.run.id,'r1');
  assert.equal(data.open,1);
  assert.doesNotMatch(JSON.stringify(data),/private/);
});

test('full workspace creates a project without a repo, tracks a task, resumes a local brief and exports four formats',{timeout:60000},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'devbaton-home-'));
  const registryFile=path.join(temp,'registry.json');
  fs.writeFileSync(registryFile,'{"projects":[]}');
  const registry=projects(registryFile);
  const server=bridge(registry,0);
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/';
  t.after(()=>{server.closeAllConnections();server.close();fs.rmSync(temp,{recursive:true,force:true});});
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:340,height:780}});
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);
  page.on('dialog',d=>{errors.push(d.message());void d.dismiss();});
  await page.getByTestId('device.start').click();
  await page.click('#createLocal');
  await page.getByTestId('project.setup').waitFor();
  await page.getByRole('link',{name:'创建空白项目'}).click();
  await page.fill('#newName','  ');
  await page.click('#newLocal .primary');
  assert.equal(await page.getAttribute('#newName','aria-invalid'),'true');
  assert.equal((await registry.list()).length,0);
  await page.fill('#newName','Inbox');
  await page.click('#newLocal .primary');
  await page.getByTestId('home.empty').waitFor();
  await page.click('#moreMenu summary');
  await page.click('#storageOpen');
  await page.waitForSelector('.storage-metrics strong');
  await page.keyboard.press('Escape');
  await page.click('#moreMenu summary');
  await page.click('#newProjectEntry');
  await page.getByTestId('project.setup').waitFor();
  await page.keyboard.press('Escape');
  await page.getByTestId('home.empty').waitFor();
  assert.equal((await registry.list()).length,1);
  await page.click('#newAction summary');
  await page.click('#startTask');
  await page.fill('#note','One change');
  await page.click('#saveTask');
  await page.locator('#viewTask').waitFor();
  await page.click('#reset');
  await page.click('#home');
  await page.locator('#homeContent').filter({hasText:'One change'}).waitFor();
  await page.reload();
  await page.waitForSelector('#projectHome');
  assert.equal(await page.innerText('#projectName'),'Inbox');
  assert.equal(await page.locator('#firstPick').isVisible(),false);
  assert.equal(await page.locator('#unifiedFrame').count(),0);
  assert.equal(await page.locator('#boardRuns').isVisible(),false);
  await page.locator('#homeContent .wb-list-item').filter({hasText:'One change'}).click();
  await page.locator('#taskInfo').filter({hasText:'待处理'}).waitFor();
  await page.click('#closeTasks');
  await page.locator('#homeContent .wb-list-item').filter({hasText:'One change'}).waitFor();
  await page.click('#newAction summary');
  await page.click('#startBrief');
  await page.fill('#note','Plan a change');
  await page.setInputFiles('#files',{name:'inputs.md',mimeType:'text/markdown',buffer:Buffer.from('# Requirements')});
  await page.click('#handoff');
  await page.locator('#count').filter({hasText:'需求已保存'}).waitFor();
  await page.click('#reset');
  await page.waitForFunction(()=>document.querySelector('#brief').options.length===2);
  await page.click('[data-select=brief]');
  await page.locator('.uf-options [data-value]').last().click();
  await page.click('#handoff');
  assert.match(await page.locator('#prompt').inputValue(),/briefId/);
  await page.click('#assets');
  await page.locator('#importSVG').waitFor();
  assert.equal(await page.locator('#starters').isVisible(),false);
  await page.click('#importSVG');
  await page.fill('#svgName','Title');
  await page.fill('#svgInput','<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="42" height="24"/></svg>');
  await page.click('#uploadForm .primary');
  await page.click('#grid [data-design]');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
  await page.click('#handoff');
  assert.match(await page.inputValue('#assetRef'),/design_catalog/);
  await page.evaluate(()=>delete navigator.clipboard);
  await page.click('#useTask');
  assert.equal(await page.inputValue('#note'),'');
  assert.equal(await page.locator('#taskKind').count(),0);
  assert.equal(await page.locator('#saveTask').isEnabled(),true);
  await page.click('#saveTask');
  await page.locator('#viewTask').waitFor();
  await page.click('#home');
  await page.click('#switchProject');
  await page.click('.removeProject');
  await page.click('#removeProject [data-close]');
  assert.equal((await registry.list()).length,1);
  await page.click('.removeProject');
  await page.click('#confirmDelete');
  await page.locator('#projectList li').waitFor({state:'detached'});
  assert.equal((await registry.list()).length,0);
  await page.click('#moreMenu summary');
  await page.click('#binEntry');
  await page.click('#deletedList button');
  await page.locator('#binStatus').filter({hasText:'回收站为空'}).waitFor();
  await page.click('#recycle [data-close]');
  // The restored workspace is still this device's last real project.
  await page.getByTestId('workspace.home').waitFor();
  assert.equal(await page.innerText('#projectName'),'Inbox');
  await page.locator('#homeContent .wb-list-item').nth(1).waitFor();
  const scope='&projectId='+encodeURIComponent((await registry.list())[0].id);
  await page.goto(url+'?view=new-project'+scope);
  await page.locator('#newProject[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.goto(url+'?view=storage'+scope);
  await page.locator('.storage-metrics').waitFor();
  await page.keyboard.press('Escape');
  await page.goto(url+'?view=help'+scope);
  await page.fill('#commandSearch','导出');
  assert.match(await page.locator('#commandRows').innerText(),/testui/);
  await page.fill('#commandSearch','technical');
  assert.match(await page.locator('#commandRows').innerText(),/devbaton-task/);
  await page.fill('#commandSearch','$devbaton-mobile');
  assert.match(await page.locator('#commandRows').innerText(),/\$devbaton-mobile/);
  await page.keyboard.press('Escape');
  await page.click('#planNav');
  await page.locator('#planContent .wb-list-item').filter({hasText:'Plan a change'}).click();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
  await page.getByRole('button',{name:'复制讨论指令给当前对话'}).click();
  await page.locator('#planContent .wb-sub').filter({hasText:/briefId/}).waitFor();
  await page.locator('#planContent .wb-list-item').filter({hasText:'勾选单任务复制编排指令'}).click();
  await page.getByRole('button',{name:'详情'}).first().click();
  await page.waitForSelector('#taskDetail');
  for(const status of ['verify','doing']){
    await page.click('button[data-select=taskStatus]');
    await page.click('.uf-options [data-value='+status+']');
    if(status==='doing'){
      assert.equal(await page.innerText('#updateTask'),'打回修改');
      await page.fill('#taskMessage','请修正窄屏溢出');
    }
    await page.click('#updateTask');
    await page.locator('#taskInfo').filter({hasText:status==='verify'?'待验收':'进行中'}).waitFor();
  }
  assert.match(await page.innerText('#taskHistory'),/打回修改/);
  await page.click('#closeTasks');
  const ticketBoxes=page.locator('#planContent input[type=checkbox]');
  await ticketBoxes.nth(0).check();
  await ticketBoxes.nth(1).check();
  await page.getByRole('button',{name:'复制编排指令给当前对话'}).click();
  const ref=await page.locator('#planContent textarea[readonly]').inputValue();
  assert.equal(ref.match(/T-[0-9a-f]{10}/g).length,2);
  assert.doesNotMatch(ref,/One change|<svg/);
  await page.click('#testsNav');
  assert.equal(await page.locator('#projectList').isVisible(),false);
  assert.equal(await page.locator('#sampleRun,#demo,#tryDemo').count(),0);
  await page.locator('#deliveryContent .wb-empty').waitFor();
  await page.click('#testKit');
  assert.equal(await page.inputValue('#caseInput'),'');
  await page.click('#restoreExample');
  for(const [target,filename] of Object.entries({web:'web-page-cases.json',arkui:'arkui-page-cases.json',
    ios:'DevBatonUITests.swift',android:'DevBatonUITests.kt'})){
    await page.click('[data-format='+target+']');
    await page.click('#generate');
    await page.locator('#exportCode').waitFor();
    assert.equal(await page.locator('#exportSummary').textContent(),filename+' · 尚未执行');
    assert.ok((await page.locator('#exportCode').inputValue()).includes('save_state'));
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  assert.equal((await registry.list()).length,1);
  const extension={method:'POST',headers:{Origin:'chrome-extension://'+'a'.repeat(32),'Content-Type':'application/json','X-UIForge-Inbox':'1'},body:'{}'};
  for(const route of ['overview','export-ui','projects/recycle','tests/sample','delivery-index','delivery-flow']) assert.equal((await fetch(url+route,extension)).status,404);
});

test('business plans, test cases and explicit sandbox links stay separate', {timeout:45000},async t=>{
  const items=[
    {id:'training',label:'Hidden sample',example:true,profile:'delivery',online:true},
    {id:'web',label:'Shop',profile:'delivery',online:true},
    {id:'verify',label:'Build',profile:'candidate',online:true},
    {id:'offline',label:'Offline',online:false}
  ];
  const methods=[];
  const registry={
    list:async()=>items,
    resolve:async id=>{
      const item=items.find(p=>p.id===id);
      assert.ok(item?.online);
      return {id,info:{profile:item.profile,defaultAgent:'builder',reviewAgent:'critic',qaAgent:'tester',policy:{concurrency:3},
        checkModes:{functional:'web'},testChecks:['functional']},call:async action=>{
        methods.push(action);
        if(action==='list_drafts')return {drafts:[{id:id+'-draft',title:item.label+' plan',version:2}]};
        if(action==='list_runs')return {runs:[]};
        throw Error(action);
      }};
    },
    tasks:{call:(_,args)=>{assert.equal(args.action,'list');return {total:0,items:[]};}}
  };
  const server=bridge(registry,0);
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:350,height:800}});
  const page=await context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(origin);
  await page.waitForSelector('[data-project-id=web]');
  items.push({id:'another',label:'Added from CLI',profile:'inbox',online:true});
  await page.click('#refreshProjects');
  await page.waitForSelector('[data-project-id=another]');
  assert.equal(await page.locator('[data-project-id=training]').count(),0);
  await page.click('[data-select-project=web]');
  await page.getByTestId('workspace.home').waitFor();
  assert.equal(await page.locator('#unifiedFrame').count(),0);
  assert.equal(await page.locator('#planNav').isVisible(),true);
  assert.equal(await page.locator('#testsNav').isVisible(),true);
  await page.locator('#homeContent').filter({hasText:'Shop plan'}).waitFor();
  assert.match(await page.innerText('#homeContent'),/builder[\s\S]*3/);
  await page.goto(origin+'/?view=plan&projectId=web');
  await page.locator('#planContent').filter({hasText:'Shop plan'}).waitFor();
  assert.equal(await page.locator('#deliveryProject').count(),0);
  await page.goto(origin+'/?view=tests&projectId=web');
  await page.locator('#deliveryContent').filter({hasText:'Shop plan'}).waitFor();
  await page.click('#switchProject');
  await page.click('[data-select-project=verify]');
  await page.locator('#deliveryContent').filter({hasText:'Build plan'}).waitFor();
  await page.click('#home');
  await page.getByTestId('workspace.home').waitFor();
  const tab=await page.context().newPage();
  tab.setDefaultTimeout(6000);
  await tab.goto(origin+'/?view=home&projectId=web');
  await tab.getByTestId('workspace.home').waitFor();
  await page.reload();
  await page.getByTestId('workspace.home').waitFor();
  assert.equal(await page.innerText('#projectName'),'Build');
  assert.equal(await tab.innerText('#projectName'),'Shop');
  await tab.goto(origin+'/?view=home');
  await tab.getByTestId('workspace.home').waitFor();
  assert.equal(await tab.innerText('#projectName'),'Build');
  await tab.goto(origin+'/?view=projects');
  await tab.locator('.chooseProject').first().waitFor();
  assert.equal(await tab.locator('#projectHome').isVisible(),false);
  await tab.close();
  await page.goto(origin+'/?view=plan&projectId=verify');
  await page.locator('#planContent').filter({hasText:'Build plan'}).waitFor();
  assert.doesNotMatch(await page.innerText('#planContent'),/后台 CLI 开工|builder/);
  await page.goto(origin+'/?view=plan&projectId=offline');
  await page.getByText('执行服务离线',{exact:false}).waitFor();
  assert.equal(await page.locator('#planContent a').count(),0);
  await page.goto(origin+'/?view=tests&projectId=training');
  await page.locator('#deliveryContent').filter({hasText:'Hidden sample plan'}).waitFor();
  assert.match(await page.innerText('#connection'),/演练/);
  // Visiting an explicit example must not replace the most recent real workspace.
  await page.goto(origin);
  await page.getByTestId('workspace.home').waitFor();
  assert.equal(await page.innerText('#projectName'),'Build');
  assert.doesNotMatch(await page.innerText('body'),/Hidden sample/);
  await page.goto(origin+'/?view=projects');
  await page.waitForSelector('.chooseProject');
  assert.equal(await page.locator('#projectHome').isVisible(),false);
  await page.goto(origin+'/?view=home&projectId=verify');
  await page.waitForSelector('#projectHome');
  assert.equal(await page.innerText('#projectName'),'Build');
  assert.doesNotMatch(await page.innerText('body'),/Hidden sample/);
  assert.ok(methods.every(m=>['list_runs','list_drafts','list_briefs','get_draft'].includes(m)));
});

test('More and New stay clickable across rail breakpoints, including before project selection and a live theme change',{timeout:45000},async t=>{
  const project={id:'shop',label:'A project with a long name',profile:'inbox',online:true};
  const server=bridge({
    list:async()=>[project],resolve:async()=>({...project,info:{profile:'inbox'}}),
    tasks:{call:()=>({items:[],total:0})}
  },0);
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:602,height:530},colorScheme:'dark'});
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:'+server.address().port+'/');
  await page.waitForSelector('.chooseProject');

  async function checkMenu(id,items,width){
    await page.setViewportSize({width,height:530});
    await page.click('#'+id+' summary');
    // Hit testing catches clipping from ancestor overflow even when the item
    // has a valid, visible bounding box according to the layout engine.
    await page.waitForFunction(ids=>ids.every(id=>{
      const button=document.getElementById(id);
      const {x,y,width,height}=button.getBoundingClientRect();
      return width&&height&&[.1,.9].every(r=>button.contains(document.elementFromPoint(x+width/2,y+height*r)));
    }),items);
    const fits=await page.evaluate(()=>{
      const rail=document.getElementById('rail'),logo=document.querySelector('#word svg').getBoundingClientRect();
      return logo.left>=0&&logo.top>=0&&logo.width===34&&logo.height===34&&
        rail.scrollWidth<=rail.clientWidth&&rail.scrollHeight<=rail.clientHeight&&
        document.documentElement.scrollWidth<=innerWidth;
    });
    assert.ok(fits,id+' at '+width);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#'+id).evaluate(el=>el.open),false);
  }
  const menu=['helpEntry','openBindings','binEntry','themePicker'];
  for(const width of [602,320,920,921,1220])await checkMenu('moreMenu',menu,width);
  await page.click('.chooseProject');
  await page.waitForSelector('#newAction');
  for(const width of [320,602,920,921,1220]){
    await checkMenu('moreMenu',['newProjectEntry','storageOpen',...menu,'langPicker'],width);
    await checkMenu('newAction',['startTask','startBrief'],width);
  }
  for(const colorScheme of ['dark','light','dark']){
    await page.emulateMedia({colorScheme});
    const colors=await page.evaluate(()=>['body','#rail','#newAction summary'].map(sel=>{
      const style=getComputedStyle(document.querySelector(sel));
      return [style.color,style.backgroundColor];
    }));
    for(const [text,background] of colors){
      const shade=rgb=>{
        const channels=rgb.match(/\d+/g).map(Number);
        assert.equal(new Set(channels).size,1,rgb);
        return channels[0];
      };
      assert.ok(Math.abs(shade(text)-shade(background))>140);
    }
    assert.equal(colors[0][1]===colors[1][1],false);
    assert.equal(Number(colors[0][1].match(/\d+/)[0])<128,colorScheme==='dark');
  }

  const other=await context.newPage();
  await other.goto(page.url());
  await other.waitForSelector('#newAction');
  await page.setViewportSize({width:320,height:530});
  await page.click('#moreMenu summary');
  const pick=name=>page.getByRole('radio',{name,exact:true}).check();
  const selected=tab=>tab.locator('#themePicker :checked').inputValue();
  const background=tab=>tab.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor);
  assert.equal(await selected(page),'auto');
  await pick('浅色');
  assert.equal(await background(page),'rgb(247, 247, 247)');
  await other.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  assert.equal(await selected(other),'light');
  await page.reload();
  await page.waitForSelector('#newAction');
  await page.click('#moreMenu summary');
  assert.equal(await selected(page),'light');
  assert.equal(await background(page),'rgb(247, 247, 247)');
  await page.emulateMedia({colorScheme:'light'});
  await pick('深色');
  assert.equal(await background(page),'rgb(24, 24, 24)');
  await pick('自动');
  assert.equal(await background(page),'rgb(247, 247, 247)');
  await other.waitForFunction(()=>!document.documentElement.dataset.theme);
  assert.equal(await selected(other),'auto');
  assert.equal(await background(other),'rgb(24, 24, 24)');
  await page.emulateMedia({colorScheme:'dark'});
  assert.equal(await background(page),'rgb(24, 24, 24)');
});

test('plan loads a pinned run graph, checks, returns and PR without exposing raw artifacts', {timeout:30000}, async t=>{
  const p={id:'shop',label:'Shop',profile:'delivery',online:true};
  const calls=[];
  const project={id:p.id,info:p,async call(name,args){
    calls.push(name);
    switch(name){
      case 'list_drafts':return {drafts:[{id:'d',title:'Plan',version:3,briefId:'b'}]};
      case 'list_briefs':return {briefs:[{id:'b',title:'Favorites',version:1}]};
      case 'list_runs':return {runs:[{id:'r',phase:'complete',draftId:'d',draftVersion:2}]};
      case 'get_draft':
        return {draft:{origin:{briefId:'b'},tasks:[{id:'a',title:'Card v'+args.version,kind:'component'},{id:'b',title:'Save'},
          {id:'merge',title:'Assemble',kind:'assembly',dependsOn:['a','b']}],cases:[{owner:'a',id:'save',check:'functional'}]}};
      case 'run_status':
        return {id:'r',draftId:'d',draftVersion:2,phase:'complete',round:3,pr:{number:42,url:'private'},
          decisions:[{action:'changes',caseId:'save',feedback:'private'}],units:{a:{state:'PASS',repairs:1}},
          evidence:[{check:'functional',cases:[{id:'save',status:'PASS',details:'private'}]}],requiredChecks:['review'],
          events:[{kind:'CHANGES_REQUESTED',at:'2026-01-01T00:00:00Z',data:{caseId:'save',secret:'private'}}]};
      default:throw Error(name);
    }
  }};
  const registry={resolve:async()=>project,list:async()=>[p],tasks:{call:()=>({items:[],total:0})}};
  const {deliveryFlow}=require('../delivery/desktop/overview.cjs');
  const query={projectId:'shop',draftId:'d',runId:'r',version:2};
  await assert.rejects(deliveryFlow(registry,{...query,version:3}),/版本/);
  assert.doesNotMatch(JSON.stringify(await deliveryFlow(registry,query)),/private/);
  const server=bridge(registry,0);
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:710}});
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:'+server.address().port+'/?view=plan&projectId=shop');
  await page.locator('#planContent').filter({hasText:'已创建 PR #42'}).waitFor();
  const planText=await page.innerText('#planContent');
  assert.match(planText,/Favorites/);
  for(const word of ['已创建 PR #42','自动打回 1 次','验收打回 save','功能验证 · save · 通过','依赖 Card v2、Save'])assert.ok(planText.includes(word),planText);
  const originalUrl=page.url();
  assert.equal(await page.locator('#planContent a[href*="/workflows/"]').count(),0);
  await page.getByTestId('pool.viewRun').click();
  await page.getByTestId('run.history').waitFor();
  const history=await page.getByTestId('run.history').innerText();
  assert.match(history,/CHANGES_REQUESTED.*save/);
  assert.doesNotMatch(history,/private/);
  assert.equal(page.url(),originalUrl);
  await page.keyboard.press('Escape');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.getByRole('button',{name:'查看草案 v3'}).click();
  await page.locator('#planContent .wb-list-item b').filter({hasText:'Card v3'}).waitFor();
  assert.doesNotMatch(await page.innerText('#planContent .wb-col'),/已创建 PR|自动打回/);
  assert.ok(calls.every(name=>['list_drafts','list_briefs','list_runs','get_draft','run_status'].includes(name)));
});

test('connect from a temporary project previews that project, upgrades and reopens the copied task',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'db-connect-'));
  const file=path.join(root,'registry.json');
  const directory=path.join(root,'new-repo');
  const child=require('node:child_process');
  const git=args=>child.execFileSync('git',args,{cwd:directory,stdio:'pipe'});
  fs.mkdirSync(directory);
  fs.writeFileSync(file,'{"projects":[]}');
  const registry=projects(file);
  const old=await registry.resolve(registry.manage({action:'create',label:'临时订单'}).project.id);
  registry.bindings.set({directory,projectId:old.id});
  git(['init','-b','main']);
  git(['-c','user.name=test','-c','user.email=test@example.org','commit','--allow-empty','-m','initialize']);
  assert.throws(()=>registry.bindings.match(directory),/失效/);
  registry.tasks.call(old,{action:'create',note:'订单号必填'});
  const server=bridge(registry,0);
  await once(server,'listening');
  t.after(()=>{
    server.closeAllConnections();server.close();
    const config=path.join(registry.managedDir,'new-repo','project.json');
    if(fs.existsSync(config))child.execFileSync(process.execPath,['delivery/cli.cjs','down','-c',config],{stdio:'pipe',timeout:20000});
    fs.rmSync(root,{recursive:true,force:true});
  });
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1260,height:850}});
  page.setDefaultTimeout(9000);
  await page.goto('http://127.0.0.1:'+server.address().port+'/?view=home&projectId='+old.id);
  await page.click('#homeConnectRepo');
  await page.waitForSelector('#onboardRepo');
  assert.equal(await page.inputValue('#sourceProject'),old.id);
  await page.fill('#directory',directory);
  await page.click('#onboardRepo');
  await page.locator('#migrationPreview').filter({hasText:'1 项任务'}).waitFor();
  assert.match(await page.innerText('#migrationPreview'),/Git 身份已变化/);
  assert.equal(registry.registeredConfigs().length,0);
  await page.click('#onboardRepo');
  await page.waitForURL(/projectId=new-repo/,{timeout:30000});
  await page.getByTestId('board.lanes').click();
  assert.equal(new URL(page.url()).searchParams.get('view'),'factory');
  await page.locator('.ff-card').filter({hasText:'订单号必填'}).first().waitFor();
  assert.equal(await page.getByTestId('workspace.home').isVisible(),false);
  const current=await registry.resolve('new-repo');
  assert.deepEqual(registry.tasks.exportSnapshot(current),registry.tasks.exportSnapshot(old));
  assert.equal(current.info.requiredChecks.includes('build'),false);
  assert.equal(current.info.requiredChecks.includes('review'),true);
});

test('stage selection shows frozen inputs, scoped findings and reported usage without crediting self checks',async t=>{
  const browser=await launchBrowser(require('playwright-core').chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:900,height:650}});
  page.setDefaultTimeout(4000);
  const code=require('esbuild').buildSync({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {PipelineGraph,buildPipelineStages} from './web/src/components/PipelineGraph';
    const run={id:'r',draftId:'d',phase:'complete',sessionMode:true,
      planBehaviors:[{id:'buy',requirement:'检查订单号'}],
      tasks:[{id:'t',title:'保存订单'}],units:{t:{state:'PASS'}},
      tokenSummary:{byStage:{developer:{total:1250,hasUsage:true}}},
      requiredChecks:['build','functional','review'],evidence:[{check:'review',status:'PASS',summary:'仅自检'}],
      caseExpectations:[{check:'functional',id:'c',expected:'订单已保存'}]};
    function Graph(){
      const [selectedStage,onSelectStage]=React.useState();
      return <PipelineGraph run={run} title="test" stages={buildPipelineStages(run)} selectedStage={selectedStage} onSelectStage={onSelectStage}/>;
    }
    createRoot(document.body).render(<Graph/>);`},bundle:true,write:false,jsx:'automatic',platform:'browser',define:{'process.env.NODE_ENV':'"production"'}});
  await page.addScriptTag({content:code.outputFiles[0].text});
  for(const [name,pattern] of Object.entries({plan:/检查订单号/,develop:/1,?250 Token/,quality:/构建与测试|Build & Test/,test:/订单已保存/,review:/仅自检|仅自报/})){
    await page.locator('[data-stage="'+name+'"]').click();
    const detail=page.getByTestId('stage.detail.'+name);
    assert.match(await detail.innerText(),pattern);
    assert.equal(await page.locator('.db-stage-details').count(),1);
    if(name==='quality')assert.doesNotMatch(await detail.innerText(),/订单已保存/);
  }
});
