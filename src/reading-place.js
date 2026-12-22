// Follow the first lines of the viewport, not a document-wide percentage.
// A single EPUB spine document can contain several distinct TOC destinations.
function lastBefore(items, passed) {
  let lo=0, hi=items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (passed(items[mid])) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function visibleViews(rendition) {
  return (rendition?.manager?.views?.displayed() || []).filter(v => v.iframe && v.contents?.document);
}

function chapterAtLine(state, bounds, views, markers, sections, findAnchor) {
  const horizontal = state.isPageMode;
  const edge = horizontal ? 'left' : 'top';
  const line = bounds[edge] + (horizontal ? 90 : Math.min(115, bounds.height * .18));
  if (!state.rendition) {
    if (!markers.length) return -1;
    const i = lastBefore(markers, el => el.getBoundingClientRect()[edge] <= line);
    return Math.max(0,i);
  }
  const view = views.find(v => {
    const r = v.iframe.getBoundingClientRect();
    return r[edge] <= line && r[horizontal ? 'right' : 'bottom'] > line;
  });
  if (!view) return -1;
  const origin = view.iframe.getBoundingClientRect()[edge];
  const group = sections.get(view.section.index);
  let index = group?.previous ?? -1;
  let nearest = -Infinity;
  for (const entry of group?.entries || []) {
    const node = entry.fragment && findAnchor(view.contents.document, entry.fragment);
    if (entry.fragment && !node) continue;
    const coordinate = origin + (node ? node.getBoundingClientRect()[edge] : 0);
    if (coordinate <= line && coordinate >= nearest) {
      nearest = coordinate;
      index = entry.index;
    }
  }
  return index < 0 ? group?.entries[0]?.index ?? -1 : index;
}

function textPoint(doc, x, y) {
  const range = doc.caretRangeFromPoint?.(x, y);
  if (!range || range.startContainer.nodeType !== 3 || !range.startContainer.data.trim()) return null;
  const rect = range.getBoundingClientRect();
  if (!rect.height || rect.bottom < y - 45 || rect.top > y + 45) return null;
  return {range, rect};
}

function remember(state, bounds, views, markers) {
  if (state.pdf || state.currentFormat === 'cbz') {
    const index = Math.max(0,lastBefore(markers, node => node.getBoundingClientRect().top <= bounds.top + 1));
    const page = markers[index];
    if (!page) return null;
    const rect = page.getBoundingClientRect();
    return {page, fraction:(bounds.top-rect.top)/Math.max(1,rect.height)};
  }
  // Prefer a complete line near the top. Try a second line for blank margins.
  for (const dy of [40,82,135,205]) {
    const x = bounds.left + bounds.width * (state.isPageMode ? .25 : .42);
    const y = bounds.top + dy;
    const view = views.find(v => {
      const r = v.iframe.getBoundingClientRect();
      return y >= r.top && y < r.bottom && x >= r.left && x < r.right;
    });
    if (state.rendition && !view) continue;
    const frame = view?.iframe.getBoundingClientRect() || {top:0,left:0};
    const point = textPoint(view?.contents.document || document, x-frame.left, y-frame.top);
    if (!point) continue;
    const {range, rect} = point;
    if (!view && !document.getElementById('reader').contains(range.startContainer)) continue;
    const offset = frame.top + rect.top - bounds.top;
    if (offset < -1) continue;
    // The old iframe is destroyed on resize. Keep a portable text position.
    if (view) return {offset, cfi:view.contents.cfiFromRange(range), section:view.section.index};
    return {offset, range};
  }
  return null;
}

function align(place, state, target) {
  const bounds = target.getBoundingClientRect();
  let rect, frame = {top:0,left:0};
  if (place.page) {
    rect = place.page.getBoundingClientRect();
    const dy = rect.top + place.fraction * rect.height - bounds.top;
    if (Math.abs(dy) > .75) target.scrollBy({top:dy,behavior:'instant'});
    return true;
  }
  let range = place.range;
  if (place.cfi) {
    const view = visibleViews(state.rendition).find(v => v.section.index === place.section);
    if (!view) return false;
    frame = view.iframe.getBoundingClientRect();
    range = view.contents.range(place.cfi);
  }
  if (!range?.startContainer.isConnected) return false;
  rect = range.getBoundingClientRect();
  if (!rect.height) return false;
  if (state.isPageMode) {
    const x = rect.left + frame.left - bounds.left;
    if (x < 0 || x >= bounds.width) {
      const step = state.rendition?.manager.layout?.delta || target.clientWidth;
      target.scrollBy({left:Math.floor(x / step)*step,behavior:'instant'});
    }
  } else {
    const dy = rect.top + frame.top - bounds.top - place.offset;
    if (Math.abs(dy) > .75) target.scrollBy({top:dy,behavior:'instant'});
  }
  return true;
}

export function followReading({ state, target, reader, paused, select, findAnchor }) {
  const controller = new AbortController();
  const options = {signal:controller.signal,passive:true};
  const toc = state.currentToc;
  const surface = () => state.rendition ? target : (state.isPageMode ? reader : reader.parentElement);
  const markers = state.pdf ? [...reader.querySelectorAll('.pdf-page')]
    : state.currentFormat === 'cbz' ? [...reader.querySelectorAll('.comic-page-shell')]
    : toc.map(item => item.element).filter(Boolean);
  const sections = new Map();
  if (state.rendition) {
    const entries = new Map();
    toc.forEach((item,index) => {
      if (!entries.has(item.resource)) entries.set(item.resource, []);
      entries.get(item.resource).push({index,fragment:item.href.split('#').slice(1).join('#')});
    });
    let previous = -1;
    for (const section of state.epub.spine.spineItems) {
      const group = entries.get(section.href) || [];
      sections.set(section.index,{previous,entries:group});
      if (group.length) previous = group.at(-1).index;
    }
  }
  let place, pending, frame, captureTimer, until, settled;
  const ready = () => state.ready && !paused() && !state.pendingTocNavigation && !controller.signal.aborted;
  function capture() {
    if (!ready() || pending) return;
    try {
      place = remember(state,surface().getBoundingClientRect(),visibleViews(state.rendition),markers);
    } catch { place = null; } // A spine view may already have been detached.
  }
  function update() {
    frame = 0;
    if (!ready()) { pending = null; return; }
    if (pending) {
      let found = false;
      try { found = align(pending,state,surface()); } catch { /* Wait for the replacement frame. */ }
      if (!found) settled = 0;
      else if (!settled) settled = performance.now();
      if (performance.now() < until && (!settled || performance.now()-settled < 180)) {
        schedule();
        return;
      }
      pending = null;
    }
    const index = chapterAtLine(state,surface().getBoundingClientRect(),visibleViews(state.rendition),markers,sections,findAnchor);
    if (index >= 0) select(index);
    // Keep scroll work small, even for long books and automatic scrolling.
    if (!captureTimer) {
      capture();
      captureTimer = setTimeout(() => { captureTimer=0; capture(); }, 65);
    }
  }
  function schedule() {
    if (!frame && !controller.signal.aborted) frame = requestAnimationFrame(update);
  }
  function resize() {
    if (!ready() || !place || state.autoScrollActive) return;
    pending = place;
    settled = 0;
    until = performance.now() + 1800;
    schedule();
  }
  function cancel() {
    pending = null;
    schedule();
  }
  if (state.rendition) target.addEventListener('scroll',schedule,options);
  else {
    reader.addEventListener('scroll',schedule,options);
    reader.parentElement.addEventListener('scroll',schedule,options);
  }
  window.addEventListener('resize',resize,{...options,capture:true});
  document.addEventListener('fullscreenchange',resize,options);
  state.rendition?.on('relocated',schedule);
  state.rendition?.on('rendered',schedule);
  capture();
  schedule();
  return {capture, cancel, schedule, destroy() {
    controller.abort();
    state.rendition?.off('relocated',schedule);
    state.rendition?.off('rendered',schedule);
    clearTimeout(captureTimer);
    cancelAnimationFrame(frame);
  }};
}
