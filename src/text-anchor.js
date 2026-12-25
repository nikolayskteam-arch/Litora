/** Normalize visual whitespace while retaining offsets into the original text. */
export function normalizeAnchorText(value) {
  const source = String(value ?? '');
  let text = '';
  const offsets = [];
  let pendingSpace = false;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (/\s/u.test(character)) {
      if (text && !pendingSpace) {
        text += ' ';
        offsets.push(index);
        pendingSpace = true;
      }
      continue;
    }
    text += character;
    offsets.push(index);
    pendingSpace = false;
  }

  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    offsets.pop();
  }
  return { text, offsets };
}

/** Find a quote across text-node and block boundaries without losing DOM offsets. */
export function findAnchorMatch(source, quote, prefix = '', suffix = '') {
  const normalized = normalizeAnchorText(source);
  const needle = normalizeAnchorText(quote).text;
  if (!needle) return null;

  const beforeNeedle = normalizeAnchorText(prefix).text.slice(-40);
  const afterNeedle = normalizeAnchorText(suffix).text.slice(0, 40);
  let cursor = 0;
  let candidate;

  while ((candidate = normalized.text.indexOf(needle, cursor)) >= 0) {
    const before = normalized.text.slice(Math.max(0, candidate - 80), candidate).trimEnd();
    const after = normalized.text.slice(candidate + needle.length, candidate + needle.length + 80).trimStart();
    const prefixMatches = !beforeNeedle || before.endsWith(beforeNeedle);
    const suffixMatches = !afterNeedle || after.startsWith(afterNeedle);
    if (prefixMatches && suffixMatches) {
      const start = normalized.offsets[candidate];
      const last = candidate + needle.length - 1;
      const end = normalized.offsets[last] + 1;
      return { start, end };
    }
    cursor = candidate + 1;
  }
  return null;
}

// Older cross-page PDF marks stored a quote but no page. Only recover a
// unique, exact match across adjacent pages. Keep one page tail in memory.
export async function findLegacyPdfSpan(quote, pages, read, active) {
  if (!quote?.includes('\n')) return null;
  let previous = '', candidate = null;
  for (const entry of pages) {
    if (!active()) return null;
    const text = await read(entry);
    if (!active()) return null;
    const head = text.slice(0,quote.length);
    const joined = previous + '\n' + head;
    const start = joined.indexOf(quote);
    if (start >= 0 && start < previous.length && start + quote.length > previous.length + 1) {
      if (candidate) return null;
      candidate = {
        page:entry.number-1, endPage:entry.number,
        left:previous.slice(start), right:head.slice(0,start+quote.length-previous.length-1)
      };
    }
    previous = text.slice(-quote.length);
  }
  return candidate;
}
