import { cancelFlight } from '../catalog-motion.js';
import { clearCue } from './cues.js';
import { $ } from './dom.js';
import { state, readingPaused } from './state.js';
import { persistState } from './session.js';

const idleMs = 4000;
let timer, pointerDown = false;

function focusedPanelControl() {
  const active = document.activeElement;
  return active?.closest('.sidebar,.topbar,.reader-footer') ? active : null;
}

function schedule() {
  clearTimeout(timer);
  if (!state.settings.immersion || !state.ready || readingPaused() || document.hidden) return;
  timer = setTimeout(() => {
    if (pointerDown || !state.ready || readingPaused() || !state.settings.immersion) return;
    if (document.querySelector('dialog[open], #selection-bar.show, #library-save-error:not([hidden])')) return;
    const control = focusedPanelControl();
    if (control?.matches('input,select,textarea,:focus-visible')) return;
    // Opacity and pointer-events do not stop Space or Enter from activating
    // a button left focused by the mouse. Keep keyboard navigation visible.
    control?.blur();
    document.body.classList.add('immersed');
  }, idleMs);
}

export function wakeReader() {
  document.body.classList.remove('immersed');
  schedule();
}

export function syncImmersion() {
  const button = $('immersion');
  button.disabled = !state.ready || readingPaused();
  button.setAttribute('aria-pressed',String(!!state.settings.immersion));
  button.title = (state.settings.immersion ? 'Выключить' : 'Включить') + ' режим погружения (F9)';
  button.setAttribute('aria-label','Режим погружения');
  wakeReader();
}

function toggle() {
  if (!state.ready || readingPaused() || document.querySelector('dialog[open]')) return;
  state.settings.immersion = !state.settings.immersion;
  const control = focusedPanelControl();
  if (state.settings.immersion && !control?.matches('input,select,textarea')) control?.blur();
  syncImmersion();
  persistState();
}

function interrupt(event) {
  cancelFlight();
  const keepChapter = event.type === 'resize' ||
    (event.target.closest?.('.toc-item') && (event.type !== 'keydown' || ['Enter',' '].includes(event.key))) ||
    (event.type === 'keydown' && ['Shift','Control','Alt','Meta'].includes(event.key));
  clearCue({keepChapter});
}

// EPUB frames have their own input events.
export function watchReadingInput(doc) {
  for (const name of ['pointerdown','wheel','keydown']) {
    doc.addEventListener(name,interrupt,{capture:true,passive:true});
  }
  doc.addEventListener('keydown', event => {
    if (event.key === 'F9' && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      toggle();
    } else if (['Tab','Escape'].includes(event.key) || event.ctrlKey) {
      if (event.key === 'Escape' && document.body.classList.contains('immersed')) event.preventDefault();
      wakeReader();
    }
  },true);
  doc.addEventListener('pointermove', e => {
    if (!state.settings.immersion || readingPaused()) return;
    if (!document.body.classList.contains('immersed')) { schedule(); return; }
    const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
    const x = e.clientX + (frame?.left || 0), y = e.clientY + (frame?.top || 0);
    const bounds = $('reader-viewport').getBoundingClientRect();
    if (x < bounds.left+18 || x > bounds.right-18 || y < bounds.top+18 || y > bounds.bottom-18) wakeReader();
  },{passive:true});
  doc.addEventListener('pointerdown', () => {
    pointerDown = true;
    if (state.settings.immersion) wakeReader();
  },true);
  const release = () => { pointerDown = false; schedule(); };
  doc.addEventListener('pointerup',release,true);
  doc.addEventListener('pointercancel',release,true);
}

export function bindImmersion() {
  $('immersion').onclick = toggle;
  watchReadingInput(document);
  window.addEventListener('resize',interrupt);
  document.addEventListener('focusin', wakeReader);
  document.addEventListener('visibilitychange',wakeReader);
  document.addEventListener('beforetoggle',wakeReader,true);
  window.addEventListener('blur', () => { pointerDown = false; wakeReader(); });
  window.addEventListener('focus',wakeReader);
  new MutationObserver(wakeReader).observe($('selection-bar'), {attributes:true,attributeFilter:['class']});
}
