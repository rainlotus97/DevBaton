const bi=(zh,en)=>typeof document!=='undefined'&&document.documentElement?.lang==='en'?en:zh;

// Role preferences are scoped to the project and snapshotted by a new run.
// Only the desktop service may discover CLIs or persist the configuration.
// registry:begin
const registry={
  "version": 1,
  "defaults": {
    "planner": "high",
    "developer": "medium",
    "qa": "high",
    "review": "high"
  },
  "cli": {
    "codex": {
      "name": "Codex",
      "command": "codex",
      "efforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra"
      ]
    },
    "claude": {
      "name": "Claude",
      "command": "claude",
      "efforts": [
        "low",
        "medium",
        "high"
      ]
    },
    "dsh": {
      "name": "DSH · 隔离任务",
      "command": "dsh",
      "efforts": [
        "off"
      ]
    },
    "agy-cli": {
      "name": "AGY CLI",
      "command": "agy",
      "efforts": [
        "low",
        "medium",
        "high"
      ]
    }
  },
  "services": {
    "deepseek": {
      "name": "DeepSeek",
      "variable": "DEEPSEEK_API_KEY"
    },
    "openai": {
      "name": "OpenAI",
      "variable": "OPENAI_API_KEY"
    },
    "anthropic": {
      "name": "Anthropic",
      "variable": "ANTHROPIC_API_KEY"
    }
  }
};
// registry:end
const defaults=registry.defaults;
const providers=Object.fromEntries(Object.entries(registry.cli).map(([id,p])=>[id,p.name]));
const levelLabel=key=>({off:bi('关闭额外推理','Off'),low:bi('低','Low'),medium:bi('中','Medium'),high:bi('高','High'),xhigh:bi('超高','Extra High'),max:'Max',ultra:'Ultra'})[key]||key;
const levels={off:'关闭额外推理',low:'低',medium:'中',high:'高',xhigh:'超高',max:'Max',ultra:'Ultra'};

// Only keep model identifiers and effort options for this project's tab.
// Never persist account details, endpoints, diagnostics or CLI output.
const cacheKey=(project,id)=>'devbaton.catalog.'+encodeURIComponent(project)+'/'+id;
function remember(project,id,row){
  if(!row.models.length||row.diagnostic||row.source==='settings')return;
  const models=row.models.slice(0,256).map(({id,efforts})=>({id,efforts}));
  try{sessionStorage.setItem(cacheKey(project,id),JSON.stringify({models,at:Date.now()}));}catch{}
}
function recall(project,id){
  try{
    const key=cacheKey(project,id);
    const saved=JSON.parse(sessionStorage.getItem(key));
    if(saved?.at<=Date.now() && saved.at>Date.now()-1800000 && Array.isArray(saved.models) &&
      saved.models.length && saved.models.every(m=>typeof m.id==='string' &&
        (!m.efforts||Array.isArray(m.efforts)&&m.efforts.every(v=>Object.hasOwn(levels,v))))) {
      return {models:saved.models,source:'cached'};
    }
    sessionStorage.removeItem(key);
  }catch{}
}

export function createCatalogState(){
  let projectId, value={};
  return {
    open(id){if(id!==projectId){projectId=id;value={};return true;}return false;},
    get(){return value;},
    set(next){value=next;}
  };
}
export function allowedEfforts(catalog,provider,model){
  const pinned=provider==='agy-cli' && model.match(/-(low|medium|high)$/i)?.[1].toLowerCase();
  if(pinned)return [pinned];
  const efforts=catalog[provider]?.models.find(row=>row.id===model)?.efforts;
  return efforts?.length?efforts:registry.cli[provider]?.efforts||[];
}

export function modelCenter({$,element,request}){
  const panel=$('modelCenter'),open=$('modelsOpen'),body=$('modelsBody');
  const save=$('modelsSave'),reset=$('modelsReset'),reload=$('modelsReload');
  const status=$('modelsStatus'),cancel=$('modelsCancel');
  const controls=Object.keys(defaults).map(role=>({
    role,provider:$(role+'Provider'),model:$(role+'Model'),effort:$(role+'Effort')
  }));
  for(const {provider,effort,role} of controls){
    for(const [id,name] of Object.entries(providers))provider.add(new Option(name,id));
    for(const [id,name] of Object.entries(levels))effort.add(new Option(name,id));
  }
  for(const [id,service] of Object.entries(registry.services))$('leadService').add(new Option(service.name,id));
  // The shared picker derives the interactive .trigger ID on every refresh.
  // Removing the source ID would also remove the visible selector.
  window.UIForgeSelect.refresh();

  let project,snapshot,serial=0,saving=false;
  const direct=$('leadUsePi'),service=$('leadService'),piModel=$('leadModel'),detect=$('leadDetect');
  const useProject=$('leadUseProject');
  const multi=$('piMulti'),piChecks=$('piChecks'),piDev=$('piDeveloper'),quick=$('leadQuick'),copy=$('leadCopy');
  const planner=controls[0];
  const piDevelopment=()=>direct.checked&&piDev.checked;
  const linked=f=>snapshot?.modes?.[f.role]!=='unbound'&&(snapshot?.modes?.[f.role]!=='custom'||f.binding.checked);
  function selectCli(field,id,model){
    if(snapshot.modes?.[field.role]==='unbound')return;
    field.provider.value=id;
    if(snapshot.modes?.[field.role]==='custom')field.binding.checked=true;
    choices(field);
    if(model!==undefined)field.model.value=model;
  }
  copy.onclick=()=>{
    for(const field of controls.slice(1))selectCli(field,planner.provider.value,planner.model.value);
    change();
  };
  $('modelsAdvanced').addEventListener('toggle',event=>{
    if(event.target.open)$('roleAllocation').scrollIntoView({block:'nearest'});
  });
  function overview(disabled){
    const label=f=>!linked(f)?(snapshot?.modes?.[f.role]==='custom'?'项目接力':'当前会话'):
      providers[f.provider.value]+(f.model.value?' · '+f.model.value:'');
    const migrating=snapshot?.needsLeadChoice&&!direct.checked&&!useProject.checked;
    $('leadSummary').textContent=migrating?'请选择主 Agent':direct.checked?'内置 Pi · '+(piModel.value||'选择模型服务'):'当前主 Agent · '+label(planner);
    // Only describe the selection mode and public catalog labels. Free-form
    // model identifiers stay in the heading, outside exported help text.
    const provider=providers[planner.provider.value];
    const source=migrating?'尚未选择模型来源':direct.checked?
      (piModel.value?'主模型由 Pi 使用所选服务提供':'请先选择 Pi 模型'):
      !linked(planner)?(snapshot?.modes?.planner==='custom'?'主模型由项目接力配置决定':'主模型沿用当前会话'):
      (planner.model.value.trim()?'主模型已指定，名称见上方':planner.provider.value==='dsh'?
        '主模型 · deepseek-flash':'主模型 · 沿用 '+provider+' CLI 默认模型')+
        ' · 推理强度 '+levelLabel(planner.effort.value);
    $('leadModelSource').textContent=source;
    const missing=new Set();
    const allocation=new Map();
    const summary=controls.map((f,i)=>{
      const pi=i===0?direct.checked:i===1?piDevelopment():direct.checked&&piChecks.checked;
      const row=element('span');
      const unavailable=!pi&&linked(f)&&snapshot?.providers?.find(p=>p.id===f.provider.value)?.installed===false;
      if(unavailable)missing.add(providers[f.provider.value]);
      const roleName=['规划','开发','测试','评审'][i];
      const executor=pi?'Pi':linked(f)?providers[f.provider.value]:label(f);
      if(!allocation.has(executor))allocation.set(executor,[]);
      allocation.get(executor).push(roleName);
      row.append(element('small',roleName),
        element('b',pi?'Pi · '+(piModel.value||'待选择'):label(f)));
      if(unavailable)row.append(element('small','未找到 CLI'));
      return row;
    });
    $('leadRoles').replaceChildren(...summary);
    $('roleAllocation').textContent=Array.from(allocation,([executor,names])=>
      names.join('、')+'由 '+executor+' 负责').join('。')+'。';
    $('leadHint').textContent=missing.size?[...missing].join('、')+' 未安装。可在下方更换对应角色，已有自动化用例仍可直接复跑。':
      '选择主 Agent 仅调整规划与问答。其他分工单独保存，新任务生效。';
    copy.hidden=direct.checked||migrating||!linked(planner)||!controls.slice(1).some(f=>snapshot?.modes?.[f.role]!=='unbound'&&
      (!linked(f)||f.provider.value!==planner.provider.value||f.model.value!==planner.model.value));
    copy.disabled=disabled;
    for(const button of quick.querySelectorAll('button')){
      button.disabled=disabled;
      button.setAttribute('aria-pressed',String(!migrating&&!direct.checked&&linked(planner)&&button.value===planner.provider.value));
    }
  }
  const connection=()=>direct.checked?{provider:service.value,model:piModel.value}:null;
  let piProviders=[];
  function refreshPi(preferred){
    const entry=piProviders.find(p=>p.id===service.value);
    const options=entry?.models||[];
    piModel.replaceChildren(...options.map(id=>new Option(id,id)));
    if(preferred&&options.includes(preferred))piModel.value=preferred;
    else if(preferred){
      piModel.prepend(new Option('原模型不可用，请重新选择',''));
      piModel.value='';
    }
    $('leadStatus').textContent=entry?(entry.ready?'已检测到 '+entry.variable+' · 尚未发起推理。':'未检测到 '+entry.variable+'。请为本机工作台服务配置此环境变量后重启。'):'读取 Pi 模型目录…';
    window.UIForgeSelect.refresh();
  }
  async function detectPi(){
    const ticket=serial;
    detect.disabled=true;
    try{
      const {providers}=await request('/model-center',{projectId:project.id,piCatalog:true});
      if(ticket!==serial||!direct.checked||!panel.open)return;
      piProviders=providers;
      const ready=providers.find(p=>p.ready);
      if(!snapshot.piLead&&!piModel.value&&ready)service.value=ready.id;
      refreshPi(piModel.value);
      if(dirty())change();else lock(false);
    }catch(e){if(ticket===serial)$('leadStatus').textContent=e.message}
    finally{if(ticket===serial)detect.disabled=false}
  }
  direct.onchange=()=>{if(direct.checked){useProject.checked=false;void detectPi()}};
  useProject.onchange=()=>{if(useProject.checked)direct.checked=false};
  detect.onclick=detectPi;
  service.onchange=()=>refreshPi();
  function show(text,error=false){
    status.textContent=text;
    status.classList.toggle('danger',error);
  }
  const catalogState=createCatalogState();
  function choices(field,selected){
    const {provider,model,effort}=field;
    // Each row owns its choices. Switching providers must not send another
    // provider's model id or unsupported effort to a CLI.
    if(selected!==undefined)field.byProvider=new Map();
    const remembered=field.byProvider.get(provider.value);
    if(selected===undefined && field.lastProvider!==provider.value){
      model.value=remembered?.model||'';
      selected=remembered?.effort||defaults[field.role];
    }
    field.lastProvider=provider.value;
    let current=selected||effort.value;
    const catalog=catalogState.get();
    const info=catalog[provider.value]?.models.find(row=>row.id===model.value);
    const allowed=allowedEfforts(catalog,provider.value,model.value);
    if(!allowed.includes(current))current=allowed.includes(defaults[field.role])?defaults[field.role]:allowed[0];
    const values=allowed;
    field.byProvider.set(provider.value,{model:model.value,effort:current});
    if([...effort.options].map(o=>o.value).join()!==values.join()){
      effort.replaceChildren(...values.map(key=>new Option(levelLabel(key),key)));
    }else{
      for(const opt of effort.options)opt.textContent=levelLabel(opt.value);
    }
    effort.value=current;
    if(model.dataset.ufList!=='catalog-'+provider.value)model.setAttribute('list','catalog-'+provider.value);

    if(field.hint){
      const example=!model.value && catalog[provider.value]?.models.find(row=>row.efforts?.length);
      const strengths=values=>values.map(k=>levelLabel(k)).join(' / ');
      field.hint.textContent=info?.efforts?.length?bi('支持 ','Supports ')+strengths(allowed):
        example?bi('例如 ','e.g. ')+example.id+bi(' 支持 ',' supports ')+strengths(example.efforts):'';
    }
  }
  function rowData({model,provider,effort}){
    return {provider:provider.value,model:model.value.trim(),effort:effort.value};
  }
  function updateOrder(field){
    field.order.textContent=field.entries.map(e=>e.model.value||'…').join(' → ');
    field.label.textContent=field.entries.length?bi('备用顺序 · ','Fallbacks · '):bi('添加备用模型','Add fallback models');
    if(field.bindText)field.bindText.textContent=bi('使用 CLI 替代项目接力','Use CLI instead of project relay');
    if(field.add)field.add.textContent=bi('＋ 备用模型','+ Fallback model');
  }
  function setFallbacks(field,items){
    const {role,list}=field;
    list.replaceChildren();
    field.entries=items.map((item,i)=>{
      const line=element('div','','modelRow');
      const provider=element('select',''),model=element('input',''),effort=element('select','');
      const entry={role,provider,model,effort};
      for(const [id,name] of Object.entries(providers))provider.add(new Option(name,id));
      provider.value=item.provider;model.value=item.model;model.placeholder='备用模型';
      const prefix='models.'+role+'.backup.'+i;
      provider.dataset.testid=prefix+'.provider';
      model.dataset.testid=prefix+'.model';
      effort.dataset.testid=prefix+'.effort';
      model.setAttribute('aria-label','备用模型 '+(i+1));
      provider.setAttribute('aria-label','备用执行器 '+(i+1));
      effort.setAttribute('aria-label','备用推理强度 '+(i+1));
      choices(entry,item.effort);
      const actions=element('div','','arrows');
      for(const [delta,text,title] of [[-1,'↑','上移'],[1,'↓','下移'],[0,'×','移除']]){
        const button=element('button',text,'subtle');
        button.type='button';
        button.setAttribute('aria-label',title+'备用模型 '+(i+1));
        button.dataset.testid=i===1&&delta===-1?'models.'+role+'.moveSecondUp':prefix+'.'+title;
        if(i+delta<0||i+delta>=items.length)button.hidden=true;
        button.onclick=()=>{
          const rows=field.entries.map(rowData);
          const [taken]=rows.splice(i,1);
          if(delta)rows.splice(i+delta,0,taken);
          setFallbacks(field,rows);change();
          const next=delta?i+delta:Math.min(i,rows.length-1);
          if(next>=0)field.entries[next].model.focus();
          else field.detail.querySelector('[data-testid="models.'+role+'.add"]').focus();
        };
        actions.append(button);
      }
      line.append(provider,model,effort,actions);list.append(line);
      return entry;
    });
    updateOrder(field);
    window.UIForgeSelect.refresh();
  }
  for(const field of controls){
    const {role,model}=field;
    const label=element('label','','binding');
    const binding=element('input','');
    binding.type='checkbox';binding.dataset.testid='models.'+role+'.bind';
    const bindText=document.createTextNode(bi('使用 CLI 替代项目接力','Use CLI instead of project relay'));
    label.append(binding,bindText);
    const detail=element('details','','fallback'),summary=element('summary','');
    const order=element('span',''),caption=element('span',''),hint=element('small','','modelNote');
    hint.dataset.testid='models.'+role+'.options';
    order.dataset.testid='models.'+role+'.fallbackOrder';
    summary.append(caption,order);
    const add=element('button',bi('＋ 备用模型','+ Fallback model'),'subtle'),list=element('div','');
    add.type='button';add.dataset.testid='models.'+role+'.add';
    add.onclick=()=>{
      setFallbacks(field,[...field.entries.map(rowData),{provider:field.provider.value,model:'',effort:defaults[role]}]);
      field.entries.at(-1).model.focus();change();
    };
    detail.append(summary,list,add);
    model.closest('.modelRow').after(label,hint,detail);
    Object.assign(field,{binding,bindText,add,detail,list,order,label:caption,entries:[],hint});
  }
  function populate(roles){
    const lead=roles&&snapshot.piLead;
    $('leadMigration').hidden=!snapshot.needsLeadChoice;
    useProject.checked=false;
    direct.checked=!!lead;
    multi.checked=!!lead&&!!snapshot.piMulti;
    piChecks.checked=!!lead&&!!snapshot.piChecks;
    piDev.checked=!!lead&&!!snapshot.piDeveloper;
    piProviders=[];
    service.value=lead?.provider||'deepseek';
    piModel.replaceChildren(...(lead?[new Option(lead.model,lead.model)]:[]));
    $('leadStatus').textContent='';
    if(lead)void detectPi();
    for(const field of controls){
      const {role,provider,model,effort,binding}=field;
      const entry=roles?.[role]||{provider:'codex',model:'',effort:defaults[role]};
      const mode=snapshot.modes?.[role];
      provider.value=entry.provider;
      model.value=entry.model;
      binding.checked=entry.binding==='cli';
      binding.parentNode.hidden=mode!=='custom';
      field.detail.open=false;
      choices(field,entry.effort);
      setFallbacks(field,entry.fallbacks||[]);
    }
  }
  function read(){
    return Object.fromEntries(controls.map(field=>[field.role,{
      ...rowData(field),...(field.binding.checked?{binding:'cli'}:{}),
      ...(field.entries.length?{fallbacks:field.entries.map(rowData)}:{})
    }]));
  }
  function dirty(){
    return !!snapshot&&((piDevelopment()&&multi.checked)!==!!snapshot.piMulti||(direct.checked&&piChecks.checked)!==!!snapshot.piChecks||piDevelopment()!==!!snapshot.piDeveloper||snapshot.needsLeadChoice&&useProject.checked||JSON.stringify(read())!==JSON.stringify(snapshot.roles)||
      JSON.stringify(connection())!==JSON.stringify(snapshot.piLead||null));
  }
  function lock(busy){
    const disabled=busy||!snapshot?.editable;
    reload.disabled=busy;
    cancel.disabled=saving;
    reset.disabled=disabled;
    for(const button of $('modelsProviders').querySelectorAll('button')) button.disabled=disabled||button.getAttribute('aria-busy')==='true';
    $('leadConnection').hidden=!direct.checked;
    for(const input of [direct,piModel,service,detect])input.disabled=disabled;
    useProject.disabled=disabled;
    piChecks.parentNode.hidden=['qa','review'].some(role=>snapshot?.modes?.[role]==='unbound');
    piChecks.disabled=disabled||piChecks.parentNode.hidden;
    multi.parentNode.hidden=!piDevelopment();
    multi.disabled=disabled||!piDevelopment();
    piDev.disabled=disabled||snapshot?.modes?.developer==='unbound';
    piDev.parentNode.hidden=snapshot?.modes?.developer==='unbound';
    $('piScope').hidden=piDev.parentNode.hidden;
    overview(disabled);
    save.disabled=disabled||(snapshot?.needsLeadChoice&&!direct.checked&&!useProject.checked)||!dirty()||(direct.checked&&(!piModel.value||!piProviders.some(p=>p.id===service.value&&p.ready)));
    for(const field of controls){
      const {provider,model,effort,binding,detail,role}=field;
      const mode=snapshot?.modes?.[role];
      const usingPi=role==='planner'&&direct.checked||role==='developer'&&piDevelopment()||['qa','review'].includes(role)&&direct.checked&&piChecks.checked;
      field.hint.hidden=usingPi;
      field.provider.closest('.modelRow').hidden=usingPi;
      binding.parentNode.hidden=usingPi||mode!=='custom';
      const active=!usingPi&&mode!=='unbound'&&(mode!=='custom'||binding.checked);
      const discoveredCount=catalogState.get()[provider.value]?.models?.length||0;
      binding.disabled=disabled;
      provider.disabled=model.disabled=effort.disabled=disabled||!active;
      model.placeholder=active?(discoveredCount?bi('选择模型（已获取 '+discoveredCount+' 个）','Select model ('+discoveredCount+' found)'):bi('CLI 默认','CLI default')):mode==='unbound'?bi('当前会话','Current session'):bi('项目接力','Project relay');
      detail.hidden=!active;
      for(const node of detail.querySelectorAll('button,input,select'))node.disabled=disabled;
      detail.lastElementChild.disabled=disabled||field.entries.length>=12;
    }
  }
  function change(){
    if(saving)return;
    for(const field of controls){
      choices(field);
      for(const entry of field.entries)choices(entry);
      updateOrder(field);
    }
    window.UIForgeSelect.refresh();
    lock(false);
    show(save.disabled?bi('适用于下次新运行。','Applies to future runs.'):bi('有未保存的更改。','Unsaved changes.'));
  }
  // Both migration choices live in modelsBody. Update connection visibility
  // and the Save state after their mutually exclusive change handlers.
  body.oninput=change;
  body.onchange=change;
  reset.onclick=()=>{populate();change();};
  panel.oncancel=e=>{if(saving)e.preventDefault();};
  panel.onclose=()=>{
    if(panel.open)return;
    ++serial;
    saving=false;
    snapshot=null;
    $('moreMenu').querySelector('summary').focus({preventScroll:true});
  };
  async function sync(write=false){
    const ticket=++serial;
    saving=write;
    const payload={projectId:project.id};
    if(write)Object.assign(payload,{version:snapshot.version,roles:read()});
    // Role edits alone must never migrate a local-only model to a remote provider.
    if(write&&(direct.checked||snapshot.piLead||(snapshot.needsLeadChoice&&useProject.checked))){
      payload.piLead=connection();
      if(piChecks.checked||snapshot.piChecks)payload.piChecks=direct.checked&&piChecks.checked;
      if(multi.checked||snapshot.piMulti)payload.piMulti=piDevelopment()&&multi.checked;
      payload.piDeveloper=piDevelopment();
    }
    lock(true);
    show(write?bi('正在保存…','Saving…'):bi('正在读取项目配置…','Loading project settings…'));
    try{
      const result=await request('/model-center',payload);
      if(ticket!==serial||!panel.open)return;
      snapshot=result;
      if(write){
        window.dispatchEvent(new CustomEvent('devbaton-models-saved',{detail:{projectId:project.id}}));
        try{localStorage.setItem('devbaton.models.'+project.id,result.version);}catch{}
      }
      populate(result.roles);
      const list=$('modelsProviders');
      list.replaceChildren();
      quick.replaceChildren();
      for(const item of result.providers){
        if(!Object.hasOwn(providers,item.id))continue;
        if(item.installed&&snapshot.modes?.planner!=='unbound'){
          const use=element('button',providers[item.id]);
          use.type='button';use.value=item.id;use.dataset.testid='models.use.'+item.id;
          use.onclick=()=>{
            direct.checked=false;
            useProject.checked=!!snapshot.needsLeadChoice;
            selectCli(planner,item.id);
            change();
          };
          quick.append(use);
        }
        const chip=element('article','','provider-card');
        const title=element('div','','provider-title');
        title.append(element('b',providers[item.id]),element('small',item.installed?(item.version||bi('已安装','Installed')):bi('未找到 CLI','CLI unavailable')));
        const status=element('small','','provider-result');
        status.dataset.cli=item.id;
        status.setAttribute('aria-live','polite');
        const button=element('button',bi('获取模型','Discover'));
        button.type='button';
        button.dataset.testid=item.id==='codex'?'models.discover':'models.discover.'+item.id;
        button.setAttribute('aria-label',providers[item.id]+' · '+button.textContent);
        button.onclick=()=>inspect(item.id,button,status);
        chip.append(title,button,status);
        describe(item.id,status);
        list.append(chip);
      }
      body.hidden=false;
      if(!quick.childElementCount&&result.editable)quick.append(element('small','未检测到可用 CLI。可启用 Pi，或在角色分工中查看登录与接入方式。'));
      if(!result.editable){
        status.replaceChildren(document.createTextNode(bi('当前为独立收集项目，接入执行服务后可修改。 ','Standalone project. Connect a runner to edit. ')));
        const goSetup=element('button',bi('去接入执行服务 →','Connect runner →'),'subtle');
        goSetup.type='button';
        goSetup.onclick=()=>{panel.close();$('openBindings')?.click();};
        status.append(goSetup);
        status.classList.remove('danger');
      }
      else show(write?bi('已保存，下次新运行生效。','Saved for future runs.'):bi('适用于下次新运行。','Applies to future runs.'));
    }catch(e){
      if(ticket===serial&&panel.open)show(e.message||bi('读取失败，请重新加载。','Load failed. Please reload.'),true);
    }finally{
      if(ticket===serial){saving=false;lock(false);}
    }
  }
  function describe(id,output){
    const row=catalogState.get()[id];
    if(!row){output.textContent=bi('尚未获取','Not checked');return;}
    const source=row.source==='cached'?bi('上次获取，未重新验证','Cached, unverified'):
      row.source==='settings'?bi('本地配置，未验证','Local settings, unverified'):
      row.aliases?bi('登录账号别名','Account aliases'):
      row.authSource==='api'?'API':row.authSource==='chatgpt'?'ChatGPT':'CLI';
    const count=!row.models.length && row.diagnostic?bi('获取失败','Discovery failed'):row.models.length+bi(' 个模型',' models');
    output.textContent=[count,source,row.endpointHost,row.diagnostic?.message].filter(Boolean).join(' · ');
    output.classList.toggle('danger',!!row.diagnostic);
  }
  async function inspect(id,button,output){
    const ticket=serial,projectId=project.id;
    button.disabled=true;
    button.setAttribute('aria-busy','true');
    output.textContent=bi('正在检测…','Checking…');
    try{
      const data=await request('/model-center',{projectId,catalog:true,provider:id});
      if(ticket!==serial||!panel.open||projectId!==project?.id)return;
      const row=data[id];
      if(!Array.isArray(row?.models))throw Error('Missing catalog');
      const previous=catalogState.get()[id];
      if(!row.models.length && row.diagnostic && previous?.models.length){
        catalogState.set({...catalogState.get(),[id]:{models:previous.models,source:'cached',diagnostic:row.diagnostic}});
        describe(id,output);
        return;
      }
      remember(projectId,id,row);
      catalogState.set({...catalogState.get(),[id]:row});
      $('catalog-'+id).replaceChildren(...row.models.map(m=>new Option(m.id,m.id)));
      describe(id,output);
      window.UIForgeSelect.refresh();
      change();
    }catch{
      if(ticket===serial)output.textContent=bi('连接失败，保留当前选项，可手动填写','Could not connect. Existing options retained.');
    }finally{
      button.removeAttribute('aria-busy');
      button.disabled=!snapshot?.editable||saving;
    }
  }
  reload.onclick=()=>sync();
  save.onclick=()=>sync(true);
  window.addEventListener('storage',event=>{
    if(!panel.open || !snapshot || saving || event.key!=='devbaton.models.'+project?.id ||
      !event.newValue || event.newValue===snapshot.version)return;
    if(dirty()){
      show(bi('其他窗口已更新配置，已保留本页修改。重新加载后可继续编辑。',
        'Settings changed in another tab. Your edits are preserved. Reload to use the new settings.'),true);
      return;
    }
    void sync();
  });
  open.onclick=()=>{
    if(!project)return;
    snapshot=null;
    if(catalogState.open(project.id))
      for(const id of Object.keys(providers)){
        const row=recall(project.id,id);
        if(row)catalogState.set({...catalogState.get(),[id]:row});
        $('catalog-'+id).replaceChildren(...(row?.models||[]).map(m=>new Option(m.id,m.id)));
      }
    $('modelsAdvanced').open=false;
    body.hidden=true;
    $('modelsProject').textContent=project.label||project.id;
    panel.showModal();
    sync();
  };
  return next=>{
    if(next?.id!==project?.id&&panel.open)panel.close();
    project=next;
    open.hidden=!project;
  };
}
