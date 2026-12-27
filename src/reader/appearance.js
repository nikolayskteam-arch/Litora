import { stopChapterTransition } from './chapter-transition.js';
import { setIcon } from '../icons.js';
import { setMotion, moving, reveal } from '../motion.js';
import { $ } from './dom.js';
import { currentSettings, state } from './state.js';

export const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
export const useMotion = () => currentSettings().smoothScrolling && !reducedMotion.matches;
export const scrollBehavior = () => useMotion() ? 'smooth' : 'instant';

export function syncMotion() {
  if (reducedMotion.matches || state.settings.motion === 'off') stopChapterTransition(false);
  setMotion(state.settings.motion, reducedMotion.matches);
  $('motion-hint').textContent = reducedMotion.matches
    ? 'Эффекты отключены системной настройкой уменьшения движения.'
    : 'В минимальном режиме остаются только плавные изменения прозрачности.';
}

export function syncSettingsControls() {
  const s = currentSettings();
  $('setting-motion').value = state.settings.motion || 'standard';
  $('setting-immersion').checked = !!state.settings.immersion;
  $('setting-theme').value = s.theme;
  $('setting-font').value = s.fontFamily;
  $('setting-size').value = s.fontSize;
  $('setting-size-value').textContent = `${s.fontSize} px`;
  $('setting-line').value = s.lineHeight;
  $('setting-line-value').textContent = Number(s.lineHeight).toFixed(2);
  $('setting-width').value = s.textWidth;
  $('setting-width-value').textContent = `${s.textWidth} px`;
  $('setting-mode').value = s.readingMode;
  $('setting-scroll-speed').value = String(s.scrollSpeed);
  $('setting-smooth-scroll').checked = Boolean(s.smoothScrolling);
  $('setting-auto-scroll-speed').value = s.autoScrollSpeed;
  $('setting-auto-scroll-speed-value').textContent = `${s.autoScrollSpeed} px/с`;
}

export function applySettings() {
  const s = currentSettings();
  syncMotion();
  if (state.rendition && moving() && document.body.dataset.theme !== s.theme) {
    reveal($('reader-viewport'),{from:.55,duration:190});
  }
  document.body.dataset.theme = s.theme;
  setIcon($('theme-cycle'),s.theme === 'dark' ? 'moon' : 'sun');
  document.body.classList.toggle('smooth-scroll', useMotion());
  const root = document.documentElement;
  root.style.setProperty('--font-size', `${s.fontSize}px`);
  root.style.setProperty('--line-height', s.lineHeight);
  root.style.setProperty('--reader-width', `${s.textWidth}px`);
  root.style.setProperty('--reader-font', `${s.fontFamily}, serif`);
  syncSettingsControls();
  updateReadingMode();
  if (state.rendition) applyEpubTheme();
}

export function updateReadingMode() {
  const requestedPages = currentSettings().readingMode === 'pages';
  const fixedLayout = ['pdf','cbz'].includes(state.currentFormat) || !state.current;
  const wasPaged = state.isPageMode;
  state.isPageMode = requestedPages && !fixedLayout;
  if (state.rendition) {
    $('reader').classList.remove('page-mode');
    $('reader').classList.add('epub-reader');
    $('reader-viewport').classList.add('epub-viewport');
    if (wasPaged !== state.isPageMode) try { state.rendition.flow(requestedPages ? 'paginated' : 'scrolled-continuous'); } catch (err) { console.warn('EPUB flow change failed', err); }
  } else {
    $('reader').classList.toggle('page-mode', state.isPageMode);
  }
}

export function applyEpubTheme() {
  if (!state.rendition) return;
  const s = currentSettings();
  const palette = s.theme === 'light' ? {bg:'#ffffff',text:'#282b31',accent:'#4968ad'} :
    s.theme === 'sepia' ? {bg:'#f5ecd9',text:'#473927',accent:'#85653d'} :
    {bg:'#151a22',text:'#e5e2dc',accent:'#d8c29a'};
  try {
    state.rendition.themes.default({
      body:{ color:palette.text, background:palette.bg, 'font-family':`${s.fontFamily}, serif`, 'font-size':`${s.fontSize}px`, 'line-height':String(s.lineHeight) },
      p:{ 'line-height':String(s.lineHeight), 'font-family':`${s.fontFamily}, serif` },
      a:{ color:palette.accent },
      img:{ 'max-width':'100%', height:'auto' }
    });
    if (!state.isPageMode) {
      state.rendition.themes.override('max-width', `${s.textWidth}px`, true);
      state.rendition.themes.override('margin-inline', 'auto', true);
    } else {
      state.rendition.themes.removeOverride('max-width');
      state.rendition.themes.removeOverride('margin-inline');
    }
    state.rendition.themes.override('font-size',`${s.fontSize}px`,true);
    state.rendition.themes.override('font-family',`${s.fontFamily}, serif`,true);
    state.rendition.themes.override('line-height',String(s.lineHeight),true);
  } catch (err) { console.warn('Не удалось применить оформление EPUB', err); }
}
