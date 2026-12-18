window.__ModuleLoader__.load({
  id:'devbaton-dsh',
  factory(require){
    const {createElement:h,useEffect,useState}=require('react');
    const chip={padding:'4px 10px',borderRadius:8,cursor:'pointer',background:'#8882',fontSize:13};
    const line={display:'flex',alignItems:'center',gap:10,justifyContent:'space-between',padding:'7px 0',borderBottom:'1px solid #8882'};
    const link=(href,label)=>h('a',{href,target:'_blank',rel:'noreferrer',style:{textDecoration:'underline'}},label);
    const phase={develop:'开发',preflight:'预检',test:'测试',testing:'测试',review:'独立评审',awaiting_acceptance:'待人工终验',complete:'已结束',integrate:'集成'};
    function Panel({sessionId}){
      const [open,setOpen]=useState(false),[row,update]=useState({}),[run,select]=useState('');
      const [pending,ask]=useState(null),[busy,lock]=useState(false),[message,notify]=useState(''),[count,refresh]=useState(0);
      const url='/api/devbaton?session='+encodeURIComponent(sessionId)+'&run='+encodeURIComponent(run);
      const headers={'X-DevBaton':'1'};
      useEffect(()=>{
        if(!open||!sessionId||busy)return;
        let timer;
        const ctrl=new AbortController();
        async function sync(){
          try{
            const response=await fetch(url,{headers,signal:ctrl.signal});
            const data=await response.json();
            if(!ctrl.signal.aborted)update({...data,run});
          }catch{if(!ctrl.signal.aborted)update({error:'连接中断，正在重试'})}
          if(!ctrl.signal.aborted)timer=setTimeout(sync,document.hidden?60000:12000);
        }
        sync();
        return ()=>{ctrl.abort();clearTimeout(timer)};
      },[url,open,count,busy]);
      async function confirm(){
        lock(true);
        try{
          const r=await fetch(url,{method:'POST',headers:{...headers,'X-Baton-Ticket':pending.ticket}});
          const data=await r.json();
          if(data.replay)select(data.replay);
          notify(data.error||(data.selected?'已绑定当前资料版本':'任务已提交，请查看进度'));
        }catch{notify('连接中断，请重新核对进度，不会自动重发')}
        finally{ask(null);lock(false)}
      }
      const button=(name,fn,testid)=>h('button',{type:'button','data-testid':testid,disabled:busy,onClick:fn,style:chip},name);
      const details=(name,children)=>h('details',null,h('summary',{style:{cursor:'pointer',paddingBlock:6,fontWeight:600}},name),children);
      const tasks=()=>h('div',null,
        h('div',{style:line},h('strong',null,row.projectId),h('span',null,'任务 '+row.total+' · 可启动 '+row.ready),link(row.url,'打开编排 ↗')),
        pending&&h('div',{style:line},pending.label,button('取消',()=>ask(null)),button('确认',confirm)),
        message&&h('p',{role:'status'},message),
        row.cards.map(c=>h('div',{key:c.runId+c.id,style:line},h('span',null,c.title,
          h('small',{style:{display:'block',opacity:.75}},[c.agent,c.reason].filter(Boolean).join(' · '))),
          c.ticket&&button('开始',()=>ask({ticket:c.ticket,label:'启动 '+c.title+' · 同组 '+c.units.join('、')})))),
        details('需求与设计',[
          ...row.briefs.map(b=>h('div',{style:line,key:b.id},link(b.url,b.title+' · v'+b.version),
            b.selected?h('span',null,'已选'):button('关联',()=>ask({ticket:b.ticket,label:'允许本会话读取 '+b.title+' · v'+b.version}),'baton.pin'))),
          ...row.designs.map(d=>h('div',{style:line,key:d.id},link(d.url,d.title)))]),
        details('运行记录与核验',row.runs.map(r=>h('div',{key:r.id},h('div',{style:line},
          button(r.title,()=>select(run===r.id?'':r.id),'baton.run'),phase[r.phase]||r.phase,
          r.tokens!=null?r.tokens+' Token':'用量未报',link(r.url,r.phase==='awaiting_acceptance'?'人工终验 ↗':'证据 ↗')),
          run===r.id&&row.run===run&&row.detail&&h('div',{'data-testid':'baton.detail'},
            row.detail.hold?.message||r.candidate||'尚无候选提交',
            row.detail.checks.map(c=>h('p',{key:c.check},[c.check,c.status,c.summary].filter(Boolean).join(' · '))))))),
        row.replays&&details('复跑项目用例 · '+[row.branch,row.head].filter(Boolean).join(' '),
          row.replays.map(c=>h('div',{style:line,key:c.id},c.id+' · '+c.steps+' 步',
            button('复跑',()=>ask({ticket:c.ticket,label:'在 '+row.head+' 运行 '+c.id+'，会实际操作测试应用'}),'baton.replay')))),
        h('div',{style:line},link(row.tests,'项目用例 '+row.cases+' · 全部用例 ↗'),button('刷新',()=>{ask(null);refresh(x=>x+1)})));
      return h('div',{style:{position:'relative'}},
        h('button',{type:'button','data-testid':'baton.toggle','aria-expanded':open,onClick:()=>{setOpen(!open);ask(null);update({})},
          style:{...chip,background:'#1c1c1e',color:'white'}},'DevBaton'),
        open&&h('div',{'data-testid':'baton.status',style:{position:'relative',width:'100%',maxHeight:'42vh',overflow:'auto',padding:16,
          background:'Canvas',color:'CanvasText',boxShadow:'0 6px 30px #0002',borderRadius:15,zIndex:40,fontSize:14,lineHeight:1.6}},
          row.error||(row.unbound?'当前目录未绑定项目':row.projectId?tasks():'正在读取当前项目…')));
    }
    return {inject:['slots'],apply(ctx){
      const name='conversation.input.dock';
      ctx.slots.inject(name,()=>ctx.slots.register({name,id:'devbaton',order:22},
        props=>h(Panel,{...props,key:props.sessionId})));
    }};
  }
});
