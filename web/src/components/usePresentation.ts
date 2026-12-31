import {useLayoutEffect,type RefObject} from 'react';
import {bi} from '../lib/i18n';

function intervalSeconds(value:unknown) {
  return value!==null&&[0,10,120,300].includes(Number(value))?Number(value):120;
}
function storedDelay(){
  try{return intervalSeconds(localStorage.getItem('devbaton.factory.idleSeconds'))}
  catch{return 120}
}

const editor='input,textarea,select,[contenteditable=true],[role=textbox]';
const overlay='dialog[open],[aria-modal=true],[role=listbox],[role=menu],[data-idle-block=true]';

// Keep the board mounted across both modes. The idle clock changes presentation
// only. It never invokes the OS fullscreen API or navigates away from a session.
export function usePresentation(board:RefObject<HTMLDivElement|null>){
  useLayoutEffect(()=>{
    const shell=board.current?.closest<HTMLElement>('.fb-root');
    if(!shell)return;
    const el=(id:string)=>shell.querySelector<HTMLElement>('[data-testid="'+id+'"]')!;
    const tools=shell.querySelector<HTMLElement>('.fb-displaytools')!;
    const head=shell.querySelector<HTMLElement>('.fb-head')!;
    const present=el('factory.present'),fullscreen=el('display.fullscreen');
    const signal=new AbortController();
    const options={signal:signal.signal};
    const reduce=window.matchMedia('(prefers-reduced-motion: reduce)');
    let showing=false,blurred=!document.hasFocus(),busy=false,composing=false,dragging=false;
    let previousFocus:HTMLElement|null=null;
    let seconds=storedDelay(),idle=0,hide=0,ownsFullscreen=false;
    const blocks=()=>busy||blurred||document.hidden||dragging||composing||
      document.activeElement?.closest(editor)||document.querySelector(overlay)||
      shell.dataset.protected==='true'||!window.getSelection()?.isCollapsed;

    const reset=()=>{
      clearTimeout(idle);
      if(showing||!seconds||blurred||document.hidden||busy||composing||dragging)return;
      idle=window.setTimeout(()=>{if(blocks())reset();else change(true,false)},seconds*1000);
    };
    const peek=(duration=1800)=>{
      clearTimeout(hide);
      shell.dataset.tools='true';
      hide=window.setTimeout(()=>{
        if(tools.matches(':hover,:focus-within'))peek();
        else delete shell.dataset.tools;
      },duration);
    };
    const leaveFullscreen=()=>{
      if(ownsFullscreen&&document.fullscreenElement===document.documentElement)
        void document.exitFullscreen().catch(()=>{});
      ownsFullscreen=false;
    };
    const layout=()=>{
      el('layout.navigationHeight').textContent=String(head.offsetHeight);
      el('display.mode').textContent=showing?bi('展示','Presentation'):bi('日常','Workspace');
    };
    const motions=new Set<Animation>();
    const stop=()=>{motions.forEach(a=>a.cancel());motions.clear()};
    const change=(next:boolean,manual=true)=>{
      if(showing===next)return;
      stop();
      const parts=Array.from(shell.querySelectorAll<HTMLElement>('.fb-flow,.fb-columns'));
      const start=parts.map(n=>n.getBoundingClientRect());
      showing=next;
      if(showing)previousFocus=document.activeElement as HTMLElement;
      shell.dataset.presentation=String(showing);
      if(!showing){
        clearTimeout(hide);
        delete shell.dataset.tools;
        leaveFullscreen();
        if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});
      }else if(manual){
        // Let the entry animation finish and leave time to reach the exit
        // control. Pointer and keyboard reveals remain transient.
        peek(5000);
      }
      layout();
      if(!reduce.matches)parts.forEach((part,i)=>{
        const end=part.getBoundingClientRect();
        const motion=part.animate([
          {transform:`translateY(${start[i].y-end.y}px)`,opacity:.84},
          {transform:'translateY(0)',opacity:1}
        ],{duration:330,easing:'cubic-bezier(.2,.74,.28,1)'});
        motions.add(motion);
        motion.onfinish=()=>motions.delete(motion);
      });
      reset();
    };
    const keydown=(e:KeyboardEvent)=>{
      reset();
      if(e.defaultPrevented||e.isComposing||composing||e.repeat||document.querySelector(overlay))return;
      if(showing&&e.key==='Escape'){e.preventDefault();change(false);return}
      if(e.target instanceof Element&&e.target.closest(editor))return;
      if(showing&&e.key==='Tab'&&shell.dataset.tools!=='true'){
        e.preventDefault();peek();fullscreen.focus();return;
      }
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k')change(false);
      if(e.ctrlKey||e.metaKey||e.altKey)return;
      if(e.key.toLowerCase()==='f'){
        e.preventDefault();change(!showing,false);
      }else if(e.key===' '&&!e.shiftKey){
        if(e.target instanceof Element&&e.target.closest('button,a,[role=button],[role=switch],[role=checkbox],[role=tab],[contenteditable]:not([contenteditable=false])'))return;
        e.preventDefault();
        change(false);
        window.dispatchEvent(new CustomEvent('devbaton:discuss',{detail:{projectId:shell.dataset.project}}));
      }
    };
    present.addEventListener('click',()=>change(true),options);
    el('display.exit').addEventListener('click',()=>change(false),options);
    fullscreen.addEventListener('click',async()=>{
      if(document.fullscreenElement){leaveFullscreen();return}
      try{
        await document.documentElement.requestFullscreen();
        ownsFullscreen=true;
        if(!showing||signal.signal.aborted)leaveFullscreen();
      }catch{
        fullscreen.title=bi('系统全屏不可用，继续窗口展示','System fullscreen unavailable. Keeping windowed mode.');
      }
    },options);
    document.addEventListener('fullscreenchange',()=>{
      if(!document.fullscreenElement)ownsFullscreen=false;
      fullscreen.setAttribute('aria-pressed',String(!!document.fullscreenElement));
    },options);
    window.addEventListener('keydown',keydown,options);
    window.addEventListener('blur',()=>{blurred=true;dragging=false;composing=false;reset()},options);
    window.addEventListener('focus',()=>{blurred=false;reset()},options);
    window.addEventListener('devbaton:busy',e=>{busy=!!(e as CustomEvent).detail;reset()},options);
    window.addEventListener('devbaton:idle',e=>{seconds=intervalSeconds((e as CustomEvent).detail);reset()},options);
    window.addEventListener('storage',e=>{if(e.key==='devbaton.factory.idleSeconds'){seconds=storedDelay();reset()}},options);
    window.addEventListener('compositionstart',()=>{composing=true;reset()},options);
    window.addEventListener('compositionend',()=>{composing=false;reset()},options);
    document.addEventListener('visibilitychange',reset,options);
    document.addEventListener('selectionchange',reset,options);
    window.addEventListener('pointermove',e=>{
      if(showing&&e.clientY<18)peek();
      if(!showing)reset();
    },options);
    window.addEventListener('pointerdown',()=>{dragging=true;reset()},options);
    for(const type of ['pointerup','pointercancel','dragend','drop']){
      window.addEventListener(type,()=>{dragging=false;reset()},options);
    }
    for(const type of ['input','wheel','focusin','focusout','paste','dragover']){
      window.addEventListener(type,reset,{...options,capture:true,passive:true});
    }
    reduce.addEventListener('change',stop,options);
    window.addEventListener('resize',layout,options);
    layout();
    reset();
    return ()=>{
      signal.abort();
      stop();
      clearTimeout(idle);clearTimeout(hide);
      leaveFullscreen();
    };
  },[board]);
}
