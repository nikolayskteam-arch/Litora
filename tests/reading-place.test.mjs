import test from 'node:test';
import assert from 'node:assert/strict';
import { followReading } from '../src/reading-place.js';

test('large single-file EPUB tracks out-of-order chapters with bounded layout reads and discards old frames', t => {
  let scheduled, selected, resolved = 0, measured = 0;
  const mocks = {
    window:new EventTarget(), document:new EventTarget(),
    requestAnimationFrame(fn) { scheduled = fn; return 1; },
    cancelAnimationFrame() { scheduled = null; }
  };
  for (const [key, value] of Object.entries(mocks)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis,key);
    globalThis[key] = value;
    t.after(() => { if (saved) Object.defineProperty(globalThis,key,saved); else delete globalThis[key]; });
  }
  const section = { index:0, href:'chapter.xhtml' };
  const target = Object.assign(new EventTarget(), {
    scrollTop:0, clientHeight:600, scrollHeight:102400,
    getBoundingClientRect:() => ({top:0,bottom:600,left:0,width:800,height:600})
  });
  const view = {
    section, contents:{document:{step:100}},
    iframe:{ getBoundingClientRect:() => ({top:-target.scrollTop,bottom:target.scrollHeight-target.scrollTop,left:0,right:800}) }
  };
  const state = {
    ready:true, currentTocIndex:-1,
    rendition:{ manager:{views:{displayed:() => [view]}}, on() {}, off() {} },
    epub:{spine:{spineItems:[section]}},
    currentToc:Array.from({length:1024}, (_,i) => ({
      href:section.href + '#' + (1023-i), resource:section.href
    }))
  };
  const tracker = followReading({
    state, target, reader:{}, paused:() => false, select:i => { selected = i; },
    findAnchor(doc, fragment) {
      resolved++;
      return {
        getClientRects:() => [{}],
        getBoundingClientRect() { measured++; return {top:Number(fragment) * doc.step}; }
      };
    }
  });
  const scroll = y => {
    target.scrollTop = y;
    target.dispatchEvent(new Event('scroll'));
    scheduled();
  };
  scroll(0);
  assert.equal(selected,1022);
  assert.equal(resolved,1024);
  measured = 0;
  scroll(50000);
  assert.equal(selected,522);
  assert.equal(resolved,1024);
  assert.ok(measured <= 11, 'scroll should binary-search cached destinations');
  view.contents.document = {step:200};
  scroll(50000);
  assert.equal(selected,773);
  assert.equal(resolved,2048);
  tracker.destroy();
  target.dispatchEvent(new Event('scroll'));
  assert.equal(scheduled,null);
});
