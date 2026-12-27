import { turnPage } from './cues.js';
import { displayEpub } from '../formats/epub-display.js';
import { waitForEpubLayout } from '../formats/epub-layout.js';
import { scrollBehavior } from './appearance.js';
import { toast } from './dom.js';
import { jumps } from './navigation.js';
import { getReaderScrollAxis, getReaderScrollTarget, manualInput, scrollReaderBy } from './scroll.js';
import { saveProgress } from './session.js';
import { readingPaused, state } from './state.js';

async function moveReaderPage(direction) {
  const { openSequence, rendition } = state;
  if (state.isPageMode) turnPage(direction);
  try {
    if (rendition && state.isPageMode) {
      await (direction > 0 ? rendition.next() : rendition.prev());
    } else {
      const target = getReaderScrollTarget();
      if (state.isPageMode) {
        const width = Math.max(1,target.clientWidth);
        const position = target.scrollLeft / width;
        const page = direction > 0 ? Math.floor(position) : Math.ceil(position);
        target.scrollTo({left:(page+direction)*width,behavior:scrollBehavior()});
      } else {
        scrollReaderBy(0, Math.max(1,target.clientHeight * .85) * direction);
      }
    }
    if (openSequence === state.openSequence) saveProgress();
  } catch (error) {
    if (openSequence !== state.openSequence || readingPaused()) return;
    console.warn('Reader page navigation failed',error);
    toast('Не удалось перелистнуть страницу');
  }
}

async function navigateReaderToEdge(edge) {
  const { rendition, epub, current, openSequence } = state;
  const behavior = scrollBehavior();
  const active = () => openSequence === state.openSequence && current === state.current &&
    rendition === state.rendition && epub === state.epub && state.ready && !readingPaused();
  if (rendition && epub) {
    return state.epubNavigationQueue.enqueue(async valid => {
      const live = () => valid() && active();
      if (!live()) return;
      const locations = epub.locations;
      const cfi = locations?.total > 0 ? locations.cfiFromPercentage?.(edge) : null;
      await displayEpub(rendition, cfi || (edge ? epub.spine?.last?.()?.href : undefined));
      if (!live()) return;
      if (!cfi && edge) {
        if (getReaderScrollAxis() === 'horizontal') {
          for (let page = 0; page < 1000; page++) {
            const location = await rendition.currentLocation?.();
            if (!live() || location?.atEnd) break;
            await rendition.next();
            if (!live()) return;
          }
        } else {
          const target = getReaderScrollTarget();
          target.scrollTo({ left:0, top:target.scrollHeight, behavior });
        }
      }
      await waitForEpubLayout();
      if (live()) saveProgress();
    });
  }
  const target = getReaderScrollTarget();
  const horizontal = getReaderScrollAxis() === 'horizontal';
  target.scrollTo({ left:horizontal && edge ? target.scrollWidth : 0, top:!horizontal && edge ? target.scrollHeight : 0, behavior });
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  if (active()) saveProgress();
}

export function handleReaderKey(event) {
  if (event.defaultPrevented) return;
  if (document.querySelector('dialog[open]') || readingPaused()) return;
  const target = event.target;
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
      ['ArrowLeft','ArrowRight'].includes(event.key) && state.ready &&
      !target?.closest?.('input,textarea,select,[contenteditable=true]')) {
    event.preventDefault();
    if (!event.repeat) void jumps.go(event.key==='ArrowRight');
    return;
  }
  const typing = target instanceof HTMLElement && target.isContentEditable;
  const nativeControl = target instanceof Element && target.closest(
    'button,a,input,textarea,select,summary,[role="button"],[role="link"],[role="menuitem"],[role="slider"]'
  );
  if (typing || nativeControl || event.ctrlKey || event.metaKey || event.altKey || !state.ready || !state.current) return;
  if (event.key === 'Escape' && document.fullscreenElement) document.exitFullscreen();
  const horizontal = getReaderScrollAxis() === 'horizontal';
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault();
    manualInput();
    const delta = event.key === 'ArrowDown' ? 64 : -64;
    scrollReaderBy(horizontal ? delta : 0, horizontal ? 0 : delta);
    saveProgress();
    return;
  }
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    if (state.isPageMode || ['pdf','cbz'].includes(state.currentFormat)) {
      event.preventDefault();
      manualInput();
      void moveReaderPage(event.key === 'ArrowRight' ? 1 : -1);
    }
    return;
  }
  if (event.key === 'PageDown' || event.key === 'PageUp' || event.key === ' ' || event.code === 'Space') {
    event.preventDefault();
    manualInput();
    void moveReaderPage(event.key === 'PageUp' || event.shiftKey ? -1 : 1);
    return;
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    manualInput();
    void navigateReaderToEdge(event.key === 'Home' ? 0 : 1).catch(error => {
      console.warn('Reader edge navigation failed', error);
      toast('Не удалось перейти к границе книги');
    });
  }
}
