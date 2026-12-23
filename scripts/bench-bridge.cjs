'use strict';
// Same eight loopback requests as the delivery probe. Separate require, first
// render and subsequent requests in independent processes. No browser or CLI.
const {performance}=require('node:perf_hooks');
const {once}=require('node:events');
async function measure(){
  const start=performance.now();
  const {bridge}=require('../delivery/desktop.cjs');
  const server=bridge({list:async()=>[]},0);
  try{
    await once(server,'listening');
    const ready=performance.now(),requests=[];
    let bytes;
    for(let i=0;i<8;i++){
      const t=performance.now();
      const r=await fetch('http://127.0.0.1:'+server.address().port+'/');
      const body=await r.text();
      if(!r.ok||!body.includes('workspaceNav'))throw Error('Missing workbench');
      bytes=Buffer.byteLength(body);
      requests.push(Math.round(performance.now()-t));
    }
    console.log(JSON.stringify({node:process.version,load:require('node:os').loadavg()[0],bytes,startup:Math.round(ready-start),requests,ms:Math.round(performance.now()-start),rss:process.resourceUsage().maxRSS}));
  }finally{server.close();server.closeAllConnections()}
}
if(process.argv[2]==='sample')measure();
else for(let i=0;i<5;i++)require('node:child_process').execFileSync(process.execPath,[__filename,'sample'],{stdio:'inherit'});
