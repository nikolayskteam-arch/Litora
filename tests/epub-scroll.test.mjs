import test from 'node:test';
import assert from 'node:assert/strict';
import { attachEpubWheelForwarding, detachEpubWheelForwarding } from '../src/epub-scroll.js';

function fixture({ paginated = false, axis = 'vertical' } = {}) {
  const listeners = new Map();
  const doc = {
    addEventListener(type, handler, options) { listeners.set(type, { handler, options }); },
    removeEventListener(type, handler) {
      if (listeners.get(type)?.handler === handler) listeners.delete(type);
    }
  };
  const calls = [];
  const container = {
    clientWidth: 1000,
    clientHeight: 700,
    scrollBy(options) { calls.push(options); }
  };
  const rendition = { manager: { container, isPaginated: paginated, settings: { axis } } };
  const view = { contents: { document: doc } };
  return { listeners, calls, rendition, view, container, doc };
}

test('forwards wheel input from an EPUB iframe to the vertical scroll container', () => {
  const f = fixture();
  assert.equal(attachEpubWheelForwarding(f.rendition, f.view), true);
  const event = { deltaX: 0, deltaY: 120, deltaMode: 0, preventDefaultCalled: false, preventDefault() { this.preventDefaultCalled = true; } };
  f.listeners.get('wheel').handler(event);
  assert.deepEqual(f.calls, [{ left: 0, top: 120, behavior: 'instant' }]);
  assert.equal(event.preventDefaultCalled, true);
});

test('maps vertical wheel input to horizontal paginated movement', () => {
  const f = fixture({ paginated: true, axis: 'horizontal' });
  attachEpubWheelForwarding(f.rendition, f.view);
  f.listeners.get('wheel').handler({ deltaX: 0, deltaY: 90, deltaMode: 0, preventDefault() {} });
  assert.deepEqual(f.calls, [{ left: 90, behavior: 'instant' }]);
});

test('converts line and page wheel units', () => {
  const f = fixture();
  attachEpubWheelForwarding(f.rendition, f.view);
  f.listeners.get('wheel').handler({ deltaX: 0, deltaY: 3, deltaMode: 1, preventDefault() {} });
  f.listeners.get('wheel').handler({ deltaX: 0, deltaY: 1, deltaMode: 2, preventDefault() {} });
  assert.deepEqual(f.calls, [
    { left: 0, top: 48, behavior: 'instant' },
    { left: 0, top: 700, behavior: 'instant' }
  ]);
});

test('applies the configured scroll speed and pauses automatic scrolling on user input', () => {
  const f = fixture();
  attachEpubWheelForwarding(f.rendition, f.view, () => ({ scrollSpeed:1.5 }), () => { f.userScrolled = true; });
  f.listeners.get('wheel').handler({ deltaX:0, deltaY:80, deltaMode:0, preventDefault() {} });
  assert.deepEqual(f.calls, [{ left:0, top:120, behavior:'instant' }]);
  assert.equal(f.userScrolled, true);
});

test('does not attach duplicate handlers and can detach', () => {
  const f = fixture();
  assert.equal(attachEpubWheelForwarding(f.rendition, f.view), true);
  const first = f.listeners.get('wheel').handler;
  assert.equal(attachEpubWheelForwarding(f.rendition, f.view), true);
  assert.equal(f.listeners.get('wheel').handler, first);
  assert.equal(detachEpubWheelForwarding(f.view), true);
  assert.equal(f.listeners.has('wheel'), false);
  assert.equal(f.listeners.has('pointerdown'), false);
  assert.equal(f.listeners.has('touchstart'), false);
  assert.equal(detachEpubWheelForwarding(f.view), false);
});

test('pauses automatic scrolling on pointer and touch interaction inside an EPUB iframe', () => {
  const f = fixture();
  let pauses = 0;
  attachEpubWheelForwarding(f.rendition, f.view, () => ({}), () => { pauses += 1; });
  f.listeners.get('pointerdown').handler();
  f.listeners.get('touchstart').handler();
  assert.equal(pauses, 2);
});

test('uses horizontal wheel forwarding for paginated rendition flow', () => {
  const f = fixture({ paginated:false, axis:'vertical' });
  f.rendition.settings = { flow:'paginated' };
  attachEpubWheelForwarding(f.rendition, f.view);
  f.listeners.get('wheel').handler({ deltaX:0, deltaY:90, deltaMode:0, preventDefault() {} });
  assert.deepEqual(f.calls, [{ left:90, behavior:'instant' }]);
});

test('explicit continuous rendition flow overrides a stale paginated manager flag', () => {
  const f = fixture({ paginated:true, axis:'horizontal' });
  f.rendition.settings = { flow:'scrolled-continuous' };
  attachEpubWheelForwarding(f.rendition, f.view);
  f.listeners.get('wheel').handler({ deltaX:0, deltaY:90, deltaMode:0, preventDefault() {} });
  assert.deepEqual(f.calls, [{ left:0, top:90, behavior:'instant' }]);
});
