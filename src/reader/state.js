import { createLatestTaskQueue } from '../epub-navigation.js';

export const DEFAULTS = {
  theme: 'dark', fontFamily: 'Georgia', fontSize: 19, lineHeight: 1.8, textWidth: 820,
  readingMode: 'continuous', scrollSpeed: 1, smoothScrolling: true, autoScrollSpeed: 60,
  motion: 'standard', immersion: false
};

// One live session per renderer. The library only receives book records and settings.
export const state = {
  books: [], settings: {}, current: null, currentFormat: '',
  initialized: false, ready: false, generation: 0,
  saveTimer: null, saveMaxTimer: null, lastTick: null,

  view: 'reader', activePanel: 'toc', returnBookId: null, readerPlace: null,
  enteringLibrary: false, openingFromCatalog: false, catalogRequest: 0,
  importing: false, savingFavorite: false,

  openSequence: 0, objectUrls: [], currentLocation: null, isPageMode: false,
  currentTocIndex: -1, currentTocStatus: 'idle',
  tocNavigationSequence: 0, pendingTocNavigation: null,
  searchHits: [], searchIndex: -1, searchSequence: 0, searchQuery: '',
  editingNote: null, selectedColor: '#f3d77a',
  pendingSelection: null, pendingEpubSelection: null,

  epub: null, rendition: null, epubIndexReady: false,
  epubNavigationQueue: createLatestTaskQueue(),
  epubRenditionReady: null, resolveEpubRenditionReady: null,
  pdf: null, pdfJump: null, pdfObserver: null, pdfPageStates: new Map(),
  cbzObserver: null, cbzLoads: new Map(),

  autoScrollFrame: null, autoScrollActive: false, autoScrollGeneration: 0,
  progressSeekPointer: null, progressSeekValue: 0
};

export function currentSettings() {
  return { ...DEFAULTS, ...state.settings, ...(state.current?.settings || {}) };
}

export function findBook(id) {
  return state.books.find(book => book.id === id);
}

export function readingPaused() {
  return state.view === 'library' || state.enteringLibrary;
}
