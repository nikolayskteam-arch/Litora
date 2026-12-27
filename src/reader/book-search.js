import { needsPdfText, pdfText, releasePdfTextLayer, renderPdfTextLayer } from '../formats/pdf.js';
import { indexTextMatches, literalPattern, pagedMatches } from '../search.js';
import { $, toast } from './dom.js';
import { displayEpubPosition, scrollToBookTarget } from './navigation.js';
import { updateProgress } from './panels.js';
import { stopAutoScroll } from './scroll.js';
import { readingPaused, state } from './state.js';
import { markPassage } from './cues.js';

export function resetSearch() {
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
        markPassage(range);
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
      markPassage(hit);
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

export function bindSearch() {
  $('book-search').addEventListener('keydown',event=>{if(event.key==='Enter')searchBook();});
  $('book-search').addEventListener('input',resetSearch);
  $('search-next').addEventListener('click',searchBook);
}
