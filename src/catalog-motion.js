import { level, moving, play, reveal, stopEffect } from './motion.js';

// Geometry reads are confined to the rows on screen. The actual buttons
// stay in their final positions while their cover artwork moves.
function visibleCovers(list, scroller) {
  const box = scroller.getBoundingClientRect();
  const result = new Map();
  if (!box.height) return result;
  const items = list.children;
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo+hi) >>> 1;
    if (items[mid].getBoundingClientRect().bottom <= box.top) lo = mid+1;
    else hi = mid;
  }
  for (let i=lo; i<items.length && result.size<60; i++) {
    const item = items[i];
    if (item.getBoundingClientRect().top >= box.bottom) break;
    const cover = item.querySelector('.catalog-cover');
    const rect = cover.getBoundingClientRect();
    if (rect.bottom > box.top && rect.top < box.bottom) {
      result.set(item.dataset.id,{cover,rect});
    }
  }
  return result;
}

function copyCover({cover,rect}) {
  const copy = cover.cloneNode(true);
  copy.classList.add('floating-cover');
  const img = copy.querySelector('img');
  if (img) img.loading = 'eager';
  Object.assign(copy.style,{left:rect.left+'px', top:rect.top+'px', width:rect.width+'px', height:rect.height+'px'});
  copy.inert = true;
  return copy;
}

export function catalogMotion(list,scroller) {
  let effects = new Set();
  function cancel() {
    for (const node of effects) stopEffect(node);
    effects.clear();
  }
  function animate(node,frames,ms,delay=0,temporary=false) {
    effects.add(node);
    play(node,frames,ms,{delay,cleanup:()=>{
      effects.delete(node);
      if (temporary) node.remove();
    }});
  }
  function before() {
    cancel();
    return moving() ? visibleCovers(list,scroller) : new Map();
  }
  function after(previous,entering=false,returnId=null) {
    if (level()==='off') return;
    if (!moving()) { reveal(list); return; }
    const now = visibleCovers(list,scroller);
    const expressive = level()==='expressive';
    let index = 0;
    for (const [id,{cover,rect}] of now) {
      const old = previous.get(id)?.rect;
      previous.delete(id);
      if (entering && id===returnId) continue;
      if (!old || entering) {
        const delay = Math.min(index++ * (expressive ? 22 : 13),expressive ? 160 : 90);
        animate(cover,[
          {opacity:.05, transform:'translateY('+(expressive ? 18 : 8)+'px) scale(.97)'},
          {opacity:1,transform:'none'}
        ],expressive ? 300 : 195,delay);
        continue;
      }
      const dx = old.left-rect.left, dy = old.top-rect.top, scale = old.width/rect.width;
      if (Math.abs(dx)+Math.abs(dy)<1 && Math.abs(1-scale)<.01) continue;
      animate(cover,[
        {transformOrigin:'0 0',transform:'translate('+dx+'px,'+dy+'px) scale('+scale+')'},
        {transformOrigin:'0 0',transform:'none'}
      ],expressive ? 350 : 235);
    }
    // A single deletion can fade out. Don't clone a screenful of high
    // resolution images for every keystroke in the filter.
    if (previous.size === 1) {
      const old = previous.values().next().value;
      if (old.cover.isConnected) return;
      const ghost = copyCover(old);
      document.body.append(ghost);
      animate(ghost,[{opacity:.9},{opacity:0,transform:'scale(.93)'}],135,0,true);
    }
    return now.get(returnId);
  }
  scroller.addEventListener('wheel',cancel,{passive:true});
  scroller.addEventListener('pointerdown',cancel,true);
  window.addEventListener('resize',cancel);
  return { before, after, cancel };
}

let flight;
export function cancelFlight() {
  if (flight) stopEffect(flight);
}

export function currentCover(id) {
  if (!moving() || !id) return;
  const list = document.getElementById('catalog-results');
  return visibleCovers(list,document.getElementById('catalog-scroller')).get(id);
}

// Use one inert copy, never a second reader or a snapshot of the whole PDF.
// This runs after the view switch and never delays a click or a file read.
export function flyCover(source,returning) {
  cancelFlight();
  if (!source || !moving()) return;
  const {rect} = source;
  const area = document.getElementById('reader-viewport').getBoundingClientRect();
  const expressive = level()==='expressive';
  const scale = Math.min(area.height*.58,expressive ? 420 : 320)/rect.height;
  const dx = area.left+area.width/2-rect.left-rect.width/2;
  const dy = area.top+area.height/2-rect.top-rect.height/2;
  const image = copyCover(source);
  const layer = document.createElement('div');
  layer.className = 'book-flight';
  layer.inert = true;
  layer.setAttribute('aria-hidden','true');
  layer.append(image);
  document.body.append(layer);
  flight = layer;
  const duration = expressive ? 390 : 315;
  const tilt = expressive ? ' perspective(950px) rotateY(-16deg)' : '';
  const position = 'translate('+dx+'px,'+dy+'px) scale('+scale+')';
  const frames = [
    {transform:'none',opacity:1},
    {transform:position+tilt,opacity:1,offset:.60},
    {transform:position+' scale(1.09)',opacity:0}
  ];
  if (returning) {
    frames.reverse();
    frames[1].offset=.4;
  }
  if (returning) play(source.cover,[{opacity:0},{opacity:0,offset:.65},{opacity:1}],duration);
  play(image,frames,duration,{easing:'cubic-bezier(.33,.05,.22,1)'});
  play(layer,returning ? [{opacity:0},{opacity:1,offset:.54},{opacity:0}] :
    [{opacity:1},{opacity:.97,offset:.55},{opacity:0}], duration, {
    easing:'linear',cleanup:()=>{
      if (returning) stopEffect(source.cover);
      stopEffect(image);
      layer.remove();
      if (flight === layer) flight = null;
    }
  });
}
