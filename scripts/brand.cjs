// Rasterize the same vector master at each native size. ICO uses PNG directory entries.
const fs=require('node:fs');
const path=require('node:path');
const {launchBrowser}=require('../packages/verifier/playwright-collector');
async function build(){
  process.chdir(path.resolve(__dirname,'..'));
  const mark=fs.readFileSync('assets/devbaton.svg','utf8');
  const browser=await launchBrowser(require('playwright-core').chromium);
  try{
    const page=await browser.newPage();
    const sizes=[16,32,48,128,512];
    const images=[];
    for(const size of sizes){
      await page.setViewportSize({width:size,height:size});
      await page.setContent('<style>body{margin:0}svg{display:block;width:100%;height:100%}</style>'+mark);
      const png=await page.screenshot({omitBackground:true});
      if(size<=128)fs.writeFileSync('extensions/svg-inbox/icon'+size+'.png',png);
      if(size===512)fs.writeFileSync('assets/devbaton.png',png);
      if(size<=48)images.push(png);
    }
    const header=Buffer.alloc(6+16*images.length);
    header.writeUInt16LE(1,2);
    header.writeUInt16LE(images.length,4);
    let offset=header.length;
    images.forEach((png,i)=>{
      const n=6+i*16;
      header[n]=header[n+1]=sizes[i];
      header.writeUInt16LE(1,n+4);
      header.writeUInt16LE(32,n+6);
      header.writeUInt32LE(png.length,n+8);
      header.writeUInt32LE(offset,n+12);
      offset+=png.length;
    });
    fs.writeFileSync('assets/favicon.ico',Buffer.concat([header,...images]));
    fs.copyFileSync('assets/devbaton.svg','.agents/skills/devbaton/assets/icon.svg');
    fs.copyFileSync('extensions/svg-inbox/icon128.png','.agents/skills/devbaton/assets/icon.png');
  }finally{await browser.close();}
}
build().catch(e=>{console.error(e);process.exitCode=1});
