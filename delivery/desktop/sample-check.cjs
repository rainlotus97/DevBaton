// Fixed, local fixture only. No URL, script, selectors or paths from the caller.
const {launchBrowser}=require('../../packages/verifier/playwright-collector');
const {chromium}=require('playwright-core');
const {fixture}=require('./demo.cjs');
const {randomUUID}=require('node:crypto');
let active;
async function run(){
  const html=fixture().html.toString();
  const start=Date.now(),steps=[],id=randomUUID();
  const browser=await launchBrowser(chromium);
  try{
    const page=await browser.newPage({viewport:{width:375,height:720},hasTouch:true});
    await page.route('**/*',r=>r.abort());
    page.setDefaultTimeout(4000);
    await page.setContent(html);
    const light=page.getByTestId('theme-light'),dark=page.getByTestId('theme-dark');
    for(const [name,doIt,selected] of [
      ['默认选中浅色',async()=>{},light],
      ['点按深色，浅色取消选中',()=>dark.tap(),dark],
      ['键盘左键切回浅色',()=>page.keyboard.press('ArrowLeft'),light],
      ['点击深色后仅一项选中',()=>dark.click(),dark]
    ]){
      try{
        await doIt();
        const pass=await selected.isVisible()&&await selected.getByRole('radio').isChecked()&&
          await page.getByRole('radio',{checked:true}).count()===1;
        steps.push({name,pass});
        if(!pass)break;
      }catch{steps.push({name,pass:false});break;}
    }
    return {id,at:new Date().toISOString(),browser:'Chromium '+browser.version(),ms:Date.now()-start,
      steps,pass:steps.length===4&&steps.every(step=>step.pass),
      image:(await page.screenshot({type:'png'})).toString('base64')};
  }finally{await browser.close();}
}
function sampleCheck(){
  if(!active)active=run().finally(()=>{active=null;});
  return active;
}
module.exports={sampleCheck};
