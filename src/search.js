// Store character offsets, not live DOM Ranges. A document with many matches
// would otherwise make even an unrelated selection or DOM change expensive.
export function literalPattern(query) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
}

function firstEndingAfter(items, offset) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid].end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return items[lo];
}

// An EPUB section or PDF page only needs a count until a reader visits it.
export function pagedMatches() {
  const groups = [];
  let length = 0;
  return {
    add(page, count) {
      if (!count) return;
      groups.push({ page, start:length, end:length + count });
      length += count;
    },
    get length() { return length; },
    at(index) {
      const group = firstEndingAfter(groups, index);
      if (group && index >= 0) return { page:group.page, ordinal:index - group.start };
    }
  };
}

// A match can span inline markup. Never join separate paragraphs or pages.
export function indexTextMatches(root, pattern, countOnly = false) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const segments = [], starts = [];
  let count = 0, offset = 0;
  function collect(nodes) {
    if (!nodes.length) return;
    const text = nodes.length === 1 ? nodes[0].data : nodes.map(n => n.data).join('');
    const before = count;
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if (!match[0].length) break;
      count++;
      if (!countOnly) starts.push(offset + match.index, offset + pattern.lastIndex);
    }
    if (countOnly || count === before) return;
    for (const node of nodes) {
      if (!node.separator) segments.push({ node, start:offset, end:offset + node.length });
      offset += node.length;
    }
  }
  let group, nodes = [], node, lineBreak = false;
  while ((node = walker.nextNode())) {
    if (node.nodeType === 1) {
      if (node.localName === 'br' && !node.closest('[hidden]')) lineBreak = true;
      continue;
    }
    if (!node.length || node.parentElement?.closest('style,script,head,[hidden]')) continue;
    const block = node.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,div,li,td,th,pre,blockquote,section,body');
    if (block !== group) { collect(nodes); nodes = []; group = block; }
    // A virtual space contributes to offsets but never becomes a DOM node.
    // The query is trimmed, so both endpoints are always real text.
    if (lineBreak && nodes.length && !/\s$/u.test(nodes.at(-1).data) && !/^\s/u.test(node.data)) {
      nodes.push({data:' ', length:1, separator:true});
    }
    lineBreak = false;
    nodes.push(node);
  }
  collect(nodes);
  if (countOnly) return count;
  return {
    length:count,
    at(index) {
      if (index < 0 || index >= count) return;
      const start = starts[index * 2], end = starts[index * 2 + 1];
      const first = firstEndingAfter(segments, start), last = firstEndingAfter(segments, end - 1);
      const range = doc.createRange();
      range.setStart(first.node, start - first.start);
      range.setEnd(last.node, end - last.start);
      return range;
    }
  };
}
