// This classic script is also served directly in the Codex side browser.
// Neither host owns the workbench state, actions, dialogs or styles.
function createDevBatonPanel(React,request=window.fetch.bind(window)){
    const {createElement:h,useEffect,useState,useRef}=React;
    const css=`
      .db-space{--ink:#191919;--sub:#626262;--line:#e5e5e5;--bg:#fff;--soft:#f6f6f6;--accent:#3065ed;--tint:#edf3ff;--ok:#008456;--pass:#e7f6ef;--warn:#a3470a;--wait:#fff2df;color:var(--ink);line-height:1.5;font-size:13px;min-width:0;width:100%;text-align:left;overflow-wrap:anywhere}
      @media(prefers-color-scheme:dark){.db-space{--ink:#f4f4f4;--sub:#bcbcbc;--line:#444;--bg:#242424;--soft:#323232;--accent:#9bbaff;--tint:#283653;--ok:#87dfb7;--pass:#173f35;--warn:#ffc384;--wait:#49331e}}
      .db-space *{box-sizing:border-box}
      .db-space button,.db-space a{font:inherit;line-height:1.4;appearance:none;text-decoration:none;cursor:pointer;background:transparent;color:inherit;border:0;border-radius:8px;padding:6px 9px;text-align:left;overflow-wrap:anywhere;transition:background .12s}
      .db-space button:hover,.db-space a:hover{background:var(--soft)}
      .db-space :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
      .db-space button:disabled{opacity:.55;cursor:default}
      .db-space .db-primary{display:inline-flex;align-items:center;gap:7px;font-weight:650;background:var(--accent);color:var(--bg);padding:8px 14px}
      .db-space .db-primary:hover{background:var(--accent);opacity:.88}
      .db-space{display:flex;flex:1;height:100%;flex-direction:column;max-height:var(--baton-height,calc(var(--dsh-conversation-viewport-height,100dvh) - var(--dsh-composer-height,152px) - 16px));min-height:0;overflow:hidden;background:var(--bg);container-type:inline-size}
      .db-space .db-panel{display:flex;flex-direction:column;min-height:0;flex:1;width:100%;max-width:var(--baton-panel-width,760px);margin:0 auto;padding:8px clamp(8px,3cqi,32px)}
      .db-space .db-box{border:1px solid var(--line);border-radius:14px;background:var(--bg);overflow:hidden;margin-bottom:12px}
      .db-space .db-box summary{cursor:pointer;padding:12px 16px;font-weight:600}
      .db-space .db-box summary:hover{background:var(--soft)}
      .db-space .db-text{white-space:pre-wrap;margin:4px 16px 14px}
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
      .db-space .db-sheet{position:fixed;inset:0;margin:auto;padding:0;width:min(960px,94vw);height:min(800px,88dvh);max-height:94dvh;max-width:96vw;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:18px;box-shadow:0 18px 70px #0002;font:inherit;overflow:hidden}
      .db-space .db-sheet[open]{display:flex;flex-direction:column}
      .db-space .db-sheet::backdrop{background:#11182766}
      .db-space .db-panel,.db-space .db-sheet{--card-shadow:0 1px 3px #00000006;--pad:clamp(14px,2.2vw,24px)}
      .db-space .db-box,.db-space .db-grid button{background:var(--bg);box-shadow:var(--card-shadow)}
      .db-space .db-grid button:hover{background:var(--tint)}
      .db-space .db-top{padding:6px 0 14px;gap:5px}
      .db-space .db-top .db-grow{flex:1 1 60px}
      .db-space .db-top button{display:inline-flex;align-items:center;gap:6px}
      .db-space .db-icon{width:16px;height:16px;flex:none}
      .db-space .db-nav{padding:0;gap:22px}
      .db-space .db-list{padding:16px 2px}
      .db-space .db-list>.db-row{background:var(--bg);border:1px solid var(--line);border-radius:13px;margin-bottom:10px}
      .db-space .db-sheet .db-head{display:flex;align-items:center;gap:12px;flex:none;min-width:0;font-size:16px;padding:14px var(--pad);border-bottom:1px solid var(--line)}
      .db-space .db-head strong{flex:1;min-width:0;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
      .db-space .db-head button{display:grid;place-items:center;color:var(--sub);padding:7px}
      .db-space .db-sheet .db-body,.db-space .db-settings-scroll{min-height:0;min-width:0;padding:var(--pad);overflow:auto;overscroll-behavior:contain;flex:1;background:var(--soft)}
      .db-space .db-body>.db-row{padding:4px 0 14px}
      .db-space .db-body>.db-box:last-child,.db-space .db-settings-scroll .db-box:last-child{margin-bottom:0}
      .db-space .db-sheet.db-preferences{width:min(860px,94vw);height:min(590px,88dvh)}
      .db-space .db-preferences .db-body:has(.db-form){padding:0;display:flex;overflow:hidden}
      .db-space .db-form{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}
      .db-space .db-settings-page{display:flex;min-height:0;flex:1}
      .db-space .db-categories{width:184px;background:var(--bg);border-right:1px solid var(--line);flex:none;padding:14px 10px;overflow:auto}
      .db-space .db-categories button{display:flex;align-items:center;gap:10px;width:100%;padding:10px 12px;margin-bottom:3px;color:var(--sub);white-space:nowrap;font-weight:500}
      .db-space .db-categories button[aria-pressed=true]{background:var(--tint);color:var(--accent);font-weight:650}
      .db-space .db-dirty{height:6px;width:6px;background:var(--accent);border-radius:50%;margin-left:auto}
      .db-space .db-settings-scroll h3{font-family:inherit;font-size:17px;font-weight:650;margin:0 0 4px}
      .db-space .db-settings-scroll>.db-muted{margin:0 0 16px}
      .db-space .db-field{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:13px 16px;gap:10px;color:var(--ink);font-size:13px}
      .db-space .db-field+.db-field{border-top:1px solid var(--line)}
      .db-space .db-sheet :is(input,select,textarea){font:inherit;color:inherit;padding:8px 10px;background:var(--bg);border:1px solid var(--line);border-radius:8px;min-width:0;max-width:100%;line-height:1.4}
      .db-space .db-field :is(input[type=text],select){width:min(220px,100%)}
      .db-space .db-field select{appearance:none;padding-right:28px;cursor:pointer;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 14 14'%3E%3Cpath d='M3 5l4 4 4-4' fill='none' stroke='%23888' stroke-width='1.6' stroke-linecap='round'/%3E%3C/svg%3E");background-position:right 10px center;background-repeat:no-repeat}
      .db-space .db-field textarea{width:100%;resize:vertical;line-height:1.65;min-height:86px}
      .db-space .db-field input[type=checkbox]{appearance:none;display:flex;width:34px;height:20px;border:0;padding:3px;background:var(--sub);border-radius:12px;cursor:pointer}
      .db-space .db-field input[type=checkbox]:before{content:'';display:block;height:14px;width:14px;border-radius:50%;background:#fff}
      .db-space .db-field input[type=checkbox]:checked{background:var(--accent);justify-content:flex-end}
      .db-space .db-field input[type=number]{width:104px}
      .db-space .db-submit{display:flex;flex:none;align-items:center;justify-content:space-between;gap:8px;background:var(--bg);border-top:1px solid var(--line);padding:12px var(--pad)}
      .db-space .db-sheet.db-prompt{width:min(424px,94vw);height:fit-content;max-height:84dvh}
      .db-space .db-prompt .db-body{background:var(--bg);white-space:pre-line;line-height:1.75;flex:0 1 auto;font-size:14px}
      .db-space .db-prompt .db-submit{justify-content:flex-end}
      @media(max-width:680px){
        .db-space .db-settings-page{flex-direction:column}
        .db-space .db-categories{width:auto;display:flex;padding:7px;gap:3px;border:0;border-bottom:1px solid var(--line)}
        .db-space .db-categories button{margin:0;width:auto;flex:none;padding:8px}
        .db-space .db-field :is(input[type=text],select){width:min(160px,100%)}
      }
      .db-space .db-top strong{display:inline-flex;align-items:center;gap:8px;min-width:0}
      @container(max-width:540px){
        .db-space .db-top{gap:6px;padding-inline:2px}
        .db-space .db-top .db-grow{flex:1 1 44%}
        .db-space .db-top button:nth-last-child(3){margin-left:auto}
        .db-space .db-top button{font-size:12px;padding:6px 7px}
        .db-space .db-nav{gap:clamp(8px,3.4cqi,18px);font-size:12px}
        .db-space .db-field{flex-wrap:wrap}
        .db-space .db-grid strong{font-size:20px}
      }
      .db-space .db-frame{overflow:auto;max-height:58dvh;background:var(--soft)}
      .db-space .db-frame button{padding:0;display:block;min-width:100%;cursor:zoom-in}
      .db-space .db-frame img{display:block;margin:auto}
    `;
    const icons={
      common:'M3 5h5m4 0h9M3 12h11m4 0h3M3 19h3m4 0h11M8 3v4m8 3v4M8 17v4',
      agents:'M4 7h16v12H4zM12 3v4M8 12v2m8-2v2M1 12h3m16 0h3',
      docs:'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4',
      checks:'M4 3h16v18H4zM8 12l3 3 6-7',
      budget:'M4 20V10m8 10V4m8 16v-7',
      release:'M12 16V3m-5 5 5-5 5 5M4 14v6h16v-6',
      close:'M6 6l12 12M6 18 18 6',
      refresh:'M20 9a8.5 8.5 0 1 0 0 6m0-12v6h-6'
    };
    const icon=name=>h('svg',{'aria-hidden':true,className:'db-icon',viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'},h('path',{d:icons[name]}));
    const header=(title,close)=>h('div',{className:'db-head'},h('strong',{title},title),h('button',{type:'button',onClick:close,'aria-label':'关闭详情'},icon('close')));
    const badge=(label,tone='')=>h('span',{className:'db-pill '+tone},label);
    const muted=text=>h('div',{className:'db-muted'},text);
    const line=(key,...items)=>h('div',{key,className:'db-row'},...items);
    const grow=(...children)=>h('div',{className:'db-grow'},...children);
    const checks={developer:'开发',planner:'规划',build:'构建',functional:'功能测试',visual:'视觉检查',review:'独立评审',qa:'质量核验',standards:'规范',performance:'性能',memory:'内存'};
    const phase={develop:'开发',preflight:'预检',test:'测试',testing:'测试',review:'独立评审',awaiting_acceptance:'待人工终验',complete:'已结束',integrate:'集成'};
    function coverageStatus(audit){
      if(!audit)return null;
      const reuse=audit.reused?.paths?.length;
      const scope='已核对 '+audit.files+' 个改动文件'+(reuse?'，复用 '+reuse+' 个未变文件':'');
      return line('coverage',grow(audit.complete?scope+' · '+audit.goals+' 项需求 · '+audit.cases+' 条用例':
        '待核证 · '+audit.missing.join('、')));
    }
    function useDetail(url,ticket){
      const [state,set]=useState(null);
      useEffect(()=>{
        if(!ticket)return;
        const ctrl=new AbortController();
        request(url,{headers:{'X-DevBaton':'1','X-Baton-Inspect':ticket},signal:ctrl.signal})
          .then(async r=>{const data=await r.json();if(!ctrl.signal.aborted)set({ticket,data:r.ok?data:{error:data.error||'详情已过期'}})})
          .catch(()=>{if(!ctrl.signal.aborted)set({ticket,data:{error:'连接中断，请关闭后重试'}})});
        return ()=>ctrl.abort();
      },[url,ticket]);
      return state?.ticket===ticket?state?.data:null;
    }
    const plain=x=>['string','number','boolean'].includes(typeof x)?String(x):'';
    const text=x=>plain(x)&&h('div',{className:'db-text'},plain(x));
    const group=(id,...items)=>h('section',{key:id,className:'db-box'},...items);
    function Frame({url,src,alt}){
      const [zoom,set]=useState(false);
      const frame=useDetail(url,src);
      return h('div',{className:'db-frame'},frame?.image?
        h('button',{type:'button','aria-label':zoom?'适应窗口':'查看原图',onClick:()=>set(!zoom)},
          h('img',{alt,src:frame.image,style:{maxWidth:zoom?'none':'100%'}})):muted(frame?.error||'正在读取截图…'));
    }
    function Trace({url,ticket}){
      const trace=useDetail(url,ticket);
      const [index,select]=useState(0);
      const steps=trace?.steps,s=steps?.[index];
      if(!s)return line('load',muted(trace?.error||(trace?'无步骤':'读取操作轨迹…')));
      return h('div',null,line('nav',grow(h('strong',null,[s.action,s.testId].filter(Boolean).join(' · ')),muted(
        [s.status,s.durationMs!=null&&s.durationMs+' ms',plain(s.expected)&&'预期 '+plain(s.expected),plain(s.observed)&&'实际 '+plain(s.observed)].filter(Boolean).join('　'))),
        h('button',{disabled:!index,onClick:()=>select(index-1)},'上一步'),(index+1)+' / '+steps.length,
        h('button',{disabled:index===steps.length-1,onClick:()=>select(index+1)},'下一步')),
        s.image?h(Frame,{key:index,url,src:s.image,alt:'第 '+(index+1)+' 步截图'}):line('none',grow(muted('该步未采集截图，操作轨迹已保留。')),steps.some((v,i)=>i>index&&v.image)&&h('button',{className:'db-mini',onClick:()=>select(steps.findIndex((v,i)=>i>index&&v.image))},'跳到下一张截图')));
    }
    const labels={standard:'标准交付',light:'轻量开发',fidelity:'高保真 UI',device:'设备交付',hybrid:'桌面协同',cli:'独立执行',desktop:'桌面会话',
      checkpoints:'关键步骤',all:'每一步',off:'关闭',auto:'按需求判断',required:'必须生成',local_branch:'仅保留本地分支',push:'仅推送分支',draft_pr:'创建草稿 PR',ready_pr:'创建正式 PR'};
    const label=v=>typeof v==='boolean'?(v?'开启':'关闭'):Object.hasOwn(labels,v)?labels[v]:v??'未设置';
    function Operation({url,data,done}){
      const config=data.settings,d=data.decision;
      const [category,switchTo]=useState('common');
      const [edits,edit]=useState({}),[pending,ask]=useState(null),[message,notify]=useState(''),[busy,lock]=useState(false);
      const [feedback,reason]=useState(''),[id,pick]=useState(data.cases?.[0]?.id||''),[waive,allow]=useState(false);
      const inFlight=useRef(false);
      async function send(ticket,form){
        if(inFlight.current)return;
        inFlight.current=true;lock(true);notify('');
        try{
          const response=await request(url,{method:'POST',headers:{'X-DevBaton':'1','X-Baton-Ticket':ticket,
            ...(form&&{'Content-Type':'application/json','X-Baton-Form':'1'})},body:form&&JSON.stringify(form)});
          const value=await response.json();
          if(!response.ok)return notify(value.error||'未确认操作。请关闭并重新打开，核对版本、输入和项目权限。');
          if(value.unchanged)return notify('配置没有变化。');
          if(value.confirm)return ask({ticket:value.confirm,title:'保存以下配置？',changes:value.changes});
          done(value.saved?'已保存项目配置。'+(value.restart?'重启项目执行器后生效，正在运行的计划保持不变。':''):
            value.decision==='return'?'已打回用例 '+id+'，请在任务中查看返修。':value.decision==='retest'?'已安排重新检查。':
            value.decision==='local'?'已验收并归档到本地。':'已验收，已提交发布请求。');
        }catch{notify('连接中断。请刷新核对结果，系统不会自动重发。')}
        finally{inFlight.current=false;lock(false)}
      }
      const btn=(title,fn,primary=false,disabled=false)=>h('button',{type:'button',className:primary?'db-primary':'',disabled:busy||disabled,onClick:fn},title);
      if(message)return line('status',h('p',{role:'status'},message));
      if(pending)return group('confirm',line('title',h('strong',null,pending.title)),
        ...(pending.changes||[]).map(c=>line(c.label,grow(c.label),c.updated?'内容已修改':label(c.before)+' → '+label(c.after))),
        text(pending.form?.feedback),line('controls',btn('取消',()=>pending.changes?done('已取消，未写入配置。'):ask(null)),btn(busy?'处理中…':'确认操作',()=>send(pending.ticket,pending.form),true)));
      if(config){
        const {current,options}=config;
        function field(key,choices){
          const value=edits[key]??current[key];
          const set=v=>edit(old=>{const next={...old,[key]:v};if(v===current[key])delete next[key];return next});
          const props={value:value??'',onChange:e=>set(e.target.value),disabled:busy};
          const input=choices?h('select',props,...[...new Set([value,...choices])].filter(Boolean).map(v=>h('option',{key:v,value:v},label(v)))):
            typeof current[key]==='boolean'?h('input',{type:'checkbox',checked:value,disabled:busy,onChange:e=>set(e.target.checked)}):
            ['rules','documents.storyTemplate'].includes(key)?h('textarea',{...props,rows:key==='rules'?7:3}):
            ['release.target'].includes(key)?h('input',{...props,type:'text'}):h('input',{...props,type:'number',min:key==='repair.maxRounds'?0:1,
              onChange:e=>set(e.target.value===''?'':Number(e.target.value))});
          return h('label',{key,className:'db-field'},config.labels[key],input);
        }
        const option=['off','auto','required'];
        const groups=[
          ['common','常用设置','保存前可预览变更，已启动的任务继续使用原配置。',[
            ['preset',['standard','light','fidelity','device']],['workflow.execution',['hybrid','cli','desktop']],
            ['workflow.concurrency'],['workflow.componentFirst']]],
          ['agents','执行器','选择开发和独立评审使用的 Agent。',[
            options.developer.length&&['workflow.developer',options.developer],
            options.reviewer.length&&['workflow.reviewer',options.reviewer]]],
          ['docs','需求与设计','选择在需求拆分时生成哪些文档。',[
            ['documents.story',option],['documents.cases',option],['documents.storyTemplate']]],
          ['checks','测试与评审','配置留证、检查和返修范围。',[
            ['testing.evidence.screenshots',['checkpoints','all']],['testing.functional.enabled'],['testing.visual.enabled'],
            !options.delivery&&['review.enabled'],['repair.enabled'],['repair.maxRounds'],['rules']]],
          ['budget','用量提醒','管理项目运行预算和提醒比例。',[['usage.runTokens'],['usage.warnAtPercent']]],
          ['release','交付方式',options.delivery?config.repository:'当前项目仅本地交付，无需远程授权。',
            options.delivery?[['release.mode',['local_branch','push','draft_pr','ready_pr']],['release.target'],['release.autoMerge']]:[]]
        ];
        const [section,title,help,items]=groups.find(([id])=>id===category);
        const count=Object.keys(edits).length;
        return h('div',{className:'db-form'},
          h('div',{className:'db-settings-page'},
            h('nav',{className:'db-categories','aria-label':'设置分类'},...groups.map(([key,name,,fields])=>
              h('button',{type:'button',key,'aria-pressed':key===section,onClick:e=>{
                switchTo(key);e.currentTarget.scrollIntoView({block:'nearest',inline:'nearest'});
              }},icon(key),name,fields.some(f=>f&&Object.hasOwn(edits,f[0]))&&h('span',{className:'db-dirty','aria-label':'有更改'})))),
            h('div',{key:section,className:'db-settings-scroll'},
              h('h3',null,title),muted(help),items.some(Boolean)?group(section,...items.filter(Boolean).map(f=>field(...f))):
                section==='agents'&&muted('当前项目尚未配置执行器。'))),
          h('div',{className:'db-submit'},muted(count?'已编辑 '+count+' 项':'暂无更改'),
            btn('预览更改',()=>send(config.ticket,edits),true,!count)));
      }
      const choose=(action,title)=>ask({title:title+' · '+data.sha.slice(0,12),ticket:d.ticket,
        form:{action,...(action==='return'?{caseId:id,feedback:feedback.trim()}:{waive})}});
      const release=label(d.mode)||'提审';
      return group('decision',
        line('summary',grow(h('strong',null,'终验决定'),muted('提交 '+data.sha+' · '+data.cases.length+' 条用例'))),
        ...d.blocked.map((b,i)=>line(i,badge('环境阻塞','db-wait'),grow(b))),
        d.blocked.length>0&&h('label',{className:'db-field'},'同意豁免上述阻塞，补测前暂停自动合入',h('input',{type:'checkbox',checked:waive,onChange:e=>allow(e.target.checked)})),
        line('decide',d.actions.includes('local')&&btn('通过并本地归档',()=>choose('local','确认验收并仅本地归档？'),true,!!d.blocked.length&&!waive),
          d.actions.includes('draft_pr')&&d.mode!=='local_branch'&&btn('通过并'+release,()=>choose('draft_pr','确认推送到 '+d.repo+' 并按 '+d.target+' 的配置执行「'+release+'」？'),false,!!d.blocked.length&&!waive),
          btn('重新检查',()=>choose('retest','重新执行测试和独立评审？会消耗模型用量，当前验收记录将失效'))),
        !!data.cases.length&&h('details',null,h('summary',null,'发现问题，打回任务'),
          h('label',{className:'db-field'},'关联用例',h('select',{value:id,onChange:e=>pick(e.target.value)},...data.cases.map(c=>h('option',{value:c.id,key:c.id},c.id+' · '+c.owner)))),
          text(data.cases.find(c=>c.id===id)?.expected),
          h('label',{className:'db-field'},'实际表现',h('textarea',{rows:3,maxLength:3000,value:feedback,placeholder:'说明操作、实际结果和期望结果',onChange:e=>reason(e.target.value)})),
          line('feedback',btn('打回返修',()=>choose('return','将 '+id+' 打回所属任务并重新检查依赖？'),false,!feedback.trim()))));
    }
    function Sheet({url,title,ticket,close,done}){
      const ref=useRef(null),data=useDetail(url,ticket);
      const [trace,play]=useState(''),[query,search]=useState('');
      useEffect(()=>{const el=ref.current;el.showModal();return ()=>el.close()},[]);
      function body(){
        if(!data||data.error)return line('status',muted(data?.error||'正在核对项目与版本…'));
        if(data.settings)return h(Operation,{url,data,done});
        if(data.image)return h('img',{src:data.image,alt:title,style:{maxWidth:'100%',margin:'auto'}});
        const b=data.brief,plan=b?.plan;
        const cases=data.cases||plan?.cases||[];
        return [
          b&&group('brief',line('summary',grow(h('strong',null,b.title||title)),badge('v'+b.version)),text(b.note||b.goal||b.summary||b.intent),text(b.reply),...(plan?.behaviors||[]).map(v=>line('b'+v.id,badge('验收标准'),grow(v.requirement,muted(v.flow)))),
            text(plan?.title),...(plan?.tasks||[]).map(t=>line(t.id,badge(t.id),grow(t.title,muted(t.paths?.join('、')))))),
          data.phase&&line('phase',grow(h('strong',null,data.title),muted(data.sha)),badge(phase[data.phase]||data.phase),
            data.blocks>0&&badge('阻塞 '+data.blocks,'db-wait')),
          data.decision&&h(Operation,{key:'decision',data,url,done}),
          data.review&&line('limit',muted('同一提交剩余复核 '+data.review.remaining+' 次，重复证据不会触发复核。')),
          ...(data.behaviors||[]).map((v,i)=>line('goal'+i,grow(plain(v)||v.title||v.requirement||v.description))),
          ...(data.checks||[]).map(c=>group(c.check,
            line('main',badge(c.status,c.status==='PASS'?'db-pass':'db-wait'),grow(h('strong',null,checks[c.check]||c.check),muted(plain(c.summary)))),
            coverageStatus(c.coverage),
            ...(c.findings||[]).map((f,i)=>line('finding'+i,grow(f.summary,muted([f.path,f.line].filter(Boolean).join(' · '))))),
            ...(c.cases||[]).map(v=>h('div',{key:v.id},
              line('case',grow(v.id,muted(plain(v.summary))),badge(v.status),v.trace&&h('button',{className:'db-mini','data-testid':'baton.trace',
                onClick:()=>play(trace===v.trace?'':v.trace)},trace===v.trace?'收起':'步骤与截图')),
              v.trace===trace&&h(Trace,{url,ticket:trace,key:trace}))))),
          !!data.usage?.length&&group('usage',line('heading',h('strong',null,'模型用量')),
            ...data.usage.map(({role,model,modelSource,provider,agent,tokens,reviewMode},i)=>line(i,grow(checks[role]||role,muted([provider||agent,model||'模型未提供',modelSource==='default'&&'默认配置',reviewMode].filter(Boolean).join(' · ')),
              tokens&&muted('输入 '+tokens.input+' · 输出 '+tokens.output+' · 缓存 '+tokens.cacheRead)),
              tokens?Number(tokens.total).toLocaleString('en-US')+' Token':provider==='desktop'?'桌面未提供用量':'执行器未返回用量'))),
          !!data.files?.length&&group('files',line('files',h('strong',null,'改动文件 · '+data.files.length)),text(data.files.map(f=>plain(f)||f.path).join('\n'))),
          !!cases.length&&line('search',grow(h('strong',null,'验收用例 · '+cases.length)),h('input',{type:'search',value:query,placeholder:'搜索编号或标题',onChange:e=>search(e.target.value)})),
          ...cases.filter(c=>[c.id,c.title].join(' ').toLowerCase().includes(query.trim().toLowerCase())).map((c,i)=>
            h('details',{className:'db-box',key:'c'+i},h('summary',null,[c.id,c.title||plain(c),c.status].filter(Boolean).join(' · ')),
              text(c.precondition),text(c.steps?.map(s=>plain(s)||[s.action,s.testId].join(' ')).join('\n')),
              text(c.expected&&'预期结果 · '+c.expected),text(c.warnings?.join('\n')))),
          !b&&!data.phase&&!data.settings&&!cases.length&&line('empty',muted('暂无用例。'))];
      }
      return h('dialog',{ref,className:'db-sheet'+(data?.settings?' db-preferences':''),'aria-label':title,onCancel:close,onClick:e=>{if(e.target===ref.current)close()}},
        header(title,close),
        h('div',{className:'db-body','aria-busy':!data},body()));
    }
    function Prompt({pending,update,busy,close,confirm}){
      const ref=useRef(null);
      useEffect(()=>{const el=ref.current;el.showModal();return ()=>el.close()},[]);
      const title=update?'版本信息':pending.title||'确认操作';
      return h('dialog',{ref,className:'db-sheet db-prompt','aria-label':title,
        onCancel:e=>{e.preventDefault();if(!busy)close()},onClick:e=>{if(!busy&&e.target===ref.current)close()}},
        header(title,busy?undefined:close),
        h('div',{className:'db-body',role:'status'},update||pending.label),
        h('div',{className:'db-submit'},
          !update&&h('button',{disabled:busy,onClick:close},'取消'),
          h('button',{className:'db-primary',disabled:busy,onClick:update?close:confirm},
            update?'完成':busy?'处理中…':'确认')));
    }
    function Panel({sessionId,quote,endpoint='/api/devbaton',accessory,revision,onDisplay,discuss='请'}){
      // Stay inside the host's resizable conversation column. The handles
      // belong to DSH and should remain draggable along their entire height.
      const panel=useRef(null);
      useEffect(()=>{
        const root=panel.current;
        let parent=root.parentElement;
        while(parent&&!parent.querySelector('[data-width-handle]'))parent=parent.parentElement;
        if(!parent)return;
        const left=parent.querySelector('[data-width-handle="left"]');
        const right=parent.querySelector('[data-width-handle="right"]');
        if(!left||!right)return;
        function measure(){
          const width=right.getBoundingClientRect().left-left.getBoundingClientRect().right;
          if(width>180)root.style.setProperty('--baton-panel-width',width+'px');
        }
        const observer=new ResizeObserver(measure);
        for(const el of new Set([root,left.parentElement,right.parentElement]))observer.observe(el);
        window.addEventListener('pointerup',measure);
        measure();
        return ()=>{observer.disconnect();window.removeEventListener('pointerup',measure)};
      },[]);
      const [row,update]=useState({}),[run,select]=useState('');
      const [pending,ask]=useState(null),[busy,lock]=useState(false),[message,notify]=useState(''),[count,refresh]=useState(0);
      const [sheet,open]=useState(null),[version,showVersion]=useState('');
      const show=(title,ticket,name,test)=>ticket&&button(name,()=>open({title,ticket,project:row.projectId}),test,'db-mini');
      const [view,tab]=useState('总览');
      useEffect(()=>{
        if(onDisplay&&!row.error&&(row.projectId||row.unbound))return onDisplay(panel.current,view);
      },[onDisplay,view,row.error,row.projectId,row.unbound]);
      const url=endpoint+'?session='+encodeURIComponent(sessionId)+'&run='+encodeURIComponent(run);
      const headers={'X-DevBaton':'1'};
      useEffect(()=>{
        if(!sessionId||busy||pending||sheet)return;
        let timer;
        const ctrl=new AbortController();
        async function sync(){
          try{
            const response=await request(url,{headers,signal:ctrl.signal});
            const data=await response.json();
            if(!ctrl.signal.aborted)update({...data,run});
            if(data.restart)return;
            if(!ctrl.signal.aborted)timer=setTimeout(sync,document.hidden||data.unbound?60000:data.discussion?.busy?2200:run?5000:15000);
            return;
          }catch{if(!ctrl.signal.aborted)update({error:'连接中断，正在重试'})}
          if(!ctrl.signal.aborted)timer=setTimeout(sync,document.hidden?60000:12000);
        }
        sync();
        return ()=>{ctrl.abort();clearTimeout(timer)};
      },[url,count,busy,pending,sheet,revision]);
      useEffect(()=>{select('');open(null);tab('总览')},[row.projectId]);
      async function confirm(){
        lock(true);
        try{
          const r=await request(url,{method:'POST',headers:{...headers,'X-Baton-Ticket':pending.ticket}});
          const data=await r.json();
          if(typeof data.queued==='string'){select(data.queued);tab('任务')}
          else if(data.replay){select(data.replay);tab('测试与评审')}
          else if(pending.run&&!data.error){select(pending.run);tab('测试与评审')}
          if(data.update)return showVersion(data.update);
          notify(data.error||data.bound&&'已接入，后续会话将自动识别当前项目'||(data.selected?'已关联当前会话':data.planning?'正在生成计划':data.adopted?'已采纳，请核对任务后加入看板':typeof data.queued==='string'?'已加入看板':'任务已提交，请查看进度'));
        }catch{notify('连接中断，请重新核对进度，不会自动重发')}
        finally{ask(null);lock(false)}
      }
      const button=(name,fn,testid,klass)=>h('button',{type:'button','data-testid':testid,disabled:busy,onClick:fn,className:klass},name);
      const start=intent=>{notify('');ask(intent)};
      const reload=button(h('span',{style:{display:'inline-flex',alignItems:'center',gap:5}},icon('refresh'),'刷新'),()=>{notify('');ask(null);refresh(x=>x+1)});
      const empty=text=>line('empty',muted(text));
      const box=(key,...parts)=>h('section',{key,className:'db-box'},...parts);
      const caption=text=>h('div',{className:'db-caption',key:text},text);
      const note=text=>text&&h('div',{className:'db-text'},text);
      const label=text=>h('strong',{className:'db-clamp',title:text},text);
      const go=v=>{tab(v);ask(null);notify('')};
      const comment=(ref,title='批注',subject=ref,kind='note')=>quote&&button(title,()=>quote(ref,row.projectId,{title,subject,kind}),'baton.quote','db-mini');
      const create=()=>comment(discuss+'新建需求并和我梳理验收标准。需求为','＋ 新需求','保存到当前项目并关联本次会话。不会自动启动计划或派发任务。','brief');
      const intent=(title,ticket,desc)=>button(title,()=>start({ticket,label:desc}),'baton.plan','db-primary');
      function discussion(){
        const d=row.discussion;
        if(!d)return row.notice&&empty(row.notice);
        const ref='需求 '+d.briefId+' v'+d.version;
        return box('discussion',
          line('head',grow(h('strong',null,d.plan?.title||d.title)),badge('v'+d.version),
            badge(d.busy?'规划中':d.adopted?'已采纳':d.proposed?'待确认':'讨论中','db-pass'),comment(ref+'，'+discuss+'追加以下补充。','批注',(d.plan?.title||d.title)+' · v'+d.version)),
          note(d.note!==(d.plan?.title||d.title)&&d.note),note(d.reply),
          ...(d.sources||[]).map((s,i)=>line('s'+i,badge(s.type),grow(s.name))),
          ...(d.decisions||[]).map((x,i)=>line('d'+i,badge('已确认','db-pass'),grow(x))),
          ...(d.openQuestions||[]).map((x,i)=>line('q'+i,badge('待澄清','db-wait'),grow(x),comment(ref+'，请记录对「'+x+'」的回答。','回答',x))),
          ...(d.plan?.behaviors||[]).map(b=>line('b'+b.id,badge('验收标准'),grow(b.requirement,muted(b.flow)))),
          ...(d.plan?.tasks||[]).map(t=>line('t'+t.id,badge(t.id),grow(h('strong',null,t.title),
            muted([t.agent,...(t.paths||[]),t.dependsOn?.length?'依赖 '+t.dependsOn.join('、'):''].filter(Boolean).join(' · '))),comment(ref+' 任务 '+t.id,'批注',t.title))),
          ...(d.plan?.cases||[]).map(c=>h('details',{key:'case'+c.id},
            h('summary',null,(c.reused?'复用 · ':'')+c.id+' · '+(c.steps?.length||0)+' 步'),note(c.title),note(c.precondition&&'前置条件 · '+c.precondition),
            note(c.steps?.join('\n')),note('预期结果 · '+c.expected),line('comment',comment(ref+' 用例 '+c.id,'批注',c.title)))),
          note(d.warning||d.error),
          !d.busy&&line('act',grow(muted(d.plan?'基线 '+(d.plan.baseSha||'').slice(0,10):'可在当前会话继续讨论')),
            ...(d.generate||[]).map(g=>intent((d.plan?'修订':'生成')+'计划 · '+g.agent,g.ticket,'使用 '+g.agent+' 规划这份需求，将消耗模型用量')),
            d.adopt&&intent('确认计划',d.adopt,'采纳 v'+d.version+' 的任务、依赖及用例，保存为草案'),
            d.queue&&intent(d.immediate?'确认并启动':'加入看板',d.queue,d.immediate?'将按依赖自动启动 '+d.immediate+' 个任务，可能产生模型费用。本次不自动提审。':'创建运行并等待手动派发，预检可能立即启动')));
      }
      function content(){
        if(view==='总览')return [
          h('div',{key:'stats',className:'db-grid'},[['看板任务',row.total,'任务'],['可启动',row.ready,'任务'],['测试用例',row.cases,'用例库']].map(([name,value,target])=>
            h('button',{type:'button',key:name,onClick:()=>go(target)},muted(name),h('strong',null,value)))),
          caption('当前需求'),discussion()||box('intro',line('intro',grow(h('strong',null,'从对话开始'),muted('在当前会话描述需求，或关联已有讨论。确认计划后再派发任务。')),
            button('关联需求',()=>go('需求与设计'),null,'db-mini'))),
          caption('最近运行'),...row.runs.slice(0,4).map(r=>box(r.id,line('run',grow(label(r.title),muted(r.candidate)),
            badge(phase[r.phase]||r.phase),button('查看',()=>{select(r.id);go('测试与评审')})))),
          !row.runs.length&&empty('暂无运行记录。')];
        if(view==='需求与设计')return [discussion(),caption('项目需求'),
          ...row.briefs.map(b=>box(b.id,line('brief',grow(label(b.title),muted('版本 '+b.version)),
            show(b.title,b.view,'详情','baton.brief'),b.selected?badge('已选','db-pass'):button('关联',()=>start({ticket:b.ticket,label:'关联 '+b.title+' · v'+b.version}),'baton.pin','db-mini')))),
          row.designs.length>0&&caption('设计资料'),
          ...row.designs.map(d=>box('design-'+d.id,line('design',grow(label(d.title)),show(d.title,d.view,'预览','baton.design'),comment('请关联设计稿 '+d.id+' 新建需求。','引用',d.title))))];
        if(view==='测试与评审')return row.runs.length?row.runs.map(r=>{
          const expanded=run===r.id;
          return box(r.id,line('run',
            grow(button((expanded?'⌄  ':'›  ')+r.title,()=>select(expanded?'':r.id),'baton.run','db-title'),
              muted([r.candidate,r.tokens!=null?'累计已报 '+Number(r.tokens).toLocaleString('en-US')+' Token':r.modelCalls===0?(r.automatic?'尚无模型调用':'暂无模型记录'):'用量未报'].filter(Boolean).join(' · '))),
            badge(phase[r.phase]||r.phase,r.phase==='complete'?'db-pass':r.phase==='awaiting_acceptance'?'db-wait':''),
            comment('运行 '+r.id+'，请核对检查结果。','批注',r.title),show(r.title,r.view,r.phase==='awaiting_acceptance'?'终验详情':'查看证据','baton.runView')),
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
                      comment('运行 '+r.id+' 检查 '+c.check+' '+c.status,'批注',r.title+' · '+(checks[c.check]||c.check))),
                    ...(c.results||[]).map(v=>line(v.id,badge(v.status),grow(v.id,muted([
                      v.steps!=null&&v.steps+' 步',v.assertions!=null&&v.assertions+' 项断言',v.control].filter(Boolean).join(' · '))))),
                    ...(c.assessments||[]).map(v=>line('qa'+v.id,badge(v.status),grow(v.id,muted(v.reason)))),
                    coverageStatus(c.coverage),
                    ...(c.findings||[]).map((v,i)=>line('issue'+i,badge(v.severity==='blocking'?'阻塞':'意见','db-wait'),
                      grow(v.summary,muted([v.path,v.line].filter(Boolean).join(' · '))))));
                })]));
        }):empty('暂无运行记录。');
        if(view==='用例库')return [
          line('cases',grow(muted([row.branch,row.head].filter(Boolean).join(' · '))),show('项目用例库',row.tests,'全部用例 · '+row.cases,'baton.library')),
          ...(row.replays?.length?row.replays.map(c=>line(c.id,grow(h('strong',null,c.id),muted(c.steps+' 步')),
            button('复跑',()=>start({ticket:c.ticket,label:'在 '+row.head+' 运行 '+c.id+'，会实际操作测试应用'}),'baton.replay','db-primary'))):[empty('暂无可直接复跑的用例。')])];
        return row.cards.length?row.cards.map(c=>line(c.runId+':'+c.id,grow(h('strong',null,c.title),
          muted([c.agent==='current-session'?'':c.agent,c.reason].filter(Boolean).join(' · '))),
          comment('运行 '+c.runId+' 任务 '+c.id,'批注',c.title),c.ticket?button('开始',()=>start({run:c.runId,ticket:c.ticket,label:'启动 '+c.title+(c.units?.length>1?' · 同组 '+c.units.join('、'):'')}),'baton.start','db-primary'):null)):empty('暂无待办。可在需求与设计中关联资料，或查看运行记录。');
      }
      const mark=h('svg',{viewBox:'0 0 40 40',width:22,height:22,'aria-hidden':true,style:{flex:'none'}},
        h('rect',{width:40,height:40,rx:11,fill:'#18213a'}),
        h('path',{d:'M8.5 21 16 28.5M13 15 17.5 10',stroke:'#ffcb52',strokeWidth:6,strokeLinecap:'round'}),
        h('path',{d:'M20 24.5 32 10.5',stroke:'#fff',strokeWidth:6,strokeLinecap:'round'}));
      const tasks=()=>[
        h('div',{key:'top',className:'db-row db-top'},h('strong',null,mark,row.projectId),grow(muted(row.inbox?'资料项目 · 仅需求与设计':'开发接力')),show('项目设置',row.settings,'项目设置','baton.settings'),button('检查更新',()=>start({ticket:row.checkUpdate,title:'检查更新',label:'将连接 GitHub，比较本地版本与 dev 分支。不会下载或安装更新。'})),reload,create()),
        h('div',{key:'nav',className:'db-nav'},['总览','需求与设计','任务','测试与评审','用例库'].map(v=>
          h('button',{key:v,type:'button','aria-pressed':view===v,disabled:busy,onClick:()=>go(v)},v))),
        h('div',{key:view,className:'db-list'},content())];
      const action=
        (pending||version)?h(Prompt,{pending,update:version,busy,close:()=>{ask(null);showVersion('')},confirm}):
          message&&h('div',{key:'msg',role:'status',className:'db-row db-action'},grow(message),button('关闭',()=>notify('')));
      return h('div',{ref:panel,className:'db-space',onKeyDown:e=>{if(e.key==='Escape'&&(pending||sheet||version))e.stopPropagation()}},
        h('style',null,css),accessory,
        h('div',{'data-testid':'baton.status',className:'db-panel'},
          !sessionId?empty('请先选择工作区并新建会话。'):row.error||row.unbound?
            group('help',line('title',grow(h('strong',null,row.error||'接入当前工作区'),muted(row.restart?'未派发新的任务。':row.error?'请检查本机服务，连接恢复后会自动重试。':row.binding?.directory||'请先打开本机目录')),reload),
              row.binding&&line('binding',grow(muted(row.binding.hasHead===false?'空仓库尚无开发基线。请先完成首次 Git 提交，然后刷新。':
                row.binding.copy?'将从「'+row.binding.copy.label+'」复制 '+row.binding.copy.briefs+' 条需求、'+row.binding.copy.designs+' 份设计、'+row.binding.copy.tasks+' 项任务并保留原件。':
                row.binding.git?'将为该 Git 仓库启动本地执行器。后续会话自动识别，不会推送代码。':'先保存需求与设计资料，此目录暂不执行开发任务。')),
                row.binding.ticket&&intent(row.binding.copy?'复制并接入':row.binding.git?'接入本地项目':'绑定资料目录',row.binding.ticket,'绑定到 '+row.binding.directory+'？'))):
            row.projectId?tasks():empty('正在读取当前项目…'),action,
          sheet&&sheet.project===row.projectId&&h(Sheet,{...sheet,key:sheet.ticket,url,close:()=>open(null),done:msg=>{open(null);notify(msg);refresh(x=>x+1)}})));
    }
    return Panel;
}
if(window.__ModuleLoader__)window.__ModuleLoader__.load({
  id:'devbaton-dsh',
  factory(require){
    const React=require('react');
    const {createElement:h}=React;
    const Panel=createDevBatonPanel(React);
    // Host adapter. Keep the composer, focus and send action owned by DSH.
    function Conversation({sessionId,useInput,inputActions,openView}){
      const draft=useInput(s=>s.draft);
      const quote=inputActions?.setDraft&&((ref,projectId)=>{
        const text='[DevBaton · '+projectId+'] '+ref+' ';
        inputActions.setDraft((draft?draft+'\n':'')+text);
        openView?.('chat','');
      });
      return h(Panel,{sessionId,quote,key:sessionId,discuss:'请用 devbaton_discuss '});
    }
    return {inject:['slots'],apply(ctx){
      const name='conversation.view';
      ctx.slots.inject(name,()=>ctx.slots.register({name,id:'devbaton',order:5,label:()=>'DevBaton'},
        props=>h(Conversation,{...props,key:props.sessionId})));
    }};
  }
});
