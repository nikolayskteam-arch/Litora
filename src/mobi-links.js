// MOBI 6 filepos is a byte offset into the decompressed source. Resolve it
// before the parser expands image URLs and before HTML sanitization.
const link = /(<a\b[^>]*?\s)filepos\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+)(?=\s|>))/gi;

export function prepareMobiLinks(spine, {textLength, utf8, bodyStart}) {
  const targets = new Set();
  for (const {text} of spine) {
    for (const m of text.matchAll(link)) {
      const n = Number(m[2] ?? m[3] ?? m[4]);
      if (Number.isSafeInteger(n) && n >= 0 && n < textLength) targets.add(n);
    }
  }
  if (!targets.size) return;
  const pending = [...targets].sort((a,b)=>a-b);
  const resolved = new Set();
  let next = 0;
  for (const part of spine) {
    if (next === pending.length) break;
    const end = part.end ?? textLength;
    if (pending[next] >= end) continue;
    // The parser drops the opening body and each preceding page break.
    let byte = part.start === 0 ? bodyStart() : end - part.size;
    if (!Number.isSafeInteger(byte) || byte < 0) continue;
    const {text} = part;
    const pieces = [];
    let last = 0, tag = false, quote = '', entity = false;
    for (let i=0; i<text.length && pending[next]<end;) {
      const ch = text[i];
      while (pending[next] < byte) next++;
      if (pending[next] === byte) {
        next++;
        // Never insert markup inside a tag, attribute or character entity.
        if (!tag && !entity) {
          resolved.add(byte);
          pieces.push(text.slice(last,i), '<span id="litora-pos-' + byte + '"></span>');
          last = i;
        }
      }
      if (quote) {
        if (ch === quote) quote = '';
      } else if (tag) {
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') tag = false;
      } else if (ch === '<') {
        tag = true;
        entity = false;
      } else if (ch === '&') entity = true;
      else if (entity && !/[a-z0-9#]/i.test(ch)) entity = false;
      const cp = text.codePointAt(i);
      byte += !utf8 || cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      i += cp > 65535 ? 2 : 1;
    }
    if (pieces.length) part.text = pieces.join('') + text.slice(last);
  }
  // Use only numeric fragment IDs. No additional URL scheme is enabled.
  for (const part of spine) {
    part.text = part.text.replace(link, (original, prefix, a, b, c) => {
      const n = Number(a ?? b ?? c);
      return resolved.has(n) ? prefix + 'href="#litora-pos-' + n + '"' : original;
    });
  }
}
