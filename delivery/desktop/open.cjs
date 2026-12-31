#!/usr/bin/env node
const {parseArgs} = require('node:util');
const {spawn} = require('node:child_process');
const path = require('node:path');
const {origin} = require('./endpoint.cjs');
const {online,parseTarget} = require('./online.cjs');
const {requireThat} = require('../protocol.cjs');

const help = `DevBaton · Delivery workspace / 软件交付工作台
  devbaton [command] [options]    npm run open -- -full
  full = -full = --full           默认单任务 / default task

  panel       Current folder / 当前目录      full       Workspace / 完整工作台
  task        Single task / 单任务           brief      Requirements / 需求规划
  tasks       Task history / 任务记录        assets     Design assets / 设计资源
  workflow    Project delivery / 项目交付    status     Progress / 交付状态
  test        Test center / 测试中心         testui     Export UI tests / 导出 UI 测试
  review      Review / 评审                  pr         Pull requests / 合并请求
  factory     DevBaton
  settings    Folder bindings / 目录绑定     plan       Task planning / 任务编排
  help        Command guide / 命令面板       read       Read handoff as JSON / 读取交接

  --print              Print URL instead of opening / 仅输出链接
  --directory PATH     Project directory / 指定项目目录
  --collection NAME    Design collection / 收集组
  --link URL           Reuse local collection filters / 本机收集链接
  --selection ID       Use with read outside a paired thread / 指定交接编号
  -h, --help           Show this text / 显示终端帮助

  Views do not start work, tests or publishing. 打开页面不会开工、执行测试或发布。`;
// Keep older task links usable without adding extra entry paths to the menu.
const modes=['task','brief','ui','bug','tech'];
const tabs=['review','pr','status'];
const views=['assets','help','testui','test','plan','factory'];
const commands=new Set([...modes,...tabs,...views,'panel','workflow','tasks','settings','demo','full','read']);

// Resolve a prefixed command only in command position. Leave option values,
// collection names and explicitly requested workflow aliases untouched.
function normalize(argv){
  const args=[...argv];
  for(let i=0;i<args.length;i++){
    const arg=args[i];
    if(['--directory','--link','--collection','--selection'].includes(arg)){i++;continue;}
    if(arg==='--print'||/^--(directory|link|collection|selection)=/.test(arg))continue;
    const command=arg.replace(/^-{1,2}/,'');
    if(commands.has(command)&&arg!=='--help')args[i]=command;
    break;
  }
  return args;
}

async function destination(argv,base=origin){
  const {positionals,values}=parseArgs({args:normalize(argv),allowPositionals:true,options:{
    print:{type:'boolean'},help:{type:'boolean',short:'h'},directory:{type:'string'},
    collection:{type:'string'},link:{type:'string'},selection:{type:'string'}
  }});
  const [page='panel',alias]=positionals;
  if(values.help)return {help};
  const focused=page==='panel'||modes.includes(page);
  const tab=tabs.includes(page);
  requireThat(commands.has(page)&&positionals.length<=(page==='workflow'?2:1),help);
  requireThat(focused||(!values.collection&&!values.link),help);
  requireThat(values.selection===undefined||page==='read'&&/^[a-f0-9]{32}$/.test(values.selection),help);
  if(alias!==undefined)requireThat(/^[a-zA-Z][\w-]{0,31}$/.test(alias),'Invalid workflow alias');
  const directory=path.resolve(process.env.INIT_CWD||process.cwd(),values.directory||'.');
  const reach=await fetch(base+'/health',{signal:AbortSignal.timeout(3000),redirect:'error'})
    .catch(()=>{throw Error('DevBaton offline. Run npm run desktop in the DevBaton checkout.');});
  requireThat(reach.ok&&(await reach.json()).service==='uiforge-desktop','Restart DevBaton with npm run desktop');
  const endpoint=new URL('/mcp',base).href;
  if(page==='read'){
    const handoff=await online('read_selection',{directory,...(values.selection&&{selectionId:values.selection})},endpoint);
    return {handoff};
  }
  let url=new URL('/',base);
  if(views.includes(page))url.searchParams.set('view',page==='test'?'tests':page);
  if(['full','assets','plan','test','testui','factory','settings'].includes(page)){
    const {projectId}=await online('open_workspace',{directory,lookupOnly:true},endpoint);
    if(['full','plan','factory','settings'].includes(page)){
      url.searchParams.set('view',projectId?'factory':'projects');
    }
    if(projectId){
      url.searchParams.set('projectId',projectId);
    }
  }
  if(page==='demo')url.pathname='/demo/';
  if(page==='settings'){
    if(url.searchParams.has('projectId'))url.searchParams.set('settings','appearance');
    else{
      url.searchParams.set('settings','bindings');
      url.searchParams.set('directory',directory);
    }
  }
  if(page==='workflow'&&alias){
    url=new URL(require('./endpoint.cjs').workspacePath(alias),base);
  }else if(focused||page==='tasks'||tab||page==='workflow'){
    if(values.link)requireThat(values.link.startsWith('http://'),'Expected a local DevBaton collection URL');
    const args={...parseTarget(values.link),directory};
    if(values.collection)args.collection=values.collection;
    if(modes.includes(page)&&page!=='task')args.mode=page;
    if(!focused)args.existingOnly=true;
    const panel=await online('open_workspace',args,endpoint);
    const boardEntry=!values.link&&!values.collection&&['tasks','task','panel','brief'].includes(page);
    const delivery=(page==='workflow'||tab||boardEntry)&&panel.workflowUrl;
    const target=delivery?panel.workflowUrl:panel.url;
    requireThat(target,delivery?'No online workflow bound to this directory. Open the full workspace or settings.':'Restart DevBaton with npm run desktop');
    url=new URL(target);
    requireThat(url.origin===base,'Unexpected DevBaton origin');
    if(boardEntry&&delivery){
      url.searchParams.set('view','factory');
      if(page==='task'||page==='brief')url.searchParams.set('compose',page);
      return {url:url.href,print:!!values.print};
    }
    // Older bridges may only understand the original typed task modes.
    if(page==='task'||page==='panel'&&!values.link&&!values.collection)url.searchParams.set('mode','task');
    if(page==='workflow'&&!delivery)url.searchParams.set('view','delivery');
    // Status goes to history. Review and PR cards live on the delivery board.
    if(tab&&delivery){
      url.searchParams.set('view','factory');
      if(page==='status')url.searchParams.set('history','1');
    }
    if(page==='tasks'||tab&&!delivery)url.searchParams.set('view','tasks');
  }
  return {url:url.href,print:!!values.print};
}
function launch(url,platform=process.platform){
  const program=platform==='darwin'?'open':platform==='win32'?'explorer.exe':'xdg-open';
  return new Promise((resolve,reject)=>{
    const child=spawn(program,[url],{stdio:'ignore',windowsHide:true,detached:platform!=='win32'});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}
if(require.main===module)destination(process.argv.slice(2)).then(async result=>{
  if(result.help)return console.log(help);
  if(result.handoff)return console.log(JSON.stringify(result.handoff));
  console.log(result.url);
  if(!result.print)await launch(result.url);
}).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={destination,launch};
