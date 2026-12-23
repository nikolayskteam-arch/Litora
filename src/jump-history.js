// Each mounted book owns its stacks. Remember only deliberate jumps, and
// capture the actual departure point again on Back (the reader may scroll).
export function createJumpHistory(capture, restore, update) {
  const back = [], forward = [];
  let busy = false, generation = 0;
  function refresh() { update(!busy && !!back.length,!busy && !!forward.length); }
  function record(point) {
    if (!point) return;
    generation++;
    busy = false;
    back.push(point);
    if (back.length > 64) back.shift();
    forward.length = 0;
    refresh();
  }
  async function go(next = false) {
    const [from,to] = next ? [forward,back] : [back,forward];
    if (busy || !from.length) return;
    const here = capture();
    if (!here) return;
    const token = ++generation;
    busy = true;
    refresh();
    try {
      if (await restore(from.at(-1)) && token===generation) {
        from.pop();
        to.push(here);
      }
    } finally {
      if (token===generation) {
        busy = false;
        refresh();
      }
    }
  }
  function clear() {
    generation++;
    busy = false;
    back.length = forward.length = 0;
    refresh();
  }
  return {record,go,clear};
}
