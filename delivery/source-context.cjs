'use strict';
// Index committed Git objects once per project/version. Never read working files,
// follow symlinks or store source text in the workspace DB, prompts or cache.
const path=require('node:path').posix;
const {runProcess}=require('./jobs.cjs');
const {SHA,requireThat}=require('./protocol.cjs');
const cache=new Map();
const extensions=['.ts','.tsx','.js','.jsx','.cjs','.mjs','.ets','.py','.java','.kt','.swift','.cpp','.h','.css','.vue','.html','.rs','.go'];
const safe=name=>
  !/(?:^|\/)(?:\.|node_modules\/|vendor\/|dist\/|build\/)|secret|password|credential|private[-_]?key|[\\:\x00-\x1f]/i.test(name);

const allowed=name=>safe(name)&&extensions.includes(path.extname(name));
async function scan(repo,sha) {
  requireThat(SHA.test(sha),'需要完整源码提交');
  const limit=8*1024*1024;
  const r=await runProcess('git',['ls-tree','-rlz','--full-tree',sha],{cwd:repo,maxCapture:limit+1});
  requireThat(!r.code,'无法读取源码目录');
  // runProcess retains a bounded suffix. Discard any incomplete leading record.
  const truncated=Buffer.byteLength(r.stdout)>limit;
  const listing=truncated?r.stdout.slice(r.stdout.indexOf('\0')+1):r.stdout;
  const files=new Map(), hints=new Map(), siblings=new Map();
  for(const line of listing.split('\0')){
    const match=/^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t(.+)$/.exec(line);
    if(!match)continue;
    const [,oid,size,name]=match;
    if(!safe(name))continue;
    files.set(name,{oid,size:Number(size)});
    if(!allowed(name))continue;
    const key=path.basename(name).replace(/(?:\.(?:test|spec))?\.[^.]+$/,'');
    if(!siblings.has(key))siblings.set(key,[]);
    siblings.get(key).push(name);
  }
  function inspect(name) {
    const file=files.get(name);
    if(!file || file.size>96*1024 || !allowed(name))return Promise.resolve(null);
    if(!hints.has(name)){
      if(hints.size>=512)hints.delete(hints.keys().next().value);
      hints.set(name,(async()=>{
        const body=await runProcess('git',['cat-file','blob',file.oid],{cwd:repo});
        if(body.code || body.stdout.includes('\0'))return null;
        const symbols=[],imports=new Set();
        for(const [i,line] of body.stdout.split('\n').entries()){
          const m=/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:class|function|def|struct|interface|fun|func|enum|const)\s+([\w$]{2,64})\b/.exec(line);
          if(m&&symbols.length<8)symbols.push(m[1]+':'+(i+1));
          for(const [,relative] of line.matchAll(/(?:from\s*|(?:import|require)\s*\(?\s*)['"](\.{1,2}\/[^'"]{1,240})['"]/g)){
            const stem=path.join(path.dirname(name),relative);
            const target=[stem,...extensions.flatMap(ext=>[stem+ext,stem+'/index'+ext])].find(p=>files.has(p)&&allowed(p));
            if(target)imports.add(target);
          }
        }
        return {symbols,imports:[...imports]};
      })());
    }
    return hints.get(name);
  }
  return {files,inspect,siblings,truncated};
}
function index(repo,sha) {
  const key=JSON.stringify([repo,sha]);
  if(!cache.has(key)){
    if(cache.size>=4)cache.delete(cache.keys().next().value);
    const pending=scan(repo,sha);
    cache.set(key,pending);
    pending.catch(()=>{if(cache.get(key)===pending)cache.delete(key)});
  }
  return cache.get(key);
}

async function prepare(repo,draft) {
  if(!repo || !draft.tasks?.length)return;
  const sha=draft.baseSha;
  const {files,inspect,siblings,truncated}=await index(repo,sha);
  const cards=Object.create(null);
  for(const t of draft.tasks){
    const requested=t.readPaths??[];
    requireThat(Array.isArray(requested)&&requested.length<=16&&requested.every(p=>
      typeof p==='string' && files.has(p)&&allowed(p)),t.id+' 的只读引用须为基线内已提交的源码文件，最多 16 个');
    const paths=t.paths||[];
    const owned=p=>paths.some(x=>p===x || p.startsWith(x+'/'));
    const refs=new Map(),entries=[],missing=[];
    const add=(p,reason)=>{if(!owned(p)&&!refs.has(p))refs.set(p,reason)};
    for(const p of requested)add(p,'指定参考');
    const dependencies=(t.dependsOn||[]).map(id=>({id,paths:draft.tasks.find(x=>x.id===id)?.paths||[]}));
    const seeds=paths.filter(p=>files.has(p)&&allowed(p));
    let partial=truncated;
    for(const p of paths){
      if(files.has(p))continue;
      const inScope=[...files.keys()].filter(f=>f.startsWith(p+'/'));
      if(!inScope.length){missing.push(p);continue}
      partial=true;
      // Prefer an explicit name or an entry point, with stable Git order as tie-breaker.
      const score=f=>t.title?.includes(path.basename(f))?2:/\/(index|main|app)\./i.test(f)?1:0;
      const candidates=inScope.filter(allowed).sort((a,b)=>score(b)-score(a));
      for(const name of candidates.slice(0,3))if(!seeds.includes(name))seeds.push(name);
    }
    for(const name of seeds.slice(0,10)){
      const hints=await inspect(name);
      if(!hints)partial=true;
      entries.push({path:name,blob:files.get(name).oid,symbols:hints?.symbols||[]});
      const key=path.basename(name).replace(/(?:\.(?:test|spec))?\.[^.]+$/,'');
      for(const p of siblings.get(key)||[])if(/\.(test|spec)\./.test(p))add(p,'相关测试');
      for(const p of hints?.imports||[])add(p,'直接依赖');
    }
    const references=[...refs].slice(0,Math.max(requested.length,8)).map(([p,reason])=>({path:p,reason,blob:files.get(p).oid}));
    cards[t.id]={base:sha,entries,references,dependencies,missing,
      partial:partial || entries.length+missing.length<paths.length || refs.size>references.length || entries.some(e=>files.get(e.path).size>96*1024)};
  }
  return cards;
}
module.exports={index,prepare,allowed};
