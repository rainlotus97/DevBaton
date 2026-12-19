window.__ModuleLoader__.load({
  id:'devbaton-dsh',
  factory(require){
    const {createElement:h,useEffect,useState}=require('react');
    const css=`
      .db-dock{--ink:#191919;--sub:#626262;--line:#e5e5e5;--bg:#fff;--soft:#f6f6f6;--accent:#3065ed;--tint:#edf3ff;--ok:#008456;--pass:#e7f6ef;--warn:#a3470a;--wait:#fff2df;color:var(--ink);line-height:1.5;font-size:13px;min-width:0;width:100%;text-align:left;overflow-wrap:anywhere}
      @media(prefers-color-scheme:dark){.db-dock{--ink:#f4f4f4;--sub:#bcbcbc;--line:#444;--bg:#242424;--soft:#323232;--accent:#9bbaff;--tint:#283653;--ok:#87dfb7;--pass:#173f35;--warn:#ffc384;--wait:#49331e}}
      .db-dock *{box-sizing:border-box}
      .db-dock button,.db-dock a{font:inherit;line-height:1.4;appearance:none;text-decoration:none;cursor:pointer;background:transparent;color:inherit;border:0;border-radius:8px;padding:6px 9px;text-align:left;overflow-wrap:anywhere;transition:background .12s}
      .db-dock button:hover,.db-dock a:hover{background:var(--soft)}
      .db-dock :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
      .db-dock button:disabled{opacity:.55;cursor:wait}
      .db-dock .db-toggle,.db-dock .db-primary{display:inline-flex;align-items:center;gap:7px;font-weight:650;background:var(--ink);color:var(--bg);padding:7px 12px}
      .db-dock .db-toggle:hover,.db-dock .db-primary:hover{background:var(--ink);opacity:.87}
      .db-dock .db-panel{border:1px solid var(--line);border-radius:15px;background:var(--bg);box-shadow:0 5px 22px #0000000d;margin:8px 0;overflow:hidden;display:flex;flex-direction:column;max-height:43vh;container-type:inline-size}
      .db-dock .db-row{display:flex;align-items:center;gap:8px;padding:11px 16px;flex-wrap:wrap;flex-shrink:0}
      .db-dock .db-grow{flex:1 1 165px;min-width:0}
      .db-dock .db-top{padding-block:9px 5px}
      .db-dock .db-top strong{font-size:15px}
      .db-dock .db-nav{display:flex;gap:17px;border-bottom:1px solid var(--line);padding:0 16px;overflow-x:auto;flex-shrink:0}
      .db-dock .db-nav button{color:var(--sub);padding:8px 0;border-radius:0;white-space:nowrap;border-bottom:2px solid transparent}
      .db-dock .db-nav button[aria-pressed=true]{font-weight:650;border-color:var(--ink);color:var(--ink)}
      .db-dock .db-list{overflow-y:auto;overscroll-behavior:contain}
      .db-dock .db-list>div+div{border-top:1px solid var(--line)}
      .db-dock .db-muted{font-size:12px;color:var(--sub);font-variant-numeric:tabular-nums}
      .db-dock .db-pill{font-size:12px;font-weight:600;white-space:nowrap;background:var(--tint);color:var(--accent);padding:2px 8px;border-radius:6px}
      .db-dock .db-pass{color:var(--ok);background:var(--pass)}
      .db-dock .db-wait{color:var(--warn);background:var(--wait)}
      .db-dock .db-title{padding:5px 0;font-weight:600}
      .db-dock .db-link{color:var(--accent);font-weight:550}
      .db-dock .db-note{background:var(--soft);padding:10px 14px;margin:0 14px 12px;border-radius:10px}
      .db-dock .db-note .db-row{display:inline-flex;padding:6px 12px 2px 0;vertical-align:top;gap:5px}
      .db-dock .db-note .db-grow{flex:auto}
      .db-dock .db-action{background:var(--tint);border-top:1px solid var(--line);max-height:18vh;overflow:auto}
      @container(max-width:450px){.db-dock .db-row{padding:9px 11px;gap:6px}.db-dock .db-nav{gap:12px;padding-inline:10px}.db-dock .db-list .db-grow{flex-basis:100%}}
    `;
    const link=(href,label)=>h('a',{href,target:'_blank',rel:'noreferrer',className:'db-link'},label+' ↗');
    const badge=(label,tone='')=>h('span',{className:'db-pill '+tone},label);
    const muted=text=>h('div',{className:'db-muted'},text);
    const line=(key,...items)=>h('div',{key,className:'db-row'},...items);
    const grow=(...children)=>h('div',{className:'db-grow'},...children);
    const checks={developer:'开发',planner:'规划',build:'构建',functional:'功能测试',visual:'视觉检查',review:'独立评审',qa:'质量核验',standards:'规范',performance:'性能',memory:'内存'};
    const phase={develop:'开发',preflight:'预检',test:'测试',testing:'测试',review:'独立评审',awaiting_acceptance:'待人工终验',complete:'已结束',integrate:'集成'};
    function Panel({sessionId}){
      const [open,setOpen]=useState(false),[row,update]=useState({}),[run,select]=useState('');
      const [pending,ask]=useState(null),[busy,lock]=useState(false),[message,notify]=useState(''),[count,refresh]=useState(0);
      const [view,tab]=useState('任务');
      const url='/api/devbaton?session='+encodeURIComponent(sessionId)+'&run='+encodeURIComponent(run);
      const headers={'X-DevBaton':'1'};
      useEffect(()=>{
        if(!open||!sessionId||busy||pending)return;
        let timer;
        const ctrl=new AbortController();
        async function sync(){
          try{
            const response=await fetch(url,{headers,signal:ctrl.signal});
            const data=await response.json();
            if(!ctrl.signal.aborted)update({...data,run});
            if(data.restart)return;
          }catch{if(!ctrl.signal.aborted)update({error:'连接中断，正在重试'})}
          if(!ctrl.signal.aborted)timer=setTimeout(sync,document.hidden?60000:12000);
        }
        sync();
        return ()=>{ctrl.abort();clearTimeout(timer)};
      },[url,open,count,busy,pending]);
      async function confirm(){
        lock(true);
        try{
          const r=await fetch(url,{method:'POST',headers:{...headers,'X-Baton-Ticket':pending.ticket}});
          const data=await r.json();
          if(data.replay){select(data.replay);tab('运行记录与核验')}
          else if(pending.run&&!data.error){select(pending.run);tab('运行记录与核验')}
          notify(data.error||(data.selected?'已绑定当前资料版本':'任务已提交，请查看进度'));
        }catch{notify('连接中断，请重新核对进度，不会自动重发')}
        finally{ask(null);lock(false)}
      }
      const button=(name,fn,testid,klass)=>h('button',{type:'button','data-testid':testid,disabled:busy,onClick:fn,className:klass},name);
      const start=intent=>{notify('');ask(intent)};
      const reload=button('刷新',()=>{notify('');ask(null);refresh(x=>x+1)});
      const empty=text=>line('empty',muted(text));
      function content(){
        if(view==='需求与设计')return row.briefs.length||row.designs.length?[
          ...row.briefs.map(b=>line(b.id,grow(link(b.url,b.title+' · v'+b.version)),
            b.selected?badge('已选','db-pass'):button('关联',()=>start({ticket:b.ticket,label:'允许本会话读取 '+b.title+' · v'+b.version}),'baton.pin','db-primary'))),
          ...row.designs.map(d=>line('design-'+d.id,grow(link(d.url,d.title)),badge('设计稿')))]:empty('暂无资料，可在任务编排中发起需求讨论。');
        if(view==='运行记录与核验')return row.runs.length?row.runs.map(r=>{
          const expanded=run===r.id;
          return h('div',{key:r.id},line('run',
            grow(button((expanded?'⌄  ':'›  ')+r.title,()=>select(expanded?'':r.id),'baton.run','db-title'),
              muted([r.candidate,r.tokens!=null?'累计已报 '+Number(r.tokens).toLocaleString('en-US')+' Token':'用量未报'].filter(Boolean).join(' · '))),
            badge(phase[r.phase]||r.phase,r.phase==='complete'?'db-pass':r.phase==='awaiting_acceptance'?'db-wait':''),
            link(r.url,r.phase==='awaiting_acceptance'?'人工终验':'证据')),
            expanded&&h('div',{className:'db-note','data-testid':'baton.detail','aria-busy':row.run!==run||!row.detail},
              row.run!==run||!row.detail?'正在读取检查结果…':[
                h('div',{key:'usage',className:'db-muted'},(row.detail.usage||[]).map(u=>
                  (checks[u.role]||u.role)+' × '+u.calls+' · '+(u.total==null?'用量未报':u.total.toLocaleString('en-US')+' Token'+(u.unknown?'（部分未报）':''))).join('　')),
                h('div',{key:'hold'},row.detail.hold?.message||(!row.detail.checks?.length?'暂无检查结果':'')),
                ...(row.detail.checks||[]).map(c=>h('div',{key:c.check,className:'db-row'},badge(c.status,c.status==='PASS'?'db-pass':'db-wait'),
                  grow(h('strong',null,checks[c.check]||c.check),muted(c.summary))))]));
        }):empty('暂无运行记录。');
        if(view==='测试用例')return [
          line('cases',grow(muted([row.branch,row.head].filter(Boolean).join(' · '))),link(row.tests,'全部用例 · '+row.cases)),
          ...(row.replays?.length?row.replays.map(c=>line(c.id,grow(h('strong',null,c.id),muted(c.steps+' 步')),
            button('复跑',()=>start({ticket:c.ticket,label:'在 '+row.head+' 运行 '+c.id+'，会实际操作测试应用'}),'baton.replay','db-primary'))):[empty('暂无可直接复跑的用例。')])];
        return row.cards.length?row.cards.map(c=>line(c.runId+':'+c.id,grow(h('strong',null,c.title),
          muted([c.agent==='current-session'?'':c.agent,c.reason].filter(Boolean).join(' · '))),
          c.ticket?button('开始',()=>start({run:c.runId,ticket:c.ticket,label:'启动 '+c.title+(c.units?.length>1?' · 同组 '+c.units.join('、'):'')}),'baton.start','db-primary'):null)):empty('暂无待办。可在需求与设计中关联资料，或查看运行记录。');
      }
      const tasks=()=>[
        h('div',{key:'top',className:'db-row db-top'},h('strong',null,row.projectId),grow(muted('任务 '+row.total+' · 可启动 '+row.ready)),reload,link(row.url,'任务编排')),
        h('div',{key:'nav',className:'db-nav'},['任务','需求与设计','运行记录与核验','测试用例'].map(v=>
          h('button',{key:v,type:'button','aria-pressed':view===v,disabled:busy,onClick:()=>{tab(v);ask(null);notify('')}},v))),
        h('div',{key:view,className:'db-list'},content()),
        pending?h('div',{key:'pending',className:'db-row db-action'},grow(pending.label),button('取消',()=>ask(null)),button(busy?'提交中…':'确认',confirm,undefined,'db-primary')):
          message&&h('div',{key:'msg',role:'status',className:'db-row db-action'},message)];
      return h('div',{className:'db-dock',onKeyDown:e=>{if(e.key==='Escape'&&open&&!busy){e.stopPropagation();if(pending)ask(null);else setOpen(false)}}},
        h('style',null,css),
        h('button',{type:'button','data-testid':'baton.toggle','aria-expanded':open,disabled:busy,onClick:()=>{setOpen(!open);ask(null);notify('');update({})},
          className:'db-toggle'},h('svg',{viewBox:'0 0 40 40',width:17,height:17,'aria-hidden':true,fill:'none',strokeLinecap:'round',strokeWidth:6},
            h('path',{d:'M8 21l8 8M13 15l5-5',stroke:'#ffbf35'}),h('path',{d:'M20 25l12-14',stroke:'currentColor'})),'DevBaton'),
        open&&h('div',{'data-testid':'baton.status',className:'db-panel'},
          !sessionId?empty('请先选择工作区并新建会话。'):row.error||row.unbound?
            line('help',grow(h('strong',null,row.error||'当前目录未绑定项目'),muted(row.restart?'未派发新的任务。':row.error?'请检查本机服务，连接恢复后会自动重试。':'选择已接入的工作区，或在工作台「更多」中绑定当前目录。')),reload,row.url&&link(row.url,'打开工作台')):
            row.projectId?tasks():empty('正在读取当前项目…')));
    }
    return {inject:['slots'],apply(ctx){
      const name='conversation.input.dock';
      ctx.slots.inject(name,()=>ctx.slots.register({name,id:'devbaton',order:22},
        props=>h(Panel,{...props,key:props.sessionId})));
    }};
  }
});
