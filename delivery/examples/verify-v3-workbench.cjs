const {chromium}=require('playwright-core');
const path=require('node:path');
const output=path.resolve(__dirname,'../../output/playwright');
const project=process.env.DEVBATON_VERIFY_PROJECT || 'devbaton';
const address=view=>'http://127.0.0.1:47653/?'+new URLSearchParams({view,projectId:project});
const {strict:assert}=require('node:assert');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
 const page=await browser.newPage({viewport:{width:1380,height:850}});
 page.setDefaultTimeout(12000);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,110))});
 async function shot(name){
   await page.waitForTimeout(850); await page.getByText("读取中…",{exact:true}).first().waitFor({state:"hidden",timeout:5500}).catch(()=>{});
   await page.screenshot({path:path.join(output,name+'.png')});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth),0,name+' horizontal overflow');
   console.log(name,await page.evaluate(()=>({w:document.documentElement.scrollWidth-window.innerWidth,
    overflow:[...document.querySelectorAll('button,select,.wb-card,.db-pane-scroll,.db-page-fill,.db-modal-body')].filter(x=>x.clientWidth&&x.scrollWidth>x.clientWidth+4).map(x=>x.className+' '+x.textContent.trim().slice(0,12)).slice(0,10)})));
 }
 const button=name=>page.getByRole('button',{name,exact:true}).first();
 await page.goto(address('plan'));
 await button('校验并预览').waitFor();
 await button('校验并预览').click();
 await page.getByText(/校验通过/).first().waitFor();
 await shot('plan');
 await button('编辑需求与任务').click();
 await page.getByText('任务阶段',{exact:false}).first().waitFor();
 await shot('editor');
 await page.keyboard.press('Escape');
 await button('项目设置').click();
 await page.getByRole('combobox').filter({hasText:'标准交付'}).click();await page.getByRole('option',{name:'设备交付'}).click();
 await page.getByText(/已校验/).first().waitFor();
 await shot('settings');
 await page.setViewportSize({width:390,height:820});
 await shot('settings-narrow');
 await page.setViewportSize({width:1380,height:850});
 await button('取消').click();
 await button('＋ 新需求讨论').click();
 await shot('brief');
 await page.setViewportSize({width:390,height:820});
 await shot('brief-narrow');
 await page.setViewportSize({width:1380,height:850});
 for(const [name,id] of [['交付工作台','home'],['测试中心','tests'],['设计资源','assets'],['归档记录','archive'],['任务编排','plan2']]){
  await button(name).click();
  await shot(id);
 }
 await page.setViewportSize({width:390,height:820});
 for(const [name,id] of [['任务编排','plan'],['交付工作台','home'],['测试中心','tests'],['设计资源','assets'],['归档记录','archive']]){
   if(await button(name).isVisible())await button(name).click();
   else await page.goto(address(id));
   await shot(id+'-narrow');
 }
 console.log('exceptions',errors);assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
