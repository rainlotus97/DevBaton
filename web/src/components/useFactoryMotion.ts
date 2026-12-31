import {useLayoutEffect, useRef} from 'react';
import type {FactoryItem} from '../lib/factory';

type Box = {rect: DOMRect; lane?: string; visible: boolean};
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
    boxes.set(node.dataset.card!, {rect,lane:node.closest<HTMLElement>('[data-lane]')?.dataset.lane,visible});
  }
  return {boxes,nodes};
}

export function useFactoryMotion(items: FactoryItem[], selected: FactoryItem|undefined, paused: boolean) {
  const board = useRef<HTMLDivElement>(null);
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
      const copy = node.cloneNode(true) as HTMLElement;
      copy.removeAttribute('data-card');
      copy.removeAttribute('aria-controls');
      copy.setAttribute('aria-hidden','true');
      copy.tabIndex = -1;
      copy.classList.add('ff-flight');
      Object.assign(copy.style,{left:to.rect.x+'px',top:to.rect.y+'px',width:to.rect.width+'px'});
      copies.push(copy);
      shell.append(copy);
      const duration = 640;
      const flight = animate(copy,[
        {transform:'translate3d('+dx+'px,'+dy+'px,0)',translate:'0 0'},
        {translate:'0 -12px',offset:.5},
        {transform:'translate3d(0,0,0)',translate:'0 0'}
      ],duration);
      animate(node,[{opacity:0},{opacity:0,offset:.9},{opacity:1}],duration);
      flight.onfinish = flight.oncancel = ()=>copy.remove();
    }
    const stop = () => {
      for (const motion of animations) motion.cancel();
      for (const copy of copies) copy.remove();
      animations.length = copies.length = 0;
    };
    cancel.current = stop;
    return stop;
  },[items,paused]);
  return board;
}
