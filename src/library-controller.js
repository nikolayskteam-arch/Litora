import { clearCue } from './reader/cues.js';
import { cancelFlight, currentCover, flyCover } from './catalog-motion.js';
import { reveal } from './motion.js';
import { syncImmersion } from './reader/immersion.js';
import { createLibraryView } from './library-ui.js';
import { applySettings } from './reader/appearance.js';
import { resetSearch } from './reader/book-search.js';
import { openBook, resetReader, showWelcome } from './reader/book.js';
import { $, formatLabel, toast } from './reader/dom.js';
import { displayEpubPosition } from './reader/navigation.js';
import { renderLibrary, renderSidePanel } from './reader/panels.js';
import { finishProgressSeek } from './reader/progress-slider.js';
import { getReaderScrollTarget, stopAutoScroll } from './reader/scroll.js';
import {
  flushState, forgetPendingSave, resetPendingSaves, resetReadingClock, restoreReaderPosition,
  saveProgress, tickReadingTime
} from './reader/session.js';
import { DEFAULTS, findBook, state } from './reader/state.js';

export const catalog = createLibraryView({
  books: () => state.books,
  currentId: () => state.returnBookId,
  open: openFromLibrary,
  favorite: toggleFavorite,
  remove: askDelete,
  add: pickBooks,
  importZip: importBackup,
  back: () => openFromLibrary(state.returnBookId)
});

export async function pickBooks() {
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

export async function exportBackup() {
  tickReadingTime();
  try { await flushState(); const ok = await window.litora.exportBackup(); if (ok) toast('Резервная копия создана',true); }
  catch (err) { toast(err.message || 'Не удалось экспортировать библиотеку'); }
}

export async function importBackup() {
  if (state.importing || state.mutating || state.enteringLibrary || $('delete-modal').open) return;
  state.importing = true;
  try {
    tickReadingTime();
    await flushState();
    const data = await window.litora.importBackup();
    if (data) {
      resetPendingSaves(data.generation);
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

export function setUndo(undo) {
  state.undo = undo || null;
  $('undo-panel').hidden = !undo;
  $('removed-title').textContent = undo ? 'Удалена «' + undo.title + '»' : '';
  $('removed-title').title = $('removed-title').textContent;
}

export function askDelete(id) {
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
    forgetPendingSave(id);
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

function switchView(view) {
  const browsing = view === 'library';
  clearCue();
  cancelFlight();
  catalog.cancelMotion();
  const openingCover = browsing ? null : currentCover(state.current?.id);
  state.view = view;
  syncImmersion();
  document.body.classList.toggle('in-library', browsing);
  $('reader-view').inert = browsing;
  $('library-view').hidden = !browsing;
  $('library-facets').hidden = !browsing;
  $('open-library').setAttribute('aria-pressed',String(browsing));
  if (browsing) {
    const destination = catalog.refresh(true);
    catalog.focus();
    reveal($('library-view'),{from:.55});
    flyCover(destination,true);
  } else {
    resetReadingClock();
    state.tracker?.cancel();
    renderLibrary();
    const destination = state.settings.immersion && state.ready ? 'reader-view' : 'open-library';
    $(destination).focus({preventScroll:true});
    reveal($('reader-view'),{from:.55});
    flyCover(openingCover,false);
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

export async function toggleFavorite(id) {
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

export function bindLibrary() {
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
      toast('Книга возвращена в библиотеку',true);
    } catch (error) { toast(error.message || 'Не удалось вернуть книгу'); }
    finally { state.mutating = false; $('undo-delete').disabled = false; }
  };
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
  $('export-backup').addEventListener('click',exportBackup);
  $('import-backup').addEventListener('click',importBackup);
}
