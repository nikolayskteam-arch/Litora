import { rtfEncoding } from './rtf-bytes.js';

const SKIPPED_DESTINATIONS = new Set([
  'fonttbl','colortbl','stylesheet','info','pict','object','header','footer',
  'filetbl','listtable','listoverridetable','revtbl','rsidtbl','generator',
  'fldinst','headerl','headerr','headerf','footerl','footerr','footerf','xmlopen','xmlclose','datastore','themedata','colorschememapping'
]);

/** A conservative RTF-to-plain-text reader; it intentionally drops formatting. */
export function rtfToText(source) {
  const input = String(source || '');
  const stack = [];
  let skipGroup = false;
  let codePage = 1252;
  let unicodeFallback = 1;
  let fallbackChars = 0;
  let output = '';

  for (let i = 0; i < input.length;) {
    const ch = input[i];
    if (ch === '\r' || ch === '\n') { i++; continue; }
    if (ch === '{') {
      fallbackChars = 0;
      stack.push({ skipGroup, codePage, unicodeFallback });
      i += 1;
      continue;
    }
    if (ch === '}') {
      fallbackChars = 0;
      const previous = stack.pop();
      if (previous) ({ skipGroup, codePage, unicodeFallback } = previous);
      i += 1;
      continue;
    }
    if (ch !== '\\') {
      if (fallbackChars > 0) fallbackChars -= 1;
      else if (!skipGroup) output += ch;
      i += 1;
      continue;
    }

    if (i + 1 >= input.length) break;
    const next = input[i + 1];
    if (next === "'") {
      const hex = input.slice(i + 2, i + 4);
      if (/^[0-9a-f]{2}$/i.test(hex)) {
        const bytes = [];
        do {
          if (fallbackChars > 0) fallbackChars--;
          else if (!skipGroup) bytes.push(parseInt(input.slice(i + 2, i + 4), 16));
          i += 4;
        } while (input.startsWith("\\'", i) && /^[a-f0-9]{2}$/i.test(input.slice(i + 2, i + 4)));
        if (bytes.length) {
          try { output += new TextDecoder(rtfEncoding(codePage)).decode(Uint8Array.from(bytes)); }
          catch { output += new TextDecoder('windows-1252').decode(Uint8Array.from(bytes)); }
        }
        continue;
      }
    }
    if (next === '\\' || next === '{' || next === '}') {
      if (fallbackChars > 0) fallbackChars -= 1;
      else if (!skipGroup) output += next;
      i += 2;
      continue;
    }
    if (next === '*') {
      skipGroup = true;
      i += 2;
      continue;
    }

    const match = input.slice(i).match(/^\\([a-zA-Z]+)(-?\d+)? ?/);
    if (match) {
      const word = match[1].toLowerCase();
      const parameter = match[2] == null ? null : Number(match[2]);
      i += match[0].length;

      // Unicode fallback may itself be an RTF control word (for example
      // \\emdash), not only a literal character or hex escape.
      if (fallbackChars > 0) {
        fallbackChars -= 1;
        continue;
      }

      if (SKIPPED_DESTINATIONS.has(word)) {
        skipGroup = true;
        continue;
      }
      if (word === 'bin' && Number.isFinite(parameter) && parameter > 0) {
        i += parameter;
        continue;
      }
      if (word === 'ansicpg' && Number.isFinite(parameter)) {
        codePage = parameter;
        continue;
      }
      if (word === 'uc' && Number.isFinite(parameter)) {
        unicodeFallback = Math.max(0, Math.min(8, parameter));
        continue;
      }
      if (word === 'u' && Number.isFinite(parameter)) {
        let code = parameter;
        if (code < 0) code += 65536;
        if (!skipGroup) output += String.fromCharCode(code & 0xffff);
        fallbackChars = unicodeFallback;
        continue;
      }
      if (!skipGroup) {
        if (word === 'par' || word === 'row' || word === 'page') output += '\n\n';
        else if (word === 'line') output += '\n';
        else if (word === 'tab' || word === 'cell') output += '\t';
        else if (word === 'emdash') output += '—';
        else if (word === 'endash') output += '–';
        else if (word === 'bullet') output += '•';
        else if (word === 'lquote') output += '‘';
        else if (word === 'rquote') output += '’';
        else if (word === 'ldblquote') output += '“';
        else if (word === 'rdblquote') output += '”';
      }
      continue;
    }

    // RTF control symbols that are not control words.
    if (fallbackChars > 0) fallbackChars -= 1;
    else if (!skipGroup) {
      if (next === '~') output += '\u00a0';
      else if (next === '_') output += '‑';
    }
    i += 2;
  }

  return output.replace(/[\t ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
