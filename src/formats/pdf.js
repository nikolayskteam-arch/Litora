import { $ } from '../reader/dom.js';
import { findQuoteRange, highlightRange, pdfSpanRange, textIndex, forgetTextIndex } from '../reader/selection.js';
import { state } from '../reader/state.js';
import { countWords } from './book-content.js';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';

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

export async function pdfText(entry) {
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

export async function indexPdf(sequence) {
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

export function needsPdfText(page) {
  return page.visible || page.keepTextLayer || state.pdfJump?.page === page || state.pdfJump?.last === page;
}

export function releasePdfTextLayer(page) {
  forgetTextIndex(page.wrapper);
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

export async function renderPdfTextLayer(pageNumber, textContent = null) {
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

export async function openPdf(bytes, sequence) {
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
