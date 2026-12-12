// Keep the unconsumed distance, rather than a fixed absolute scrollTop.
// epub.js may insert or retire a chapter between any two animation frames.
export function createScrollMotion(request = cb => requestAnimationFrame(cb), cancel = id => cancelAnimationFrame(id)) {
  let target, horizontal, frame = null, pending = 0, remainder = 0, last = 0, until = 0;
  function reset() {
    if (frame !== null) cancel(frame);
    frame = null;
    target = null;
    pending = remainder = 0;
  }
  function apply(delta) {
    const pos = horizontal ? 'scrollLeft' : 'scrollTop';
    const start = target[pos];
    const distance = delta + remainder;
    const pixels = Math.sign(distance) * Math.round(Math.abs(distance));
    if (pixels) target.scrollBy(horizontal ? { left:pixels, behavior:'instant' }
      : { left:0, top:pixels, behavior:'instant' });
    const moved = target[pos] - start;
    // Do not carry clipped steps at a boundary into the opposite direction.
    remainder = Number.isFinite(moved) && (!pixels || moved) && Math.abs(distance - moved) < 1
      ? distance - moved : 0;
    if (remainder && !pixels) {
      const max = horizontal ? target.scrollWidth - target.clientWidth : target.scrollHeight - target.clientHeight;
      if ((start <= 0 && distance < 0) || (start >= max && distance > 0)) remainder = 0;
    }
  }
  function tick(now) {
    frame = null;
    if (!target || target.isConnected === false) return reset();
    const fraction = Math.max(0, Math.min(1, (now - last) / Math.max(1, until - last)));
    const step = pending * (1 - (1 - fraction) ** 2);
    pending -= step;
    last = Math.max(last, now);
    apply(step);
    if (pending) frame = request(tick);
  }
  function move(element, axis, distance, smooth = false, now = performance.now()) {
    if (element !== target || axis !== horizontal || (frame !== null && (!smooth || distance * pending < 0))) reset();
    target = element;
    horizontal = axis;
    if (!smooth) return apply(distance);
    pending += distance;
    until = now + 110;
    if (frame === null) {
      last = now;
      frame = request(tick);
    }
  }
  return { move, reset };
}

export function handleWheel(event, target, horizontal, settings, onManual, motion) {
  if (!target || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ?
    Math.max(1, horizontal ? target.clientWidth : target.clientHeight) : 1;
  const dx = Number(event.deltaX) || 0, dy = Number(event.deltaY) || 0;
  const delta = horizontal && Math.abs(dx) > Math.abs(dy) ? dx : dy;
  if (!delta || onManual?.(event) === false) return;
  if (event.cancelable === false) { motion.reset(); return; }
  event.preventDefault();
  const speed = Number(settings.scrollSpeed);
  const factor = Number.isFinite(speed) ? Math.min(3, Math.max(.25, speed)) : 1;
  motion.move(target, horizontal, delta * unit * factor, Boolean(settings.smoothScrolling));
}
