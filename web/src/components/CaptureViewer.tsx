import React, {useLayoutEffect, useRef, useState} from 'react';
import {bi} from '../lib/i18n';

export type CaptureKey='truth'|'actual'|'diff';
export type Capture={key:CaptureKey;label:string;src?:string};
type View={scale:number|null;x:number;y:number};
const fit:View={scale:null,x:0,y:0};
const limit=(value:number,half:number)=>Math.sign(value)*Math.min(Math.abs(value),Math.max(0,half));

// The image centre stays in viewport coordinates. Aligned captures share a
// single view, so inspecting the same pixel never requires a second pan.
export function CaptureViewer({items,initial,onClose}:{
  items:Capture[];initial:CaptureKey;onClose:()=>void
}){
  const dialog=useRef<HTMLDialogElement>(null),stage=useRef<HTMLDivElement>(null);
  const drag=useRef<{id:number;x:number;y:number}|undefined>(undefined);
  const [active,select]=useState(initial);
  const [view,setView]=useState(fit);
  const [area,resize]=useState({width:0,height:0});
  const [natural,measure]=useState({width:0,height:0});
  const [failed,error]=useState<string>();
  const choices=items.filter(item=>item.src);
  const item=choices.find(row=>row.key===active) || choices[0];
  const ratio=Math.min(1,area.width/(natural.width||1),area.height/(natural.height||1))||1;
  const zoom=view.scale??ratio;
  const minimum=Math.min(.125,ratio);
  const clamp=(v:View)=>{
    const scale=v.scale??ratio;
    return {...v,x:limit(v.x,(natural.width*scale-area.width)/2),y:limit(v.y,(natural.height*scale-area.height)/2)};
  };
  const {x,y}=clamp(view);
  const pan=(dx:number,dy:number)=>setView(v=>{
    const before=clamp(v);
    return clamp({...v,x:before.x+dx,y:before.y+dy});
  });
  function magnify(by:number,cx=0,cy=0){
    setView(v=>{
      const old=clamp(v),prior=v.scale??ratio;
      const scale=Math.max(minimum,Math.min(8,prior*by));
      return clamp({scale,x:cx+(old.x-cx)*scale/prior,y:cy+(old.y-cy)*scale/prior});
    });
  }
  useLayoutEffect(()=>{
    const modal=dialog.current!,canvas=stage.current!;
    modal.showModal();
    canvas.focus({preventScroll:true});
    const update=()=>resize({width:canvas.clientWidth,height:canvas.clientHeight});
    update();
    const observer=new ResizeObserver(update);
    observer.observe(canvas);
    return ()=>{observer.disconnect();modal.close()};
  },[]);
  useLayoutEffect(()=>{
    const canvas=stage.current!;
    const wheel=(event:WheelEvent)=>{
      event.preventDefault();event.stopPropagation();
      const rect=canvas.getBoundingClientRect();
      const dy=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?rect.height:1);
      magnify(Math.exp(-dy*.0025),event.clientX-rect.x-rect.width/2,event.clientY-rect.y-rect.height/2);
    };
    canvas.addEventListener('wheel',wheel,{passive:false});
    return ()=>canvas.removeEventListener('wheel',wheel);
  },[natural,area]);
  const keys=(e:React.KeyboardEvent)=>{
    e.stopPropagation();
    if(e.metaKey||e.altKey||e.ctrlKey)return;
    const i=choices.indexOf(item);
    switch(e.key){
      case 'ArrowLeft':case 'ArrowRight':
        if(e.shiftKey)pan(e.key==='ArrowLeft'?48:-48,0);
        else select(choices[(i+(e.key==='ArrowLeft'?-1:1)+choices.length)%choices.length].key);
        break;
      case 'ArrowUp':case 'ArrowDown':pan(0,e.key==='ArrowUp'?48:-48);break;
      case '+':case '=':magnify(1.25);break;
      case '-':magnify(.8);break;
      case '0':setView(fit);break;
      case '1':magnify(1/zoom);break;
      default:return;
    }
    e.preventDefault();
  };
  const close=bi('关闭单图','Close image');
  const minus=bi('缩小','Zoom out'),plus=bi('放大','Zoom in');
  const actual=bi('原始大小','Actual size');
  const canPan=natural.width*zoom>area.width||natural.height*zoom>area.height;
  return <dialog className="cv-viewer" ref={dialog} data-testid="capture.viewer"
    aria-label={bi('查看单图','Image viewer')} onKeyDown={keys}
    onCancel={e=>{e.stopPropagation();e.preventDefault();onClose()}}>
    <header className="cv-head">
      <strong aria-live="polite" data-testid="capture.title">{item.label}</strong>
      {choices.length>1&&<div className="cv-choices" role="group" aria-label={bi('切换图像','Switch image')}>
        {choices.map(c=><button type="button" key={c.key} aria-pressed={item.key===c.key}
          data-testid={'capture.select.'+c.key} onClick={()=>select(c.key)}>{c.label}</button>)}
      </div>}
      <button type="button" className="cv-close" data-testid="capture.close" title={close+' (Esc)'} aria-label={close} onClick={onClose}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
    </header>
    <div ref={stage} data-testid="capture.canvas" className="cv-canvas" data-pan={canPan} tabIndex={-1}
      onDoubleClick={()=>view.scale===null?magnify(Math.max(1,ratio*2)/ratio):setView(fit)}
      onPointerDown={e=>{
        if(!canPan||e.button!==0||!e.isPrimary)return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current={id:e.pointerId,x:e.clientX,y:e.clientY};
      }}
      onPointerMove={e=>{
        const from=drag.current;
        if(from?.id!==e.pointerId)return;
        pan(e.clientX-from.x,e.clientY-from.y);
        from.x=e.clientX;from.y=e.clientY;
      }}
      onLostPointerCapture={()=>{drag.current=undefined}}>
      {failed===item.src?<span>{bi('图像无法显示','Image unavailable')}</span>:
        <img key={item.key} src={item.src} alt={item.label} draggable={false}
          onError={()=>error(item.src)}
          onLoad={({currentTarget:img})=>measure({width:img.naturalWidth,height:img.naturalHeight})}
          style={{width:natural.width,height:natural.height,imageRendering:zoom>=2?'pixelated':'auto',transform:'translate(-50%, -50%) translate('+x+'px,'+y+'px) scale('+zoom+')'}}/>}
    </div>
    <footer className="cv-tools">
      <span>{bi('滚轮缩放 · 拖动平移','Scroll to zoom · Drag to pan')}</span>
      <div>
        <button type="button" data-testid="capture.zoomOut" title={minus+' (−)'} aria-label={minus} disabled={zoom<=minimum} onClick={()=>magnify(.8)}>−</button>
        <output>{Math.round(zoom*100)}%</output>
        <button type="button" data-testid="capture.zoomIn" title={plus+' (+)'} aria-label={plus} disabled={zoom>=8} onClick={()=>magnify(1.25)}>+</button>
        <button type="button" data-testid="capture.actualSize" title={actual+' (1)'} aria-label={actual} onClick={()=>magnify(1/zoom)}>1:1</button>
        <button type="button" data-testid="capture.fit" title={bi('适应窗口','Fit window')+' (0)'} onClick={()=>setView(fit)}>{bi('适配','Fit')}</button>
      </div>
      <span>{choices.length>1&&bi('← → 切换图像','← → Switch image')}</span>
    </footer>
  </dialog>;
}
