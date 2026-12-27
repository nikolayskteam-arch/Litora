import { clearCue } from './cues.js';
import { syncImmersion } from './immersion.js';
import { createLatestTaskQueue } from '../epub-navigation.js';
import { openCbz } from '../formats/cbz.js';
import { findEpubAnchor } from '../formats/epub-layout.js';
import { openEpub } from '../formats/epub.js';
import { indexPdf, openPdf } from '../formats/pdf.js';
import { openTextBook } from '../formats/text.js';
import { followReading } from '../reading-place.js';
import { applySettings, updateReadingMode } from './appearance.js';
import { $, formatLabel, toast } from './dom.js';
import { jumps } from './navigation.js';
import {
  renderLibrary, renderSidePanel, selectChapter, setActivePanel, updateHeader, updateProgress
} from './panels.js';
import { getReaderScrollTarget, stopAutoScroll } from './scroll.js';
import {
  clearPendingSelection, clearSelectionHighlights, restoreHtmlHighlights, forgetTextIndex
} from './selection.js';
import {
  persistState, resetReadingClock, restoreReaderPosition, saveProgress, tickReadingTime
} from './session.js';
import { findBook, readingPaused, state } from './state.js';

export function resetReader() {
  clearCue();
  jumps.clear();
  state.tracker?.destroy();
  state.tracker = null;
  $('current-chapter').hidden = true;
  $('current-chapter').textContent = $('current-chapter').title = '';
  state.mobiController?.abort();
  state.mobiController = null;
  stopAutoScroll();
  state.epubNavigationQueue?.invalidate?.();
  state.epubNavigationQueue = createLatestTaskQueue();
  state.tocNavigationSequence += 1;
  state.pendingTocNavigation = null;
  state.ready = false;
  syncImmersion();
  state.searchSequence++;
  state.searchQuery = '';
  state.epubTextCache = new Map();
  state.pdfSearchPage = state.pdfJump = null;
  $('book-search').value = '';
  state.pdfResize?.disconnect();
  state.pdfResize = null;
  $('reader').classList.remove('epub-reader');
  $('reader-viewport').classList.remove('epub-viewport');
  if (state.pdfObserver) { try { state.pdfObserver.disconnect(); } catch {} state.pdfObserver = null; }
  for (const pageState of state.pdfPageStates.values()) { try { pageState.renderTask?.cancel(); } catch {} }
  state.pdfPageStates.clear();
  for (const url of state.objectUrls || []) URL.revokeObjectURL(url);
  state.objectUrls = [];
  state.resolveEpubRenditionReady?.(false);
  state.resolveEpubRenditionReady = null;
  state.epubRenditionReady = null;
  state.currentLocation = null;
  state.searchHits = [];
  state.searchPage = null;
  state.searchIndex = -1;
  if (state.epub) {
    const previous = state.epub;
    // epub.js startup and location indexing can still be using the same spine.
    previous.locations?.q?.clear();
    void Promise.allSettled([state.epubOpening, state.epubIndexing]).then(() => {
      try { previous.destroy(); } catch (err) { console.warn('Закрытие EPUB', err); }
    });
  }
  state.epubOpening = null;
  state.epubIndexing = null;
  state.epubIndexReady = false;
  state.cbzObserver?.disconnect?.();
  state.cbzObserver = null;
  if (state.cbzScrollHandler) $('reader-viewport').removeEventListener('scroll', state.cbzScrollHandler);
  state.cbzScrollHandler = null;
  state.cbzLoads = new Map();
  state.comicPages = null;
  state.rendition = null;
  state.epub = null;
  if (state.pdfLoading) void state.pdfLoading.destroy().catch(console.warn);
  state.pdfLoading = null;
  state.pdf = null;
  forgetTextIndex($('reader'));
  $('reader').innerHTML = '';
  $('reader').classList.remove('hidden','page-mode');
  $('welcome-screen').classList.add('hidden');
  state.currentToc = [];
  state.currentTocIndex = -1;
  state.currentTocStatus = 'idle';
  state.currentWordCount = 0;
  state.currentFormat = '';
  state.isPageMode = false;
  clearPendingSelection();
  clearSelectionHighlights();
}

export function showWelcome() {
  state.openSequence += 1;
  resetReader();
  state.current = null;
  $('reader').classList.add('hidden');
  $('welcome-screen').classList.remove('hidden');
  applySettings();
  updateHeader();
  updateProgress();
  renderSidePanel();
}

export async function openBook(id) {
  const record = findBook(id);
  if (!record || state.mutating) return;
  if (state.ready) { tickReadingTime(); saveProgress(); }
  const sequence = ++state.openSequence;
  try {
    resetReader();
    state.current = record;
    state.currentFormat = record.format;
    state.currentTocStatus = record.format === 'epub' ? 'loading' : 'idle';
    applySettings();
    updateHeader();
    renderLibrary();
    updateProgress();
    renderSidePanel();
    const supported = new Set(['epub','fb2','mobi','txt','pdf','cbz','docx','rtf','md','markdown','html','htm']);
    if (!supported.has(record.format)) throw new Error(`Формат ${formatLabel(record.format)} пока не поддерживается. Открой EPUB, FB2, MOBI, PDF, TXT, DOCX, RTF, Markdown, HTML или CBZ.`);
    const payload = await window.litora.readBook(id);
    if (sequence !== state.openSequence) return;
    const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes);
    updateHeader();
    $('reader').classList.remove('hidden');
    $('welcome-screen').classList.add('hidden');
    $('reader').classList.remove('page-mode');
    $('footer-status').textContent = `Открываем ${record.name}…`;
    if (record.format === 'epub') {
      state.epubOpening = openEpub(bytes,record,sequence);
      await state.epubOpening;
    } else if (record.format === 'pdf') {
      await openPdf(bytes,sequence);
    } else if (record.format === 'cbz') {
      await openCbz(bytes,sequence);
    } else {
      await openTextBook(bytes,record,sequence);
    }
    if (sequence !== state.openSequence) return;
    updateReadingMode();
    if (record.format !== 'epub') {
      const images = [...$('reader').querySelectorAll('img[src]')];
      if (images.length) {
        let timer;
        await Promise.race([
          Promise.allSettled(images.map(img => img.decode())),
          new Promise(resolve => { timer = setTimeout(resolve, 1500); })
        ]).finally(() => clearTimeout(timer));
      }
      if (sequence !== state.openSequence) return;
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (sequence !== state.openSequence) return;
      restoreReaderPosition(record);
      if (state.cbzObserver) {
        for (const {shell} of state.comicPages) state.cbzObserver.observe(shell);
      } else state.cbzScrollHandler?.();
      // Start observation at the restored position. Otherwise PDF.js can
      // start drawing the first pages before a saved page near the end.
      if (state.pdfObserver) {
        for (const entry of state.pdfPageStates.values()) state.pdfObserver.observe(entry.wrapper);
      }
    }
    record.lastRead = Date.now();
    if (!record.status || (record.status === 'unread' && !record.manualUnread)) record.status = 'reading';
    state.ready = true;
    syncImmersion();
    if (record.format === 'pdf') void indexPdf(sequence).catch(error => console.warn('PDF indexing',error));
    resetReadingClock();
    renderLibrary();
    if (record.format !== 'epub' && record.format !== 'cbz') restoreHtmlHighlights();
    updateHeader();
    updateProgress();
    if (!state.epub || state.activePanel !== 'toc') renderSidePanel();
    state.tracker = followReading({state, target:getReaderScrollTarget(), reader:$('reader'),
      paused:readingPaused, select:selectChapter, findAnchor:findEpubAnchor});
    persistState();
    toast(`Открыта книга: ${record.title || record.name}`);
    return true;
  } catch (err) {
    if (sequence !== state.openSequence) return;
    console.error(err);
    resetReader();
    const message = document.createElement('p');
    message.textContent = 'Не удалось открыть книгу. Проверьте исходный файл. Её можно удалить на вкладке «Инфо».';
    const detail = document.createElement('small');
    detail.textContent = err.message || String(err);
    $('reader').append(message, detail);
    updateHeader();
    $('book-search').disabled = $('search-next').disabled = true;
    $('footer-status').textContent = 'Ошибка открытия';
    setActivePanel('details');
    return false;
  }
}
