'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {requireThat}=require('../protocol.cjs');

function connectCodex(install=false, env=process.env, run){
  const setup=require('./setup.cjs');
  const dir=path.join(env.CODEX_HOME||path.join(os.homedir(),'.codex'),'skills');
  let mcp='registered';
  try { setup.registration('codex',install,run||((args)=>setup.cli('codex',args,env))); }
  catch(e){mcp=e.code==='ENOENT'?'missing':e.message.startsWith('未注册 DevBaton')?'available':'unconfirmed';}
  const result=install&&mcp!=='missing' ? require('./install-skills.cjs').installSkills(dir) : null;
  const names=fs.readdirSync(path.resolve(__dirname,'../../skills')).filter(n=>/^devbaton-[a-z]+$/.test(n));
  const installed=names.filter(n=>fs.existsSync(path.join(dir,n,'SKILL.md'))).length;
  return {mcp,installed,total:names.length,preserved:result?.preserved.length||0};
}

// Only the local page can request fixed setup actions. No arbitrary
// executable, home, path, credentials or extra arguments from the browser.
async function onboarding(registry,input){
  requireThat(!registry.previewProject && input && ['inspect','runners','connect','github','githubPush'].includes(input.action),'接入操作不可用');
  if(input.action==='runners'){
    return require('../studio/native.cjs').discoverRunners({cwd:os.homedir()});
  }
  if(input.action==='github'||input.action==='githubPush'){
    const project=await registry.resolve(input.projectId);
    requireThat(project.setupGithub && input.binding && project.info.workspaceKey===input.binding,'项目已变化，请刷新后配置');
    if(input.action==='githubPush'){
      const git=project.info.git;
      requireThat(input.confirmed===true && project.setupGithubPush && git?.provider==='github' &&
        git.repository===input.repository && git.remote===input.remote,'请重新核对项目、推送仓库和远程名称');
      const status=await project.call('github_device_auth',{action:'status'});
      requireThat(status.localPublisher && status.pushTarget==='local','推送地址已变化，请重新检测');
      return project.setupGithubPush(input);
    }
    return project.setupGithub(input.clientId);
  }
  const execute=promisify(execFile);
  const options={cwd:os.homedir(),windowsHide:true,timeout:65000};
  const [git,client]=await Promise.all([
    execute('git',['--version'],{...options,timeout:4000}).then(r=>/^git version /.test(r.stdout),()=>false),
    execute(process.execPath,[__filename,input.action],options).then(r=>JSON.parse(r.stdout))
      .catch(()=>({mcp:'unconfirmed',installed:null,total:null,preserved:0}))
  ]);
  return {git,node:process.versions.node,...client};
}
if(require.main===module)console.log(JSON.stringify(connectCodex(process.argv[2]==='connect')));
module.exports={connectCodex,onboarding};
