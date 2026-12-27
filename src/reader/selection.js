import { findAnchorMatch } from '../text-anchor.js';
import { $ } from './dom.js';
import { readingPaused, state } from './state.js';

export function clearSelectionHighlights() {
  if (window.CSS?.highlights) {
    for (const name of ['litora-yellow','litora-green','litora-blue','litora-pink','litora-purple']) CSS.highlights.delete(name);
  }
}

export function highlightRange(range, color) {
  if (!window.CSS?.highlights || !window.Highlight) return;
  const key = `litora-${getColorName(color)}`;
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

export function forgetTextIndex(root) {
  textIndexes.delete(root);
}

export function textIndex(root) {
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

export function findQuoteRange(root, bookmark, index = textIndex(root)) {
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
export function pdfSpanRange(mark, page) {
  if (!page?.textLayerRendered || page.number < mark.page || page.number > mark.endPage) return null;
  const index = textIndex(page.wrapper);
  const start = page.number === mark.page ? mark.start : 0;
  const end = page.number === mark.endPage ? mark.end : index.text.length;
  if (start == null || end == null || start >= end || end > index.text.length) return null;
  return rangeFromOffsets(page.wrapper,start,end,index);
}

export function highlightPdfSpan(mark) {
  for (let n=mark.page; n<=Math.min(mark.endPage,state.pdf.numPages); n++) {
    const range = pdfSpanRange(mark,state.pdfPageStates.get(n));
    if (range) highlightRange(range,mark.color);
  }
}

export function bookmarkRange(bm, indexes = new Map()) {
  if (bm.endPage && state.pdf) return pdfSpanRange(bm,state.pdfPageStates.get(bm.page));
  const root = $('reader');
  const page = bm.page && state.currentFormat === 'pdf' ? root.querySelector(`[data-page="${bm.page}"]`) : null;
  const scope = page || root;
  if (!indexes.has(scope)) indexes.set(scope, textIndex(scope));
  return findQuoteRange(scope, bm, indexes.get(scope));
}

export function restoreHtmlHighlights() {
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

export function clearPendingSelection() {
  state.pendingSelection = state.pendingEpubSelection = null;
  $('selection-bar').classList.remove('show');
}

export function clearEpubSelection() {
  if (state.pendingEpubSelection && !$('bookmark-modal').open) clearPendingSelection();
}

export function onSelectionChange() {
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

function getColorName(color) {
  const map = {'#f3d77a':'yellow','#a8d7b4':'green','#a9c8f4':'blue','#e8b3c5':'pink','#c5b2ed':'purple'};
  return map[color] || 'yellow';
}

export function addEpubAnnotation(bm) {
  if (!state.rendition || !bm.cfi) return;
  try {
    try { state.rendition.annotations.remove(bm.cfi, 'highlight'); } catch {}
    state.rendition.annotations.highlight(bm.cfi, { bookmarkId: bm.id }, null, `litora-epub-mark-${getColorName(bm.color)}`, {
      fill: bm.color, 'fill-opacity': '0.35', 'mix-blend-mode': 'multiply', 'stroke': bm.color
    });
  } catch (err) { console.warn('EPUB annotation failed',err); }
}
