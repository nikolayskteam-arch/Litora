// Parse in a disposable worker. Only the rendered chapters and their images leave it.
import { prepareMobiLinks } from './mobi-links.js';
import { initMobiFile, initKf8File } from '@lingo-reader/mobi-parser';

// Parser 0.4.7 treats EXTH cover offset zero as absent. It actually
// selects the first resource. Respect the same size limit as coverThumbnail.
function firstResourceCover(bytes, begin, end) {
  if (end - begin < 4 || end - begin > 24 * 1024 * 1024) return;
  const magic = new DataView(bytes.buffer, bytes.byteOffset + begin, 4).getUint32(0);
  const type = magic === 0x89504e47 ? 'image/png' : magic >>> 8 === 0xffd8ff ? 'image/jpeg'
    : magic === 0x47494638 ? 'image/gif' : '';
  if (type) return new Blob([bytes.subarray(begin,end)], {type});
}

function inspect(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = pos => view.getUint32(pos);
  const u16 = pos => view.getUint16(pos);
  if (bytes.length < 94) throw Error('header');
  const count = u16(76);
  const record = i => u32(78 + i * 8);
  const start = record(0);
  const end = record(1);
  if (count < 2 || start < 78 + 8 * count || end > bytes.length || start + 132 > end ||
      u32(start + 16) !== 0x4d4f4249) throw Error('header');
  for (let i=1; i<count; i++) {
    if (record(i) < record(i-1) || record(i) > bytes.length) throw Error('record');
  }
  const check = (offset, recordIndex = 0) => {
    if (u16(offset + 12)) throw Error('locked');
    if (u32(offset + 4) > 96 * 1024 * 1024 || u16(offset + 8) >= count - recordIndex) throw Error('size');
  };
  check(start);
  if (u32(start + 36) >= 8) return { bytes, kf8:true };
  const exth = start + 16 + u32(start + 20);
  if (exth > end || exth < start + 132) throw Error('length');
  if (u32(start + 128) & 64) {
    // Hybrid MOBI files can have a second, KF8, rendition.
    if (exth + 12 > end || u32(exth) !== 0x45585448) throw Error('EXTH');
    const entries = u32(exth + 8);
    let firstCover;
    let at = exth + 12;
    for (let i=0; i<entries; i++) {
      if (at + 8 > end) throw Error('EXTH');
      const length = u32(at + 4);
      if (length < 8 || at + length > end) throw Error('EXTH');
      if (u32(at) === 121 && length === 12 && u32(at + 8) < count) {
        const boundary = u32(at + 8);
        const second = record(boundary);
        if (boundary + 1 < count && second + 132 <= record(boundary + 1) &&
            u32(second + 16) === 0x4d4f4249 && u32(second + 36) >= 8) {
          check(second, boundary);
          return { bytes, kf8:true };
        }
      }
      if (!firstCover && u32(at) === 201 && length === 12 && u32(at + 8) === 0) {
        const image = u32(start + 108);
        if (image > 0 && image < count) {
          firstCover = firstResourceCover(bytes, record(image), image + 1 < count ? record(image+1) : bytes.length);
        }
      }
      at += length;
    }
    return { bytes, firstCover };
  }
  // 0.4.7 expects EXTH even on legacy MOBI. Insert empty metadata in memory
  // and shift the title and PDB offsets without touching the imported file.
  const length = Math.max(232, u32(start + 20));
  const insert = start + 16 + length;
  const delta = insert + 12 - exth;
  const copy = new Uint8Array(bytes.length + delta);
  copy.set(bytes.subarray(0, exth));
  copy.set(bytes.subarray(exth), insert + 12);
  const header = new DataView(copy.buffer);
  for (let i=1; i<count; i++) header.setUint32(78 + i*8, record(i) + delta);
  header.setUint32(start + 20, length);
  header.setUint32(start + 84, u32(start + 84) + delta);
  header.setUint32(start + 128, 64);
  header.setUint32(insert, 0x45585448);
  header.setUint32(insert + 4, 12);
  return { bytes:copy };
}

// The parser returns worker-owned blob URLs. Capture the referenced blobs
// before terminating the worker and keep URLs out of sanitized book markup.
async function imageBlob(url) {
  if (!url?.startsWith('blob:')) return;
  try {
    const response = await fetch(url);
    if (response.ok) return await response.blob();
  } catch { /* Missing illustrations should not discard a chapter. */ }
}

async function illustrations(chapters) {
  const indexes = new Map();
  for (const chapter of chapters) {
    chapter.html = chapter.html.replace(/<img\b[^>]*>/gi, tag => {
      const src = tag.match(/\ssrc\s*=\s*["'](blob:[^"']+)["']/i)?.[1];
      if (!src) return '';
      if (!indexes.has(src)) indexes.set(src, indexes.size);
      return '<img data-illustration="' + indexes.get(src) + '">';
    });
  }
  const urls = [...indexes.keys()], images = [];
  for (let i = 0; i < urls.length; i += 8) {
    images.push(...await Promise.all(urls.slice(i,i+8).map(imageBlob)));
  }
  return images;
}

// Legacy filepos entries are sorted by byte offset in the spine. The last
// chapter has no explicit end offset.
function chapterId(spine, offset) {
  let lo = 0, hi = spine.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spine[mid].start <= offset) lo = mid + 1;
    else hi = mid;
  }
  const chapter = spine[lo - 1];
  if (chapter && offset < (chapter.end ?? Infinity)) return chapter.id;
}

// The legacy parser strips everything through <body> from its first
// chapter. Read only the records up to that boundary, on demand.
function bodyStart(file) {
  const decoder = new TextDecoder('latin1');
  let offset = 0, tail = '';
  for (let i=0; i<file.palmdocHeader.numTextRecords; i++) {
    const record = decoder.decode(file.loadTextBuffer(i));
    const text = tail + record;
    const at = text.indexOf('<body>');
    if (at >= 0) return offset - tail.length + at + 6;
    offset += record.length;
    tail = text.slice(-5);
  }
  return null;
}

async function parse(input) {
  const { bytes, kf8, firstCover } = inspect(input);
  const book = await (kf8 ? initKf8File : initMobiFile)(bytes);
  const { title, author } = book.getMetadata();
  let cover = firstCover;
  try { cover ??= await imageBlob(book.getCoverImage()); } catch { /* Optional illustration */ }
  const spine = book.getSpine();
  if (!kf8) {
    const header = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const start = header.getUint32(78);
    try {
      prepareMobiLinks(spine, {
        textLength:header.getUint32(start+4),
        utf8:header.getUint32(start+28) !== 1252,
        bodyStart:()=>bodyStart(book.mobiFile)
      });
    } catch (error) { console.warn('Не удалось подготовить сноски MOBI',error); }
  }
  const chapters = spine.map(item => {
    try {
      return { html:book.loadChapter(item.id).html, id:item.id };
    } catch (error) {
      // A broken illustration reference must not discard the chapter text.
      if (!item.text) throw error;
      return { html:item.text, id:item.id };
    }
  });
  const labels = new Map();
  function visit(items) {
    for (const entry of items) {
      const pos = /^filepos:(\d+)$/.exec(entry.href);
      const id = pos ? chapterId(spine, Number(pos[1]))
        : book.resolveHref(entry.href)?.id;
      if (id != null && entry.label && !labels.has(id)) labels.set(id, entry.label);
      if (entry.children) visit(entry.children);
    }
  }
  try { visit(book.getToc()); } catch { /* Use headings for incomplete tables of contents. */ }
  for (const chapter of chapters) chapter.label = labels.get(chapter.id);
  return { title, author:author.join(', '), cover, chapters, images:await illustrations(chapters) };
}

self.onmessage = async ({ data }) => {
  try { self.postMessage(await parse(data)); }
  catch (error) {
    self.postMessage({ error:error.message === 'locked'
      ? 'Книга MOBI защищена DRM. Откройте копию без защиты.'
      : 'Не удалось прочитать MOBI. Файл повреждён или эта разновидность формата не поддерживается.' });
  }
};
