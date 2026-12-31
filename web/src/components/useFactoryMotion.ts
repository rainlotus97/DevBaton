import {useLayoutEffect, useRef} from 'react';
import {usePresentation} from './usePresentation';
import type {FactoryItem} from '../lib/factory';

type Box = {element:HTMLElement; rect: DOMRect; lane?: string; visible: boolean};
const ease = 'cubic-bezier(.22,.76,.23,1)';

// Use untransformed offsets so the entrance zoom and in-flight cards cannot
// steer the viewport. Scroll only the lane and its stack, never the monitors.
function reveal(host: HTMLElement, smooth: boolean) {
  const card = host.querySelector<HTMLElement>('[data-card][aria-pressed=true]');
  if (!card) return;
  const stack = card.parentElement!;
  const lane = stack.parentElement!;
  const behavior = smooth ? 'smooth' : 'instant';
  if (lane.offsetLeft < host.scrollLeft || lane.offsetLeft + lane.offsetWidth > host.scrollLeft + host.clientWidth) {
    host.scrollTo({left:lane.offsetLeft - (host.clientWidth-lane.offsetWidth)/2, behavior});
  }
  if (card.offsetTop < stack.scrollTop || card.offsetTop + card.offsetHeight > stack.scrollTop + stack.clientHeight) {
    stack.scrollTo({top:card.offsetTop - (stack.clientHeight-card.offsetHeight)/2, behavior});
  }
}

function measure(host: HTMLElement) {
  const bounds = host.getBoundingClientRect();
  const boxes = new Map<string,Box>();
  const nodes = host.querySelectorAll<HTMLElement>('[data-card]');
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    const visible = rect.top >= bounds.top && rect.top < bounds.bottom &&
      rect.left >= bounds.left && rect.right <= bounds.right;
    boxes.set(node.dataset.card!, {element:node,rect,lane:node.closest<HTMLElement>('[data-lane]')?.dataset.lane,visible});
  }
  return {boxes,nodes};
}

export function useFactoryMotion(items: FactoryItem[], selected: FactoryItem|undefined, paused: boolean) {
  const board = useRef<HTMLDivElement>(null);
  usePresentation(board);
  const previous = useRef(new Map<string,Box>());
  const cancel = useRef<()=>void>(()=>{});
  const entering = useRef(true);
  useLayoutEffect(()=>{
    const host = board.current!;
    const zoom = host.closest<HTMLElement>('.ff-zoom')!;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    const remember = () => {
      frame = 0;
      if (!reduced.matches && !paused) previous.current = measure(host).boxes;
    };
    const reset = () => {
      cancel.current();
      previous.current.clear();
      if (!frame && !reduced.matches && !paused) frame = requestAnimationFrame(remember);
    };
    const resize = () => { reveal(host,false); reset(); };
    const settled = (event: AnimationEvent) => {
      if (event.target===zoom) remember();
    };
    zoom.addEventListener('animationend',settled);
    reduced.addEventListener('change',resize);
    window.addEventListener('resize',resize);
    host.addEventListener('scroll',reset,true);
    return ()=>{
      cancelAnimationFrame(frame);
      cancel.current();
      previous.current.clear();
      zoom.removeEventListener('animationend',settled);
      reduced.removeEventListener('change',resize);
      window.removeEventListener('resize',resize);
      host.removeEventListener('scroll',reset,true);
    };
  },[paused]);

  useLayoutEffect(()=>{
    const host = board.current!;
    const smooth = !entering.current && !paused && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    reveal(host,smooth);
    entering.current = false;
  },[selected?.key,selected?.lane,paused]);

  useLayoutEffect(()=>{
    const host = board.current!;
    const shell = host.closest<HTMLElement>('.ff-shell')!;
    if (paused || matchMedia('(prefers-reduced-motion: reduce)').matches ||
        host.closest('.ff-zoom')?.getAnimations().some(a=>a.playState==='running')) return;

    // Batch all layout reads before starting compositor animations.
    const {nodes,boxes} = measure(host);
    const old = previous.current;
    previous.current = boxes;
    if (!old.size) return;
    const cards = new Map(items.map(c=>[c.key,c]));
    const animations: Animation[] = [];
    const copies: HTMLElement[] = [];
    const animate = (element:HTMLElement, frames:Keyframe[], duration:number) => {
      const motion = element.animate(frames,{duration,easing:ease});
      animations.push(motion);
      return motion;
    };
    const float = (origin:Box)=>{
      const copy = origin.element.cloneNode(true) as HTMLElement;
      for (const child of [copy,...copy.querySelectorAll<HTMLElement>('*')]) {
        for (const name of ['id','data-testid','data-card','aria-controls','aria-selected','aria-pressed']) child.removeAttribute(name);
      }
      copy.setAttribute('aria-hidden','true');
      copy.inert=true;
      copy.tabIndex=-1;
      copy.classList.add('ff-flight');
      const {x,y,width,height}=origin.rect;
      Object.assign(copy.style,{left:x+'px',top:y+'px',width:width+'px',height:height+'px'});
      copies.push(copy);
      shell.append(copy);
      return copy;
    };
    const archive=shell.querySelector<HTMLElement>('[data-testid="archive.open"]');
    if(archive){
      // Only explicit completion earns the fold. A filter, page change,
      // deletion or missing snapshot is never mistaken for delivery.
      const target=archive.getBoundingClientRect();
      for(const [key,from] of old){
        if(!from.visible||boxes.has(key)||cards.get(key)?.lane!=='end')continue;
        const x=target.width?target.x+target.width/2:shell.clientWidth-42;
        const y=target.height?target.y+target.height/2:host.getBoundingClientRect().top;
        const dx=x-from.rect.x-from.rect.width/2,dy=y-from.rect.y-from.rect.height/2;
        const copy=float(from);
        copy.dataset.arrival='archive';
        const transit=animate(copy,[
          {opacity:1,transform:'translate3d(0,0,0) scale(1)'},
          {opacity:.92,transform:'translate3d('+dx*.45+'px,'+(dy*.45-26)+'px,0) scale(.69)',offset:.45},
          {opacity:0,transform:'translate3d('+dx+'px,'+dy+'px,0) scale(.05)'}
        ],620);
        transit.onfinish=transit.oncancel=()=>copy.remove();
      }
    }
    for (const node of nodes) {
      const key = node.dataset.card!;
      const to = boxes.get(key)!;
      if (!to.visible) continue;
      const alias = cards.get(key)?.follows?.find(k=>old.has(k));
      const from = old.get(key) || (alias ? old.get(alias) : undefined);
      if (!from?.visible) {
        animate(node,[{opacity:0,transform:'translateY(-9px)'},{opacity:1,transform:'none'}],320);
        continue;
      }
      const dx = from.rect.x-to.rect.x, dy = from.rect.y-to.rect.y;
      if (Math.abs(dx)+Math.abs(dy)<2) continue;
      if (from.lane===to.lane) {
        animate(node,[{transform:'translateY('+dy+'px)'},{transform:'none'}],480);
        continue;
      }
      // Float over the scroll clips. Position and lift use separate tracks
      // so the card has a continuous velocity at the top of the arc.
      const copy = float(to);
      const duration = 640;
      const flight = animate(copy,[
        {transform:'translate3d('+dx+'px,'+dy+'px,0)',translate:'0 0'},
        {translate:'0 -12px',offset:.5},
        {transform:'translate3d(0,0,0)',translate:'0 0'}
      ],duration);
      animate(node,[{opacity:0},{opacity:0,offset:.9},{opacity:1}],duration);
      flight.onfinish = flight.oncancel = ()=>copy.remove();
    }
    const counter=shell.querySelector<HTMLElement>('[data-testid="motion.active"]');
    if(counter&&animations.length){
      counter.textContent=String(animations.length);
      let pending=animations.length;
      const settled=()=>{if(animations.length)counter.textContent=String(--pending)};
      for(const animation of animations)void animation.finished.then(settled,settled);
    }
    const stop = () => {
      if(counter)counter.textContent='0';
      for (const motion of animations) motion.cancel();
      for (const copy of copies) copy.remove();
      animations.length = copies.length = 0;
    };
    cancel.current = stop;
    return stop;
  },[items,paused]);
  return board;
}
