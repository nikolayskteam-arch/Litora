import { level, moving, play, reveal, stopEffect } from '../motion.js';
import { stopChapterTransition } from './chapter-transition.js';
import { $ } from './dom.js';
import { readingPaused, state } from './state.js';

let cue, pending;
export function clearCue({ keepChapter=false } = {}) {
  if (!keepChapter) stopChapterTransition();
  cancelAnimationFrame(pending);
  if (cue) stopEffect(cue);
  stopEffect($('reader-viewport'));
}

function draw(bounds, frames, duration, type='') {
  const node = document.createElement('div');
  node.className = 'reader-cue ' + type;
  node.inert = true;
  node.setAttribute('aria-hidden','true');
  Object.assign(node.style, bounds);
  document.body.append(node);
  cue = node;
  play(node,frames,duration,{cleanup:()=>{
    node.remove();
    if (cue === node) cue = null;
  }});
}

// A shadow at the page edge, outside the measured columns and EPUB frames.
export function turnPage(direction) {
  clearCue();
  if (!moving()) return reveal($('reader-viewport'),{from:.64,duration:120});
  const box = $('reader-viewport').getBoundingClientRect();
  const width = Math.min(115,box.width*.14);
  const x = direction > 0 ? box.right-width : box.left;
  const scale = ' scaleX('+direction+')';
  draw({left:x+'px', top:box.top+'px', width:width+'px', height:box.height+'px'},[
    {opacity:0,transform:'translateX('+(direction*width*.3)+'px)'+scale},
    {opacity:.85,transform:scale,offset:.36},
    {opacity:0,transform:'translateX('+(-direction*width)+'px)'+scale}
  ],level()==='expressive' ? 350 : 235,'page-shade');
}

// Measure a single line after native smooth scrolling has settled. Avoid
// changing selections or inserting wrappers in indexed book text.
export function markPassage(range, offset) {
  clearCue();
  if (!moving() || readingPaused() || (!range && !Number.isFinite(offset))) return;
  const sequence = state.openSequence;
  const start = performance.now();
  let last, stable = 0;
  function locate(now) {
    if (!moving() || readingPaused() || sequence !== state.openSequence) return;
    const box = $('reader-viewport').getBoundingClientRect();
    let x = box.left+25, y = box.top+offset, width = box.width-50, height = 22;
    if (range) {
      if (!range.startContainer.isConnected) return;
      const doc = range.startContainer.ownerDocument;
      const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
      if (doc !== document && !frame) return;
      const rect = range.getClientRects()[0];
      if (!rect) return;
      y = rect.top+(frame?.top || 0);
      height = Math.min(64,Math.max(14,rect.height));
      if (!range.collapsed) {
        x = rect.left+(frame?.left || 0)-6;
        width = rect.width+12;
      }
    }
    const position = x+','+y;
    stable = last === position ? stable+1 : 0;
    last = position;
    if (stable<3 && now-start<850) {
      pending = requestAnimationFrame(locate);
      return;
    }
    const left = Math.max(box.left,x), top = Math.max(box.top,y);
    width = Math.min(x+width,box.right)-left;
    height = Math.min(y+height,box.bottom)-top;
    if (width<1 || height<1) return;
    draw({left:left+'px',top:top+'px',width:width+'px',height:height+'px'},
      [{opacity:0},{opacity:1,offset:.16},{opacity:.85,offset:.4},{opacity:0}],820);
  }
  pending = requestAnimationFrame(locate);
}
