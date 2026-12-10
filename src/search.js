// Collect matches across inline elements, while keeping paragraphs and pages separate.
export function* findTextRanges(root, query) {
  if (!query) return;
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  function* inGroup(nodes) {
    if (!nodes.length) return;
    const text = nodes.map(node => node.data).join('');
    let index = 0, offset = 0;
    for (const match of text.matchAll(pattern)) {
      while (offset + nodes[index].length <= match.index) offset += nodes[index++].length;
      const range = doc.createRange();
      range.setStart(nodes[index], match.index - offset);
      const end = match.index + match[0].length;
      while (offset + nodes[index].length < end) offset += nodes[index++].length;
      range.setEnd(nodes[index], end - offset);
      yield range;
    }
  }
  let group, nodes = [], node;
  while ((node = walker.nextNode())) {
    if (!node.length || node.parentElement?.closest('style,script,head,[hidden]')) continue;
    const block = node.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,div,li,td,th,pre,blockquote,section,body');
    if (block !== group) { yield* inGroup(nodes); nodes = []; group = block; }
    nodes.push(node);
  }
  yield* inGroup(nodes);
}
