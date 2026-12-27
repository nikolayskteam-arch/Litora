// Decorative effects never own the next application state. Cancelling one
// immediately exposes the final layout, including during another navigation.
const active = new Map();
export const level = () => document.body.dataset.motion || 'off';
export const moving = () => ['standard','expressive'].includes(level());

export function stopEffect(node) {
  const running = active.get(node);
  if (running) {
    running.animation.cancel();
    running.finish();
  }
}

export function setMotion(preference, reduced) {
  const mode = reduced ? 'off' : preference || 'standard';
  if (document.body.dataset.motion === mode) return;
  for (const node of active.keys()) stopEffect(node);
  document.body.dataset.motion = mode;
}

export function play(node, frames, duration, { delay=0, cleanup, easing='cubic-bezier(.2,.8,.25,1)' } = {}) {
  stopEffect(node);
  if (!node?.animate || level() === 'off') {
    cleanup?.();
    return;
  }
  const short = level() === 'minimal';
  const animation = node.animate(frames, {
    duration:short ? Math.min(duration,120) : duration,
    delay:short ? 0 : delay, easing, fill:'backwards'
  });
  const finish = () => {
    if (active.get(node)?.animation !== animation) return;
    active.delete(node);
    cleanup?.();
  };
  active.set(node,{ animation, finish });
  animation.onfinish = animation.oncancel = finish;
}

export function reveal(node, { x=0, y=0, duration=170, delay=0, from=.25 } = {}) {
  if (!node || level() === 'off') return;
  const start = { opacity:from };
  if (moving() && (x || y)) start.transform = 'translate('+x+'px,'+y+'px)';
  play(node,[start,{opacity:1,transform:'none'}],duration,{delay});
}
