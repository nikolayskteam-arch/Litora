import { watchReadingInput } from './immersion.js';
import { resolveEpubLink } from '../epub-navigation.js';
import { displayEpubPositionNow, displayEpubTocTarget } from '../formats/epub-display.js';
import { createJumpHistory } from '../jump-history.js';
import { scrollBehavior } from './appearance.js';
import { columnLayout } from './columns.js';
import { $, toast } from './dom.js';
import { clearCue, markPassage } from './cues.js';
import { transitionChapter } from './chapter-transition.js';
import { selectChapter } from './panels.js';
import { getReaderScrollTarget, manualInput, stopAutoScroll, wheelMotion } from './scroll.js';
import { clearEpubSelection } from './selection.js';
import { readingPaused, state } from './state.js';

export async function displayEpubPosition(rendition, cfi, options = {}) {
  stopAutoScroll();
  const book = rendition?.book;
  const queue = state.epubNavigationQueue;
  if (!queue || !rendition || !book) throw new Error('Книга EPUB уже закрыта');
  const align = options?.align === 'start' ? 'start' : 'center';
  const result = await queue.enqueue(async isCurrent => {
    const stillCurrent = () => isCurrent() && rendition === state.rendition && book === state.epub;
    if (!stillCurrent()) return undefined;
    return displayEpubPositionNow(rendition, cfi, stillCurrent, { align });
  });
  return result?.superseded ? undefined : result;
}

export function scrollToBookTarget(target, origin, align, instant=false) {
  const surface = getReaderScrollTarget();
  const horizontal = state.isPageMode;
  const edge = horizontal ? 'left' : 'top';
  const start = horizontal ? surface.scrollLeft : surface.scrollTop;
  const size = horizontal ? surface.clientWidth : surface.clientHeight;
  const maximum = Math.max(0,(horizontal ? surface.scrollWidth : surface.scrollHeight) - size);
  const inset = align === 'center' ? Math.max(24,size/3) : 18;
  const offset = target.getBoundingClientRect()[edge] - surface.getBoundingClientRect()[edge];
  const destination = horizontal ? columnLayout(surface).start(start+offset) : start+offset-inset;
  const position = Math.min(maximum,Math.max(0,destination));
  const distance = Math.abs(position - start);
  // A repeated click or a destination clamped at the end of the book must
  // neither add an empty step nor clear the Forward stack.
  if (distance > .75) jumps.record(origin);
  wheelMotion.reset();
  const behavior = instant || distance > 3 * size ? 'instant' : scrollBehavior();
  surface.scrollTo({[edge]:position,behavior});
}

export function captureJump() {
  if (!state.ready || readingPaused() || !state.tracker) return null;
  const target = getReaderScrollTarget();
  const anchor = state.tracker.snapshot();
  const cfi = anchor?.cfi || state.currentLocation?.start?.cfi || state.current?.cfi;
  if (state.rendition && !cfi) return null;
  const point = {anchor,cfi,top:target.scrollTop,left:target.scrollLeft};
  if (state.isPageMode && !state.rendition) {
    point.width = target.clientWidth;
    point.height = target.clientHeight;
    point.extent = target.scrollWidth;
  }
  return point;
}

export function recordEpubJump(origin) {
  if (!origin) return;
  const before = origin.anchor;
  const after = state.tracker?.snapshot();
  if (before?.cfi && before.cfi === after?.cfi && Math.abs(before.offset - after.offset) < 1) return;
  jumps.record(origin);
}

async function restoreJump(point) {
  const sequence = state.openSequence;
  if (!manualInput()) return false;
  state.pdfJump = null;
  try {
    if (state.rendition) {
      const result = await displayEpubPosition(state.rendition,point.cfi,{align:'start'});
      if (result === undefined || sequence!==state.openSequence || readingPaused()) return false;
    }
    const target = getReaderScrollTarget();
    // CSS columns include a gap. Rounding the distance to a multiple of
    // clientWidth drifts after a long jump, even when layout never changed.
    const sameColumns = state.isPageMode && !state.rendition && point.width === target.clientWidth &&
      point.height === target.clientHeight && point.extent === target.scrollWidth;
    if (sameColumns || (!state.tracker.restore(point.anchor) && !state.rendition)) {
      target.scrollTo({top:point.top,left:point.left,behavior:'instant'});
    }
    state.tracker.cancel();
    markPassage(point.anchor?.range,point.anchor?.offset);
    return true;
  } catch {
    if (sequence===state.openSequence) toast('Не удалось вернуться к этому месту');
    return false;
  }
}

export const jumps = createJumpHistory(captureJump,restoreJump,(back,forward)=>{
  $('jump-back').disabled = !back;
  $('jump-forward').disabled = !forward;
});

function historyMouse(event) {
  if (![3,4].includes(event.button) || !state.ready || readingPaused() || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  if (event.type === 'mouseup') void jumps.go(event.button===4);
}

function listenHistoryMouse(doc) {
  for (const type of ['mousedown','mouseup','auxclick']) doc.addEventListener(type,historyMouse,true);
}

export function attachBookLinks(view,sequence) {
  const doc = view.contents?.document;
  if (!doc) return;
  listenHistoryMouse(doc);
  watchReadingInput(doc);
  doc.addEventListener('selectionchange', () => {
    if (state.pendingEpubSelection === doc && doc.getSelection()?.isCollapsed) clearEpubSelection();
  });
  // Handle spine links before epub.js can also navigate via its onclick.
  doc.addEventListener('click', event => {
    if (sequence!==state.openSequence || !state.ready || readingPaused()) return;
    const href = event.target.closest?.('a[href]')?.getAttribute('href');
    if (!href) return;
    const target = resolveEpubLink(state.epub,view.section,href);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    void openTocItem(null,target);
  },true);
}

export async function openTocItem(index, link = null) {
  const origin = state.pendingTocNavigation?.origin ?? captureJump();
  state.tracker?.cancel();
  const item = link ? {href:link} : state.currentToc?.[index];
  if (!item) return;
  clearCue({keepChapter:true});
  stopAutoScroll();
  clearEpubSelection();
  state.pdfJump = null;
  console.info('Litora: TOC click received', {
    index, format: state.currentFormat, href: item.href,
    renditionReady: Boolean(state.rendition)
  });
  let tocNavigationId = null;

  try {
    // The TOC is published as soon as NCX/NAV is ready, which can be before
    // epub.js has finished preparing archive resources and creating a rendition.
    // Preserve the click and run it as soon as the reader is ready.
    if (state.currentFormat === 'epub' && (!state.rendition || state.resolveEpubRenditionReady)) {
      const renditionReady = state.epubRenditionReady;
      if (!renditionReady) return;
      tocNavigationId = ++state.tocNavigationSequence;
      state.pendingTocNavigation = { id: tocNavigationId, index, origin };
      const ready = await renditionReady;
      if (
        !ready ||
        state.pendingTocNavigation?.id !== tocNavigationId ||
        renditionReady !== state.epubRenditionReady ||
        (!link && state.currentToc?.[index] !== item) ||
        !state.rendition ||
        !state.epub
      ) return;
    }

    // EPUB navigation is handled by epub.js because each chapter may live in
    // its own XHTML document inside the book archive.
    if (state.rendition && state.epub) {
      const queue = state.epubNavigationQueue;
      if (tocNavigationId === null) {
        tocNavigationId = ++state.tocNavigationSequence;
        state.pendingTocNavigation = { id: tocNavigationId, index, origin };
      }
      queue.invalidate();
      await transitionChapter(() => queue.enqueue(async isCurrent => {
        console.info('Litora: TOC task started', { index, href: item.href });
        const rendition = state.rendition;
        const book = state.epub;
        const href = String(item.href || '').trim();
        if (!href) throw new Error(`В записи оглавления нет ссылки: ${item.label || index + 1}`);
        const stillCurrent = () => isCurrent() && rendition === state.rendition && book === state.epub;
        const positioned = await displayEpubTocTarget(book, rendition, href, state.currentLocation?.start?.href || '', stillCurrent, Boolean(link));
        console.info('Litora: EPUB target display result', { index, positioned, stillCurrent: stillCurrent() });
        if (!positioned || !stillCurrent() || (!link && state.currentToc?.[index] !== item)) return;
        recordEpubJump(origin);
        if (!link) selectChapter(index);
        console.info('Litora: TOC task completed', { index, href: item.href });
      }));
      return;
    }

    // HTML/FB2/TXT documents are rendered into one scrollable reader surface.
    // Calculate the target offset explicitly instead of relying on
    // scrollIntoView, which can choose the wrong scrolling ancestor in Electron.
    let target = item.element || null;
    if (state.currentFormat === 'pdf' && item.page) {
      target = state.pdfPageStates.get(item.page)?.wrapper;
    } else if (state.currentFormat === 'cbz' && item.index != null) {
      target = state.comicPages?.[item.index]?.shell || null;
    } else if (item.index != null) {
      target = $('reader').querySelectorAll('.chapter')[item.index] || null;
    }

    if (!target) {
      console.warn('Litora: TOC target was not found', { index, item, format: state.currentFormat });
      toast('Не удалось найти эту главу в тексте книги');
      return;
    }

    await transitionChapter(instant => {
      if (!target.isConnected || state.currentToc?.[index] !== item) return;
      state.tracker?.cancel();
      scrollToBookTarget(target,origin,'start',instant);
      selectChapter(index);
      state.tracker?.capture();
    });
  } catch (err) {
    if (tocNavigationId !== null && state.pendingTocNavigation?.id !== tocNavigationId) return;
    console.error('Litora: TOC navigation failed', { index, item, format: state.currentFormat }, err);
    const detail = String(err?.message || err || 'неизвестная ошибка').replace(/\s+/g, ' ').slice(0, 72);
    toast(`Переход не выполнен: ${detail}`);
  } finally {
    if (tocNavigationId !== null && state.pendingTocNavigation?.id === tocNavigationId) {
      state.pendingTocNavigation = null;
      state.tracker?.cancel();
    }
  }
}

export function bindNavigation() {
  $('jump-back').onclick = () => jumps.go();
  $('jump-forward').onclick = () => jumps.go(true);
  listenHistoryMouse(document);
  $('reader').addEventListener('click', event => {
    const a = event.target.closest('a[href^="#"]');
    if (!a) return;
    event.preventDefault();
    let id = a.getAttribute('href').slice(1);
    try { id = decodeURIComponent(id); } catch {}
    const target = id && ($('reader').querySelector('#' + CSS.escape(id)) ||
      $('reader').querySelector('a[name="' + CSS.escape(id) + '"]'));
    if (!target || !manualInput()) return;
    const origin = captureJump();
    clearCue();
    void transitionChapter(() => {
      if (!target.isConnected) return;
      state.tracker?.cancel();
      if (state.isPageMode) return scrollToBookTarget(target,origin,'start',true);
      target.scrollIntoView({ block:'start', inline:'start', behavior:'instant' });
      const surface = getReaderScrollTarget();
      if (origin && (origin.top !== surface.scrollTop || origin.left !== surface.scrollLeft)) jumps.record(origin);
    });
  });
}
