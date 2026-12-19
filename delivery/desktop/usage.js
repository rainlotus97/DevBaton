const roles={desktop:'桌面协同',assistant:'项目助手',planner:'需求规划',developer:'开发',review:'代码评审',qa:'独立 QA',other:'其他'};
const format=n=>(n||0).toLocaleString('en-US');
const iso=date=>[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
function make(tag,text,cls){
  const el=document.createElement(tag);
  if(text!=null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}

export function usagePanel({$,wf}){
  const panel=$('usagePanel'),open=$('usageOpen'),body=$('usageBody');
  let project,version=0,year;
  const modelLabel=(k,row)=>row.defaultModelCalls?k+'（含 '+row.defaultModelCalls+' 次按默认配置归属）':k==='desktop'?'桌面协同 · 模型未提供':k.includes(' · ')?k:k==='unknown'?'执行器与模型未提供':k+' · 模型未提供';
  const amount=d=>d.unknownAttempts===d.attempts?'未上报':format(d.total)+' Token';
  function render({total,days,stages,models,preview}){
    const years=[...new Set([String(new Date().getFullYear()),...Object.keys(days).filter(k=>k!=='undated').map(k=>k.slice(0,4))])].sort().reverse();
    if(!years.includes(year))year=years[0];
    const switcher=make('div',null,'usage-years');
    years.forEach(key=>{
      const button=make('button',key);
      button.setAttribute('aria-pressed',String(year===key));
      button.onclick=()=>{year=key;render({total,days,stages,models,preview})};
      switcher.append(button);
    });
    const summary=make('div',null,'usage-metrics');
    for(const [name,value] of [['项目累计',total.total],['输入',total.input],['输出',total.output],['缓存读取',total.cacheRead]]){
      const box=make('div');
      box.append(make('small',name),make('strong',total.attempts&&total.unknownAttempts===total.attempts?'未上报':format(value)));
      summary.append(box);
    }
    const calendar=make('div',null,'usage-grid');
    calendar.dataset.testid='usage.calendar';
    const first=new Date(+year,0,1,12);
    const pad=(first.getDay()+6)%7;
    const info=make('div',null,'usage-day');
    const max=Math.max(1,...Object.entries(days).filter(([k])=>k.startsWith(year)).map(([,d])=>d.total));
    const today=iso(new Date());
    const labels=new Set();
    const cells=[];
    let selected;
    function show(cell,key){
      selected?.removeAttribute('aria-pressed');
      if(selected)selected.tabIndex=-1;
      cell.tabIndex=0;
      cell.setAttribute('aria-pressed','true');
      selected=cell;
      const d=days[key];
      info.replaceChildren(make('b',key+'　'+(d?amount(d):'无调用记录')));
      if(d)info.append(make('span',Object.entries(d.stages).map(([k,row])=>roles[k]+' '+(row.attempts===row.unknownAttempts?'未上报':format(row.total))).join(' · ')+
        (d.unknownAttempts?' · '+d.unknownAttempts+' 次未上报':'')));
    }
    for(const [i,day] of [[1,'一'],[3,'三'],[5,'五'],[7,'日']]){
      const label=make('small',day);label.style.gridArea=(i+1)+' / 1';calendar.append(label);
    }
    let focus;
    for(let i=0;i<366;i++){
      const date=new Date(+year,0,i+1,12);
      if(date.getFullYear()!==+year)break;
      const col=2+Math.floor((i+pad)/7);
      const month=date.getMonth();
      if(!labels.has(month)){
        labels.add(month);
        const label=make('small',month+1+' 月');label.style.gridArea='1 / '+col+' / 2 / span 3';calendar.append(label);
      }
      const key=iso(date),d=days[key],cell=make('button');
      cell.type='button';
      cell.style.gridArea=(2+(i+pad)%7)+' / '+col;
      cell.dataset.level=d?.total?String(1+Math.min(3,Math.floor(4*Math.pow(d.total/max,.26)))):'0';
      cell.title=key+' · '+(d?amount(d)+' · '+d.unknownAttempts+' 次未上报':'无调用记录');
      cell.setAttribute('aria-label',cell.title);
      cell.disabled=key>today;
      if(d?.unknownAttempts)cell.classList.add('incomplete');
      cell.tabIndex=-1;
      cells.push(cell);
      cell.onkeydown=e=>{
        const delta={ArrowDown:1,ArrowUp:-1,ArrowRight:7,ArrowLeft:-7}[e.key];
        if(delta){e.preventDefault();cells[i+delta]?.focus()}
      };
      cell.onclick=()=>show(cell,key);
      cell.onfocus=cell.onclick;
      cell.onmouseenter=()=>{if(!calendar.contains(document.activeElement))show(cell,key)};
      calendar.append(cell);
      if(d||!focus||key===today&&!days[focus[1]])focus=[cell,key];
    }
    if(focus)show(...focus);
    const chart=make('section',null,'usage-chart');
    const head=make('div',null,'usage-row');
    head.append(make('b','每日用量'),switcher);
    const scroll=make('div',null,'usage-scroll');
    scroll.append(calendar);
    const legend=make('small','低','usage-scale');
    for(let i=0;i<5;i++){const dot=make('i');dot.dataset.level=i;legend.append(dot)}
    legend.append('高　·　描边表示有缺报');
    chart.append(head,scroll,legend,info);
    const breakdown=make('section',null,'usage-breakdown');
    const nav=make('div',null,'usage-years'),rows=make('div');
    const byStage=make('button','按环节'),byModel=make('button','按模型');
    nav.append(byStage,byModel);
    function list(byRole){
      byStage.setAttribute('aria-pressed',String(byRole));
      byModel.setAttribute('aria-pressed',String(!byRole));
      rows.replaceChildren();
      for(const [key,r] of Object.entries(byRole?stages:models).sort((a,b)=>b[1].total-a[1].total)){
        const line=make('div',null,'usage-row');
        const name=make('div');
        name.append(make('b',byRole?roles[key]:modelLabel(key,r)),make('small',r.attempts+' 次 · 未上报 '+r.unknownAttempts+' 次'));
        const values=make('div');
        values.append(make('b',r.attempts===r.unknownAttempts?'未上报':format(r.total)),
          make('small',r.unknownAttempts===r.attempts?'暂无计量数据':'输入 '+format(r.input)+' · 输出 '+format(r.output)+' · 缓存读取 '+format(r.cacheRead)+(r.cacheWrite?' · 缓存写入 '+format(r.cacheWrite):'')));
        line.append(name,values);
        if(byRole)for(const [id,item] of Object.entries(r.models||{}).sort((a,b)=>b[1].total-a[1].total)){
          name.append(make('small',modelLabel(id,item)+' · '+amount(item)+(item.unknownAttempts&&item.unknownAttempts<item.attempts?' · 另有 '+item.unknownAttempts+' 次缺报':'')));
        }
        rows.append(line);
      }
      if(!rows.childElementCount)rows.append(make('small','暂无调用。使用项目助手或执行任务后可在这里核对用量。'));
    }
    byStage.onclick=()=>list(true);byModel.onclick=()=>list(false);list(true);
    breakdown.append(nav,rows);
    const note=make('small','仅累计已上报的 Token。纯脚本测试不调用模型。Codex 按任务增量统计，DSH 按调用插件的对话轮次统计。缓存已包含在输入内。');
    note.dataset.testid='usage.note';
    const detail=make('small',total.attempts+' 次调用 · '+total.unknownAttempts+' 次未上报'+
      (days.undated?' · '+days.undated.attempts+' 次缺少日期，仅计入累计':'')+' · 按服务所在地日期统计');
    body.replaceChildren(summary,note,detail,chart,breakdown);
    if(preview)body.prepend(make('small','演示项目 · 数据隔离'));
  }
  async function load(){
    const ticket=++version;
    const refresh=$('usageRefresh');
    refresh.disabled=true;
    try{
      const report=await wf.invoke(project.id,'project_usage');
      if(ticket===version&&panel.open)render(report);
    }catch(e){if(ticket===version)body.replaceChildren(make('p',e.message))}
    finally{if(ticket===version)refresh.disabled=false}
  }
  open.onclick=()=>{
    if(!project)return;
    year=null;
    $('usageProject').textContent=project.label||project.id;
    body.replaceChildren(make('p','正在读取项目用量…'));
    panel.showModal();
    void load();
  };
  $('usageRefresh').onclick=load;
  return next=>{
    if(project?.id!==next?.id&&panel.open){version++;panel.close()}
    project=next;
    open.hidden=!next?.online||next.profile==='inbox';
  };
}
