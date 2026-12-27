import { syncImmersion } from './immersion.js';
import { syncMotion, applySettings, syncSettingsControls, useMotion } from './appearance.js';
import { $ } from './dom.js';
import { stopAutoScroll } from './scroll.js';
import { persistState, restoreReaderPosition, saveProgress } from './session.js';
import { currentSettings, state } from './state.js';

function applyReaderLayout() {
  const tracker = state.tracker;
  const place = tracker?.snapshot();
  applySettings();
  if (!state.ready || !state.current) return;
  if (place) tracker.reflow(place);
  else if (!state.epub) restoreReaderPosition(state.current);
  if (!state.epub) saveProgress();
}

function changeFont(delta) {
  if (!state.current) return;
  const s = currentSettings();
  s.fontSize = Math.max(14,Math.min(34,s.fontSize+delta));
  state.current.settings = { ...state.current.settings, fontSize: s.fontSize };
  applyReaderLayout();
  persistState();
}

function saveSettingsFromDialog() {
  const next = {
    theme:$('setting-theme').value,
    fontFamily:$('setting-font').value,
    fontSize:Number($('setting-size').value),
    lineHeight:Number($('setting-line').value),
    textWidth:Number($('setting-width').value),
    readingMode:$('setting-mode').value,
    scrollSpeed:Number($('setting-scroll-speed').value),
    smoothScrolling:$('setting-smooth-scroll').checked,
    autoScrollSpeed:Number($('setting-auto-scroll-speed').value)
  };
  const previous = currentSettings();
  state.settings.motion = $('setting-motion').value;
  state.settings.immersion = $('setting-immersion').checked;
  syncMotion();
  syncImmersion();
  const local = { ...state.current?.settings };
  const shared = $('scroll-scope').value === 'all';
  for (const [key, value] of Object.entries(next)) {
    if (!state.current) state.settings[key] = value;
    else if (scrollKeys.includes(key) && shared) {
      state.settings[key] = value;
      delete local[key];
    } else if (previous[key] !== value) local[key] = value;
  }
  if (state.current) state.current.settings = local;
  const layout = ['fontFamily','fontSize','lineHeight','textWidth','readingMode'].some(k => previous[k] !== next[k]);
  if (layout) applyReaderLayout();
  else if (previous.theme !== next.theme) applySettings();
  else document.body.classList.toggle('smooth-scroll', useMotion());
  persistState();
  $('settings-modal').close();
}

function updateRangeLabels() {
  $('setting-size-value').textContent = `${$('setting-size').value} px`;
  $('setting-line-value').textContent = Number($('setting-line').value).toFixed(2);
  $('setting-width-value').textContent = `${$('setting-width').value} px`;
  $('setting-auto-scroll-speed-value').textContent = `${$('setting-auto-scroll-speed').value} px/с`;
}

const scrollKeys = ['scrollSpeed','smoothScrolling','autoScrollSpeed'];

function syncScrollScope() {
  const shared = $('scroll-scope').value === 'all';
  const values = shared ? state.settings : currentSettings();
  $('setting-scroll-speed').value = String(values.scrollSpeed);
  $('setting-auto-scroll-speed').value = values.autoScrollSpeed;
  $('setting-smooth-scroll').checked = values.smoothScrolling;
  $('scroll-help').textContent = shared
    ? 'Эта книга будет использовать общие значения. Индивидуальные настройки других книг сохранятся.'
    : 'Изменения прокрутки сохранятся для этой книги. Чтобы вернуть общие значения, выберите «Для всех книг».';
  updateRangeLabels();
}

export function openSettings() {
  stopAutoScroll();
  syncSettingsControls();
  $('scroll-scope').disabled = !state.current;
  $('scroll-scope').value = state.current ? 'book' : 'all';
  syncScrollScope();
  if (!$('settings-modal').open) $('settings-modal').showModal();
}

export function bindSettings() {
  $('scroll-scope').addEventListener('change', syncScrollScope);
  $('open-settings').addEventListener('click',openSettings);
  $('settings-save').addEventListener('click',event=>{event.preventDefault();saveSettingsFromDialog();});
  ['setting-size','setting-line','setting-width','setting-auto-scroll-speed'].forEach(id=>$(id).addEventListener('input',updateRangeLabels));
  $('font-down').addEventListener('click',()=>changeFont(-1));
  $('font-up').addEventListener('click',()=>changeFont(1));
  $('theme-cycle').addEventListener('click',()=>{
    const themes=['dark','light','sepia'];
    const s=currentSettings(); s.theme=themes[(themes.indexOf(s.theme)+1)%themes.length];
    if (state.current) state.current.settings = { ...state.current.settings, theme: s.theme };
    else state.settings.theme = s.theme;
    applySettings(); persistState();
  });
}
