import { buildEpubToc, resolveEpubTocTarget } from '../epub-navigation.js';
import { getEpubProgress } from '../epub-progress.js';
import { getEpubRenderOptions } from '../epub-render-options.js';
import { attachEpubWheelForwarding, detachEpubWheelForwarding } from '../epub-scroll.js';
import { applyEpubTheme, updateReadingMode } from '../reader/appearance.js';
import { $, toast } from '../reader/dom.js';
import { handleReaderKey } from '../reader/keyboard.js';
import { attachBookLinks, displayEpubPosition } from '../reader/navigation.js';
import { renderSidePanel, updateProgress } from '../reader/panels.js';
import { manualInput, wheelMotion, wheelSettings } from '../reader/scroll.js';
import { addEpubAnnotation, clearEpubSelection } from '../reader/selection.js';
import { persistState } from '../reader/session.js';
import { currentSettings, readingPaused, state } from '../reader/state.js';
import { bookBuffer } from '../text-decoding.js';
import { coverThumbnail } from './book-content.js';
import { displayEpub } from './epub-display.js';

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

export async function openEpub(bytes, bookRecord, sequence) {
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
