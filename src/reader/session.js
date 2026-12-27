import { getEpubProgress } from '../epub-progress.js';
import { recordReading } from '../reading-stats.js';
import { createSaveQueue } from '../save-queue.js';
import { $, toast } from './dom.js';
import { updateProgress } from './panels.js';
import { readingPaused, state } from './state.js';

const saves = createSaveQueue(payload => window.litora.saveState(payload), () => state);

function cancelSaveTimers() {
  clearTimeout(state.saveTimer);
  clearTimeout(state.saveMaxTimer);
  state.saveTimer = state.saveMaxTimer = null;
}

export function resetPendingSaves(generation) {
  saves.reset();
  state.generation = generation;
  state.ready = false;
  cancelSaveTimers();
}

export function forgetPendingSave(id) {
  saves.forget(id);
}

export function flushState(book = state.current) {
  cancelSaveTimers();
  if (!state.initialized) return Promise.resolve(true);
  return saves.flush(book);
}

export function persistState() {
  if (!state.initialized) return;
  saves.mark(state.current);
  if (!state.saveMaxTimer) {
    state.saveMaxTimer = setTimeout(() => {
      state.saveMaxTimer = null;
      flushState().catch(err => { console.error(err); toast(err.message || 'Не удалось сохранить библиотеку'); });
    }, 8000);
  }
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    flushState().catch(err => { console.error(err); toast(err.message || 'Не удалось сохранить библиотеку'); });
  }, 300);
}

function pageAnchor(count, elementAt) {
  const container = $('reader-viewport');
  const top = container.getBoundingClientRect().top;
  let low = 1, high = count;
  while (low < high) {
    const mid = Math.floor((low+high)/2);
    if (elementAt(mid).getBoundingClientRect().bottom <= top) low = mid+1;
    else high = mid;
  }
  const rect = elementAt(low).getBoundingClientRect();
  return { page:low, fraction:(top - rect.top) / Math.max(1,rect.height) };
}

export function restoreReaderPosition(record) {
  const viewport = $('reader-viewport');
  const anchor = state.pdf ? record.pdfAnchor : record.cbzAnchor;
  const savedPage = state.pdf ? state.pdfPageStates.get(anchor?.page)?.wrapper
    : state.comicPages?.[anchor?.page - 1]?.shell;
  if (savedPage) {
    const rect = savedPage.getBoundingClientRect();
    const delta = rect.top - viewport.getBoundingClientRect().top + rect.height * anchor.fraction;
    viewport.scrollBy({top:delta, behavior:'instant'});
    return;
  }
  if (state.isPageMode) {
    const reader = $('reader');
    const max = Math.max(0, reader.scrollWidth - reader.clientWidth);
    reader.scrollTo({ left: record.progress > 0 ? record.progress * max : Math.min(record.position || 0, max), behavior: 'instant' });
  } else {
    const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    viewport.scrollTo({ top: record.progress > 0 ? record.progress * max : Math.min(record.position || 0, max), behavior: 'instant' });
  }
}

export function saveProgress() {
  if (readingPaused() || !state.ready || !state.current) return;
  if (state.rendition) {
    try {
      const location = state.rendition.currentLocation();
      if (location?.start?.cfi) state.current.cfi = location.start.cfi;
      const progress = getEpubProgress(location, state.epub);
      if (Number.isFinite(progress)) state.current.progress = progress;
    } catch {}
  } else if (state.isPageMode) {
    const reader = $('reader');
    const max = Math.max(1, reader.scrollWidth - reader.clientWidth);
    state.current.position = reader.scrollLeft;
    state.current.progress = Math.max(0, Math.min(1, reader.scrollLeft / max));
  } else {
    const viewport = $('reader-viewport');
    const max = Math.max(1,viewport.scrollHeight - viewport.clientHeight);
    if (state.pdf) state.current.pdfAnchor = pageAnchor(state.pdf.numPages,n=>state.pdfPageStates.get(n).wrapper);
    state.current.position = viewport.scrollTop;
    state.current.progress = Math.max(0,Math.min(1,viewport.scrollTop/max));
    if (state.comicPages) {
      // Lazy image dimensions change the total pixel height. Use page units
      // for both the displayed percentage and the progress slider.
      const pages = state.comicPages;
      const anchor = pageAnchor(pages.length,n=>pages[n-1].shell);
      state.current.cbzAnchor = anchor;
      const position = (anchor.page - 1 + Math.max(0,anchor.fraction)) / pages.length;
      state.current.progress = viewport.scrollTop >= max - 1 && viewport.scrollTop > 0 ? 1 : position;
    }
  }
  state.current.lastRead = Date.now();
  updateProgress();
  persistState();
}

export function resetReadingClock(now = Date.now()) {
  state.lastTick = document.hasFocus() && !document.hidden ? now : null;
}

export function tickReadingTime(wasFocused = false) {
  const start = state.lastTick;
  const now = Date.now();
  resetReadingClock(now);
  if (start === null || (!wasFocused && state.lastTick === null) || readingPaused() ||
      !state.ready || !state.current || document.querySelector('dialog[open]')) return;
  const elapsed = recordReading(state.current,start,now);
  if (elapsed > 0) {
    updateProgress();
    persistState();
  }
}

let progressFrame = null;

function updateHtmlScrollProgress() {
  if (!state.ready || state.epub || progressFrame !== null) return;
  progressFrame = requestAnimationFrame(() => {
    progressFrame = null;
    if (state.ready && !state.epub) saveProgress();
  });
}

export function bindProgressTracking() {
  $('reader-viewport').addEventListener('scroll', updateHtmlScrollProgress, { passive:true });
  $('reader').addEventListener('scroll', updateHtmlScrollProgress, { passive:true });
}
