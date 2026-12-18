window.__ModuleLoader__.load({
  id:'devbaton-dsh',
  factory(require){
    const {createElement:h,useEffect,useState}=require('react');
    function Panel({sessionId}){
      const [open,setOpen]=useState(false);
      const [row,update]=useState({});
      useEffect(()=>{
        if(!open||!sessionId)return;
        let timer;
        const ctrl=new AbortController();
        async function sync(){
          try{
            const response=await fetch('/api/devbaton?session='+encodeURIComponent(sessionId),{headers:{'X-DevBaton':'1'},signal:ctrl.signal});
            const data=await response.json();
            if(!ctrl.signal.aborted)update({sessionId,...data});
          }catch{if(!ctrl.signal.aborted)update({sessionId,error:'连接中断，正在重试'})}
          if(!ctrl.signal.aborted)timer=setTimeout(sync,document.hidden?30000:5000);
        }
        sync();
        return ()=>{ctrl.abort();clearTimeout(timer)};
      },[sessionId,open]);
      return h('div',{style:{position:'relative'}},
        h('button',{type:'button','data-testid':'baton.toggle','aria-expanded':open,onClick:()=>setOpen(!open),
          style:{background:'#1c1c1e',color:'white',borderRadius:8,padding:'5px 11px',cursor:'pointer'}},'DevBaton'),
        open&&h('div',{'data-testid':'baton.status',style:{position:'relative',width:'100%',padding:18,background:'Canvas',color:'CanvasText',boxShadow:'0 6px 30px #0002',borderRadius:15,zIndex:40,fontSize:14,lineHeight:1.8}},
          row.sessionId!==sessionId?'正在读取当前项目…':row.error||(row.unbound?'当前目录未绑定项目':h('div',null,
            h('strong',null,row.projectId),h('p',null,'任务 '+row.total+' · 可启动 '+row.ready),
            h('a',{href:row.url,target:'_blank',rel:'noreferrer'},'查看任务编排 ↗')))));
    }
    return {inject:['slots'],apply(ctx){
      const name='conversation.input.dock';
      ctx.slots.inject(name,()=>ctx.slots.register({name,id:'devbaton',order:22},Panel));
    }};
  }
});
