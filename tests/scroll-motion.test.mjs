import test from 'node:test';
import assert from 'node:assert/strict';
import { createScrollMotion, handleWheel } from '../src/scroll-motion.js';

function setup() {
  let next;
  const target = { scrollTop:500, scrollHeight:2000, clientHeight:500,
    scrollBy({top}) { this.scrollTop = Math.min(1500,Math.max(0,Math.round(this.scrollTop + top))); } };
  const motion = createScrollMotion(cb => { next=cb; return 1; }, () => { next=null; });
  return { target, motion, step(time) { const frame=next; next=null; frame?.(time); } };
}
test('fractional wheel distance accumulates in both directions', () => {
  for (const speed of [.75,1,1.5,2]) for (const sign of [-1,1]) {
    const { target, motion } = setup();
    for (let i=0;i<8;i++) handleWheel({deltaY:sign,preventDefault(){}},target,false,{scrollSpeed:speed},null,motion);
    assert.equal(target.scrollTop,500+sign*speed*8);
  }
});
test('automatic scrolling retains subpixel distance at different refresh rates', () => {
  for (const hz of [60,120,144]) for (const speed of [20,60,240]) {
    const { target, motion } = setup();
    for (let i=0;i<2*hz;i++) motion.move(target,false,speed/hz);
    assert.equal(target.scrollTop,500+2*speed);
  }
});
test('smooth impulses accumulate, reverse immediately, survive rebase and cancel on reset', () => {
  const { target, motion, step } = setup();
  motion.move(target,false,90,true,0);
  step(40);
  assert.ok(target.scrollTop>500 && target.scrollTop<590);
  target.scrollTop+=100;
  motion.move(target,false,90,true,45);
  step(60); step(160);
  assert.equal(target.scrollTop,780);
  motion.move(target,false,100,true,200);
  step(230);
  const last = target.scrollTop;
  motion.move(target,false,-90,true,240);
  step(260);
  assert.ok(target.scrollTop<last);
  motion.reset();
  const stopped = target.scrollTop;
  step(400);
  assert.equal(target.scrollTop,stopped);
});
test('ignore browser zoom and already consumed or uncancellable input, reset clipped steps', () => {
  const { target, motion }=setup();
  for (const props of [{ctrlKey:true},{metaKey:true},{cancelable:false},{defaultPrevented:true}]) {
    handleWheel({deltaY:100,...props},target,false,{},null,motion);
  }
  assert.equal(target.scrollTop,500);
  motion.move(target,false,-600);
  motion.move(target,false,1);
  assert.equal(target.scrollTop,1);
});
