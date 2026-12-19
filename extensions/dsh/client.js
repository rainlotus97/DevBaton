window.__ModuleLoader__.load({
  id:'devbaton-dsh',
  factory(require){
    const {createElement:h,useEffect,useState}=require('react');
    const css=`
      .db-space{--ink:#191919;--sub:#626262;--line:#e5e5e5;--bg:#fff;--soft:#f6f6f6;--accent:#3065ed;--tint:#edf3ff;--ok:#008456;--pass:#e7f6ef;--warn:#a3470a;--wait:#fff2df;color:var(--ink);line-height:1.5;font-size:13px;min-width:0;width:100%;text-align:left;overflow-wrap:anywhere}
      @media(prefers-color-scheme:dark){.db-space{--ink:#f4f4f4;--sub:#bcbcbc;--line:#444;--bg:#242424;--soft:#323232;--accent:#9bbaff;--tint:#283653;--ok:#87dfb7;--pass:#173f35;--warn:#ffc384;--wait:#49331e}}
      .db-space *{box-sizing:border-box}
      .db-space button,.db-space a{font:inherit;line-height:1.4;appearance:none;text-decoration:none;cursor:pointer;background:transparent;color:inherit;border:0;border-radius:8px;padding:6px 9px;text-align:left;overflow-wrap:anywhere;transition:background .12s}
      .db-space button:hover,.db-space a:hover{background:var(--soft)}
      .db-space :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
      .db-space button:disabled{opacity:.55;cursor:wait}
      .db-space .db-primary{display:inline-flex;align-items:center;gap:7px;font-weight:650;background:var(--ink);color:var(--bg);padding:7px 12px}
      .db-space .db-primary:hover{background:var(--ink);opacity:.87}
      .db-space{display:flex;flex:1;height:100%;flex-direction:column;max-height:calc(var(--dsh-conversation-viewport-height,100dvh) - var(--dsh-composer-height,152px) - 16px);min-height:0;overflow:hidden;background:var(--bg);container-type:inline-size}
      .db-space .db-panel{display:flex;flex-direction:column;min-height:0;flex:1;width:100%;max-width:1100px;margin:0 auto;padding:8px clamp(8px,3cqi,32px)}
      .db-space .db-box{border:1px solid var(--line);border-radius:14px;background:var(--bg);overflow:hidden;margin-bottom:12px}
      .db-space .db-box summary{cursor:pointer;padding:12px 16px;font-weight:600}
      .db-space .db-box summary:hover{background:var(--soft)}
      .db-space .db-text{white-space:pre-wrap;margin:4px 16px 14px}
      .db-space .db-primary{background:var(--accent);color:var(--bg)}
      .db-space .db-clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
      .db-space .db-grid{display:grid;gap:10px;grid-template-columns:repeat(3,minmax(0,1fr));margin:4px 0 18px}
      .db-space .db-grid button{display:grid;gap:8px;border:1px solid var(--line);border-radius:13px;padding:14px 16px}
      .db-space .db-grid strong{font-size:24px;font-variant-numeric:tabular-nums}
      .db-space .db-grid button:hover{border-color:var(--accent);background:var(--tint)}
      .db-space .db-box .db-row+.db-row{border-top:1px solid var(--line)}
      .db-space .db-row .db-mini{font-weight:550;color:var(--accent);background:var(--tint)}
      .db-space .db-list{flex:1;min-height:0;scrollbar-gutter:stable;padding:14px 4px}
      .db-space .db-caption{margin:8px 2px 12px;font-weight:650;font-size:14px}
      .db-space .db-action{border-radius:12px;flex-shrink:0}
      @container(max-width:450px){.db-space .db-grid button{padding:10px 8px}.db-space .db-grid{gap:6px}}
      .db-space .db-row{display:flex;align-items:center;gap:8px;padding:11px 16px;flex-wrap:wrap;flex-shrink:0}
      .db-space .db-grow{flex:1 1 165px;min-width:0}
      .db-space .db-top{padding-block:9px 5px}
      .db-space .db-top strong{font-size:15px}
      .db-space .db-nav{display:flex;gap:17px;border-bottom:1px solid var(--line);padding:0 16px;overflow-x:auto;flex-shrink:0}
      .db-space .db-nav button{color:var(--sub);padding:8px 0;border-radius:0;white-space:nowrap;border-bottom:2px solid transparent}
      .db-space .db-nav button[aria-pressed=true]{font-weight:650;border-color:var(--ink);color:var(--ink)}
      .db-space .db-list{overflow-y:auto;overscroll-behavior:contain}
      .db-space .db-muted{font-size:12px;color:var(--sub);font-variant-numeric:tabular-nums}
      .db-space .db-pill{font-size:12px;font-weight:600;white-space:nowrap;background:var(--tint);color:var(--accent);padding:2px 8px;border-radius:6px}
      .db-space .db-pass{color:var(--ok);background:var(--pass)}
      .db-space .db-wait{color:var(--warn);background:var(--wait)}
      .db-space .db-title{padding:5px 0;font-weight:600}
      .db-space .db-link{color:var(--accent);font-weight:550}
      .db-space .db-note{background:var(--soft);padding:10px 14px;margin:0 14px 12px;border-radius:10px}
      .db-space .db-note .db-row{display:inline-flex;padding:6px 12px 2px 0;vertical-align:top;gap:5px}
      .db-space .db-note .db-grow{flex:auto}
      .db-space .db-action{background:var(--tint);border-top:1px solid var(--line);max-height:18vh;overflow:auto}
      @container(max-width:450px){.db-space .db-row{padding:9px 11px;gap:6px}.db-space .db-nav{gap:12px;padding-inline:10px}.db-space .db-list .db-grow{flex-basis:100%}}
    `;
    const link=(href,label)=>h('a',{href,target:'_blank',rel:'noreferrer',className:'db-link'},label+' ↗');
    const badge=(label,tone='')=>h('span',{className:'db-pill '+tone},label);
    const muted=text=>h('div',{className:'db-muted'},text);
    const line=(key,...items)=>h('div',{key,className:'db-row'},...items);
    const grow=(...children)=>h('div',{className:'db-grow'},...children);
    const checks={developer:'开发',planner:'规划',build:'构建',functional:'功能测试',visual:'视觉检查',review:'独立评审',qa:'质量核验',standards:'规范',performance:'性能',memory:'内存'};
    const phase={develop:'开发',preflight:'预检',test:'测试',testing:'测试',review:'独立评审',awaiting_acceptance:'待人工终验',complete:'已结束',integrate:'集成'};
    function Panel({sessionId,quote}){
      const [row,update]=useState({}),[run,select]=useState('');
      const [pending,ask]=useState(null),[busy,lock]=useState(false),[message,notify]=useState(''),[count,refresh]=useState(0);
      const [view,tab]=useState('总览');
      const url='/api/devbaton?session='+encodeURIComponent(sessionId)+'&run='+encodeURIComponent(run);
      const headers={'X-DevBaton':'1'};
      useEffect(()=>{
        if(!sessionId||busy||pending)return;
        let timer;
        const ctrl=new AbortController();
        async function sync(){
          try{
            const response=await fetch(url,{headers,signal:ctrl.signal});
            const data=await response.json();
            if(!ctrl.signal.aborted)update({...data,run});
            if(data.restart)return;
            if(!ctrl.signal.aborted)timer=setTimeout(sync,document.hidden?60000:data.discussion?.busy?2200:run?5000:15000);
            return;
          }catch{if(!ctrl.signal.aborted)update({error:'连接中断，正在重试'})}
          if(!ctrl.signal.aborted)timer=setTimeout(sync,document.hidden?60000:12000);
        }
        sync();
        return ()=>{ctrl.abort();clearTimeout(timer)};
      },[url,count,busy,pending]);
      async function confirm(){
        lock(true);
        try{
          const r=await fetch(url,{method:'POST',headers:{...headers,'X-Baton-Ticket':pending.ticket}});
          const data=await r.json();
          if(typeof data.queued==='string'){select(data.queued);tab('任务')}
          else if(data.replay){select(data.replay);tab('测试与评审')}
          else if(pending.run&&!data.error){select(pending.run);tab('测试与评审')}
          notify(data.error||data.update||(data.selected?'已关联当前会话':data.planning?'正在生成计划':data.adopted?'已采纳，请核对任务后加入看板':typeof data.queued==='string'?'已加入看板':'任务已提交，请查看进度'));
        }catch{notify('连接中断，请重新核对进度，不会自动重发')}
        finally{ask(null);lock(false)}
      }
      const button=(name,fn,testid,klass)=>h('button',{type:'button','data-testid':testid,disabled:busy,onClick:fn,className:klass},name);
      const start=intent=>{notify('');ask(intent)};
      const reload=button('刷新',()=>{notify('');ask(null);refresh(x=>x+1)});
      const empty=text=>line('empty',muted(text));
      const box=(key,...parts)=>h('section',{key,className:'db-box'},...parts);
      const caption=text=>h('div',{className:'db-caption',key:text},text);
      const note=text=>text&&h('div',{className:'db-text'},text);
      const label=text=>h('strong',{className:'db-clamp',title:text},text);
      const go=v=>{tab(v);ask(null);notify('')};
      const comment=(ref,title='批注')=>quote&&button(title,()=>quote('[DevBaton · '+row.projectId+'] '+ref+' '),'baton.quote','db-mini');
      const create=()=>comment('请用 devbaton_discuss 新建需求并和我梳理验收标准。需求为','＋ 新需求');
      const intent=(title,ticket,desc)=>button(title,()=>start({ticket,label:desc}),'baton.plan','db-primary');
      function discussion(){
        const d=row.discussion;
        if(!d)return row.notice&&empty(row.notice);
        const ref='需求 '+d.briefId+' v'+d.version;
        return box('discussion',
          line('head',grow(h('strong',null,d.plan?.title||d.title)),badge('v'+d.version),
            badge(d.busy?'规划中':d.adopted?'已采纳':d.proposed?'待确认':'讨论中','db-pass'),comment(ref+'，请用 devbaton_discuss 追加以下补充。')),
          note(d.note),note(d.reply),
          ...(d.sources||[]).map((s,i)=>line('s'+i,badge(s.type),grow(s.name))),
          ...(d.decisions||[]).map((x,i)=>line('d'+i,badge('已确认','db-pass'),grow(x))),
          ...(d.openQuestions||[]).map((x,i)=>line('q'+i,badge('待澄清','db-wait'),grow(x),comment(ref+'，请记录对「'+x+'」的回答。','回答'))),
          ...(d.plan?.behaviors||[]).map(b=>line('b'+b.id,badge('验收标准'),grow(b.requirement,muted(b.flow)))),
          ...(d.plan?.tasks||[]).map(t=>line('t'+t.id,badge(t.id),grow(h('strong',null,t.title),
            muted([t.agent,...(t.paths||[]),t.dependsOn?.length?'依赖 '+t.dependsOn.join('、'):''].filter(Boolean).join(' · '))),comment(ref+' 任务 '+t.id))),
          ...(d.plan?.cases||[]).map(c=>h('details',{key:'case'+c.id},
            h('summary',null,(c.reused?'复用 · ':'')+c.id+' · '+(c.steps?.length||0)+' 步'),note(c.title),note(c.precondition&&'前置条件 · '+c.precondition),
            note(c.steps?.join('\n')),note('预期结果 · '+c.expected),line('comment',comment(ref+' 用例 '+c.id)))),
          note(d.warning||d.error),
          !d.busy&&line('act',grow(muted(d.plan?'基线 '+(d.plan.baseSha||'').slice(0,10):'可在下方继续讨论')),
            ...(d.generate||[]).map(g=>intent((d.plan?'修订':'生成')+'计划 · '+g.agent,g.ticket,'使用 '+g.agent+' 规划这份需求，将消耗模型用量')),
            d.adopt&&intent('确认计划',d.adopt,'采纳 v'+d.version+' 的任务、依赖及用例，保存为草案'),
            d.queue&&intent('加入看板',d.queue,'创建运行并等待手动派发，预检可能立即启动')));
      }
      function content(){
        if(view==='总览')return [
          h('div',{key:'stats',className:'db-grid'},[['看板任务',row.total,'任务'],['可启动',row.ready,'任务'],['测试用例',row.cases,'用例库']].map(([name,value,target])=>
            h('button',{type:'button',key:name,onClick:()=>go(target)},muted(name),h('strong',null,value)))),
          caption('当前需求'),discussion()||box('intro',line('intro',grow(h('strong',null,'从对话开始'),muted('在下方描述需求，或关联已有讨论。确认计划后再派发任务。')),
            button('关联需求',()=>go('需求与设计'),null,'db-mini'))),
          caption('最近运行'),...row.runs.slice(0,4).map(r=>box(r.id,line('run',grow(label(r.title),muted(r.candidate)),
            badge(phase[r.phase]||r.phase),button('查看',()=>{select(r.id);go('测试与评审')})))),
          !row.runs.length&&empty('暂无运行记录。')];
        if(view==='需求与设计')return [discussion(),caption('项目需求'),
          ...row.briefs.map(b=>box(b.id,line('brief',grow(label(b.title),muted('版本 '+b.version)),
            b.selected?badge('已选','db-pass'):button('关联',()=>start({ticket:b.ticket,label:'关联 '+b.title+' · v'+b.version}),'baton.pin','db-mini')))),
          row.designs.length>0&&caption('设计资料'),
          ...row.designs.map(d=>box('design-'+d.id,line('design',grow(label(d.title)),comment('请关联设计稿 '+d.id+' 新建需求。','引用'))))];
        if(view==='测试与评审')return row.runs.length?row.runs.map(r=>{
          const expanded=run===r.id;
          return box(r.id,line('run',
            grow(button((expanded?'⌄  ':'›  ')+r.title,()=>select(expanded?'':r.id),'baton.run','db-title'),
              muted([r.candidate,r.tokens!=null?'累计已报 '+Number(r.tokens).toLocaleString('en-US')+' Token':'用量未报'].filter(Boolean).join(' · '))),
            badge(phase[r.phase]||r.phase,r.phase==='complete'?'db-pass':r.phase==='awaiting_acceptance'?'db-wait':''),
            comment('运行 '+r.id+'，请核对检查结果。'),r.phase==='awaiting_acceptance'&&link(r.url,'终验')),
            expanded&&h('div',{className:'db-note','data-testid':'baton.detail','aria-busy':row.run!==run||!row.detail},
              row.run!==run||!row.detail?'正在读取检查结果…':[
                h('div',{key:'usage',className:'db-muted'},(row.detail.usage||[]).map(u=>
                  (checks[u.role]||u.role)+' × '+u.calls+' · '+(u.total==null?'用量未报':u.total.toLocaleString('en-US')+' Token（输入 '+u.input+'，输出 '+u.output+'，缓存读取 '+u.cache+'）'+(u.unknown?'（部分未报）':''))).join('　')),
                h('div',{key:'hold'},row.detail.hold?.message||(!row.detail.checks?.length?'暂无检查结果':'')),
                ...(row.detail.tasks||[]).map(t=>line('task'+t.id,badge(t.state,t.state==='PASS'?'db-pass':''),
                  grow(t.id,muted([t.agent,'尝试 '+t.attempts,t.error].filter(Boolean).join(' · '))))),
                ...(row.detail.checks||[]).map(c=>{
                  const f=c.failure;
                  return h('section',{key:c.check},
                    line('result',badge(c.status,c.status==='PASS'?'db-pass':'db-wait'),
                      grow(h('strong',null,checks[c.check]||c.check),muted(c.summary||(f&&[f.id,f.step,f.action,f.testId,f.summary].filter(Boolean).join(' · ')))),
                      comment('运行 '+r.id+' 检查 '+c.check+' '+c.status)),
                    ...(c.results||[]).map(v=>line(v.id,badge(v.status),grow(v.id,muted([
                      v.steps!=null&&v.steps+' 步',v.assertions!=null&&v.assertions+' 项断言',v.control].filter(Boolean).join(' · '))))),
                    ...(c.assessments||[]).map(v=>line('qa'+v.id,badge(v.status),grow(v.id,muted(v.reason)))),
                    ...(c.findings||[]).map((v,i)=>line('issue'+i,badge(v.severity==='blocking'?'阻塞':'意见','db-wait'),
                      grow(v.summary,muted([v.path,v.line].filter(Boolean).join(' · '))))));
                })]));
        }):empty('暂无运行记录。');
        if(view==='用例库')return [
          line('cases',grow(muted([row.branch,row.head].filter(Boolean).join(' · '))),link(row.tests,'全部用例 · '+row.cases)),
          ...(row.replays?.length?row.replays.map(c=>line(c.id,grow(h('strong',null,c.id),muted(c.steps+' 步')),
            button('复跑',()=>start({ticket:c.ticket,label:'在 '+row.head+' 运行 '+c.id+'，会实际操作测试应用'}),'baton.replay','db-primary'))):[empty('暂无可直接复跑的用例。')])];
        return row.cards.length?row.cards.map(c=>line(c.runId+':'+c.id,grow(h('strong',null,c.title),
          muted([c.agent==='current-session'?'':c.agent,c.reason].filter(Boolean).join(' · '))),
          comment('运行 '+c.runId+' 任务 '+c.id),c.ticket?button('开始',()=>start({run:c.runId,ticket:c.ticket,label:'启动 '+c.title+(c.units?.length>1?' · 同组 '+c.units.join('、'):'')}),'baton.start','db-primary'):null)):empty('暂无待办。可在需求与设计中关联资料，或查看运行记录。');
      }
      const tasks=()=>[
        h('div',{key:'top',className:'db-row db-top'},h('strong',null,row.projectId),grow(muted('开发接力')),button('检查更新',()=>start({ticket:row.checkUpdate,label:'仅查询 GitHub dev，不安装。专用 dev 目录可用 npm run update:apply 更新。'})),reload,create()),
        h('div',{key:'nav',className:'db-nav'},['总览','需求与设计','任务','测试与评审','用例库'].map(v=>
          h('button',{key:v,type:'button','aria-pressed':view===v,disabled:busy,onClick:()=>go(v)},v))),
        h('div',{key:view,className:'db-list'},content()),
        pending?h('div',{key:'pending',className:'db-row db-action'},grow(pending.label),button('取消',()=>ask(null)),button(busy?'提交中…':'确认',confirm,undefined,'db-primary')):
          message&&h('div',{key:'msg',role:'status',className:'db-row db-action'},grow(message),button('关闭',()=>notify('')))];
      return h('div',{className:'db-space',onKeyDown:e=>{if(e.key==='Escape'&&pending&&!busy){e.stopPropagation();ask(null)}}},
        h('style',null,css),
        h('div',{'data-testid':'baton.status',className:'db-panel'},
          !sessionId?empty('请先选择工作区并新建会话。'):row.error||row.unbound?
            line('help',grow(h('strong',null,row.error||'当前目录未绑定项目'),muted(row.restart?'未派发新的任务。':row.error?'请检查本机服务，连接恢复后会自动重试。':'选择已接入的工作区，或在工作台「更多」中绑定当前目录。')),reload,row.url&&link(row.url,'打开工作台')):
            row.projectId?tasks():empty('正在读取当前项目…')));
    }
    // Host adapter. Keep the composer, focus and send action owned by DSH.
    function Conversation({sessionId,useInput,inputActions,openView}){
      const draft=useInput(s=>s.draft);
      const quote=inputActions?.setDraft&&((text)=>{
        inputActions.setDraft((draft?draft+'\n':'')+text);
        openView?.('chat','');
      });
      return h(Panel,{sessionId,quote,key:sessionId});
    }
    return {inject:['slots'],apply(ctx){
      const name='conversation.view';
      ctx.slots.inject(name,()=>ctx.slots.register({name,id:'devbaton',order:5,label:()=>'DevBaton'},
        props=>h(Conversation,{...props,key:props.sessionId})));
    }};
  }
});
