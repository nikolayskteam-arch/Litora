import { createJumpHistory } from './jump-history.js';
import { recordReading, showStats } from './reading-stats.js';
import './reading-tools.css';
import { followReading } from './reading-place.js';
import { loadMobi } from './mobi.js';
import { createSaveQueue } from './save-queue.js';
import { createScrollMotion, handleWheel } from './scroll-motion.js';
import { indexTextMatches, literalPattern, pagedMatches } from './search.js';
import { resolveEpubLink, resolveEpubTocTarget, buildEpubToc, computeEpubContinuousTargetTop, computeEpubSectionProgressTarget, createLatestTaskQueue, isEpubContinuousFlow, isEpubPaginatedFlow, isEpubTargetStartVisible } from './epub-navigation.js';
import { findAnchorMatch, findLegacyPdfSpan } from './text-anchor.js';
import { getEpubRenderOptions } from './epub-render-options.js';
import { attachEpubWheelForwarding, detachEpubWheelForwarding } from './epub-scroll.js';
import { getEpubProgress } from './epub-progress.js';
import { decodeRtfSource } from './rtf-bytes.js';
import { rtfToText } from './rtf.js';
import { bookBuffer, decodeTextBytes } from './text-decoding.js';
import DOMPurify from 'dompurify';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
import { createSidebar } from './sidebar.js';
import { createLibraryView } from './library-ui.js';
import './style.css';
import './library.css';

const controls = new Map([...document.querySelectorAll('[id]')].map(el => [el.id, el]));
const $ = id => controls.get(id) || controls.get('side-panel').querySelector('#' + CSS.escape(id));
const state = {
  view:'reader', returnBookId:null, readerPlace:null, enteringLibrary:false, catalogRequest:0,
  importing:false, openingFromCatalog:false, savingFavorite:false, editingNote:null, pdfJump:null,
  books: [], settings: {}, current: null, currentFormat: '',
  epub: null, rendition: null, pdf: null, pendingSelection: null, selectedColor: '#f3d77a',
  activePanel: 'toc', searchHits: [], searchIndex: -1, currentTocIndex: -1, currentTocStatus: 'idle', tocNavigationSequence: 0, pendingTocNavigation: null, saveTimer: null, saveMaxTimer: null, epubIndexReady: false, cbzObserver: null, cbzLoads: new Map(),
  lastTick: null, isPageMode: false, currentLocation: null,
  pendingEpubSelection: null, openSequence: 0, searchSequence: 0, searchQuery: '', ready: false, initialized: false, generation: 0, objectUrls: [], pdfObserver: null, pdfPageStates: new Map(), epubNavigationQueue: createLatestTaskQueue(), epubRenditionReady: null, resolveEpubRenditionReady: null,
  autoScrollFrame: null, autoScrollActive: false, autoScrollGeneration: 0,
  progressSeekPointer: null, progressSeekValue: 0
};
const DEFAULTS = { theme: 'dark', fontFamily: 'Georgia', fontSize: 19, lineHeight: 1.8, textWidth: 820, readingMode: 'continuous', scrollSpeed: 1, smoothScrolling: true, autoScrollSpeed: 60 };
const MAX_CBZ_EXPANDED = 1_000_000_000;
const MAX_CBZ_PAGE = 100_000_000;

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), 2600);
}
function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function formatLabel(format) { return ({epub:'EPUB',fb2:'FB2',txt:'TXT',pdf:'PDF',cbz:'CBZ',docx:'DOCX',rtf:'RTF',md:'MD',markdown:'MD',html:'HTML',htm:'HTML'}[format] || String(format || '').toUpperCase()); }
function makeId() { return crypto.randomUUID ? crypto.randomUUID() : `b-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
const wheelMotion = createScrollMotion(), autoMotion = createScrollMotion();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const useMotion = () => currentSettings().smoothScrolling && !reducedMotion.matches;
const scrollBehavior = () => useMotion() ? 'smooth' : 'instant';
reducedMotion.addEventListener('change', () => {
  wheelMotion.reset();
  document.body.classList.toggle('smooth-scroll', useMotion());
});
function currentSettings() { return { ...DEFAULTS, ...state.settings, ...(state.current?.settings || {}) }; }
function syncSettingsControls() {
  const s = currentSettings();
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
function applySettings() {
  const s = currentSettings();
  document.body.dataset.theme = s.theme;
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
function updateReadingMode() {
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
const saves = createSaveQueue(payload => window.litora.saveState(payload), () => state);
function flushState(book = state.current) {
  clearTimeout(state.saveTimer);
  clearTimeout(state.saveMaxTimer);
  state.saveTimer = state.saveMaxTimer = null;
  if (!state.initialized) return Promise.resolve(true);
  return saves.flush(book);
}
function persistState() {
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
function findBook(id) { return state.books.find(b => b.id === id); }
const updateSidebar = createSidebar($('book-list'), $('library-filter'), $('library-sort'), () => state.current?.id);
function renderLibrary() {
  $('library-count').textContent = state.books.length;
  if (state.view !== 'library') updateSidebar(state.books);
}
function updateHeader() {
  const book = state.current;
  $('book-title').textContent = book ? (book.title || book.name) : 'Добро пожаловать в Litora';
  $('book-author').textContent = book ? (book.author || formatLabel(book.format)) : 'ТВОЯ ЛИЧНАЯ БИБЛИОТЕКА';
  $('footer-format').textContent = book ? formatLabel(book.format) : 'LITORA ' + $('about-version').textContent;
  $('book-search').disabled = !state.ready || !book || book.format === 'cbz';
  $('search-next').disabled = $('book-search').disabled;
  $('font-down').disabled = $('font-up').disabled = !book || ['pdf','cbz'].includes(book.format);
  $('open-settings').disabled = false;
  $('fullscreen').disabled = !book;
  updateAutoScrollButton();
}
function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s/3600), m = Math.floor((s%3600)/60);
  return h ? `${h} ч ${m} мин` : `${m} мин`;
}
function updateProgress(progress = null) {
  if (!state.current) {
    $('progress-label').textContent = '0%';
    $('progress-value').style.transform = 'scaleX(0)';
    $('progress-time').textContent = '—';
    $('footer-status').textContent = 'Готова к чтению';
    $('progress-track').setAttribute('aria-valuenow', '0');
    $('progress-track').setAttribute('aria-valuetext', '0%');
    $('progress-track').setAttribute('aria-disabled', 'true');
    $('progress-track').tabIndex = -1;
    $('progress-track').classList.add('disabled');
    return;
  }
  const pct = Math.max(0, Math.min(100, Math.round((progress ?? state.current.progress ?? 0)*100)));
  const track = $('progress-track');
  if (track.getAttribute('aria-valuenow') !== String(pct)) {
    $('progress-label').textContent = pct + '%';
    $('progress-value').style.transform = 'scaleX(' + pct / 100 + ')';
    track.setAttribute('aria-valuenow', String(pct));
    track.setAttribute('aria-valuetext', pct + '%');
  }
  const disabled = !state.ready;
  if (track.getAttribute('aria-disabled') !== String(disabled)) {
    track.setAttribute('aria-disabled', String(disabled));
    track.tabIndex = disabled ? -1 : 0;
    track.classList.toggle('disabled', disabled);
  }
  const duration = formatDuration(state.current.readingSeconds);
  if ($('progress-time').textContent !== duration) $('progress-time').textContent = duration;
  if (state.activePanel === 'details') {
    const panel = $('side-panel');
    for (const [key, value] of [['progress',pct + '%'], ['time',duration]]) {
      const field = panel.querySelector(`[data-detail="${key}"]`);
      if (field && field.textContent !== value) field.textContent = value;
    }
  }
  const n = state.current.bookmarks?.length || 0;
  const unit = n%100 >= 11 && n%100 <= 14 ? 'закладок' :
    n%10 === 1 ? 'закладка' : n%10 >= 2 && n%10 <= 4 ? 'закладки' : 'закладок';
  const count = n + ' ' + unit;
  if (!state.searchQuery && $('footer-status').textContent !== count) $('footer-status').textContent = count;
}
function updateAutoScrollButton() {
  const button = $('auto-scroll-toggle');
  if (!button) return;
  const active = state.autoScrollActive;
  button.disabled = !state.ready || !state.current;
  button.textContent = active ? 'Ⅱ' : '⇣';
  button.title = active ? 'Остановить автопрокрутку' : 'Запустить автопрокрутку';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(active));
  button.classList.toggle('active', active);
}
function selectChapter(index, force = false) {
  const item = state.currentToc?.[index];
  if (!item || (!force && index === state.currentTocIndex)) return;
  const previousIndex = state.currentTocIndex;
  if (previousIndex >= 0 && index !== previousIndex) clearEpubSelection();
  state.currentTocIndex = index;
  const chapter = $('current-chapter');
  chapter.hidden = state.currentToc.length < 2 && !item.element && !item.href;
  chapter.textContent = chapter.title = item.label.trim();
  if (state.activePanel !== 'toc') return;
  const panel = $('side-panel');
  const previous = panel.children[previousIndex];
  const next = panel.children[index];
  if (next?.dataset.tocIndex !== String(index)) return;
  if (previous !== next) {
    previous?.classList.remove('active');
    previous?.removeAttribute('aria-current');
    next.classList.add('active');
  }
  next.setAttribute('aria-current','location');
  const box = panel.getBoundingClientRect(), row = next.getBoundingClientRect();
  if (row.top < box.top || row.bottom > box.bottom) {
    panel.scrollTop += row.top - box.top - (box.height - row.height)/2;
  }
}
function setActivePanel(panel) {
  state.activePanel = panel;
  document.querySelectorAll('.side-tab').forEach(b => b.classList.toggle('active', b.dataset.panel === panel));
  renderSidePanel();
}
function renderSidePanel() {
  const el = $('side-panel');
  const book = state.current;
  if (!book) {
    el.innerHTML = '<div class="side-empty">Открой книгу, чтобы увидеть её содержание и закладки.</div>';
    return;
  }
  if (state.activePanel === 'toc') {
    const toc = state.currentToc || [];
    if (!toc.length) {
      if (state.currentFormat === 'epub' && state.currentTocStatus === 'loading') {
        el.innerHTML = '<div class="side-empty">Загружаем оглавление EPUB…</div>';
        return;
      }
      el.innerHTML = '<div class="side-empty">Оглавление не найдено. Для этой книги доступна непрерывная прокрутка.</div>';
      return;
    }
    el.innerHTML = toc.map((item,i) => `<button type="button" class="toc-item ${state.currentTocIndex === i ? 'active' : ''}" data-toc-index="${i}"><span class="toc-index">${String(i+1).padStart(2,'0')}</span><span class="toc-title">${escapeHtml(item.label)}</span></button>`).join('');
    selectChapter(state.currentTocIndex,true);
    return;
  }
  if (state.activePanel === 'bookmarks') {
    const marks = [...(book.bookmarks || [])].sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    if (!marks.length) { el.innerHTML = '<div class="side-empty">Закладок пока нет. Выдели понравившийся фрагмент текста и сохрани его.</div>'; return; }
    el.innerHTML = marks.map(bm => `
      <div class="bookmark-item">
        <span class="bookmark-swatch" style="background:${escapeHtml(bm.color)}"></span>
        <button class="bookmark-body" data-bookmark-id="${escapeHtml(bm.id)}">
          <span class="bookmark-quote">${escapeHtml(bm.quote)}</span>
          <span class="bookmark-meta">${escapeHtml(bm.tag || bm.chapterTitle || 'Закладка')}${bm.note ? ' · есть заметка' : ''}</span>
        </button>
        ${bm.note ? `<details class="bookmark-note"><summary>Показать заметку</summary><p>${escapeHtml(bm.note)}</p><button type="button" class="bookmark-note-edit" data-edit-bookmark="${escapeHtml(bm.id)}">Изменить заметку</button></details>` : `<button type="button" class="bookmark-note bookmark-note-edit" data-edit-bookmark="${escapeHtml(bm.id)}">Добавить заметку</button>`}
        <button class="bookmark-remove" data-remove-bookmark="${escapeHtml(bm.id)}" title="Удалить">×</button>
      </div>`).join('');
    return;
  }
  const words = state.currentWordCount || 0;
  const wordLabel = book.format === 'epub' ? '<span class="detail-words">Количество слов не подсчитано</span>' :
    `<span class="detail-words">${words.toLocaleString('ru-RU')}</span> слов`;
  const mins = words ? Math.max(1, Math.ceil(words/220)) : 0;
  el.innerHTML = `
    <div class="detail-card"><strong>${escapeHtml(book.title || book.name)}</strong><p>${escapeHtml(book.author || 'Автор не указан')}<br>${formatLabel(book.format)} · ${wordLabel}</p></div>
    <div class="detail-stat"><span>Прогресс</span><b data-detail="progress">${Math.round((book.progress||0)*100)}%</b></div>
    <div class="detail-stat"><span>Время чтения</span><b data-detail="time">${formatDuration(book.readingSeconds)}</b></div>
    <div class="detail-stat"><span>Закладки</span><b>${(book.bookmarks||[]).length}</b></div>
    <div class="detail-stat"><span>Примерное время</span><b class="detail-minutes">${mins ? `${mins} мин` : '—'}</b></div>
    <div class="detail-card">
      <label class="field-label" for="book-status">Статус книги</label>
      <select id="book-status"><option value="unread">В планах</option><option value="reading">Читаю</option><option value="finished">Прочитана</option></select>
      <div style="height:9px"></div>
      <label class="field-label" for="book-collection">Коллекция</label>
      <input id="book-collection" maxlength="80" value="${escapeHtml(book.collection || '')}" placeholder="Например, Фантастика">
    </div>
    <div class="detail-stat"><button class="quiet-button" id="toggle-favorite">${book.favorite ? '★ Убрать из избранного' : '☆ В избранное'}</button><button class="quiet-button" id="delete-book">Удалить книгу</button></div>`;
  $('book-status').value = book.status || 'unread';
}
function resetReader() {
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
  textIndexes.delete($('reader'));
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
function showWelcome() {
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
function clearSelectionHighlights() {
  if (window.CSS?.highlights) {
    for (const name of ['litora-yellow','litora-green','litora-blue','litora-pink','litora-purple']) CSS.highlights.delete(name);
  }
}
function highlightRange(range, color) {
  if (!window.CSS?.highlights || !window.Highlight) return;
  const map = {'#f3d77a':'yellow','#a8d7b4':'green','#a9c8f4':'blue','#e8b3c5':'pink','#c5b2ed':'purple'};
  const key = `litora-${map[color] || 'yellow'}`;
  const old = CSS.highlights.get(key);
  if (old) old.add(range);
  else CSS.highlights.set(key, new Highlight(range));
}
const BLOCK_TEXT_TAGS = new Set([
  'ADDRESS','ARTICLE','ASIDE','BLOCKQUOTE','DD','DIV','DL','DT','FIELDSET','FIGCAPTION',
  'FIGURE','FOOTER','FORM','H1','H2','H3','H4','H5','H6','HEADER','LI','MAIN','OL',
  'P','PRE','SECTION','TABLE','TBODY','TD','TFOOT','TH','THEAD','TR','UL'
]);
// The text of ordinary books is immutable until resetReader. PDF layers
// have shorter lifetimes and must drop their index on eviction.
const textIndexes = new WeakMap();
function textIndex(root) {
  const cacheable = !state.pdf || root.classList.contains('pdf-page');
  if (cacheable && textIndexes.has(root)) return textIndexes.get(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const segments = [];
  let value = '', previousBlock = null, node, separator = false;
  const byNode = new Map();
  const blockFor = textNode => {
    let element = textNode.parentElement;
    while (element && element !== root) {
      if (BLOCK_TEXT_TAGS.has(element.tagName)) return element;
      element = element.parentElement;
    }
    return root;
  };
  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.tagName === 'BR' || BLOCK_TEXT_TAGS.has(node.tagName)) separator = true;
      continue;
    }
    const text = node.data;
    if (!text) continue;
    const block = blockFor(node);
    if ((separator || block !== previousBlock) && value && !/\s$/.test(value) && !/^\s/.test(text)) value += '\n';
    const start = value.length;
    value += text;
    const segment = { node, start, end:value.length };
    segments.push(segment);
    byNode.set(node, segment);
    previousBlock = block;
    separator = false;
  }
  const index = { text:value, segments, byNode };
  if (cacheable) textIndexes.set(root, index);
  return index;
}
function textOffset(root, targetNode, offset, index = textIndex(root)) {
  const segment = index.byNode.get(targetNode);
  return segment ? segment.start + Math.max(0, Math.min(segment.end - segment.start, offset)) : null;
}

function rangeFromOffsets(root, start, end, index = textIndex(root)) {
  const locate = (offset, preferPrevious) => {
    const { segments } = index;
    let lo = 0, hi = segments.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (segments[mid].end < offset || (!preferPrevious && segments[mid].end === offset)) lo = mid + 1;
      else hi = mid;
    }
    if (preferPrevious && lo > 0 && segments[lo]?.start > offset) lo--;
    const segment = segments[lo] || segments.at(-1);
    if (!segment) return null;
    return { node:segment.node, offset:Math.max(0, Math.min(segment.end - segment.start, offset - segment.start)) };
  };
  const first = locate(start, false), last = locate(end, true);
  if (!first || !last) return null;
  const range = document.createRange();
  try { range.setStart(first.node, first.offset); range.setEnd(last.node, last.offset); return range; }
  catch { return null; }
}
function findQuoteRange(root, bookmark, index = textIndex(root)) {
  if (!bookmark?.quote) return null;
  const full = index.text;
  if (bookmark.start != null &&
      full.slice(bookmark.start, bookmark.start + bookmark.quote.length) === bookmark.quote) {
    return rangeFromOffsets(root, bookmark.start, bookmark.start + bookmark.quote.length, index);
  }
  const match = findAnchorMatch(full, bookmark.quote, bookmark.prefix, bookmark.suffix)
    || findAnchorMatch(full, bookmark.quote);
  return match ? rangeFromOffsets(root, match.start, match.end, index) : null;
}
// Keep a separate range for each rendered PDF page. Evicting a layer then
// cannot collapse or move the highlight on the neighbouring page.
function pdfSpanRange(mark, page) {
  if (!page?.textLayerRendered || page.number < mark.page || page.number > mark.endPage) return null;
  const index = textIndex(page.wrapper);
  const start = page.number === mark.page ? mark.start : 0;
  const end = page.number === mark.endPage ? mark.end : index.text.length;
  if (start == null || end == null || start >= end || end > index.text.length) return null;
  return rangeFromOffsets(page.wrapper,start,end,index);
}
function highlightPdfSpan(mark) {
  for (let n=mark.page; n<=Math.min(mark.endPage,state.pdf.numPages); n++) {
    const range = pdfSpanRange(mark,state.pdfPageStates.get(n));
    if (range) highlightRange(range,mark.color);
  }
}
function bookmarkRange(bm, indexes = new Map()) {
  if (bm.endPage && state.pdf) return pdfSpanRange(bm,state.pdfPageStates.get(bm.page));
  const root = $('reader');
  const page = bm.page && state.currentFormat === 'pdf' ? root.querySelector(`[data-page="${bm.page}"]`) : null;
  const scope = page || root;
  if (!indexes.has(scope)) indexes.set(scope, textIndex(scope));
  return findQuoteRange(scope, bm, indexes.get(scope));
}
function restoreHtmlHighlights() {
  if (!state.current) return;
  clearSelectionHighlights();
  const indexes = new Map();
  for (const bm of state.current.bookmarks || []) {
    if (bm.start == null && !bm.quote) continue;
    if (bm.endPage && state.pdf) { highlightPdfSpan(bm); continue; }
    if (bm.page && state.pdf && !state.pdfPageStates.get(bm.page)?.textLayerRendered) continue;
    const range = bookmarkRange(bm, indexes);
    if (range) highlightRange(range,bm.color);
  }
}
function clearPendingSelection() {
  state.pendingSelection = state.pendingEpubSelection = null;
  $('selection-bar').classList.remove('show');
}
function clearEpubSelection() {
  if (state.pendingEpubSelection && !$('bookmark-modal').open) clearPendingSelection();
}
function onSelectionChange() {
  if (readingPaused()) return;
  if ($('bookmark-modal').open || state.currentFormat === 'epub') return;
  const selection = window.getSelection();
  state.pendingSelection = null;
  if (!selection || selection.isCollapsed || !state.current || state.currentFormat === 'cbz') {
    $('selection-bar').classList.remove('show'); return;
  }
  const text = selection.toString().trim();
  if (!text || text.length < 2) { $('selection-bar').classList.remove('show'); return; }
  const range = selection.getRangeAt(0);
  const root = $('reader');
  if (!root.contains(range.commonAncestorContainer)) { $('selection-bar').classList.remove('show'); return; }
  const first = range.startContainer.parentElement?.closest('.pdf-page');
  const last = range.endContainer.parentElement?.closest('.pdf-page');
  const startRoot = first && last ? first : root;
  const endRoot = first && last ? last : root;
  const firstIndex = textIndex(startRoot);
  const lastIndex = startRoot === endRoot ? firstIndex : textIndex(endRoot);
  const rawStart = textOffset(startRoot,range.startContainer,range.startOffset,firstIndex);
  const rawEnd = textOffset(endRoot,range.endContainer,range.endOffset,lastIndex);
  const rawQuote = range.toString();
  const start = rawStart == null ? null : rawStart + rawQuote.length - rawQuote.trimStart().length;
  const end = rawEnd == null ? null : Math.max(0, rawEnd - (rawQuote.length - rawQuote.trimEnd().length));
  state.pendingSelection = {
    quote:text, start, end,
    page:startRoot === root ? null : Number(first.dataset.page),
    endPage:endRoot === startRoot ? null : Number(last.dataset.page),
    prefix:start == null ? '' : firstIndex.text.slice(Math.max(0,start-80),start),
    suffix:end == null ? '' : lastIndex.text.slice(end,end+80)
  };
  $('selection-preview').textContent = text.slice(0,220);
  $('selection-bar').classList.add('show');
}
document.addEventListener('selectionchange', onSelectionChange);

function getColorName(color) {
  const map = {'#f3d77a':'yellow','#a8d7b4':'green','#a9c8f4':'blue','#e8b3c5':'pink','#c5b2ed':'purple'};
  return map[color] || 'yellow';
}
function openBookmarkDialog() {
  if (!state.pendingSelection || !state.current || $('bookmark-modal').open) return;
  configureBookmarkDialog(null);
  $('bookmark-quote').textContent = state.pendingSelection.quote;
  $('bookmark-note').value = '';
  $('bookmark-tag').value = '';
  state.selectedColor = '#f3d77a';
  document.querySelectorAll('.color-pick').forEach(b => b.classList.toggle('active',b.dataset.color === state.selectedColor));
  $('bookmark-modal').showModal();
}
async function saveBookmark() {
  if ($('bookmark-confirm').disabled) return;
  if (state.editingNote) {
    await saveBookmarkNote(state.editingNote);
    return;
  }
  const pending = state.pendingSelection;
  if (!pending || !state.current) return;
  const book = state.current;
  const note = $('bookmark-note').value.trim();
  if ((book.bookmarks || []).length >= 5000) {
    toast('Достигнут лимит в 5 000 закладок. Удалите старую закладку перед добавлением новой.');
    return;
  }
  if (pending.quote.length > 12000) {
    toast('Цитата слишком длинная. Максимум — 12 000 символов.');
    return;
  }
  if (note.length > 8000) {
    toast('Заметка слишком длинная. Максимум — 8 000 символов.');
    return;
  }
  const previousBookmarks = book.bookmarks || [];
  const bm = {
    id: makeId(),
    quote: pending.quote,
    prefix: pending.prefix || '',
    suffix: pending.suffix || '',
    cfi: pending.cfi || '',
    start: Number.isFinite(pending.start) ? pending.start : null,
    end: Number.isFinite(pending.end) ? pending.end : null,
    page: Number.isFinite(pending.page) ? pending.page : null,
    ...(pending.endPage ? {endPage:pending.endPage} : {}),
    chapterTitle: pending.chapterTitle || '',
    note,
    tag: $('bookmark-tag').value,
    color: state.selectedColor,
    createdAt: Date.now()
  };
  // The dialog owns the draft until the store acknowledges this revision.
  book.bookmarks = [bm, ...previousBookmarks];
  $('bookmark-error').textContent = '';
  $('bookmark-form').inert = true;
  $('bookmark-confirm').disabled = true;
  try {
    await flushState(book);
  } catch (err) {
    book.bookmarks = previousBookmarks;
    $('bookmark-error').textContent = err.message || 'Не удалось сохранить закладку';
    updateProgress();
    return;
  } finally {
    $('bookmark-form').inert = false;
    $('bookmark-confirm').disabled = false;
  }
  $('bookmark-modal').close('save');
  if (state.current !== book) return;
  clearPendingSelection();
  window.getSelection()?.removeAllRanges();
  if (bm.cfi && state.rendition) addEpubAnnotation(bm);
  else if (bm.endPage && state.pdf) highlightPdfSpan(bm);
  else {
    const range = bookmarkRange(bm);
    if (range) highlightRange(range,bm.color);
  }
  renderSidePanel();
  updateProgress();
  toast('Закладка сохранена');
}

function addEpubAnnotation(bm) {
  if (!state.rendition || !bm.cfi) return;
  try {
    try { state.rendition.annotations.remove(bm.cfi, 'highlight'); } catch {}
    state.rendition.annotations.highlight(bm.cfi, { bookmarkId: bm.id }, null, `litora-epub-mark-${getColorName(bm.color)}`, {
      fill: bm.color, 'fill-opacity': '0.35', 'mix-blend-mode': 'multiply', 'stroke': bm.color
    });
  } catch (err) { console.warn('EPUB annotation failed',err); }
}
function scrollToBookTarget(target, origin, align) {
  const surface = getReaderScrollTarget();
  const horizontal = state.isPageMode;
  const edge = horizontal ? 'left' : 'top';
  const start = horizontal ? surface.scrollLeft : surface.scrollTop;
  const size = horizontal ? surface.clientWidth : surface.clientHeight;
  const maximum = Math.max(0,(horizontal ? surface.scrollWidth : surface.scrollHeight) - size);
  const inset = align === 'center' ? Math.max(horizontal ? 20 : 24,size/3) : 18;
  const offset = target.getBoundingClientRect()[edge] - surface.getBoundingClientRect()[edge];
  const position = Math.min(maximum,Math.max(0,start + offset - inset));
  const distance = Math.abs(position - start);
  // A repeated click or a destination clamped at the end of the book must
  // neither add an empty step nor clear the Forward stack.
  if (distance > .75) jumps.record(origin);
  wheelMotion.reset();
  const behavior = distance > 3 * size ? 'instant' : scrollBehavior();
  surface.scrollTo({[edge]:position,behavior});
}
async function recoverPdfSpan(mark) {
  const request = state.pdfJump = {recovering:true};
  const active = () => state.pdfJump === request;
  try {
    const found = await findLegacyPdfSpan(mark.quote,state.pdfPageStates.values(),async entry => {
      if (entry.number % 32 === 0) await new Promise(resolve=>requestAnimationFrame(resolve));
      return active() ? pdfText(entry) : '';
    },active);
    if (!found || !active()) return false;
    request.page = state.pdfPageStates.get(found.page);
    request.last = state.pdfPageStates.get(found.endPage);
    await Promise.all([renderPdfTextLayer(found.page),renderPdfTextLayer(found.endPage)]);
    if (!active() || !state.current?.bookmarks?.includes(mark)) return false;
    // PDF.js can insert separators when constructing a text layer. Verify
    // both boundaries against that layer before persisting local offsets.
    const left = textIndex(request.page.wrapper).text;
    const right = textIndex(request.last.wrapper).text;
    if (!left.endsWith(found.left) || !right.startsWith(found.right)) return false;
    Object.assign(mark,{page:found.page, endPage:found.endPage,
      start:left.length-found.left.length, end:found.right.length});
    persistState();
    restoreHtmlHighlights();
    return true;
  } catch (error) {
    console.warn('Не удалось восстановить старую закладку PDF',error);
    return false;
  } finally {
    if (active()) {
      state.pdfJump = null;
      if (!mark.page) toast('Не удалось однозначно определить страницы этой закладки.');
    }
    for (const page of [request.page,request.last]) {
      // The jump immediately below uses the first layer on success.
      if (mark.page && page === request.page) continue;
      if (page?.textLayerRendered && !needsPdfText(page)) releasePdfTextLayer(page);
    }
  }
}

async function jumpToBookmark(id) {
  const origin = captureJump();
  state.tracker?.cancel();
  const bm = state.current?.bookmarks?.find(x => x.id === id);
  if (!bm) return;
  stopAutoScroll();
  if (bm.cfi && state.rendition) {
    try {
      const range = await displayEpubPosition(state.rendition, bm.cfi);
      if (range === undefined) return;
      if (range) {
        const selection = range.startContainer.ownerDocument.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      recordEpubJump(origin);
      addEpubAnnotation(bm);
    } catch { toast('Не удалось восстановить эту EPUB-закладку'); }
    return;
  } else if (bm.cfi) { toast('Сначала открой эту EPUB-книгу'); return; }
  if (state.pdf && !bm.page && bm.quote?.includes('\n')) {
    if (!await recoverPdfSpan(bm)) return;
  }
  if (bm.page && state.currentFormat === 'pdf') {
    const sequence = state.openSequence;
    const page = state.pdfPageStates.get(bm.page);
    if (!page) { toast('Страница закладки не найдена'); return; }
    const request = state.pdfJump = { page };
    try {
      await renderPdfTextLayer(bm.page);
    } catch {
      if (sequence === state.openSequence && request === state.pdfJump) {
        state.pdfJump = null;
        toast('Не удалось загрузить страницу PDF');
      }
      return;
    }
    if (sequence !== state.openSequence || request !== state.pdfJump) return;
    state.pdfJump = null;
  }
  const range = bookmarkRange(bm);
  if (!range) {
    const page = state.pdfPageStates.get(bm.page);
    if (page && !needsPdfText(page)) releasePdfTextLayer(page);
    toast('Фрагмент не найден. Возможно, изменился файл книги.');
    return;
  }
  scrollToBookTarget(range,origin,'center');
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}
function deleteBookmark(id) {
  if (!state.current) return;
  const removed = (state.current.bookmarks || []).find(b => b.id === id);
  state.current.bookmarks = (state.current.bookmarks || []).filter(b => b.id !== id);
  if (removed?.cfi && state.rendition) {
    try { state.rendition.annotations.remove(removed.cfi, 'highlight'); } catch (err) { console.warn('Could not remove EPUB annotation', err); }
    for (const bm of state.current.bookmarks) if (bm.cfi) addEpubAnnotation(bm);
  } else {
    restoreHtmlHighlights();
  }
  persistState();
  renderSidePanel();
  updateProgress();
  toast('Закладка удалена');
}
function configureBookmarkDialog(bookmark) {
  $('bookmark-modal').returnValue = '';
  state.editingNote = bookmark;
  $('bookmark-title').textContent = bookmark ? 'Изменить заметку' : 'Сохранить закладку';
  $('bookmark-fields').classList.toggle('hidden', Boolean(bookmark));
  $('bookmark-confirm').textContent = bookmark ? 'Сохранить заметку' : 'Сохранить закладку';
  $('bookmark-error').textContent = '';
}

async function editBookmarkNote(id) {
  const bookmark = state.current?.bookmarks?.find(item => item.id === id);
  if (!bookmark || $('bookmark-modal').open) return;
  stopAutoScroll();
  configureBookmarkDialog(bookmark);
  $('bookmark-quote').textContent = bookmark.quote;
  $('bookmark-note').value = bookmark.note || '';
  $('bookmark-modal').showModal();
  $('bookmark-note').focus();
}

async function saveBookmarkNote(bookmark) {
  const next = $('bookmark-note').value;
  if (!state.current?.bookmarks?.includes(bookmark)) return;
  if (next.length > 8000) {
    $('bookmark-error').textContent = 'Максимальная длина заметки — 8 000 символов.';
    return;
  }
  const previous = bookmark.note;
  bookmark.note = next;
  $('bookmark-confirm').disabled = true;
  try {
    await flushState();
    if (state.editingNote === bookmark) $('bookmark-modal').close('save');
    renderSidePanel();
    toast('Заметка обновлена');
  } catch (err) {
    bookmark.note = previous;
    const message = err.message || 'Не удалось обновить заметку';
    if ($('bookmark-modal').open) $('bookmark-error').textContent = message;
    else toast(message);
  } finally {
    $('bookmark-confirm').disabled = false;
  }
}

function escapeTextToHtml(text) {
  return String(text).split(/\r?\n\s*\r?\n/).map(p => `<p>${escapeHtml(p.trim()).replace(/\r?\n/g,'<br>')}</p>`).join('');
}
function fb2Title(element) {
  if (!element) return '';
  const parts = [...element.children].filter(child => child.localName === 'p');
  return parts.length ? parts.map(part => part.textContent.trim()).filter(Boolean).join(' ')
    : element.textContent.trim();
}
function fb2NodeToHtml(node, images) {
  if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) return escapeHtml(node.nodeValue);
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const name = node.localName.toLowerCase();
  if (name === 'binary') return '';
  if (name === 'image') {
    const href = node.getAttributeNS('http://www.w3.org/1999/xlink','href') || node.getAttribute('l:href') || node.getAttribute('href') || '';
    const data = images[href.replace(/^#/,'')];
    return data ? `<img src="${escapeHtml(data)}" alt="Иллюстрация">` : '';
  }
  const tags = {section:'section',title:'h3',subtitle:'h4',p:'p',emphasis:'em',strong:'strong',strikethrough:'s',sub:'sub',sup:'sup',epigraph:'blockquote',cite:'blockquote',poem:'div',stanza:'div',v:'p','text-author':'p',a:'span'};
  const id = node.getAttribute('id');
  const anchor = id ? ` id="fb2-${escapeHtml(id)}"` : '';
  const href = name === 'a' && (node.getAttributeNS('http://www.w3.org/1999/xlink','href') || node.getAttribute('href'));
  const tag = href?.startsWith?.('#') ? 'a' : tags[name] || 'div';
  const link = tag === 'a' ? ` href="#fb2-${escapeHtml(href.slice(1))}"` : '';
  const inner = Array.from(node.childNodes).map(n => fb2NodeToHtml(n,images)).join('');
  if (name === 'empty-line') return '<br>';
  const cls = name === 'v' ? ' class="poem-line"' : '';
  return `<${tag}${cls}${anchor}${link}>${inner}</${tag}>`;
}
function parseFb2(bytes) {
  const text = decodeTextBytes(bytes);
  const doc = new DOMParser().parseFromString(text,'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Некорректный XML в FB2');
  const images = Object.create(null);
  for (const bin of doc.getElementsByTagNameNS('*', 'binary')) {
    const id = bin.getAttribute('id');
    const mime = bin.getAttribute('content-type') || 'image/jpeg';
    const data = (bin.textContent || '').replace(/\s/g, '');
    if (id && /^image\/(?:png|jpe?g|gif|webp|avif)$/i.test(mime) && /^[a-z0-9+/]+=*$/i.test(data)) {
      images[id] = `data:${mime.replace(/^image\/jpg$/i, 'image/jpeg')};base64,${data}`;
    }
  }
  const chapters = [];
  function addSection(section, fallbackTitle) {
    const titleEl = Array.from(section.children).find(el => el.localName === 'title');
    const title = fb2Title(titleEl) || fallbackTitle;
    const content = [...section.childNodes].filter(n => n !== titleEl);
    const html = content.map(n => fb2NodeToHtml(n, images)).join('');
    if (html.trim() || titleEl) chapters.push({ title, html, id: section.getAttribute('id') });
  }
  for (const body of doc.getElementsByTagNameNS('*', 'body')) {
    const parts = [...body.children];
    let preamble = [];
    function addPreamble() {
      if (preamble.length) {
        chapters.push({ title: body.getAttribute('name') || 'Вступление', html: preamble.map(n => fb2NodeToHtml(n, images)).join('') });
        preamble = [];
      }
    }
    for (const part of parts) {
      if (part.localName === 'section') { addPreamble(); addSection(part, `Глава ${chapters.length + 1}`); }
      else preamble.push(part);
    }
    addPreamble();
  }
  const info = doc.getElementsByTagNameNS('*', 'title-info')[0];
  const title = info?.getElementsByTagNameNS('*','book-title')[0]?.textContent?.trim();
  const authorParts = [...(info?.getElementsByTagNameNS('*','author') || [])].map(a =>
    ['first-name','middle-name','last-name'].map(tag => a.getElementsByTagNameNS('*',tag)[0]?.textContent?.trim()).filter(Boolean).join(' ')
    || a.getElementsByTagNameNS('*','nickname')[0]?.textContent?.trim()).filter(Boolean);
  const coverImage = info?.getElementsByTagNameNS('*','coverpage')[0]?.getElementsByTagNameNS('*','image')[0];
  const coverHref = coverImage?.getAttributeNS('http://www.w3.org/1999/xlink','href') || coverImage?.getAttribute('href') || '';
  const cover = images[coverHref.replace(/^#/,'')] || '';
  return { chapters, title, author: authorParts.join(', '), cover };
}
async function readText(bytes) { return decodeTextBytes(bytes); }
function makeChapter(title, html) {
  const section = document.createElement('section');
  section.className = 'chapter';
  const heading = document.createElement('h2');
  heading.className = 'chapter-heading';
  heading.textContent = title || '';
  section.appendChild(heading);
  const content = document.createElement('div');
  content.className = 'chapter-content';
  content.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS:['style','form','input','button','textarea','select','iframe','video','audio','svg','math','link','meta','base'], FORBID_ATTR:['style'], USE_PROFILES:{ html:true } });
  section.appendChild(content);
  for (const a of content.querySelectorAll('a[href]')) {
    if (/^https?:\/\//i.test(a.getAttribute('href'))) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  }
  $('reader').appendChild(section);
  return section;
}
function blobToDataUrl(blob) {
  if (blob.size > 1_490_000) return Promise.resolve('');
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать изображение'));
    reader.readAsDataURL(blob);
  });
}
async function coverThumbnail(blob) {
  // Limit both the pixel dimensions and the amount of data sent with the library.
  if (!blob.size || blob.size > 24 * 1024 * 1024) return '';
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
    const scale = Math.min(1,384 / bitmap.width,512 / bitmap.height);
    if (scale === 1 && blob.size < 180000) return blobToDataUrl(blob);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/webp',.84);
  } catch { return blobToDataUrl(blob); }
  finally { bitmap?.close(); }
}
function imageMimeFromName(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return ({ jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp', avif:'image/avif' })[ext] || 'application/octet-stream';
}
function countWords(text) {
  const pattern = /[\p{L}\p{N}]+/gu;
  let count = 0;
  while (pattern.test(text || '')) count++;
  return count;
}
function displayEpub(rendition, target) {
  // epub.js reports section failures via an event and can leave display() pending.
  let fail, timer;
  const error = new Promise((_, reject) => {
    fail = err => reject(err instanceof Error ? err : new Error('Не удалось отобразить главу EPUB'));
    rendition.on('displayerror', fail);
    timer = setTimeout(fail, 45000);
  });
  return Promise.race([Promise.resolve().then(() => rendition.display(target)), error])
    .finally(() => { clearTimeout(timer); rendition.off('displayerror', fail); });
}
async function displayEpubPosition(rendition, cfi, options = {}) {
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
async function displayEpubPositionNow(rendition, cfi, isCurrent = () => true, options = {}) {
  const book = rendition.book;
  const manager = rendition.manager;
  const flow = rendition.settings?.flow || manager?.settings?.flow;
  const section = cfi && book.spine.get(cfi);
  if (!section || !isEpubContinuousFlow(flow, manager?.isPaginated)) {
    await displayEpub(rendition, cfi || undefined);
    if (!isCurrent()) return undefined;
    await waitForEpubLayout();
    if (!isCurrent()) return undefined;
    return cfi ? rendition.getRange(cfi) : null;
  }
  // When the spine view is already present, do not call rendition.display():
  // epub.js 0.3.93 first scrolls an existing view to its section start and only
  // then applies the CFI offset. Scroll directly to the saved range instead.
  let view = getEpubSectionView(manager, section);
  if (!view) {
    // For a new view, pass the CFI itself so epub.js positions it before the
    // iframe is shown rather than visibly opening at the top of the section.
    await displayEpub(rendition, cfi);
    if (!isCurrent()) return undefined;
  }
  await waitForEpubManagerQueue(manager, isCurrent);
  if (!isCurrent()) return undefined;
  view = await waitForEpubSectionView(manager, section, isCurrent);
  if (!view || !isCurrent()) return undefined;
  await waitForEpubLayout();
  if (!isCurrent()) return undefined;

  let range = null;
  const rangeDeadline = Date.now() + 5000;
  while (!range && Date.now() < rangeDeadline && isCurrent()) {
    try { range = view.contents?.range(cfi) || null; } catch {}
    if (!range) await delay(35);
  }
  if (!range) throw new Error('Не найдена сохранённая позиция EPUB');

  await waitForEpubRangeLayout(view, range, isCurrent);
  if (!isCurrent()) return undefined;

  const container = manager.container;
  const isVisible = () => {
    const containerRect = container.getBoundingClientRect();
    const iframeRect = view.iframe.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    // Range rectangles are relative to the iframe viewport, while the
    // manager container rectangle is relative to the host window.
    const rangeTop = iframeRect.top + rect.top;
    const rangeBottom = iframeRect.top + rect.bottom;
    return rect.height > 0 && rangeBottom > containerRect.top + 4 && rangeTop < containerRect.bottom - 4
      && iframeRect.bottom > containerRect.top && iframeRect.top < containerRect.bottom;
  };

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!isCurrent()) return undefined;
    const margin = options.align === 'start' ? 0 : Math.max(24, Math.round(container.clientHeight / 3));
    await scrollEpubRange(manager, view, range, margin, isCurrent);
    await waitForEpubLayout();
    if (!isCurrent()) return undefined;
    try { range = view.contents?.range(cfi) || range; } catch {}
    if (isVisible()) return range;
    await delay(60 * (attempt + 1));
  }
  throw new Error(`Не удалось восстановить позицию EPUB: ${section.href}`);
}
async function waitForEpubRenditionAttached(rendition, sequence, timeout = 8000) {
  if (rendition?.started) await rendition.started;
  if (sequence !== state.openSequence) return false;
  if (rendition?.manager?.container) return true;

  await new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      rendition.off?.('attached', onAttached);
    };
    const onAttached = () => {
      cleanup();
      resolve(true);
    };
    rendition.on('attached', onAttached);
    timer = setTimeout(() => {
      cleanup();
      reject(new Error('EPUB: менеджер отображения не прикрепился к читалке'));
    }, timeout);
  });

  return sequence === state.openSequence && Boolean(rendition?.manager?.container);
}

async function openEpub(bytes, bookRecord, sequence) {
  let resolveRenditionReady;
  const renditionReady = new Promise(resolve => { resolveRenditionReady = resolve; });
  state.epubRenditionReady = renditionReady;
  state.resolveEpubRenditionReady = resolveRenditionReady;
  const { default:ePub } = await import('epubjs');
  if (sequence !== state.openSequence) return;
  const book = ePub();
  // epub.js leaves its navigation promise pending if a declared NAV/NCX is missing.
  const loadNavigation = book.loadNavigation.bind(book);
  book.loadNavigation = async pkg => {
    try { return await loadNavigation(pkg); }
    catch (err) {
      if (sequence !== state.openSequence) return;
      console.warn('Оглавление EPUB недоступно, используются главы spine', err);
      return loadNavigation({});
    }
  };
  state.epub = book;
  await book.open(bookBuffer(bytes), 'binary');
  let navigationTimer;
  const navigation = await Promise.race([
    book.loaded.navigation,
    new Promise((_, reject) => {
      navigationTimer = setTimeout(() => reject(new Error('Не удалось загрузить навигацию EPUB')), 45000);
    })
  ]).finally(() => clearTimeout(navigationTimer));
  if (sequence !== state.openSequence) return;
  console.info('Litora: EPUB navigation promise resolved');

  // Navigation and resource replacement are independent epub.js phases.
  // Publish the NCX/NAV as soon as it is parsed; do not wait for book.opened,
  // which resolves only after the archive's resources have been prepared.
  const builtToc = buildEpubToc(book, navigation);
  state.currentToc = builtToc.items;
  state.currentTocStatus = state.currentToc.length ? 'ready' : 'empty';
  state.currentTocIndex = -1;
  console.info('Litora: EPUB TOC prepared', {
    source: builtToc.source,
    entries: state.currentToc.length,
    spineEntries: book.spine?.spineItems?.length || 0
  });
  renderSidePanel();

  let openedTimer;
  try {
    await Promise.race([
      book.opened,
      new Promise((_, reject) => {
        openedTimer = setTimeout(() => reject(new Error('Не удалось подготовить ресурсы EPUB')), 45000);
      })
    ]);
  } finally { clearTimeout(openedTimer); }
  if (sequence !== state.openSequence) return;
  console.info('Litora: EPUB archive resources ready');

  const metadata = await book.loaded.metadata;
  if (sequence !== state.openSequence) return;
  if (metadata?.title) bookRecord.title = metadata.title;
  const creator = metadata?.creator;
  if (creator) bookRecord.author = Array.isArray(creator) ? creator.join(', ') : creator;
  let coverUrl = '';
  try {
    if (!bookRecord.coverDataUrl) coverUrl = await book.coverUrl();
    if (coverUrl) {
      const response = await fetch(coverUrl);
      if (response.ok) {
        const blob = await response.blob();
        if (/^image\/(?:png|jpeg|gif|webp|avif)$/i.test(blob.type)) bookRecord.coverDataUrl = await coverThumbnail(blob);
      }
    }
  } catch (err) { console.warn('EPUB cover could not be loaded', err); }
  // The EPUB archive owns cached object URLs until the book is destroyed.
  if (sequence !== state.openSequence) return;
  const settings = currentSettings();
  // epub.js continuous manager scrolls its own .epub-container. The previous
  // reader element had auto height, so its child's height:100% could not resolve;
  // the outer viewport scrolled instead and epub.js never loaded later spine items.
  $('reader').classList.remove('page-mode');
  $('reader').classList.add('epub-reader');
  $('reader-viewport').classList.add('epub-viewport');
  const host = document.createElement('div');
  host.className = 'epub-host';
  $('reader').appendChild(host);
  const rendition = book.renderTo(host, getEpubRenderOptions(settings.readingMode));
  state.rendition = rendition;
  rendition.on('rendered', (_section, view) => {
    if (sequence === state.openSequence) attachBookLinks(view,sequence);
    if (sequence === state.openSequence) attachEpubWheelForwarding(rendition, view,
      wheelSettings, event => sequence === state.openSequence && manualInput(event), wheelMotion);
  });
  rendition.on('removed', (_section, view) => {
    if (state.pendingEpubSelection === view.contents?.document) clearEpubSelection();
    detachEpubWheelForwarding(view);
  });
  rendition.on('displayerror', error => console.error('Litora EPUB display error', error));
  updateReadingMode();
  applyEpubTheme();
  rendition.on('keydown', event => { if (sequence === state.openSequence) handleReaderKey(event); });
  rendition.on('selected',(cfiRange,contents)=>{
    if (sequence !== state.openSequence || readingPaused() || $('bookmark-modal').open) return;
    const selection = contents.window.getSelection();
    const quote = selection?.toString()?.trim();
    if (!quote) return;
    const range = selection.getRangeAt(0);
    const prefix = range.startContainer.textContent?.slice(Math.max(0,range.startOffset-60),range.startOffset) || '';
    const suffix = range.endContainer.textContent?.slice(range.endOffset,range.endOffset+60) || '';
    state.pendingEpubSelection = contents.document;
    state.pendingSelection = { quote, cfi:cfiRange, prefix, suffix, chapterTitle:contents.document.title || '' };
    $('selection-preview').textContent = quote.slice(0,220);
    $('selection-bar').classList.add('show');
  });
  rendition.on('relocated',location=>{
    if (sequence !== state.openSequence) return;
    if (readingPaused() && state.ready) return;
    state.currentLocation = location;
    if (location?.start?.cfi) bookRecord.cfi = location.start.cfi;
    const progress = getEpubProgress(location, book);
    if (Number.isFinite(progress)) bookRecord.progress = progress;
    bookRecord.lastRead = Date.now();
    updateProgress(bookRecord.progress);
    persistState();
  });
  // A Rendition object exists before epub.js has attached its manager and
  // created the actual scroll container. Do not release queued TOC clicks
  // until the "attached" event confirms that the continuous manager is ready.
  state.epubIndexReady = false;
  const managerAttached = await waitForEpubRenditionAttached(rendition, sequence);
  if (!managerAttached || sequence !== state.openSequence) return;

  // Enqueue the initial saved-position restore before releasing queued TOC
  // clicks. A click made while the EPUB is opening can then supersede this
  // restore in the latest-task queue instead of waiting for an unnecessary
  // jump to the previous reading position.
  const initialPosition = state.pendingTocNavigation
    ? Promise.resolve()
    : displayEpubPosition(rendition, bookRecord.cfi, { align:'start' });
  if (state.epubRenditionReady === renditionReady) {
    state.resolveEpubRenditionReady = null;
    resolveRenditionReady(true);
  }
  try {
    await initialPosition;
  } catch (displayError) {
    if (sequence !== state.openSequence) return;
    if (!bookRecord.cfi) throw displayError;
    console.warn('Saved EPUB position is no longer valid; opening from the beginning', displayError);
    bookRecord.cfi = '';
    bookRecord.progress = 0;
    await displayEpub(rendition);
    toast('Старая позиция чтения не подошла к этой версии EPUB. Книга открыта с начала.');
  }
  if (sequence !== state.openSequence) return;
  // epub.js computes percentage progress from generated CFI locations. Build
  // them in the background so opening a large book is not blocked.
  if (book.locations && typeof book.locations.generate === 'function') {
    state.epubIndexing = book.locations.generate(1200).then(() => {
      if (sequence !== state.openSequence) return;
      state.epubIndexReady = true;
      if (readingPaused()) return;
      const current = rendition.currentLocation?.();
      const percentage = getEpubProgress(current, book);
      if (Number.isFinite(percentage)) {
        bookRecord.progress = percentage;
        updateProgress(percentage);
        persistState();
      }
    }).catch(err => console.warn('EPUB progress map could not be generated', err));
  }
  const activeHref = String(state.currentLocation?.start?.href || '').split('#')[0];
  for (const item of state.currentToc) {
    if (item.resource || !String(item.href).trim().startsWith('#')) continue;
    const resolved = resolveEpubTocTarget(book, item.href, activeHref);
    item.resource = (resolved || '').split('#')[0];
  }

  for (const bm of bookRecord.bookmarks || []) if (bm.cfi) addEpubAnnotation(bm);
  state.currentWordCount = 0;
  persistState();
}
function applyEpubTheme() {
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
function pdfGeometry(page, available) {
  const scale = Math.min(1.25, available / page.getViewport({ scale:1 }).width);
  return page.getViewport({ scale });
}

function sizePdfPage(entry, viewport) {
  const { wrapper, textLayer } = entry;
  entry.viewport = viewport;
  entry.pixelWidth = Math.ceil(viewport.width);
  entry.pixelHeight = Math.ceil(viewport.height);
  wrapper.style.width = viewport.width + 'px';
  wrapper.style.aspectRatio = viewport.width + ' / ' + viewport.height;
  wrapper.style.setProperty('--scale-factor', String(viewport.scale));
  textLayer.style.width = viewport.width + 'px';
  textLayer.style.height = viewport.height + 'px';
}

// A saved page can be shown before any of the preceding pages are parsed.
async function ensurePdfPage(entry) {
  if (entry.page) return entry.page;
  if (!entry.loading) {
    entry.loading = state.pdf.getPage(entry.number).then(page => {
      if (entry.sequence !== state.openSequence) return null;
      entry.page = page;
      const viewport = pdfGeometry(page, entry.available);
      if (viewport.width !== entry.viewport.width || viewport.height !== entry.viewport.height) {
        const container = $('reader-viewport');
        const rect = entry.wrapper.getBoundingClientRect();
        const above = rect.bottom <= container.getBoundingClientRect().top;
        sizePdfPage(entry,viewport);
        if (above && state.ready) {
          const delta = entry.wrapper.getBoundingClientRect().height - rect.height;
          if (delta) container.scrollBy({top:delta,behavior:'instant'});
        }
      }
      return page;
    }).finally(() => { entry.loading = null; });
  }
  return entry.loading;
}

async function pdfContent(entry) {
  if (!entry.contentTask) {
    entry.contentTask = ensurePdfPage(entry).then(page => page?.getTextContent())
      .finally(() => { entry.contentTask = null; });
  }
  return entry.contentTask;
}
async function pdfText(entry) {
  if (entry.text !== undefined) return entry.text;
  const content = await pdfContent(entry);
  if (!content) return '';
  const text = content.items.map(item => item.str || '').join('');
  if (entry.sequence === state.openSequence && entry.text === undefined) {
    entry.words = countWords(content.items.map(item => item.str || '').join(' '));
    if (state.pdfTextSize + text.length <= 8_000_000) {
      entry.text = text;
      state.pdfTextSize += text.length;
    }
  }
  return text;
}

async function indexPdf(sequence) {
  let words = 0;
  const entries = [...state.pdfPageStates.values()];
  for (let i=0; i<entries.length; i+=4) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    if (sequence !== state.openSequence) return;
    const batch = entries.slice(i,i+4);
    await Promise.allSettled(batch.map(pdfText));
    if (sequence !== state.openSequence) return;
    for (const entry of batch) words += entry.words || 0;
  }
  state.currentWordCount = words;
  if (state.activePanel === 'details') {
    const count = document.querySelector('#side-panel .detail-words');
    const duration = document.querySelector('#side-panel .detail-minutes');
    if (count) count.textContent = words.toLocaleString('ru-RU');
    if (duration) duration.textContent = words ? Math.ceil(words/220) + ' мин' : '—';
  }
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

async function renderPdfPage(pageNumber) {
  const pageState = state.pdfPageStates.get(pageNumber);
  if (!pageState || pageState.rendered) return null;
  if (!await ensurePdfPage(pageState) || pageState.sequence !== state.openSequence || pageState.rendered) return null;
  if (!pageState.visible) return null;
  if (pageState.renderTask) return pageState.renderTask.promise;
  if (!pageState.canvas.width || !pageState.canvas.height) {
    pageState.canvas.width = pageState.pixelWidth;
    pageState.canvas.height = pageState.pixelHeight;
  }
  const context = pageState.canvas.getContext('2d', { alpha:false });
  if (!context) throw new Error('Не удалось создать холст для страницы PDF');
  const task = pageState.page.render({ canvasContext:context, viewport:pageState.viewport });
  pageState.renderTask = task;
  try {
    await task.promise;
    pageState.rendered = true;
  } finally {
    pageState.renderTask = null;
    if (!pageState.visible) {
      pageState.canvas.width = 0;
      pageState.canvas.height = 0;
      pageState.rendered = false;
    }
  }
  return null;
}
function needsPdfText(page) {
  return page.visible || page.keepTextLayer || state.pdfJump?.page === page || state.pdfJump?.last === page;
}
function releasePdfTextLayer(page) {
  textIndexes.delete(page.wrapper);
  if (window.CSS?.highlights) {
    for (const [name, highlights] of CSS.highlights) {
      if (!name.startsWith('litora-')) continue;
      for (const range of highlights) {
        if (page.textLayer.contains(range.startContainer)) highlights.delete(range);
      }
    }
  }
  page.textLayer.replaceChildren();
  page.textLayerRendered = false;
}
async function renderPdfTextLayer(pageNumber, textContent = null) {
  const pageState = state.pdfPageStates.get(pageNumber);
  if (!pageState || pageState.textLayerRendered) return;
  if (pageState.textLayerTask) return pageState.textLayerTask;
  const sequence = pageState.sequence;
  pageState.textLayerTask = (async () => {
    const content = textContent || await pdfContent(pageState);
    if (sequence !== state.openSequence || !needsPdfText(pageState)) return;
    pageState.textLayer.replaceChildren();
    try {
      if (pdfjsLib.TextLayer) {
        const layer = new pdfjsLib.TextLayer({
          textContentSource:content,
          container:pageState.textLayer,
          viewport:pageState.viewport
        });
        await layer.render();
      } else {
        pageState.textLayer.textContent = content.items.map(item => item.str).join('');
      }
    } catch (error) {
      console.warn('PDF text layer fallback', error);
      pageState.textLayer.textContent = content.items.map(item => item.str).join('');
    }
    if (sequence !== state.openSequence || !needsPdfText(pageState)) {
      pageState.textLayer.replaceChildren();
      return;
    }
    pageState.textLayerRendered = true;
    if (state.ready) {
      let index;
      for (const mark of state.current.bookmarks || []) {
        if (mark.endPage) {
          const range = pdfSpanRange(mark,pageState);
          if (range) highlightRange(range,mark.color);
          continue;
        }
        if (mark.page !== pageNumber) continue;
        index ||= textIndex(pageState.wrapper);
        const range = findQuoteRange(pageState.wrapper, mark, index);
        if (range) highlightRange(range, mark.color);
      }
    }
  })().finally(() => { pageState.textLayerTask = null; });
  return pageState.textLayerTask;
}
let pdfjsLib;
async function openPdf(bytes, sequence) {
  pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (sequence !== state.openSequence) return;
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const loading = pdfjsLib.getDocument({
    data: bytes, isEvalSupported: false, enableXfa: false,
    cMapUrl: new URL('./pdf-assets/cmaps/', document.baseURI).href, cMapPacked: true,
    standardFontDataUrl: new URL('./pdf-assets/standard_fonts/', document.baseURI).href
  });
  state.pdfLoading = loading;
  const pdfDocument = await loading.promise;
  if (sequence !== state.openSequence) { try { await pdfDocument.destroy(); } catch {} return; }
  state.pdf = pdfDocument;
  const viewportRoot = $('reader');
  const available = Math.max(320, viewportRoot.clientWidth - 88);
  const number = Math.max(1,Math.min(pdfDocument.numPages, state.current.pdfAnchor?.page ||
    1 + Math.floor((state.current.progress || 0) * (pdfDocument.numPages - 1))));
  const initial = await pdfDocument.getPage(number);
  if (sequence !== state.openSequence) return;
  const estimate = pdfGeometry(initial,available);
  state.pdfTextSize = 0;
  state.pdfResize = new ResizeObserver(entries => {
    if (sequence !== state.openSequence) return;
    for (const { target, contentRect } of entries) {
      const page = state.pdfPageStates.get(Number(target.dataset.page));
      if (page) page.textLayer.style.transform = `scale(${contentRect.width / page.viewport.width})`;
    }
  });
  const canObserve = typeof IntersectionObserver !== 'undefined';
  if (canObserve) {
    state.pdfObserver = new IntersectionObserver(entries => {
      if (sequence !== state.openSequence) return;
      for (const entry of entries) {
        const pageNumber = Number(entry.target.dataset.page);
        const pageState = state.pdfPageStates.get(pageNumber);
        if (pageState) pageState.visible = entry.isIntersecting;
        if (entry.isIntersecting && pageState) {
          void renderPdfPage(pageNumber).catch(err => console.error('PDF page render failed', err));
          void renderPdfTextLayer(pageNumber).catch(err => console.error('PDF text layer failed', err));
        } else {
          if (pageState?.textLayerRendered && !needsPdfText(pageState)) {
            releasePdfTextLayer(pageState);
          }
          if (pageState?.rendered) {
            pageState.canvas.width = 0;
            pageState.canvas.height = 0;
            pageState.rendered = false;
          }
        }
      }
    }, { root:$('reader-viewport'), rootMargin:'900px 0px' });
  }
  const fragment = document.createDocumentFragment();
  for (let pageNum=1; pageNum<=pdfDocument.numPages; pageNum++) {
    const wrapper = document.createElement('div');
    wrapper.className = 'pdf-page';
    wrapper.dataset.page = String(pageNum);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 0;
    const textLayer = document.createElement('div');
    textLayer.className = 'pdf-text-layer';
    wrapper.append(canvas,textLayer);
    fragment.append(wrapper);
    const entry = { number:pageNum, available, page:pageNum === number ? initial : null,
      canvas, wrapper, textLayer, sequence, visible:!canObserve || pageNum === number, rendered:false, textLayerRendered:false };
    sizePdfPage(entry,estimate);
    state.pdfPageStates.set(pageNum,entry);
  }
  viewportRoot.append(fragment);
  for (const entry of state.pdfPageStates.values()) {
    state.pdfResize.observe(entry.wrapper);
    if (!canObserve || entry.number === number) {
      await Promise.all([renderPdfTextLayer(entry.number),renderPdfPage(entry.number)]);
      if (sequence !== state.openSequence) return;
    }
  }
  state.currentToc = Array.from({length:state.pdf.numPages},(_,i)=>({label:`Страница ${i+1}`,page:i+1}));
}
async function openCbz(bytes, sequence) {
  const { default:JSZip } = await import('jszip');
  if (sequence !== state.openSequence) return;
  const zip = await JSZip.loadAsync(bytes);
  if (sequence !== state.openSequence) return;
  const files = Object.values(zip.files).filter(file =>
    !file.dir &&
    !file.name.split('/').some(part => part === '__MACOSX' || part.startsWith('.')) &&
    /\.(jpe?g|png|gif|webp|avif)$/i.test(file.name)
  );
  const names = new Intl.Collator(undefined, {numeric:true});
  files.sort((a,b) => names.compare(a.name, b.name));
  if (!files.length) throw new Error('В архиве комикса не найдены изображения');

  const totalBytes = files.reduce((sum, file) => sum + Number(file._data?.uncompressedSize || 0), 0);
  if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_CBZ_EXPANDED) {
    throw new Error('Комикс слишком большой для безопасной распаковки (лимит 1 ГБ)');
  }

  const loads = state.cbzLoads;
  const loadPage = async (file, image, shell, index) => {
    if (sequence !== state.openSequence || shell.dataset.visible !== 'true' || image.dataset.loaded === 'true') return;
    if (loads.has(index)) return loads.get(index);
    let failed = false;
    const pending = (async () => {
      if (file._data?.uncompressedSize > MAX_CBZ_PAGE) throw new Error(`Страница ${index + 1} превышает лимит 100 МБ`);
      const rawBlob = await file.async('blob');
      if (sequence !== state.openSequence || shell.dataset.visible !== 'true' || !image.isConnected) return;
      if (rawBlob.size > MAX_CBZ_PAGE) throw new Error(`Страница ${index + 1} превышает лимит 100 МБ`);
      const mime = imageMimeFromName(file.name);
      const blob = /^image\/(?:jpeg|png|gif|webp|avif)$/i.test(rawBlob.type)
        ? rawBlob : new Blob([rawBlob], { type:mime });
      const url = URL.createObjectURL(blob);
      state.objectUrls.push(url);
      image.dataset.objectUrl = url;
      image.dataset.loaded = 'true';
      image.src = url;
      if (index === 0 && !state.current.coverDataUrl) {
        const cover = await coverThumbnail(blob);
        if (cover && sequence === state.openSequence && state.current) {
          state.current.coverDataUrl = cover;
          persistState();
          if (state.view === 'reader') renderLibrary();
        }
      }
    })().catch(error => {
      failed = true;
      if (sequence === state.openSequence) {
        console.error('CBZ page load failed', error);
        toast(error.message || 'Не удалось загрузить страницу комикса');
      }
    }).finally(() => {
      loads.delete(index);
      if (!failed && sequence === state.openSequence && shell.dataset.visible === 'true' && image.dataset.loaded !== 'true') {
        void loadPage(file, image, shell, index);
      }
    });
    loads.set(index, pending);
    return pending;
  };

  const unloadPage = image => {
    const url = image.dataset.objectUrl;
    if (url) {
      URL.revokeObjectURL(url);
      state.objectUrls = state.objectUrls.filter(item => item !== url);
      delete image.dataset.objectUrl;
    }
    image.removeAttribute('src');
    delete image.dataset.loaded;
  };

  const shells = [];
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < files.length; index += 1) {
    if (sequence !== state.openSequence) return;
    const shell = document.createElement('div');
    shell.className = 'comic-page-shell';
    shell.dataset.pageIndex = String(index);
    const image = document.createElement('img');
    image.className = 'comic-page';
    image.alt = `Страница ${index + 1}`;
    image.loading = 'lazy';
    image.decoding = 'async';
    // Keep the measured aspect ratio when an offscreen page is unloaded.
    image.addEventListener('load', () => {
      if (!image.naturalWidth || !image.naturalHeight) return;
      image.width = image.naturalWidth;
      image.height = image.naturalHeight;
      image.style.aspectRatio = image.naturalWidth + ' / ' + image.naturalHeight;
    }, {once:true});
    shell.appendChild(image);
    fragment.appendChild(shell);
    shells.push({ shell, image, file:files[index], index });
  }

  $('reader').append(fragment);
  state.comicPages = shells;
  // Measure only the saved page and the neighbours that can resize above
  // it. Start observers after restoration, so they cannot unload them early.
  const resume = state.current.cbzAnchor?.page;
  if (shells[resume - 1]) {
    const nearby = shells.slice(Math.max(0, resume - 4),resume + 1);
    await Promise.all(nearby.map(item => {
      item.shell.dataset.visible = 'true';
      item.image.loading = 'eager';
      return loadPage(item.file,item.image,item.shell,item.index);
    }));
    if (sequence !== state.openSequence) return;
  }
  const updateVisiblePages = () => {
    if (sequence !== state.openSequence) return;
    const viewportRect = $('reader-viewport').getBoundingClientRect();
    for (const item of shells) {
      const rect = item.shell.getBoundingClientRect();
      const visible = rect.bottom > viewportRect.top - 900 && rect.top < viewportRect.bottom + 900;
      item.shell.dataset.visible = visible ? 'true' : 'false';
      if (visible) void loadPage(item.file, item.image, item.shell, item.index);
      else unloadPage(item.image);
    }
  };

  if (typeof IntersectionObserver !== 'undefined') {
    state.cbzObserver = new IntersectionObserver(entries => {
      if (sequence !== state.openSequence) return;
      for (const entry of entries) {
        const item = shells[Number(entry.target.dataset.pageIndex)];
        if (!item) continue;
        item.shell.dataset.visible = entry.isIntersecting ? 'true' : 'false';
        if (entry.isIntersecting) void loadPage(item.file, item.image, item.shell, item.index);
        else unloadPage(item.image);
      }
    }, { root:$('reader-viewport'), rootMargin:'900px 0px' });

  } else {
    state.cbzScrollHandler = updateVisiblePages;
    $('reader-viewport').addEventListener('scroll', state.cbzScrollHandler, { passive:true });
  }

  state.currentToc = files.map((_, index) => ({ label: `Страница ${index + 1}`, index }));
  state.currentWordCount = 0;
}
async function openNonEpub(bytes, bookRecord, sequence) {
  const format = bookRecord.format;
  if (format === 'mobi') {
    state.mobiController = new AbortController();
    const parsed = await loadMobi(bytes, state.mobiController.signal);
    if (sequence !== state.openSequence) return;
    if (parsed.title) bookRecord.title = parsed.title;
    if (parsed.author) bookRecord.author = parsed.author;
    if (!bookRecord.coverDataUrl && /^image\/(png|jpeg|gif|webp|avif)$/i.test(parsed.cover?.type)) {
      try { bookRecord.coverDataUrl = await coverThumbnail(parsed.cover); }
      catch { /* A missing cover does not affect the text. */ }
    }
    if (sequence !== state.openSequence) return;
    const images = parsed.images.map(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      state.objectUrls.push(url);
      return url;
    });
    for (const part of parsed.chapters) {
      const section = makeChapter('', part.html);
      section.querySelector('.chapter-heading').remove();
      for (const image of section.querySelectorAll('img[data-illustration]')) {
        const src = images[Number(image.dataset.illustration)];
        if (src) image.src = src;
        else image.remove();
      }
      if (!section.textContent.trim() && !section.querySelector('img')) { section.remove(); continue; }
      const headings = [...section.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(h => h.textContent.trim());
      if (headings.length) {
        for (const element of headings) state.currentToc.push({label:element.textContent.trim(), element});
      } else {
        const label = part.label || section.textContent.trim().split(/\n/)[0].slice(0,70) || 'Иллюстрация';
        state.currentToc.push({label, element:section});
      }
    }
    if (!state.currentToc.length) throw new Error('В MOBI не найдено содержимое');
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'fb2') {
    const parsed = parseFb2(bytes);
    if (!parsed.chapters.length) throw new Error('В FB2 не найден текст книги');
    if (parsed.title) bookRecord.title = parsed.title;
    if (parsed.author) bookRecord.author = parsed.author;
    if (!bookRecord.coverDataUrl && parsed.cover && parsed.cover.length <= 2_000_000 && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(parsed.cover)) bookRecord.coverDataUrl = parsed.cover;
    for (const ch of parsed.chapters) {
      const section = makeChapter(ch.title, ch.html);
      if (ch.id) section.id = 'fb2-' + ch.id;
      for (const heading of section.querySelectorAll('.chapter-heading, section > h3')) {
        state.currentToc.push({ label: fb2Title(heading), element: heading });
      }
    }
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'txt') {
    const text = await readText(bytes);
    if (sequence !== state.openSequence) return;
    makeChapter(bookRecord.title || bookRecord.name,escapeTextToHtml(text));
    state.currentToc = [...$('reader').querySelectorAll('.chapter-content p')]
      .filter(p => !p.querySelector('br') && p.textContent.length <= 110 &&
        /^(?:(?:глава|часть|книга)\s+(?:\d+|[ivxlcdm]+)(?:$|[. :—–-])|(?:пролог|эпилог)$)/iu.test(p.textContent.trim()))
      .map(element => ({label:element.textContent.trim(),element}));
    if (state.currentToc.length < 2) state.currentToc = [{label:'Весь текст',index:0}];
    state.currentWordCount = countWords(text);
  } else if (format === 'md' || format === 'markdown') {
    const { marked } = await import('marked');
    if (sequence !== state.openSequence) return;
    const html = await marked.parse(decodeTextBytes(bytes));
    if (sequence !== state.openSequence) return;
    makeChapter(bookRecord.title || bookRecord.name,html);
    state.currentToc = [{label:'Весь документ',index:0}];
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'docx') {
    const { default:mammoth } = await import('mammoth/mammoth.browser');
    if (sequence !== state.openSequence) return;
    const result = await mammoth.convertToHtml({ arrayBuffer:bookBuffer(bytes) });
    if (sequence !== state.openSequence) return;
    makeChapter(bookRecord.title || bookRecord.name,result.value);
    state.currentToc = [{label:'Документ',index:0}];
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'html' || format === 'htm') {
    const text = await readText(bytes);
    if (sequence !== state.openSequence) return;
    const parsed = new DOMParser().parseFromString(text,'text/html');
    makeChapter(parsed.title || bookRecord.title || bookRecord.name,parsed.body.innerHTML);
    state.currentToc = [{label:parsed.title || 'Документ',index:0}];
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'rtf') {
    const plain = rtfToText(decodeRtfSource(bytes));
    makeChapter(bookRecord.title || bookRecord.name,escapeTextToHtml(plain));
    state.currentToc = [{label:'Документ',index:0}];
    state.currentWordCount = countWords(plain);
  } else {
    throw new Error(`Формат ${format.toUpperCase()} пока не поддерживается внутри читалки`);
  }
  if (['md','markdown','docx','html','htm'].includes(format)) {
    const headings = [...$('reader').querySelectorAll('.chapter-content :is(h1,h2,h3,h4,h5,h6)')];
    const toc = headings.map(element => ({label:element.textContent.trim(),element})).filter(item => item.label);
    if (toc.length) state.currentToc = toc;
  }
}
async function openBook(id) {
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
      await openNonEpub(bytes,record,sequence);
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
function restoreReaderPosition(record) {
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
function saveProgress() {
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
function resetReadingClock(now = Date.now()) {
  state.lastTick = document.hasFocus() && !document.hidden ? now : null;
}
function tickReadingTime(wasFocused = false) {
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
async function pickBooks() {
  if (state.importing || state.mutating || state.enteringLibrary || $('delete-modal').open) return;
  try {
    await flushState();
    const result = await window.litora.pickBooks();
    if (!result) return;
    if ('undo' in result) setUndo(result.undo);
    const added = result.added || [];
    const firstNew = added.find(book => !findBook(book.id));
    for (const book of added) {
      const existing = findBook(book.id);
      if (existing) existing.file = book.file;
      else state.books.unshift(book);
    }
    renderLibrary();
    if (state.view === 'library') catalog.added(firstNew);
    else if (added.length) await openBook(added[0].id);
    if (result.newCount) toast(`Добавлено книг: ${result.newCount}`);
    else if (added.length) toast('Книга уже есть в библиотеке');
    else toast('Выберите файл поддерживаемого формата');
  } catch (err) { toast(err.message || 'Не удалось добавить книги'); }
}
async function waitForEpubLayout() {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// epub.js 0.3.93's continuous manager can resolve fill() after check() has
// queued its final update(). A queue barrier makes us wait for that update
// (and any work it enqueues) before trusting the target iframe.
async function waitForEpubManagerQueue(manager, isCurrent = () => true, timeout = 5000) {
  const queue = manager?.q;
  if (!queue || typeof queue.enqueue !== 'function') {
    await waitForEpubLayout();
    return isCurrent();
  }

  const deadline = Date.now() + timeout;
  let stableRounds = 0;
  while (Date.now() < deadline) {
    if (!isCurrent()) return false;
    clearEpubManagerTrim(manager);
    const remaining = deadline - Date.now();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('EPUB: очередь отображения не завершилась вовремя')),
        remaining
      );
      Promise.resolve(queue.enqueue(() => undefined)).then(
        () => { clearTimeout(timer); resolve(); },
        error => { clearTimeout(timer); reject(error); }
      );
    });
    if (!isCurrent()) return false;
    await waitForEpubLayout();

    const pending = typeof queue.length === 'function' ? queue.length() : 0;
    if (!queue.running && pending === 0) {
      // A manager task can enqueue view.destroy() behind this barrier. Require
      // several quiet rounds, separated by the scroll debounce window, before
      // trusting a cached iframe.
      stableRounds += 1;
      if (stableRounds >= 3) return true;
      await delay(35);
    } else {
      stableRounds = 0;
    }
  }

  throw new Error('EPUB: менеджер прокрутки не завершил обновление');
}

// Wait for epub.js to process the scroll event as well as its internal queue.
// The manager emits "scroll" only after its debounced onScroll handler has
// enqueued the corresponding check().
async function scrollEpubManagerTo(manager, top, isCurrent = () => true) {
  const container = manager?.container;
  if (!container) return false;

  // display() may leave epub.js's one-shot silent-scroll flag set when the
  // requested section was already at the current offset and no scroll event
  // was emitted. Clear it before starting a new, observable navigation scroll.
  if ('ignore' in manager) manager.ignore = false;

  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const targetTop = Math.min(maxTop, Math.max(0, Number(top) || 0));
  const previousTop = container.scrollTop;
  if (Math.abs(previousTop - targetTop) <= 2) {
    return waitForEpubManagerQueue(manager, isCurrent);
  }

  let waitForScroll = null;
  let cancelScrollWait = null;
  if (typeof manager.on === 'function' && typeof manager.off === 'function') {
    waitForScroll = new Promise((resolve, reject) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        manager.off('scroll', onScroll);
      };
      const onScroll = () => { cleanup(); resolve(true); };
      cancelScrollWait = () => { cleanup(); resolve(false); };
      manager.on('scroll', onScroll);
      timer = setTimeout(() => {
        cleanup();
        reject(new Error('EPUB: не дождались завершения прокрутки главы'));
      }, 2000);
    });
  }

  if (!isCurrent()) { cancelScrollWait?.(); return false; }
  if (typeof manager.scrollTo === 'function') manager.scrollTo(container.scrollLeft, targetTop, false);
  else container.scrollTop = targetTop;
  if (Math.abs(container.scrollTop - targetTop) > 2) container.scrollTop = targetTop;

  if (waitForScroll && Math.abs(container.scrollTop - previousTop) > 2) await waitForScroll;
  else if (cancelScrollWait) cancelScrollWait();

  if (!isCurrent()) return false;
  return waitForEpubManagerQueue(manager, isCurrent);
}

function getEpubSectionView(manager, section) {
  const views = manager?.views?.all?.() || [];
  const exact = views.find(view =>
    view?.section?.index === section?.index &&
    view?.displayed !== false &&
    view?.iframe
  );
  if (exact) return exact;
  const found = manager?.views?.find?.(section);
  return found?.iframe && found.displayed !== false ? found : null;
}

function isEpubSectionViewAttached(view) {
  const iframe = view?.iframe;
  const doc = iframe?.contentDocument || view?.contents?.document;
  return Boolean(
    iframe &&
    iframe.isConnected !== false &&
    view.displayed !== false &&
    doc?.documentElement &&
    doc?.body
  );
}

function clearEpubManagerTrim(manager) {
  // ContinuousViewManager schedules a delayed trim after updating offscreen
  // views. While a target iframe is loading, that trim can run before the new
  // view is marked displayed and remove the very section being navigated to.
  if (manager?.trimTimeout) {
    clearTimeout(manager.trimTimeout);
    manager.trimTimeout = undefined;
  }
}

const epubManagerCleanupGuards = new WeakMap();

function protectEpubSectionFromManagerCleanup(manager, section) {
  if (!manager || !section || typeof manager.update !== 'function') return () => {};

  let guard = epubManagerCleanupGuards.get(manager);
  if (!guard) {
    const originalUpdate = manager.update;
    const originalErase = manager.erase;
    const protectedSections = new Map();

    const wrappedUpdate = function (...args) {
      const views = this.views;
      if (!views || typeof views.all !== 'function' || !protectedSections.size) {
        return originalUpdate.apply(this, args);
      }

      // update() synchronously snapshots views.all() and may enqueue
      // view.destroy() for entries it considers offscreen. Exclude the active
      // target only for that synchronous pass; keep the manager's real view
      // collection intact for navigation and rendering code.
      const hadOwnAll = Object.prototype.hasOwnProperty.call(views, 'all');
      const originalAll = views.all;
      const snapshot = originalAll.call(views);
      const filtered = snapshot.filter(view => !protectedSections.has(view?.section?.index));
      if (filtered.length === snapshot.length) {
        return originalUpdate.apply(this, args);
      }

      views.all = () => filtered;
      try {
        return originalUpdate.apply(this, args);
      } finally {
        if (hadOwnAll) views.all = originalAll;
        else delete views.all;
      }
    };

    const wrappedErase = function (view, ...args) {
      if (protectedSections.has(view?.section?.index)) {
        console.debug('Litora: skipped trimming the active EPUB target view', {
          section: view.section?.href,
          sectionIndex: view.section?.index
        });
        return;
      }
      return typeof originalErase === 'function'
        ? originalErase.call(this, view, ...args)
        : undefined;
    };

    manager.update = wrappedUpdate;
    if (typeof originalErase === 'function') manager.erase = wrappedErase;
    guard = { originalUpdate, originalErase, wrappedUpdate, wrappedErase, protectedSections };
    epubManagerCleanupGuards.set(manager, guard);
  }

  const sectionIndex = section.index;
  guard.protectedSections.set(sectionIndex, (guard.protectedSections.get(sectionIndex) || 0) + 1);
  let released = false;

  return () => {
    if (released) return;
    released = true;
    const count = guard.protectedSections.get(sectionIndex) || 0;
    if (count <= 1) guard.protectedSections.delete(sectionIndex);
    else guard.protectedSections.set(sectionIndex, count - 1);

    if (guard.protectedSections.size === 0) {
      if (manager.update === guard.wrappedUpdate) manager.update = guard.originalUpdate;
      if (manager.erase === guard.wrappedErase) manager.erase = guard.originalErase;
      epubManagerCleanupGuards.delete(manager);
    }
  };
}

async function waitForEpubSectionView(manager, section, isCurrent, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);
    const view = getEpubSectionView(manager, section);
    // A cached epub.js view can exist before its iframe has been attached or
    // its body has finished loading. Do not treat that intermediate state as
    // a successful first-click navigation.
    if (isEpubSectionViewAttached(view)) {
      return view;
    }
    await delay(35);
  }
  const matchingViews = (manager?.views?.all?.() || [])
    .filter(view => view?.section?.index === section?.index)
    .map(view => ({
      displayed: view.displayed,
      iframeConnected: view.iframe?.isConnected,
      iframeParented: Boolean(view.iframe?.parentNode),
      elementConnected: view.element?.isConnected,
      hasDocumentBody: Boolean((view.iframe?.contentDocument || view.contents?.document)?.body)
    }));
  console.error('Litora: EPUB section view did not become ready ' + JSON.stringify({
    section: section.href,
    sectionIndex: section.index,
    matchingViews,
    viewCount: (manager?.views?.all?.() || []).length,
    trimTimeoutPending: Boolean(manager?.trimTimeout),
    managerQueueLength: typeof manager?.q?.length === 'function' ? manager.q.length() : null,
    managerQueueRunning: manager?.q?.running,
    scrollTop: manager?.container?.scrollTop,
    scrollHeight: manager?.container?.scrollHeight
  }));
  throw new Error(`Глава не успела загрузиться: ${section.href}`);
}

function findEpubAnchor(doc, fragment) {
  let id = String(fragment || '');
  try { id = decodeURIComponent(id); } catch {}
  return doc?.getElementById?.(id)
    || Array.from(doc?.getElementsByName?.(id) || [])[0]
    || null;
}

async function waitForEpubAnchorLayout(view, anchor, isCurrent, timeout = 2600) {
  const doc = view?.iframe?.contentDocument || view?.contents?.document;
  if (!doc || !anchor || !view?.iframe) return false;

  // Fonts and images above the target can change the iframe's geometry after
  // the initial render. Wait briefly for both before calculating the scroll.
  if (doc.fonts?.ready) await Promise.race([doc.fonts.ready.catch(() => {}), delay(1200)]);
  const imageDecode = Promise.all(Array.from(doc.images || []).map(image =>
    typeof image.decode === 'function' ? image.decode().catch(() => {}) : Promise.resolve()
  ));
  await Promise.race([imageDecode, delay(2200)]);
  if (!isCurrent()) return false;
  const deadline = Date.now() + timeout;
  let previous = '';
  let stableFrames = 0;
  while (Date.now() < deadline) {
    if (!isCurrent() || !view?.iframe || view.iframe.isConnected === false || anchor.isConnected === false) return false;
    const rect = anchor.getBoundingClientRect();
    const height = doc.documentElement?.scrollHeight || doc.body?.scrollHeight || 0;
    const signature = [
      Math.round(rect.top * 2) / 2,
      Math.round(rect.height * 2) / 2,
      height
    ].join(':');
    if (signature === previous) stableFrames += 1;
    else stableFrames = 0;
    if (stableFrames >= 2) return true;
    previous = signature;
    await delay(45);
  }
  return isCurrent();
}

async function waitForEpubRangeLayout(view, range, isCurrent, timeout = 3000) {
  const doc = view?.iframe?.contentDocument || view?.contents?.document;
  if (!doc || !range) return false;
  if (doc.fonts?.ready) await Promise.race([doc.fonts.ready.catch(() => {}), delay(1200)]);
  const imageDecode = Promise.all(Array.from(doc.images || []).map(image =>
    typeof image.decode === 'function' ? image.decode().catch(() => {}) : Promise.resolve()
  ));
  await Promise.race([imageDecode, delay(1800)]);
  if (!isCurrent()) return false;
  const deadline = Date.now() + timeout;
  let previous = '';
  let stableFrames = 0;
  while (Date.now() < deadline) {
    if (!isCurrent()) return false;
    const rect = range.getBoundingClientRect();
    const height = doc.documentElement?.scrollHeight || doc.body?.scrollHeight || 0;
    const signature = [Math.round(rect.top * 2) / 2, Math.round(rect.bottom * 2) / 2, height].join(':');
    if (signature === previous) stableFrames += 1;
    else stableFrames = 0;
    if (stableFrames >= 2) return true;
    previous = signature;
    await delay(45);
  }
  return isCurrent();
}

async function scrollEpubRange(manager, view, range, margin = 18, isCurrent = () => true) {
  const container = manager.container;
  const rect = range.getBoundingClientRect();
  const top = computeEpubContinuousTargetTop({
    scrollTop: container.scrollTop,
    containerTop: container.getBoundingClientRect().top,
    iframeTop: view.iframe.getBoundingClientRect().top,
    targetTop: rect.top,
    margin
  });
  await scrollEpubManagerTo(manager, top, isCurrent);
  return container.scrollTop;
}

async function displayEpubTocTarget(book, rendition, href, currentHref = '', isCurrent = () => true, canonical = false) {
  const rawHref = String(href || '').trim();
  if (!rawHref) throw new Error('В записи оглавления отсутствует ссылка');

  const resolved = canonical ? rawHref : resolveEpubTocTarget(book, rawHref, currentHref);
  if (!resolved) throw new Error('В оглавлении указана неизвестная глава');
  if (/^epubcfi\(/i.test(resolved)) {
    await displayEpub(rendition, resolved);
    if (isCurrent()) await waitForEpubLayout();
    return isCurrent();
  }

  const hashAt = resolved.indexOf('#');
  const resource = (hashAt >= 0 ? resolved.slice(0, hashAt) : resolved).split('?')[0];
  const fragment = hashAt >= 0 ? resolved.slice(hashAt + 1) : '';
  const section = book.spine?.get?.(resource) || book.spine?.get?.(rawHref);
  if (!section?.href) throw new Error(`Не удалось сопоставить ссылку оглавления со spine: ${rawHref}`);

  const manager = rendition.manager;
  const flow = rendition.settings?.flow || manager?.settings?.flow || '';
  const isContinuous = Boolean(manager?.container && isEpubContinuousFlow(flow, manager?.isPaginated));
  const existingView = getEpubSectionView(manager, section);
  console.info('Litora: EPUB target routing', {
    href: rawHref, resolved, section: section.href, fragment,
    flow, isPaginated: manager?.isPaginated, isContinuous,
    hasManagerContainer: Boolean(manager?.container),
    viewAlreadyRendered: Boolean(existingView)
  });

  // Paginated EPUBs use epub.js native fragment navigation.
  if (!isContinuous) {
    await displayEpub(rendition, fragment ? `${section.href}#${fragment}` : section.href);
    if (isCurrent()) await waitForEpubLayout();
    return isCurrent();
  }

  // epub.js 0.3.93's DefaultViewManager.display() scrolls an already-rendered
  // view to its beginning before applying a fragment. Reusing that path is
  // the visible "chapter start -> requested anchor" jump. If the view exists,
  // keep it in place and scroll directly to the target anchor.
  // ContinuousViewManager.update() queues destroy() for offscreen views while
  // a new iframe may still be rendering. Keep the requested section out of
  // those cleanup passes until its anchor has been positioned.
  const releaseTargetViewGuard = protectEpubSectionFromManagerCleanup(manager, section);
  try {
  const target = fragment ? `${section.href}#${fragment}` : section.href;
  const ensureTargetView = async () => {
    // Drain queued continuous-manager work before inspecting a cached view.
    // In particular, update() can have queued view.destroy() while the old
    // iframe still looks connected; reusing it before that task settles races
    // the next TOC click and leaves a displayed:false view with no iframe.
    clearEpubManagerTrim(manager);
    await waitForEpubManagerQueue(manager, isCurrent);
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);

    let candidate = getEpubSectionView(manager, section);
    if (isEpubSectionViewAttached(candidate)) return candidate;

    if (candidate) {
      // epub.js can retain a view object after its iframe has been detached or
      // while that iframe is between documents. DefaultViewManager.display()
      // may mistake that stale entry for a usable view and skip rendering it.
      // Remove the incomplete entry so display() creates a fresh iframe.
      console.warn('Litora: discarding incomplete EPUB section view', {
        section: section.href,
        sectionIndex: section.index,
        displayed: candidate.displayed,
        iframeConnected: candidate.iframe?.isConnected,
        iframeParented: candidate.iframe?.parentNode === candidate.element,
        hasDocumentBody: Boolean((candidate.iframe?.contentDocument || candidate.contents?.document)?.body)
      });
      if (typeof manager?.views?.remove === 'function') {
        manager.views.remove(candidate);
      } else if (typeof candidate.destroy === 'function') {
        candidate.destroy();
      }
    }

    // A delayed trim must not race the render of this target.
    clearEpubManagerTrim(manager);
    await waitForEpubManagerQueue(manager, isCurrent);
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);

    // For a not-yet-rendered section, pass the full fragment to epub.js. Its
    // manager applies the target offset before showing the newly loaded view.
    await displayEpub(rendition, target);
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);
    await waitForEpubManagerQueue(manager, isCurrent);
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);
    return waitForEpubSectionView(manager, section, isCurrent);
  };

  let view = await ensureTargetView();
  if (!view || !isCurrent()) return false;
  await waitForEpubLayout();
  if (!isCurrent()) return false;
  console.info('Litora: EPUB target view acquired', {
    section: section.href,
    sectionIndex: section.index,
    viewSection: view.section?.href,
    viewSectionIndex: view.section?.index,
    iframeConnected: view.iframe?.isConnected,
    iframeDocTitle: view.iframe?.contentDocument?.title,
    contentsDocTitle: view.contents?.document?.title,
    sameDocument: view.iframe?.contentDocument === view.contents?.document
  });
  if (!isEpubSectionViewAttached(view)) {
    view = await ensureTargetView();
    if (!view || !isCurrent()) return false;
  }

  if (!fragment) {
    // A plain spine link targets the beginning of the section. Align an
    // already-rendered view directly; a newly displayed view is usually
    // already there, so this is a no-op in the common case.
    const container = manager.container;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!isCurrent()) return false;
      if (!isEpubSectionViewAttached(view)) {
        view = await ensureTargetView();
        if (!view || !isCurrent()) return false;
      }
      const containerRect = container.getBoundingClientRect();
      const iframeRect = view.iframe.getBoundingClientRect();
      const top = computeEpubContinuousTargetTop({
        scrollTop: container.scrollTop,
        containerTop: containerRect.top,
        iframeTop: iframeRect.top,
        targetTop: 0,
        margin: 18
      });
      if (Math.abs(container.scrollTop - top) > 2) {
        await scrollEpubManagerTo(manager, top, isCurrent);
      } else {
        await waitForEpubManagerQueue(manager, isCurrent);
      }
      await waitForEpubLayout();
      if (!isCurrent()) return false;
      if (!isEpubSectionViewAttached(view)) {
        view = await ensureTargetView();
        if (!view || !isCurrent()) return false;
      }
      const finalContainerRect = container.getBoundingClientRect();
      const finalIframeRect = view.iframe.getBoundingClientRect();
      const alignedTop = finalIframeRect.top - finalContainerRect.top;
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const atEnd = Math.abs(container.scrollTop - maxTop) <= 2;
      const visible = isEpubTargetStartVisible({
        targetTop:alignedTop,
        targetBottom:finalIframeRect.bottom - finalContainerRect.top,
        viewportHeight:container.clientHeight,
        atEnd
      });
      if (visible) return true;
      await delay(70 * (attempt + 1));
    }
    throw new Error(`Не удалось установить позицию главы ${section.href}`);
  }

  let anchor = null;
  const acquireTargetAnchor = async () => {
    if (!isEpubSectionViewAttached(view)) {
      view = await ensureTargetView();
      if (!view || !isCurrent()) return false;
    }
    const doc = view.iframe?.contentDocument || view.contents?.document;
    anchor = findEpubAnchor(doc, fragment);
    if (!anchor) {
      const anchorDeadline = Date.now() + 5000;
      while (!anchor && Date.now() < anchorDeadline && isCurrent() && isEpubSectionViewAttached(view)) {
        await delay(40);
        anchor = findEpubAnchor(view.iframe?.contentDocument || view.contents?.document, fragment);
      }
    }
    if (!anchor) throw new Error(`В главе ${section.href} не найден якорь #${fragment}`);
    const settleSectionHeight = async () => {
      // epub.js measures and expands the iframe after its contents resize.
      // A deep NCX anchor can exist before that expansion reaches the
      // continuous manager's scrollHeight. Scrolling earlier makes the
      // manager clamp at the old end of the section.
      const stable = await waitForEpubAnchorLayout(view, anchor, isCurrent);
      if (!isCurrent() || !stable) return false;
      if (typeof view.expand === 'function') view.expand();
      await waitForEpubLayout();
      if (!isCurrent()) return false;
      await waitForEpubManagerQueue(manager, isCurrent);
      return isCurrent() && isEpubSectionViewAttached(view) && anchor?.isConnected !== false;
    };
    if (!await settleSectionHeight()) {
      if (!isCurrent()) return false;
      view = await ensureTargetView();
      if (!view || !isCurrent()) return false;
      anchor = findEpubAnchor(view.iframe?.contentDocument || view.contents?.document, fragment);
      if (!anchor) throw new Error(`В главе ${section.href} не найден якорь #${fragment}`);
      if (!await settleSectionHeight()) return false;
    }
    return isCurrent();
  };

  if (!await acquireTargetAnchor()) return false;
  const container = manager.container;
  const getTargetTop = () => {
    if (!isEpubSectionViewAttached(view) || !anchor || anchor.isConnected === false) return null;
    const iframe = view.iframe;
    const containerRect = container?.getBoundingClientRect();
    if (!containerRect) return null;
    return iframe.getBoundingClientRect().top + anchor.getBoundingClientRect().top - containerRect.top;
  };
  const isAnchorPositioned = () => {
    const targetTop = getTargetTop();
    if (!Number.isFinite(targetTop)) return false;
    if (targetTop >= -8 && targetTop <= 48) return true;
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const atEnd = Math.abs(container.scrollTop - maxTop) <= 2;
    return atEnd && targetTop >= -8 && targetTop < container.clientHeight - 4;
  };

  // A loaded same-XHTML view is never sent through rendition.display(): that
  // method would jump to the beginning of the XHTML before moving to the id.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!isCurrent()) return false;
    if (!isEpubSectionViewAttached(view) || anchor?.isConnected === false) {
      if (!await acquireTargetAnchor()) return false;
    }
    if (isAnchorPositioned()) {
      console.info('Litora: EPUB target positioned', { section: section.href, fragment, attempt });
      return true;
    }
    await scrollEpubAnchor(manager, view, anchor, isCurrent);
    if (!isCurrent()) return false;
    await waitForEpubLayout();
    if (!isCurrent()) return false;
    if (!isEpubSectionViewAttached(view) || anchor?.isConnected === false) {
      if (!await acquireTargetAnchor()) return false;
    }
    if (isAnchorPositioned()) return true;
    await delay(50 * (attempt + 1));
  }

  throw new Error(`Не удалось перейти к якорю #${fragment} в ${section.href}`);
  } finally {
    clearEpubManagerTrim(manager);
    releaseTargetViewGuard();
  }
}

async function scrollEpubAnchor(manager, view, anchor, isCurrent = () => true) {
  const container = manager?.container;
  const iframe = view?.iframe;
  if (!container || !iframe || iframe.isConnected === false || !anchor?.getBoundingClientRect) return false;
  const top = computeEpubContinuousTargetTop({
    scrollTop: container.scrollTop,
    containerTop: container.getBoundingClientRect().top,
    iframeTop: iframe.getBoundingClientRect().top,
    targetTop: anchor.getBoundingClientRect().top
  });
  if (!Number.isFinite(top)) return false;
  await scrollEpubManagerTo(manager, top, isCurrent);
  return isCurrent() ? container.scrollTop : false;
}

function captureJump() {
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
function recordEpubJump(origin) {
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
    return true;
  } catch {
    if (sequence===state.openSequence) toast('Не удалось вернуться к этому месту');
    return false;
  }
}
const jumps = createJumpHistory(captureJump,restoreJump,(back,forward)=>{
  $('jump-back').disabled = !back;
  $('jump-forward').disabled = !forward;
});
$('jump-back').onclick = () => jumps.go();
$('jump-forward').onclick = () => jumps.go(true);
function historyMouse(event) {
  if (![3,4].includes(event.button) || !state.ready || readingPaused() || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  if (event.type === 'mouseup') void jumps.go(event.button===4);
}
function listenHistoryMouse(doc) {
  for (const type of ['mousedown','mouseup','auxclick']) doc.addEventListener(type,historyMouse,true);
}
listenHistoryMouse(document);

function attachBookLinks(view,sequence) {
  const doc = view.contents?.document;
  if (!doc) return;
  listenHistoryMouse(doc);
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

async function openTocItem(index, link = null) {
  const origin = captureJump();
  state.tracker?.cancel();
  const item = link ? {href:link} : state.currentToc?.[index];
  if (!item) return;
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
    if (state.currentFormat === 'epub' && !state.rendition) {
      const renditionReady = state.epubRenditionReady;
      if (!renditionReady) return;
      tocNavigationId = ++state.tocNavigationSequence;
      state.pendingTocNavigation = { id: tocNavigationId, index };
      const ready = await renditionReady;
      if (
        !ready ||
        state.pendingTocNavigation?.id !== tocNavigationId ||
        renditionReady !== state.epubRenditionReady ||
        state.currentToc?.[index] !== item ||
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
        state.pendingTocNavigation = { id: tocNavigationId, index };
      }
      const task = queue.enqueue(async isCurrent => {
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
      });
      await task;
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

    scrollToBookTarget(target,origin,'start');
    selectChapter(index);
    state.tracker?.capture();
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
function resetSearch() {
  state.searchSequence++;
  state.searchQuery = '';
  state.searchHits = [];
  state.searchPage = null;
  state.searchIndex = -1;
  pinPdfSearchPage(null);
  updateProgress();
}
function pinPdfSearchPage(entry) {
  const old = state.pdfSearchPage;
  if (old && old !== entry) {
    old.keepTextLayer = false;
    if (!needsPdfText(old) && old.textLayerRendered) releasePdfTextLayer(old);
  }
  state.pdfSearchPage = entry;
  if (entry) entry.keepTextLayer = true;
}
async function epubSearchRoot(book, section, cache) {
  const doc = cache.get(section.index) || await book.load(section.href);
  const root = doc.body || doc.documentElement;
  if (!cache.has(section.index) && cache.size < 16 && root.textContent.length <= 128000) {
    cache.set(section.index, doc);
  }
  return root;
}

async function collectSearchHits(pattern, sequence) {
  if (!state.epub && !state.pdf) return indexTextMatches($('reader'), pattern);
  const hits = pagedMatches();
  const book = state.epub;
  const pages = book ? book.spine.spineItems : state.pdfPageStates.values();
  $('footer-status').textContent = book ? 'Поиск по главам…' : 'Поиск по страницам…';
  let processed = 0;
  for (const page of pages) {
    if (sequence !== state.searchSequence) return;
    if (book) {
      const root = await epubSearchRoot(book, page, state.epubTextCache);
      if (sequence !== state.searchSequence) return;
      hits.add(page, indexTextMatches(root, pattern, true));
    } else {
      const text = await pdfText(page);
      if (sequence !== state.searchSequence) return;
      let count = 0;
      while (pattern.test(text)) count++;
      hits.add(page, count);
    }
    if (++processed % 32 === 0) await new Promise(resolve => requestAnimationFrame(resolve));
  }
  return hits;
}

async function searchBook() {
  const query = $('book-search').value.trim();
  if (!query || !state.current || !state.ready || readingPaused()) return;
  const sequence = state.searchSequence;
  if (state.searchBusy === sequence) return;
  state.searchBusy = sequence;
  state.tracker?.cancel();
  stopAutoScroll();
  try {
    const pattern = literalPattern(query);
    if (query !== state.searchQuery) {
      state.searchQuery = query;
      state.searchIndex = -1;
      const hits = await collectSearchHits(pattern, sequence);
      if (sequence !== state.searchSequence) return;
      state.searchHits = hits;
    }
    const hits = state.searchHits;
    if (!hits.length) { $('footer-status').textContent = 'Совпадений не найдено'; return; }
    state.searchIndex = (state.searchIndex + 1) % hits.length;
    let hit = hits.at(state.searchIndex);
    if (state.pdf || state.epub) {
      const { page, ordinal } = hit;
      let root;
      if (state.pdf) {
        pinPdfSearchPage(page);
        await renderPdfTextLayer(page.number);
        if (sequence !== state.searchSequence || page !== state.pdfSearchPage) return;
        root = page.wrapper;
      } else if (state.searchPage?.page !== page) {
        root = await epubSearchRoot(state.epub, page, state.epubTextCache);
        if (sequence !== state.searchSequence) return;
      }
      if (state.searchPage?.page !== page) {
        state.searchPage = { page, matches:indexTextMatches(root, pattern) };
      }
      hit = state.searchPage.matches.at(ordinal);
      if (!hit) { $('footer-status').textContent = 'Не удалось выделить совпадение'; return; }
      if (state.epub) hit = page.cfiFromRange(hit);
    }
    if (typeof hit === 'string') {
      console.info('Litora: EPUB search navigating to result', {
        index: state.searchIndex,
        total: hits.length,
        cfi: hit
      });
      const target = await displayEpubPosition(state.rendition, hit);
      console.info('Litora: EPUB search navigation returned', {
        hasRange: Boolean(target),
        stillCurrent: sequence === state.searchSequence
      });
      if (sequence !== state.searchSequence || target === undefined) return;
      const range = target || state.rendition.getRange(hit);
      const selection = range?.startContainer.ownerDocument.getSelection();
      if (selection) { selection.removeAllRanges(); selection.addRange(range); }
      if (range) {
        const quote = range.toString().trim();
        if (quote) {
          const prefix = range.startContainer.textContent?.slice(Math.max(0,range.startOffset-60),range.startOffset) || '';
          const suffix = range.endContainer.textContent?.slice(range.endOffset,range.endOffset+60) || '';
          const chapterTitle = range.startContainer.ownerDocument.title || '';
          state.pendingEpubSelection = range.startContainer.ownerDocument;
          state.pendingSelection = { quote, cfi:hit, prefix, suffix, chapterTitle };
          $('selection-preview').textContent = quote.slice(0,220);
          $('selection-bar').classList.add('show');
        }
      }
    } else {
      scrollToBookTarget(hit,null,'center');
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(hit);
    }
    $('footer-status').textContent = `Совпадение ${state.searchIndex + 1} из ${hits.length}`;
  } catch (err) {
    if (sequence !== state.searchSequence) return;
    resetSearch();
    console.warn('Ошибка поиска', err);
    toast('Не удалось выполнить поиск в книге');
  } finally {
    if (state.searchBusy === sequence) state.searchBusy = null;
  }
}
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
async function exportBackup() {
  tickReadingTime();
  try { await flushState(); const ok = await window.litora.exportBackup(); if (ok) toast('Резервная копия создана'); }
  catch (err) { toast(err.message || 'Не удалось экспортировать библиотеку'); }
}
async function importBackup() {
  if (state.importing || state.mutating || state.enteringLibrary || $('delete-modal').open) return;
  state.importing = true;
  try {
    tickReadingTime();
    await flushState();
    const data = await window.litora.importBackup();
    if (data) {
      saves.reset();
      state.generation = data.generation;
      state.ready = false;
      clearTimeout(state.saveTimer);
      clearTimeout(state.saveMaxTimer);
      state.saveTimer = state.saveMaxTimer = null;
      const browsing = state.view === 'library';
      const currentId = browsing ? state.returnBookId : state.current?.id;
      state.catalogRequest++;
      state.openingFromCatalog = false;
      state.readerPlace = null;
      state.openSequence++;
      resetReader();
      state.current = null;
      state.books = data.books || [];
      setUndo(data.undo);
      state.settings = { ...DEFAULTS, ...(data.settings || {}) };
      renderLibrary();
      applySettings();
      if (browsing) {
        state.returnBookId = findBook(currentId)?.id || null;
        catalog.message();
        catalog.refresh();
      } else if (findBook(currentId)) await openBook(currentId);
      else showWelcome();
      if (data.skipped?.length) {
        toast(`Пропущено других версий книг: ${data.skipped.length}. Локальные книги сохранены.`);
      } else toast(data.snapshotPath ? 'Импорт завершён. Предыдущая библиотека сохранена в LitoraData/backups.' : 'Библиотека импортирована');
    }
  } catch (err) { toast(err.message || 'Не удалось импортировать библиотеку'); }
  finally { state.importing = false; }
}
function setUndo(undo) {
  state.undo = undo || null;
  $('undo-panel').hidden = !undo;
  $('removed-title').textContent = undo ? 'Удалена «' + undo.title + '»' : '';
  $('removed-title').title = $('removed-title').textContent;
}

function askDelete(id) {
  const book = findBook(id);
  if (!book || state.importing || state.mutating || state.savingFavorite || state.enteringLibrary) return;
  if (state.openingFromCatalog) {
    state.catalogRequest++;
    state.openingFromCatalog = false;
    showWelcome();
    state.readerPlace = null;
    catalog.message();
  }
  stopAutoScroll();
  const marks = book.bookmarks || [];
  const notes = marks.filter(mark => mark.note?.trim()).length;
  $('delete-title').textContent = 'Удалить «' + (book.title || book.name) + '»?';
  $('delete-stats').textContent = [book.author, formatLabel(book.format),
    Math.round(100 * (book.progress || 0)) + '% прочитано', 'Закладок ' + marks.length,
    'Заметок ' + notes].filter(Boolean).join(' · ');
  $('delete-warning').hidden = !state.undo;
  $('delete-warning').textContent = state.undo ? 'После этого вернуть «' + state.undo.title + '» через отмену уже не получится.' : '';
  $('delete-error').textContent = '';
  const generation = state.generation;
  $('delete-confirm').onclick = () => void removeBook(id, generation);
  $('delete-modal').showModal();
  $('delete-cancel').focus();
}

async function removeBook(id, generation) {
  if (state.mutating || state.importing || !$('delete-modal').open) return;
  state.mutating = true;
  $('delete-confirm').disabled = $('delete-cancel').disabled = true;
  try {
    tickReadingTime();
    saveProgress();
    await flushState();
    const undo = await window.litora.deleteBook(id, generation);
    let latest;
    if (!undo) {
      latest = await window.litora.getInitialData();
      if (latest.generation !== generation || latest.books.some(b => b.id === id)) {
        throw new Error('Книга уже отсутствует или библиотека изменилась. Удаление не подтверждено.');
      }
    }
    if (generation !== state.generation) throw new Error('Библиотека изменилась. Повторите удаление.');
    saves.forget(id);
    state.books = state.books.filter(book => book.id !== id);
    if (state.returnBookId === id) { state.returnBookId = null; state.readerPlace = null; }
    if (state.current?.id === id) showWelcome();
    setUndo(undo || latest?.undo);
    $('delete-modal').close();
    renderLibrary();
    if (state.view === 'library') catalog.removed(id);
    else (state.undo ? $('undo-delete') : $('open-library')).focus({preventScroll:true});
    if (!undo) toast('Книги уже нет в библиотеке. Список обновлён.');
  } catch (error) {
    $('delete-error').textContent = error.message || 'Не удалось удалить книгу';
  } finally {
    state.mutating = false;
    $('delete-confirm').disabled = $('delete-cancel').disabled = false;
  }
}
$('delete-cancel').onclick = () => $('delete-modal').close();
$('delete-modal').oncancel = event => { if (state.mutating) event.preventDefault(); };
$('undo-delete').onclick = async () => {
  if (!state.undo || state.importing || state.mutating || state.enteringLibrary || state.openingFromCatalog) return;
  state.mutating = true;
  $('undo-delete').disabled = true;
  try {
    await flushState();
    const restored = await window.litora.restoreBook(state.undo.token, state.generation);
    if (!restored) throw new Error('Не удалось вернуть книгу. Библиотека изменилась.');
    setUndo(null);
    state.books.splice(restored.index,0,restored.book);
    renderLibrary();
    if (state.view === 'library') {
      catalog.added(restored.book);
      catalog.focus();
    } else $('open-library').focus();
    toast('Книга возвращена в библиотеку');
  } catch (error) { toast(error.message || 'Не удалось вернуть книгу'); }
  finally { state.mutating = false; $('undo-delete').disabled = false; }
};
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
$('scroll-scope').addEventListener('change', syncScrollScope);
function openSettings() {
  stopAutoScroll();
  syncSettingsControls();
  $('scroll-scope').disabled = !state.current;
  $('scroll-scope').value = state.current ? 'book' : 'all';
  syncScrollScope();
  if (!$('settings-modal').open) $('settings-modal').showModal();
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

const catalog = createLibraryView({
  books: () => state.books,
  currentId: () => state.returnBookId,
  open: openFromLibrary,
  favorite: toggleFavorite,
  remove: askDelete,
  add: pickBooks,
  importZip: importBackup,
  back: () => openFromLibrary(state.returnBookId)
});

function readingPaused() {
  return state.view === 'library' || state.enteringLibrary;
}

function switchView(view) {
  const browsing = view === 'library';
  state.view = view;
  document.body.classList.toggle('in-library', browsing);
  $('reader-view').inert = browsing;
  $('library-view').hidden = !browsing;
  $('library-facets').hidden = !browsing;
  $('open-library').setAttribute('aria-pressed',String(browsing));
  if (browsing) {
    catalog.refresh();
    catalog.focus();
  } else {
    resetReadingClock();
    state.tracker?.cancel();
    renderLibrary();
    $('open-library').focus({preventScroll:true});
  }
}

function rememberReaderPlace() {
  if (!state.ready) return null;
  const target = getReaderScrollTarget();
  const bounds = target.getBoundingClientRect();
  const place = {
    target, top:target.scrollTop, left:target.scrollLeft, width:target.clientWidth,
    height:target.clientHeight, cfi:state.current.cfi
  };
  if (!state.epub) {
    // Keep an anchor in the mounted document if its line wrapping changes.
    const element = document.elementFromPoint(bounds.left + bounds.width/2, bounds.top + 10);
    if (element && element !== target && element !== $('reader') && target.contains(element)) {
      place.anchor = element.closest('.pdf-page,.comic-page') || element;
      place.offset = place.anchor.getBoundingClientRect().top - bounds.top;
    }
  }
  return place;
}

async function restoreMountedReader() {
  const place = state.readerPlace;
  if (!place || place.target !== getReaderScrollTarget()) return;
  const {target, width, height, top, left, cfi, anchor} = place;
  const resized = width !== target.clientWidth || height !== target.clientHeight;
  const moved = target.scrollTop !== top || target.scrollLeft !== left;
  if (!resized && !moved) return;
  if (state.rendition && cfi) {
    await displayEpubPosition(state.rendition,cfi,{align:'start'});
  } else if (resized && anchor?.isConnected && !state.isPageMode) {
    const delta = anchor.getBoundingClientRect().top - target.getBoundingClientRect().top - place.offset;
    target.scrollBy({top:delta,behavior:'instant'});
  } else if (resized && !state.epub) restoreReaderPosition(state.current);
  else target.scrollTo({top,left,behavior:'instant'});
}

async function showLibrary() {
  if (state.view === 'library') {
    // Staying in the catalog is also a way to cancel a slow book open.
    if (state.openingFromCatalog) {
      state.catalogRequest++;
      state.openingFromCatalog = false;
      showWelcome();
      state.readerPlace = null;
      catalog.message();
    }
    catalog.focus();
    return;
  }
  if (!state.initialized || state.importing || state.mutating || state.enteringLibrary || document.querySelector('dialog[open]')) return;
  stopAutoScroll();
  state.epubNavigationQueue.invalidate();
  state.pdfJump = null;
  resetSearch();
  state.pendingTocNavigation = null;
  state.tocNavigationSequence++;
  if (state.progressSeekPointer != null) finishProgressSeek({pointerId:state.progressSeekPointer},false);
  $('selection-bar').classList.remove('show');
  state.pendingSelection = state.pendingEpubSelection = null;
  const target = getReaderScrollTarget();
  target.scrollTo({top:target.scrollTop,left:target.scrollLeft,behavior:'instant'});
  tickReadingTime();
  saveProgress();
  state.enteringLibrary = true;
  $('open-library').disabled = true;
  const sequence = state.openSequence;
  try {
    await flushState();
    if (sequence !== state.openSequence) return;
    state.returnBookId = state.current?.id || null;
    state.readerPlace = rememberReaderPlace();
    if (state.current && !state.ready) showWelcome();
    $('library-save-error').hidden = true;
    catalog.message();
    switchView('library');
  } catch (error) {
    $('library-save-error').hidden = false;
    $('library-error-detail').textContent = error.message || 'Не удалось сохранить позицию';
  } finally {
    state.enteringLibrary = false;
    $('open-library').disabled = false;
  }
}

async function openFromLibrary(id) {
  if (state.view !== 'library' || state.importing || state.mutating || $('delete-modal').open) return;
  const request = ++state.catalogRequest;
  state.openingFromCatalog = true;
  catalog.remember();
  const book = findBook(id);
  try {
    if (!book) {
      showWelcome();
    } else if (state.ready && state.current === book) {
      await restoreMountedReader();
    } else {
      catalog.message('Открываем «' + (book.title || book.name) + '»…');
      const opened = await openBook(id);
      if (request !== state.catalogRequest || opened === undefined) return;
      if (!opened) throw new Error('Не удалось открыть «' + (book.title || book.name) + '». Проверьте файл книги.');
    }
    if (request !== state.catalogRequest) return;
    state.readerPlace = null;
    catalog.message();
    switchView('reader');
  } catch (error) {
    if (request !== state.catalogRequest) return;
    catalog.message(error.message || 'Не удалось открыть книгу', () => openFromLibrary(id));
  } finally {
    if (request === state.catalogRequest) state.openingFromCatalog = false;
  }
}

async function toggleFavorite(id) {
  const book = findBook(id);
  if (!book || state.importing || state.mutating || state.savingFavorite) return;
  state.savingFavorite = true;
  const previous = Boolean(book.favorite);
  book.favorite = !previous;
  try {
    await flushState(book);
  } catch (error) {
    book.favorite = previous;
    toast(error.message || 'Не удалось обновить избранное');
  } finally {
    state.savingFavorite = false;
    if (state.current === book) renderSidePanel();
    renderLibrary();
  }
}

$('open-library').addEventListener('click',showLibrary);
$('retry-library').addEventListener('click',showLibrary);

$('add-book').addEventListener('click',pickBooks);
$('welcome-open').addEventListener('click',pickBooks);
$('book-list').addEventListener('click',event=>{
  const item = event.target.closest('[data-book-id]');
  if (item) openBook(item.dataset.bookId);
});
$('book-list').addEventListener('keydown',event=>{
  if (event.key === 'Enter') event.target.closest('[data-book-id]')?.click();
});
$('library-filter').addEventListener('input',renderLibrary);
$('library-sort').addEventListener('change',renderLibrary);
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
$('selection-save').addEventListener('click',openBookmarkDialog);
$('selection-close').addEventListener('click',clearPendingSelection);
$('bookmark-confirm').addEventListener('click',event=>{event.preventDefault();saveBookmark();});
document.querySelectorAll('.color-pick').forEach(btn=>btn.addEventListener('click',()=>{
  state.selectedColor = btn.dataset.color;
  document.querySelectorAll('.color-pick').forEach(b=>b.classList.toggle('active',b===btn));
}));
$('open-settings').addEventListener('click',openSettings);
$('settings-save').addEventListener('click',event=>{event.preventDefault();saveSettingsFromDialog();});
$('auto-scroll-toggle').addEventListener('click',()=>state.autoScrollActive ? stopAutoScroll() : startAutoScroll());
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
$('fullscreen').addEventListener('click',setFullscreen);
$('book-search').addEventListener('keydown',event=>{if(event.key==='Enter')searchBook();});
$('book-search').addEventListener('input',resetSearch);
$('search-next').addEventListener('click',searchBook);
$('export-backup').addEventListener('click',exportBackup);
$('import-backup').addEventListener('click',importBackup);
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
let progressFrame = null;
function updateHtmlScrollProgress() {
  if (!state.ready || state.epub || progressFrame !== null) return;
  progressFrame = requestAnimationFrame(() => {
    progressFrame = null;
    if (state.ready && !state.epub) saveProgress();
  });
}
$('reader-viewport').addEventListener('scroll', updateHtmlScrollProgress, { passive:true });
$('reader').addEventListener('scroll', updateHtmlScrollProgress, { passive:true });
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
  target.scrollIntoView({ block:'start', inline:'start', behavior:'instant' });
  const surface = getReaderScrollTarget();
  if (origin && (origin.top !== surface.scrollTop || origin.left !== surface.scrollLeft)) jumps.record(origin);
});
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
function finishProgressSeek(event, commit = true) {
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
function getReaderScrollTarget() {
  return state.rendition?.manager?.container || (state.isPageMode ? $('reader') : $('reader-viewport'));
}
function getReaderScrollAxis() {
  const manager = state.rendition?.manager;
  const flow = state.rendition?.settings?.flow || manager?.settings?.flow;
  if (isEpubPaginatedFlow(flow, manager?.isPaginated) &&
      (flow === 'paginated' || manager?.settings?.axis === 'horizontal')) return 'horizontal';
  return state.isPageMode && !state.rendition ? 'horizontal' : 'vertical';
}
function scrollReaderBy(left, top) {
  const target = getReaderScrollTarget();
  if (!target) return;
  target.scrollBy({ left, top, behavior:scrollBehavior() });
}
function wheelSettings() {
  return { scrollSpeed:currentSettings().scrollSpeed, smoothScrolling:useMotion() };
}
function manualInput(event) {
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
$('reader-viewport').addEventListener('wheel', handleReaderWheel, { passive:false });
$('reader-viewport').addEventListener('pointerdown', () => {
  manualInput();
}, { passive:true });
$('reader-viewport').addEventListener('touchstart', () => {
  manualInput();
}, { passive:true });
$('bookmark-modal').addEventListener('cancel',event=>{
  if ($('bookmark-confirm').disabled) event.preventDefault();
});
$('bookmark-modal').addEventListener('close',()=>{
  if ($('bookmark-modal').open) return;
  state.editingNote = null;
  clearPendingSelection();
});
async function moveReaderPage(direction) {
  state.tracker?.cancel();
  if (state.rendition && state.isPageMode) await (direction > 0 ? state.rendition.next() : state.rendition.prev());
  else {
    const target = getReaderScrollTarget();
    const horizontal = getReaderScrollAxis() === 'horizontal';
    const distance = Math.max(1, (horizontal ? target.clientWidth : target.clientHeight) * .85) * direction;
    scrollReaderBy(horizontal ? distance : 0, horizontal ? 0 : distance);
  }
  saveProgress();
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
function stopAutoScroll() {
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
function handleReaderKey(event) {
  if (event.defaultPrevented) return;
  if (document.querySelector('dialog[open]') || state.enteringLibrary) return;
  if (state.view === 'library') {
    if (event.key === 'Escape') {
      event.preventDefault();
      catalog.escape();
    } else if ((event.ctrlKey || event.metaKey) && event.code === 'KeyF') {
      event.preventDefault();
      catalog.focus();
    }
    return;
  }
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
    if (state.rendition && state.isPageMode) {
      event.preventDefault();
      manualInput();
      void (event.key === 'ArrowRight' ? state.rendition.next() : state.rendition.prev()).then(saveProgress);
    } else if (state.isPageMode) {
      event.preventDefault();
      manualInput();
      scrollReaderBy(event.key === 'ArrowRight' ? $('reader').clientWidth : -$('reader').clientWidth, 0);
      saveProgress();
    } else if (['pdf','cbz'].includes(state.currentFormat)) {
      event.preventDefault();
      manualInput();
      scrollReaderBy(0, (event.key === 'ArrowRight' ? 1 : -1) * $('reader-viewport').clientHeight * .85);
      saveProgress();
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
window.addEventListener('keydown',handleReaderKey);
window.litora.onMenuAction(handleMenuAction);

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
init();
