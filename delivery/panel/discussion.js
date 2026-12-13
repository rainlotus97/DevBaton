'use strict';

function referenceComposer(input, current, uploads) {
  const list=$('brief-suggest'), chips=$('brief-refs');
  const commands=[
    ['设计稿','搜索归档 SVG / IR','@'],['文档','添加一份或多份文档','file'],
    ['拆分','合并多稿与状态变体','按可独立验收的结果拆分，合并多稿与状态变体，列出可并行任务、依赖和组装步骤。'],
    ['澄清','只问会影响设计的问题','先对照文档和设计稿，列出冲突与缺口，向我确认影响实现的决策。'],
    ['用例','查找项目用例与任务','$'],
    ['验收','编写真实页面操作','用稳定控件 ID 编写黑盒步骤和最后的可见断言，区分独立组件与组合流程。']
  ];
  const types={design:'SVG',ir:'IR',document:'文档',case:'用例',planCase:'用例',task:'任务',command:'/'};
  let selected=[],seq=0,timer,active=0,items=[],range,parent;
  function dismiss(){
    seq++;clearTimeout(timer);parent=undefined;
    list.hidden=true;list.replaceChildren();items=[];
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded','false');
  }
  function drawChips(){
    chips.replaceChildren();
    for(const row of selected){
      const chip=button('',()=>{
        input.value=input.value.replaceAll(row.token,'');
        selected=selected.filter(s=>s!==row);drawChips();input.focus();
      });
      chip.title='移除 '+row.token;
      chip.append(node('small',types[row.ref.kind]),node('span',row.title),node('span','×'));
      chips.append(chip);
    }
  }
  function replace(text){
    input.focus();
    input.setRangeText(text,range.start,range.end,'end');
    dismiss();
  }
  function choose(row){
    if(!row)return;
    if(row.action){
      const value=row.action;
      replace(value==='file'?'':value);
      if(value==='file') $('brief-files').click();
      else if(value==='@'||value==='$') lookup();
      return;
    }
    const same=selected.find(s=>JSON.stringify(s.ref)===JSON.stringify(row.ref));
    const title=row.ref.kind==='ir'?row.source+' / '+row.name:row.ref.id||row.name;
    const prefix=['case','planCase','task'].includes(row.ref.kind)?'$':'@';
    const label=title.replace(/[【】\n]/g,' ').slice(0,70);
    let token=prefix+'【'+label+'】';
    let suffix=1;
    while(selected.some(s=>s.token===token)) token=prefix+'【'+label+' · '+(++suffix)+'】';
    if(!same) selected.push({...row,token,title:suffix===1?title:label+' · '+suffix});
    replace((same?.token||token)+' ');
    drawChips();
  }
  function mark(i){
    active=(i+items.length)%items.length;
    list.querySelectorAll('[role=option]').forEach((el,n)=>{
      el.setAttribute('aria-selected',String(n===active));
      if(n===active) input.setAttribute('aria-activedescendant',el.id);
    });
  }
  function drill(row){
    parent=row;
    input.focus();
    input.setRangeText('@',range.start,range.end,'end');
    lookup();
  }
  function render(rows,total,warnings=[]){
    items=rows;
    const header=node('div',undefined,'ref-head');
    if(parent) header.append(button('← '+parent.name,()=>{parent=undefined;replace('@');lookup();}));
    header.append(node('small',parent?'IR 节点':range.op==='@'?'设计稿与文档':range.op==='$'?'用例与任务':'快捷操作'),
      node('small',total>rows.length?'前 '+rows.length+' / '+total:'↑ ↓ 选择 · ↵ 插入'));
    if(!parent && range.op==='@') {
      const actions=node('div',undefined,'ref-add');
      actions.append(button('粘贴新 SVG',()=>{replace('');$('brief-svg').click();}),
        button('添加文档',()=>{replace('');$('brief-files').click();}));
      header.append(actions);
    }
    list.replaceChildren(header);
    for(const [i,row] of rows.entries()){
      const line=node('div',undefined,'ref-line');
      const opt=button('',()=>choose(row));
      opt.setAttribute('role','option');opt.id='brief-option-'+i;
      opt.tabIndex=-1;
      const name=node('span');
      name.append(node('strong',row.name),node('small',row.detail));
      opt.append(node('span',types[row.ref.kind],'ref-kind'),name);
      opt.onpointermove=()=>mark(i);
      line.append(opt);
      if(row.ref.kind==='design'){
        const open=button('IR ›',()=>drill(row));
        open.title='查找此设计的 IR 节点 →';
        line.append(open);
      }
      list.append(line);
    }
    if(!rows.length) list.append(node('small',range.op==='@' && !parent?'没有匹配的资料，可粘贴 SVG 或添加文档。':'没有匹配项，换个关键词试试。'));
    for(const warning of warnings) list.append(node('small',warning));
    list.scrollTop=0;
    if(rows.length)mark(0);
  }
  function lookup(){
    clearTimeout(timer);
    const end=input.selectionStart;
    const match=input.value.slice(0,end).match(/([@/$＠／＄])([^\s@/$＠／＄【】]{0,80})$/u);
    if(!match||input.selectionEnd!==end) return dismiss();
    const start=end-match[0].length,op=match[1].normalize('NFKC'),query=match[2];
    if(start && /[\w.]/.test(input.value[start-1]))return dismiss();
    if(range?.start!==start||op!=='@') parent=undefined;
    range={start,end,op};
    const id=++seq;
    list.hidden=false;input.setAttribute('aria-expanded','true');
    items=[];list.replaceChildren(node('small','正在查找…'));
    if(op==='/'){
      const rows=commands.filter(([name,detail])=>(name+detail).includes(query))
        .map(([name,detail,action])=>({name,detail,action,ref:{kind:'command'}}));
      return render(rows,rows.length);
    }
    timer=setTimeout(async()=>{
      try{
        const item=current();
        const result=await call('search_brief_resources',{kind:parent?'ir':op==='@'?'assets':'work',query,
          ...(item?{briefId:item.briefId,version:item.version}:{}),...(parent?{parent:parent.ref}:{})});
        if(id!==seq)return;
        const local=op==='@'&&!parent?uploads().flatMap((file,fileIndex)=>file.name.toLowerCase().includes(query.toLowerCase())?
          [{name:file.name,detail:'待上传',file,ref:{kind:'document',fileIndex}}]:[]):[];
        render([...local,...result.items.map(r=>({...r,source:parent?.name}))],local.length+result.total,result.warnings);
      }catch(e){if(id===seq)list.replaceChildren(node('small',e.message));}
    },110);
  }
  input.addEventListener('input',e=>{
    selected=selected.filter(r=>input.value.includes(r.token));drawChips();
    if(!e.isComposing)lookup();
  });
  input.addEventListener('compositionend',lookup);
  input.addEventListener('click',lookup);
  input.addEventListener('keydown',e=>{
    if(list.hidden||e.isComposing)return;
    if(e.key==='Escape'){e.preventDefault();dismiss();return;}
    if(!items.length)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();mark(active+(e.key==='ArrowDown'?1:-1));
      $('brief-option-'+active)?.scrollIntoView({block:'nearest'});
    } else if(e.key==='ArrowRight'&&items[active].ref.kind==='design'&&input.selectionEnd===range.end){
      e.preventDefault();drill(items[active]);
    } else if(e.key==='Enter'&&!e.shiftKey&&!e.ctrlKey&&!e.metaKey){
      e.preventDefault();choose(items[active]);
    } else if(!['Shift','Alt','Control','Meta'].includes(e.key))dismiss();
  });
  list.onmousedown=e=>e.preventDefault();
  document.addEventListener('pointerdown',e=>{if(!list.hidden&&!list.contains(e.target)&&e.target!==input)dismiss();});
  for(const el of document.querySelectorAll('[data-reference]')) el.onclick=()=>{
    input.focus();
    const space=input.selectionStart&&!/\s/.test(input.value[input.selectionStart-1])?' ':'';
    input.setRangeText(space+el.dataset.reference,input.selectionStart,input.selectionEnd,'end');
    lookup();
  };
  return {reset(){dismiss();selected=[];drawChips();},dismiss,
    insertDesign({bundleId,itemId,name}){
      const end=input.selectionEnd;
      range={start:end,end};
      choose({ref:{kind:'design',bundleId,itemId},name});
    },
    values:()=>selected.filter(r=>input.value.includes(r.token)).map(row=>{
      if(!row.file)return {...row.ref,token:row.token};
      const fileIndex=uploads().indexOf(row.file);
      if(fileIndex<0)throw new Error('请移除或重新添加引用的文件 '+row.title);
      return {...row.ref,fileIndex,token:row.token};
    })};
}

function toolActivity(rows) {
  const box=node('div',undefined,'brief-activity');
  for(const tool of rows||[]){
    const line=node('span',undefined,tool.status);
    line.append(node('b',({done:'✓',running:'◌',failed:'!',interrupted:'–',unknown:'·'})[tool.status]),document.createTextNode(tool.name));
    line.title=({done:'已完成',running:'调用中',failed:'调用失败',interrupted:'执行中断',unknown:'未收到结束事件'})[tool.status];
    box.append(line);
  }
  return box;
}

function discussionStream(item, refresh) {
  if(!window.EventSource)return;
  const source=new EventSource('./brief-events?briefId='+encodeURIComponent(item.briefId)+(project.binding?'&binding='+project.binding:''));
  const tools=new Map();
  let text='';
  const live=$('brief-live');
  source.onmessage=({data})=>{
    const event=JSON.parse(data);
    if(event.version!==item.version || (event.type==='snapshot'&&event.busy!==item.busy)) {
      refresh();return;
    }
    if(!live?.isConnected)return;
    if(event.type==='snapshot'){
      tools.clear();for(const row of event.tools)tools.set(row.id,row);
      text=event.text;
    } else if(event.type==='text') text+=event.text;
    else if(event.type==='tool') tools.set(event.tool.id,event.tool);
    const thread=$('brief-thread');
    const follow=thread.scrollHeight-thread.scrollTop-thread.clientHeight<50;
    live.replaceChildren(node('small',item.busy+' · 执行中'),toolActivity(tools.values()),node('p',text||'等待执行器回复…'));
    if(follow)thread.scrollTop=thread.scrollHeight;
  };
  return source;
}
