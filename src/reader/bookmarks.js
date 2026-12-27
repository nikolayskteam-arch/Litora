import { needsPdfText, pdfText, releasePdfTextLayer, renderPdfTextLayer } from '../formats/pdf.js';
import { findLegacyPdfSpan } from '../text-anchor.js';
import { $, toast } from './dom.js';
import { captureJump, displayEpubPosition, recordEpubJump, scrollToBookTarget } from './navigation.js';
import { renderSidePanel, updateProgress } from './panels.js';
import { stopAutoScroll } from './scroll.js';
import {
  addEpubAnnotation, bookmarkRange, clearPendingSelection, highlightPdfSpan, highlightRange,
  onSelectionChange, restoreHtmlHighlights, textIndex
} from './selection.js';
import { flushState, persistState } from './session.js';
import { state } from './state.js';
import { icon } from '../icons.js';
import { markPassage } from './cues.js';

function makeId() { return crypto.randomUUID ? crypto.randomUUID() : `b-${Date.now()}-${Math.random().toString(16).slice(2)}`; }

export function openBookmarkDialog() {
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
    $('bookmark-error').textContent = 'Достигнут лимит в 5 000 закладок. Удалите старую закладку перед добавлением новой.';
    return;
  }
  if (pending.quote.length > 12000) {
    $('bookmark-error').textContent = 'Цитата слишком длинная. Максимум — 12 000 символов.';
    return;
  }
  if (note.length > 8000) {
    $('bookmark-error').textContent = 'Заметка слишком длинная. Максимум — 8 000 символов.';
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
  toast('Закладка сохранена',true);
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

export async function jumpToBookmark(id) {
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
        markPassage(range);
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
  markPassage(range);
}

export function deleteBookmark(id) {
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
  $('bookmark-confirm').append(' ',icon('forward'));
  $('bookmark-error').textContent = '';
}

export async function editBookmarkNote(id) {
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
    toast('Заметка обновлена',true);
  } catch (err) {
    bookmark.note = previous;
    const message = err.message || 'Не удалось обновить заметку';
    if ($('bookmark-modal').open) $('bookmark-error').textContent = message;
    else toast(message);
  } finally {
    $('bookmark-confirm').disabled = false;
  }
}

export function bindBookmarks() {
  document.addEventListener('selectionchange', onSelectionChange);
  $('selection-save').addEventListener('click',openBookmarkDialog);
  $('selection-close').addEventListener('click',clearPendingSelection);
  $('bookmark-confirm').addEventListener('click',event=>{event.preventDefault();saveBookmark();});
  document.querySelectorAll('.color-pick').forEach(btn=>btn.addEventListener('click',()=>{
    state.selectedColor = btn.dataset.color;
    document.querySelectorAll('.color-pick').forEach(b=>b.classList.toggle('active',b===btn));
  }));
  $('bookmark-modal').addEventListener('cancel',event=>{
    if ($('bookmark-confirm').disabled) event.preventDefault();
  });
  $('bookmark-modal').addEventListener('close',()=>{
    if ($('bookmark-modal').open) return;
    state.editingNote = null;
    clearPendingSelection();
  });
}
