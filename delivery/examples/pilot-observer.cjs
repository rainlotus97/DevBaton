'use strict';
// Test-only probe. No request headers or response bodies are persisted.
// Only the isolated pilot process is in scope.
const observe = event => process.stdout.write('DB_OBS '+JSON.stringify(event)+'\n');
const {channel}=require('node:diagnostics_channel');
let calls=0;
channel('devbaton.agent.start').subscribe(()=>calls++);
channel('devbaton.pilot.evidence').subscribe(({phase,action,links,queued})=>{
  observe({evidenceAction:action,phase,links,queued,agentInvocations:calls});
});
const original = global.fetch;
global.fetch = async (...args) => {
  const response = await original(...args);
  const url = new URL(response.url);
  if(url.hostname!=='127.0.0.1' || !url.pathname.startsWith('/repos/local/exercise/') || !response.ok) return response;
  try {
    const item = await response.clone().json();
    if(url.pathname.endsWith('/reviews')) observe({reviewed:item.filter(x=>x.state==='APPROVED').map(x=>x.commit_id)});
    if(url.pathname.endsWith('/check-runs')) observe({checks:item.check_runs.map(x=>[x.head_sha,x.conclusion])});
    if(url.pathname.endsWith('/merge')) observe({merged:item.merged,sha:item.sha});
    if(url.pathname.endsWith('/pulls') && item.head?.ref==='codex/sandbox') observe({draft:item.draft,pr:item.number});
  } catch {}
  return response;
};
// The fixture resolves its original owner with git show. Observe that query
// and read the author of the repair commit in the same temporary repository.
const cp=require('node:child_process');
const spawn=cp.spawn;
let repo;
cp.spawn=function(command,args,options){
  const child=spawn.apply(this,arguments);
  if(command!=='git' || !Array.isArray(args))return child;
  if(args.includes('--format=%an') && args.includes('show') && /^[a-f0-9]{40}$/.test(args.at(-1))){
    repo=options.cwd;
    child.stdout.once('data',data=>observe({originalAuthor:String(data).trim().slice(0,60)}));
  }
  if(repo && options.cwd===repo && args.includes('commit'))child.once('close',code=>{
    if(code!==0)return;
    const author=cp.spawnSync('git',['show','-s','--format=%an','HEAD'],{cwd:repo,encoding:'utf8',timeout:2000});
    if(author.status===0)observe({commitAuthor:author.stdout.trim().slice(0,60)});
  });
  return child;
};
