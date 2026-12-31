import React,{useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import '../styles/studio.css';

export type StudioOption={value:string;label:string;disabled?:boolean};
interface Common {label:string;testId?:string;disabled?:boolean}
type Selector=Common&{value:string;items:readonly StudioOption[];onChange:(key:string)=>void};
export function StudioSelect({label,value,items,onChange,testId,disabled}:Selector){
  const list=useId(), root=useRef<HTMLDivElement>(null),button=useRef<HTMLButtonElement>(null);
  const [cursor,setCursor]=useState(-1), [above,setAbove]=useState(false);
  const current=items.findIndex(i=>i.value===value);
  const enabled=items.flatMap((i,n)=>i.disabled?[]:[n]);
  const open=cursor>=0&&!disabled&&!!items[cursor];
  // For a pair of projects the one alternative is unambiguous. Keep the
  // ordinary combobox and its All projects entry accessible at every width.
  const projects=testId==='factory.projects.trigger'?items.filter(i=>i.value&&!i.disabled):[];
  const peer=projects.length===2&&projects.some(i=>i.value===value)?projects.find(i=>i.value!==value):undefined;
  const close=()=>setCursor(-1);
  const begin=()=>{
    if(!enabled.length||disabled)return;
    const bounds=button.current!.getBoundingClientRect();
    setAbove(bounds.bottom+Math.min(items.length*39,244)>innerHeight&&bounds.top>innerHeight-bounds.bottom);
    setCursor(enabled.includes(current)?current:enabled[0]);
  };
  const choose=(n:number)=>{
    if(!enabled.includes(n))return;
    close();button.current?.focus({preventScroll:true});
    if(value!==items[n].value)onChange(items[n].value);
  };
  useEffect(()=>{
    if(!open)return;
    const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))close();};
    document.addEventListener('pointerdown',outside,true);
    return ()=>document.removeEventListener('pointerdown',outside,true);
  },[open]);
  useLayoutEffect(()=>{
    if(open) document.getElementById(list+'-'+cursor)?.scrollIntoView({block:'nearest'});
    else if(cursor>=0)close();
  },[open,cursor,list]);
  const onKey=(e:React.KeyboardEvent)=>{
    if(e.nativeEvent.isComposing)return;
    if(e.key==='Tab'){close();return}
    if(!open&&['ArrowDown','ArrowUp','Enter',' '].includes(e.key)){
      e.preventDefault();begin();return;
    }
    if(!open)return;
    const index=enabled.indexOf(cursor);
    switch(e.key){
      case 'Escape':close();break;
      case 'Home':setCursor(enabled[0]);break;
      case 'End':setCursor(enabled[enabled.length-1]);break;
      case 'ArrowDown':setCursor(enabled[(index+1)%enabled.length]);break;
      case 'ArrowUp':setCursor(enabled[(index-1+enabled.length)%enabled.length]);break;
      case 'Enter':case ' ':choose(cursor);break;
      default:{
        if(e.key.length!==1||e.ctrlKey||e.metaKey||e.altKey)return;
        const next=[...enabled.slice(index+1),...enabled.slice(0,index+1)].find(i=>items[i].label.toLocaleLowerCase().startsWith(e.key.toLocaleLowerCase()));
        if(next!==undefined)setCursor(next);
      }
    }
    e.preventDefault();e.stopPropagation();
  };
  return <div ref={root} className="studio-picker" data-pair={peer?true:undefined} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))close()}}>
    <button ref={button} type="button" className="studio-choice" role="combobox" aria-label={label} data-testid={testId}
      aria-expanded={open} aria-controls={open?list:undefined} aria-activedescendant={open?list+'-'+cursor:undefined}
      disabled={disabled||!enabled.length} onClick={()=>open?close():begin()} onKeyDown={onKey}>
      <span>{items[current]?.label||value||'—'}</span>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" fill="none" strokeWidth="1.5"/></svg>
    </button>
    {peer&&<button type="button" className="studio-peer" title={label+' · '+peer.label}
      aria-label={label+' · '+peer.label} disabled={disabled}
      data-testid={!open?'project.'+peer.value:undefined} onClick={()=>choose(items.indexOf(peer))}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35">
        <path d="M2 5h11l-3-3m4 9H3l3 3" strokeLinecap="round" strokeLinejoin="round"/>
      </svg><span>{peer.label}</span>
    </button>}
    {open&&<div role="listbox" id={list} aria-label={label} className={'studio-options'+(above?' above':'')}>
      {items.map((item,n)=><div role="option" key={item.value} id={list+'-'+n} data-value={item.value}
        data-testid={testId==='factory.projects.trigger'?'project.'+item.value:undefined}
        aria-disabled={item.disabled||undefined} aria-selected={n===current} data-active={n===cursor}
        onMouseDown={e=>e.preventDefault()} onClick={()=>choose(n)}>{item.label}</div>)}
    </div>}
  </div>;
}
export function StudioSwitch({label,checked,onChange,testId,disabled}:Common&{checked:boolean;onChange:(checked:boolean)=>void}){
  return <button type="button" role="switch" data-testid={testId} aria-label={label} disabled={disabled} aria-checked={checked}
    className="studio-switch" onClick={()=>onChange(!checked)}><span/></button>;
}
