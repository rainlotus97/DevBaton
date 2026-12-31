import {showDeviceWelcome} from '../../web/src/components/DeviceWelcome.tsx';
import {shouldWelcome,detectChoice,finishWelcome} from './device-state.cjs';

const bi=(zh,en)=>document.documentElement.lang==='en'?en:zh;

// First launch inspects runners only. Client registration is a separate,
// explicit Settings action and repository configuration belongs to the project.
export function startDevice({$,initial,projects}){
  const preview=document.body.hasAttribute('data-standalone-preview');
  let storage;
  try{storage=window.localStorage;}catch{}
  const show=!preview&&!location.hash&&shouldWelcome(initial,projects,storage);
  if(initial.get('setup')==='1'){
    initial.delete('setup');
    const url=new URL(location.href);
    url.searchParams.delete('setup');
    history.replaceState(history.state,'',url);
  }
  if(!preview&&!projects.some(p=>!p.example)){
    const add=$('createLocal');
    add.removeAttribute('data-i18n');
    const label=()=>{add.textContent=bi('＋ 添加项目','＋ Add project');};
    label();
    window.addEventListener('devbaton:langchange',label);
  }
  if(!show)return;
  showDeviceWelcome($('deviceWelcome'),{
    async detect(signal){
      const response=await fetch('/onboarding',{
        method:'POST',headers:{'X-UIForge-Inbox':'1','Content-Type':'application/json'},
        body:JSON.stringify({action:'runners'}),signal
      });
      if(!response.ok)throw Error('Unavailable');
      return detectChoice(await response.json());
    },
    start(selected){
      finishWelcome(storage,selected);
      $('createLocal').focus({preventScroll:true});
    }
  });
}

export function onboardingPanel({$,element,request}){
  const panel=$('setupPanel'),open=$('setupOpen'),list=$('setupSteps'),status=$('setupStatus');
  const preview=document.body.hasAttribute('data-standalone-preview');
  let ticket=0;
  const button=(label,fn,style='subtle')=>{
    const b=element('button',label,style);b.type='button';b.onclick=fn;return b;
  };
  function render(info={}){
    list.replaceChildren();
    function step(title,detail,ready,actions=[]){
      const row=element('section',''),text=element('div','');
      const mark=element('span',ready?'✓':String(list.children.length+1),'setup-index');
      row.dataset.ready=String(!!ready);
      text.append(element('strong',title),element('small',detail));
      if(!preview&&actions.length){
        const buttons=element('div','','setup-options');
        buttons.append(...actions);text.append(buttons);
      }
      row.append(mark,text);list.append(row);
    }
    step(bi('本机服务','Local service'),preview?bi('预览环境，未检测本机 Node.js 和 Git','Preview, local Node.js and Git not checked'):info.node?'Node.js '+info.node+' · '+(info.git?bi('Git 可用','Git available'):bi('未找到 Git，仍可整理需求','Git missing, planning is available')):bi('正在检测本机环境…','Checking local environment…'),info.git);
    const registered=info.mcp==='registered',complete=info.total>0&&info.installed===info.total;
    const state=info.mcp==='missing'?bi('未找到 Codex，可复制地址到其他客户端','Codex not found. Add this URL to another client'):
      info.mcp==='available'?bi('Codex 可用，尚未注册','Codex available, not yet registered'):registered?bi('已注册到 Codex','Registered in Codex'):bi('未确认 Codex 注册','Codex registration unconfirmed');
    const actions=[];
    if(info.mcp&&(!registered||!complete))actions.push(button(bi('安装 MCP 与技能','Install MCP and skills'),()=>load('connect'),''));
    actions.push(button(bi('复制 MCP 地址','Copy MCP URL'),async()=>{
      const url=location.origin+'/mcp';
      try{await navigator.clipboard.writeText(url);status.textContent=bi('已复制 ','Copied ')+url;}
      catch{status.textContent=url;}
    }));
    step(bi('桌面客户端与技能','Desktop and skills'),info.mcp?state+' · Skills '+(info.total?info.installed+'/'+info.total:'—'):bi('检查已安装的技能和 MCP','Checking installed skills and MCP'),registered&&complete,actions);
  }
  async function load(action){
    const seq=++ticket;
    status.textContent=action==='connect'?bi('正在注册并保留已有自定义设置…','Registering without replacing customized settings…'):bi('正在检查…','Checking…');
    $('setupRefresh').disabled=true;
    if(action==='connect')list.querySelectorAll('button').forEach(b=>b.disabled=true);
    try{
      const info=await request('/onboarding',{action});
      if(seq!==ticket)return;
      render(info);
      status.textContent=info.preserved?bi('保留自定义技能 ','Preserved custom skills ')+info.preserved:
        info.mcp==='unconfirmed'?bi('无法确认注册，请核对客户端已有配置。','Check your existing client registration.'):bi('仅检查本机环境，不会发起推理或推送。','No inference or push is performed.');
    }catch(e){if(seq===ticket){render();status.textContent=e.message;}}
    finally{if(seq===ticket)$('setupRefresh').disabled=false;}
  }
  open.onclick=()=>{
    $('moreMenu').open=false;
    $('setupHeading').textContent=bi('安装与接入','Setup');
    $('setupRefresh').textContent=bi('重新检测','Check again');
    $('setupRefresh').hidden=preview;
    render(preview?{mcp:'unconfirmed'}:{});
    panel.showModal();
    if(preview)status.textContent=bi('只读预览，不检测或修改本机授权。','Read-only preview. Local permissions are not queried or changed.');
    else void load('inspect');
  };
  $('setupRefresh').onclick=()=>load('inspect');
  $('setupClose').onclick=()=>panel.close();
  panel.onclose=()=>{
    ticket++;
    const url=new URL(location.href);
    if(url.searchParams.get('setup')==='1'){url.searchParams.delete('setup');history.replaceState(history.state,'',url);}
  };
}
