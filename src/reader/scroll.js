import { isEpubPaginatedFlow } from '../epub-navigation.js';
import { createScrollMotion, handleWheel } from '../scroll-motion.js';
import { syncMotion, reducedMotion, scrollBehavior, useMotion } from './appearance.js';
import { $ } from './dom.js';
import { updateAutoScrollButton } from './panels.js';
import { currentSettings, readingPaused, state } from './state.js';

export const wheelMotion = createScrollMotion();
const autoMotion = createScrollMotion();

export function getReaderScrollTarget() {
  return state.rendition?.manager?.container || (state.isPageMode ? $('reader') : $('reader-viewport'));
}

export function getReaderScrollAxis() {
  const manager = state.rendition?.manager;
  const flow = state.rendition?.settings?.flow || manager?.settings?.flow;
  if (isEpubPaginatedFlow(flow, manager?.isPaginated) &&
      (flow === 'paginated' || manager?.settings?.axis === 'horizontal')) return 'horizontal';
  return state.isPageMode && !state.rendition ? 'horizontal' : 'vertical';
}

export function scrollReaderBy(left, top) {
  const target = getReaderScrollTarget();
  if (!target) return;
  target.scrollBy({ left, top, behavior:scrollBehavior() });
}

export function wheelSettings() {
  return { scrollSpeed:currentSettings().scrollSpeed, smoothScrolling:useMotion() };
}

export function manualInput(event) {
  if (readingPaused() || !state.ready || document.querySelector('dialog[open]')) return false;
  state.tracker?.cancel();
  if (state.autoScrollActive) stopAutoScroll();
  if (state.pdfJump?.recovering) state.pdfJump = null;
  if (!event) wheelMotion.reset();
  if (state.rendition) {
    state.epubNavigationQueue.invalidate();
    state.pendingTocNavigation = null;
    state.tocNavigationSequence++;
  }
  return true;
}

function handleReaderWheel(event) {
  handleWheel(event, getReaderScrollTarget(), getReaderScrollAxis() === 'horizontal',
    wheelSettings(), manualInput, wheelMotion);
}

export function stopAutoScroll() {
  wheelMotion.reset();
  autoMotion.reset();
  if (!state.autoScrollActive && state.autoScrollFrame === null) return;
  state.autoScrollGeneration += 1;
  if (state.autoScrollFrame !== null) cancelAnimationFrame(state.autoScrollFrame);
  state.autoScrollFrame = null;
  state.autoScrollActive = false;
  updateAutoScrollButton();
}

function startAutoScroll() {
  if (!state.ready || !state.current) return;
  state.tracker?.cancel();
  stopAutoScroll();
  const generation = state.autoScrollGeneration;
  state.autoScrollActive = true;
  let previousTimestamp = 0;
  let stalledMilliseconds = 0;
  const step = timestamp => {
    if (generation !== state.autoScrollGeneration) return;
    if (!state.autoScrollActive || !state.ready || !state.current) { stopAutoScroll(); return; }
    const elapsedMilliseconds = previousTimestamp
      ? Math.min(100, Math.max(0, timestamp - previousTimestamp))
      : 0;
    previousTimestamp = timestamp;
    const target = getReaderScrollTarget();
    if (!target || target.isConnected === false) { stopAutoScroll(); return; }
    const horizontal = getReaderScrollAxis() === 'horizontal';
    const position = horizontal ? target.scrollLeft : target.scrollTop;
    const maximum = horizontal
      ? Math.max(0, target.scrollWidth - target.clientWidth)
      : Math.max(0, target.scrollHeight - target.clientHeight);
    if (state.rendition && state.currentLocation?.atEnd) { stopAutoScroll(); return; }
    if (!state.rendition && (maximum <= 0 || position >= maximum - 1)) { stopAutoScroll(); return; }
    const configuredSpeed = Number(currentSettings().autoScrollSpeed);
    const speed = Number.isFinite(configuredSpeed) ? Math.min(240, Math.max(20, configuredSpeed)) : 60;
    const distance = speed * elapsedMilliseconds / 1000;
    if (distance > 0) {
      autoMotion.move(target, horizontal, distance);
    }
    const nextPosition = horizontal ? target.scrollLeft : target.scrollTop;
    if (Math.abs(nextPosition - position) < 0.1) stalledMilliseconds += elapsedMilliseconds;
    else stalledMilliseconds = 0;
    if (state.rendition && state.currentLocation?.atEnd) { stopAutoScroll(); return; }
    if (state.rendition && stalledMilliseconds >= 5000) { stopAutoScroll(); return; }
    state.autoScrollFrame = requestAnimationFrame(step);
  };
  state.autoScrollFrame = requestAnimationFrame(step);
  updateAutoScrollButton();
}

export function bindScrolling() {
  reducedMotion.addEventListener('change', () => {
    syncMotion();
    wheelMotion.reset();
    document.body.classList.toggle('smooth-scroll', useMotion());
  });
  $('auto-scroll-toggle').addEventListener('click',()=>state.autoScrollActive ? stopAutoScroll() : startAutoScroll());
  $('reader-viewport').addEventListener('wheel', handleReaderWheel, { passive:false });
  $('reader-viewport').addEventListener('pointerdown', () => {
    manualInput();
  }, { passive:true });
  $('reader-viewport').addEventListener('touchstart', () => {
    manualInput();
  }, { passive:true });
}
