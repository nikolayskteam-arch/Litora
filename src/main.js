import './reading-tools.css';
import './style.css';
import './library.css';
import './motion.css';
import { bindIcons } from './icons.js';
import { bindImmersion } from './reader/immersion.js';

import {
  askDelete, bindLibrary, catalog, exportBackup, importBackup, pickBooks, setUndo,
  toggleFavorite
} from './library-controller.js';
import { applySettings } from './reader/appearance.js';
import { bindSearch } from './reader/book-search.js';
import { openBook, showWelcome } from './reader/book.js';
import {
  bindBookmarks, deleteBookmark, editBookmarkNote, jumpToBookmark, openBookmarkDialog
} from './reader/bookmarks.js';
import { $, toast } from './reader/dom.js';
import { handleReaderKey } from './reader/keyboard.js';
import { bindNavigation, openTocItem } from './reader/navigation.js';
import { renderLibrary, setActivePanel, updateHeader } from './reader/panels.js';
import { bindProgressSlider } from './reader/progress-slider.js';
import { bindScrolling, stopAutoScroll } from './reader/scroll.js';
import {
  bindProgressTracking, flushState, persistState, resetReadingClock, saveProgress,
  tickReadingTime
} from './reader/session.js';
import { bindSettings, openSettings } from './reader/settings.js';
import { DEFAULTS, readingPaused, state } from './reader/state.js';
import { showStats } from './reading-stats.js';

function handleWindowKey(event) {
  if (state.view !== 'library') return handleReaderKey(event);
  if (event.defaultPrevented || document.querySelector('dialog[open]') || state.enteringLibrary) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    catalog.escape();
  } else if ((event.ctrlKey || event.metaKey) && event.code === 'KeyF') {
    event.preventDefault();
    catalog.focus();
  }
}

function handleSidePanelClick(event) {
  const toc = event.target.closest('[data-toc-index]');
  const bm = event.target.closest('[data-bookmark-id]');
  const remove = event.target.closest('[data-remove-bookmark]');
  const edit = event.target.closest('[data-edit-bookmark]');
  if (toc) { event.preventDefault(); void openTocItem(Number(toc.dataset.tocIndex)); }
  if (edit) { event.preventDefault(); event.stopPropagation(); void editBookmarkNote(edit.dataset.editBookmark); return; }
  if (bm) jumpToBookmark(bm.dataset.bookmarkId);
  if (remove) deleteBookmark(remove.dataset.removeBookmark);
  if (event.target.id === 'toggle-favorite' && state.current) {
    void toggleFavorite(state.current.id);
  }
  if (event.target.id === 'delete-book' && state.current) askDelete(state.current.id);
}

function setFullscreen() {
  state.tracker?.capture();
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
  else document.exitFullscreen?.();
}

async function prepareClose() {
  stopAutoScroll();
  let error;
  try { tickReadingTime(); saveProgress(); await flushState(); }
  catch (err) { error = err.message || String(err); }
  await window.litora.closeReady(error);
}

function handleMenuAction(action) {
  if (action === 'prepare-close') { void prepareClose(); return; }
  if (document.querySelector('dialog[open]') || state.mutating) return;
  if (action === 'open-books') pickBooks();
  if (action === 'export-backup') exportBackup();
  if (action === 'import-backup') importBackup();
  if (action === 'focus-search') {
    if (state.view === 'library') catalog.focus();
    else $('book-search').focus();
  }
  if (readingPaused() && ['add-bookmark','open-settings'].includes(action)) return;
  if (action === 'add-bookmark') openBookmarkDialog();
  if (action === 'open-settings') openSettings();
  if (action === 'toggle-fullscreen') setFullscreen();
  if (action === 'about') $('about-modal').showModal();
}

async function init() {
  try {
    const data = await window.litora.getInitialData();
    state.generation = data.generation;
    state.initialized = true;
    state.books = data.books || [];
    setUndo(data.undo);
    state.settings = { ...DEFAULTS, ...(data.settings || {}) };
    await window.litora.rendererReady();
    if (data.version) $('about-version').textContent = data.version;
    applySettings();
    updateHeader();
    $('open-library').disabled = false;
    const last = [...state.books].sort((a,b)=>(b.lastRead||0)-(a.lastRead||0))[0];
    if (last) await openBook(last.id);
    else { renderLibrary(); showWelcome(); }
    resetReadingClock();
    setInterval(tickReadingTime,30000);
    window.addEventListener('blur', () => tickReadingTime(true));
    window.addEventListener('focus', () => tickReadingTime());
    document.addEventListener('visibilitychange', () => tickReadingTime(document.hidden));
  } catch (err) {
    console.error(err);
    toast('Не удалось загрузить библиотеку');
  }
}

function bindAppControls() {
  document.querySelectorAll('.side-tab').forEach(btn=>btn.addEventListener('click',()=>setActivePanel(btn.dataset.panel)));
  $('side-panel').addEventListener('click',handleSidePanelClick);
  $('side-panel').addEventListener('change',event=>{
    if (!state.current) return;
    if (event.target.id === 'book-status') {
      state.current.status = event.target.value;
      state.current.manualUnread = event.target.value === 'unread';
      persistState();
    }
  });
  $('side-panel').addEventListener('input',event=>{
    if (state.current && event.target.id === 'book-collection') {
      state.current.collection = event.target.value;
      persistState();
    }
  });
  $('fullscreen').addEventListener('click',setFullscreen);
  $('open-stats').addEventListener('click',()=>{
    tickReadingTime();
    stopAutoScroll();
    showStats($('stats-modal'),state.books);
  });
  // Account for the last reading interval before a modal opens. The close
  // event is queued and can arrive after the next interaction, so use the
  // synchronous transition for both opening and resuming.
  document.addEventListener('beforetoggle',event=>{
    if (!(event.target instanceof HTMLDialogElement)) return;
    if (event.newState === 'open') stopAutoScroll();
    if (event.newState === 'open' && event.target !== $('stats-modal')) tickReadingTime();
    else resetReadingClock();
  },true);
  $('show-data').addEventListener('click',()=>window.litora.showDataFolder().catch(err => toast(err.message)));
  window.addEventListener('keydown',handleWindowKey);
  window.litora.onMenuAction(handleMenuAction);
}

bindIcons();
bindImmersion();
bindScrolling();
bindBookmarks();
bindNavigation();
bindSettings();
bindProgressSlider();
bindSearch();
bindProgressTracking();
bindLibrary();
bindAppControls();
init();
