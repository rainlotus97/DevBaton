'use strict';
// Materialize a portable tree from the repository's allowlist. Exclude local
// settings, Git state, all caches and optional model runtimes.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash}=require('../delivery/protocol.cjs');
const root=path.resolve(__dirname,'..');
function pack(out){
  execFileSync(process.execPath,[path.join(root,'scripts/sync-rules.cjs'),'--check'],{cwd:root,windowsHide:true});
  const files=execFileSync('git',['ls-files','-z','--','delivery','packages','skills','fixtures/ship-card.svg'],
    {cwd:root,windowsHide:true,encoding:'utf8'}).split('\0').filter(f=>f&&
    !/^delivery\/(?:pi\/|examples\/(?!demo\/))/.test(f)&&/\.(cjs|mjs|js|py|json|md|svg|css|html)$/.test(f));
  files.push('scripts/design-inspect.cjs','scripts/local.cjs');
  const modules=new Set();
  function add(name,base){
    const dir=require('node:module').createRequire(path.join(base,'package.json')).resolve.paths(name)
        .map(p=>path.join(p,name)).find(p=>fs.existsSync(path.join(p,'package.json')));
    if(!dir||!dir.startsWith(root+path.sep+'node_modules'+path.sep))throw Error('缺少本地依赖 '+name);
    if(modules.has(dir))return;
    modules.add(dir);
    const pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
    for(const dep of Object.keys(pkg.dependencies||{}))add(dep,dir);
    function visit(folder){
      for(const f of fs.readdirSync(folder,{withFileTypes:true})){
        if(f.name==='node_modules'||f.name.startsWith('.'))continue;
        const file=path.join(folder,f.name);
        if(f.isDirectory())visit(file);
        if(f.isFile())files.push(path.relative(root,file));
      }
    }
    visit(dir);
  }
  for(const dep of ['cross-spawn','fflate','pdfjs-dist','pixelmatch','saxes','yaml','playwright-core'])add(dep,root);
  const manifest={version:require('../delivery/core/contract.cjs').version,rules:require('../delivery/core/risks.cjs').version,files:{}};
  fs.mkdirSync(out);
  try{
    for(const name of files){
      const src=path.join(root,name),target=path.join(out,name);
      if(!fs.lstatSync(src).isFile()||fs.realpathSync(src)!==src)throw Error('不能打包链接 '+name);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.copyFileSync(src,target,fs.constants.COPYFILE_EXCL);
      manifest.files[name]=hash(fs.readFileSync(target));
    }
    fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));
  }catch(e){fs.rmSync(out,{recursive:true,force:true});throw e}
  return {version:manifest.version,files:files.length};
}
if(require.main===module)console.log(pack(path.resolve(process.argv[2])));
module.exports={pack};
