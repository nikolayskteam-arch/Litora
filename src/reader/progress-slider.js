import { computeEpubSectionProgressTarget } from '../epub-navigation.js';
import { displayEpub } from '../formats/epub-display.js';
import { waitForEpubLayout, waitForEpubManagerQueue } from '../formats/epub-layout.js';
import { scrollBehavior } from './appearance.js';
import { $, toast } from './dom.js';
import { getReaderScrollAxis, stopAutoScroll } from './scroll.js';
import { saveProgress } from './session.js';
import { readingPaused, state } from './state.js';

async function seekReaderToProgress(progress) {
  state.tracker?.cancel();
  if (!state.ready || !state.current) return;
  stopAutoScroll();
  const sequence = state.openSequence;
  const book = state.current;
  const rendition = state.rendition;
  const epub = state.epub;
  const isCurrent = () => state.openSequence === sequence && state.current === book &&
    state.rendition === rendition && state.epub === epub && state.ready && !readingPaused();
  const value = Math.max(0, Math.min(1, Number(progress) || 0));
  const perform = async (queueIsCurrent = () => true) => {
    const current = () => isCurrent() && queueIsCurrent();
    if (!current()) return { superseded:true };
    const behavior = scrollBehavior();
    if (rendition && epub) {
      const locations = epub.locations;
      const cfi = state.epubIndexReady && locations?.total > 0 &&
        typeof locations.cfiFromPercentage === 'function' ? locations.cfiFromPercentage(value) : null;
      if (cfi) {
        await displayEpub(rendition, cfi);
      } else if (value <= 0) {
        await displayEpub(rendition);
      } else {
        const count = Number(epub.spine?.length) || 0;
        const index = Math.min(Math.max(0, count - 1), Math.floor(value * count));
        const section = epub.spine?.get?.(index);
        if (section?.href) {
          await displayEpub(rendition, section.href);
          if (!current()) return { superseded:true };
          const manager = rendition.manager;
          await waitForEpubManagerQueue(manager, current);
          if (!current()) return { superseded:true };
          await waitForEpubLayout();
          if (!current()) return { superseded:true };
          const withinSection = Math.max(0, Math.min(1, value * count - index));
          const target = manager?.container;
          if (!target) return { superseded:true };
          if (getReaderScrollAxis() === 'horizontal') {
            const location = await rendition.currentLocation?.();
            if (!current()) return { superseded:true };
            const totalPages = Math.max(1, Number(location?.start?.displayed?.total) || 1);
            const targetPage = Math.min(totalPages - 1, Math.floor(withinSection * totalPages));
            for (let page = 0; page < targetPage; page += 1) {
              if (!current()) return { superseded:true };
              await rendition.next();
              if (!current()) return { superseded:true };
            }
          } else {
            const view = manager.views?.all?.().find(item => item.section?.index === index);
            const element = view?.element;
            // Keep display()'s position if a multi-section view isn't laid out yet.
            if (count === 1 || element?.offsetHeight) {
              const sectionTop = element?.getBoundingClientRect
                ? target.scrollTop + element.getBoundingClientRect().top - target.getBoundingClientRect().top
                : element?.offsetTop || 0;
              const top = computeEpubSectionProgressTarget({
                progress:withinSection, sectionTop,
                sectionHeight:element?.offsetHeight || target.scrollHeight,
                scrollHeight:target.scrollHeight,
                clientHeight:target.clientHeight
              });
              target.scrollTo({ top, behavior });
            }
          }
        }
      }
      if (!current()) return { superseded:true };
      await waitForEpubLayout();
      if (!current()) return { superseded:true };
    } else {
      const target = state.isPageMode ? $('reader') : $('reader-viewport');
      const horizontal = state.isPageMode;
      const maximum = horizontal ? Math.max(0, target.scrollWidth - target.clientWidth) : Math.max(0, target.scrollHeight - target.clientHeight);
      let top = horizontal ? target.scrollTop : maximum * value;
      if (state.comicPages && value > 0 && value < 1) {
        const offset = value * state.comicPages.length;
        const index = Math.floor(offset);
        const rect = state.comicPages[index].shell.getBoundingClientRect();
        top = target.scrollTop + rect.top - target.getBoundingClientRect().top + (offset-index)*rect.height;
      }
      target.scrollTo({
        left:horizontal ? maximum * value : target.scrollLeft,
        top,
        behavior
      });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!current()) return { superseded:true };
    }
    if (!current()) return { superseded:true };
    saveProgress();
    return true;
  };

  if (rendition && epub) {
    const result = await state.epubNavigationQueue.enqueue(isQueueCurrent => perform(isQueueCurrent));
    if (result?.superseded || !isCurrent()) return;
    return;
  }
  await perform();
}

function progressFromPointer(event) {
  const rect = $('progress-track').getBoundingClientRect();
  return rect.width > 0 ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0;
}

function updateProgressSeekPreview(event) {
  const value = progressFromPointer(event);
  state.progressSeekValue = value;
  const track = $('progress-track');
  track.style.setProperty('--seek-preview', `${value * 100}%`);
  track.classList.add('seeking');
}

export function finishProgressSeek(event, commit = true) {
  if (state.progressSeekPointer !== event.pointerId) return;
  if (commit) updateProgressSeekPreview(event);
  const value = state.progressSeekValue;
  state.progressSeekPointer = null;
  $('progress-track').classList.remove('seeking');
  try { $('progress-track').releasePointerCapture(event.pointerId); } catch {}
  if (commit) void seekReaderToProgress(value).catch(error => {
    console.warn('Progress seek failed', error);
    toast('Не удалось перейти к выбранному месту');
  });
}

export function bindProgressSlider() {
  $('progress-track').addEventListener('pointerdown', event => {
    if (!state.ready || !state.current || event.button !== 0) return;
    if (state.autoScrollActive) stopAutoScroll();
    event.preventDefault();
    state.progressSeekPointer = event.pointerId;
    updateProgressSeekPreview(event);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
  });
  $('progress-track').addEventListener('pointermove', event => {
    if (state.progressSeekPointer === event.pointerId) updateProgressSeekPreview(event);
  });
  $('progress-track').addEventListener('pointerup', event => finishProgressSeek(event));
  $('progress-track').addEventListener('pointercancel', event => finishProgressSeek(event, false));
  $('progress-track').addEventListener('keydown', event => {
    if (!state.ready || !state.current || event.altKey || event.ctrlKey || event.metaKey) return;
    const current = Number(state.current.progress) || 0;
    const steps = { ArrowRight:.01, ArrowUp:.01, ArrowLeft:-.01, ArrowDown:-.01, PageDown:.1, PageUp:-.1 };
    if (Object.hasOwn(steps, event.key)) {
      event.preventDefault();
      void seekReaderToProgress(current + steps[event.key]);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      void seekReaderToProgress(event.key === 'Home' ? 0 : 1);
    }
  });
}
