// Parse in a disposable worker. Images live for the lifetime of the open book.
import { initMobiFile, initKf8File } from '@lingo-reader/mobi-parser';

function inspect(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = pos => view.getUint32(pos);
  const u16 = pos => view.getUint16(pos);
  const count = u16(76);
  const record = i => u32(78 + i * 8);
  const start = record(0);
  const end = record(1);
  if (count < 2 || start < 78 + 8 * count || end > bytes.length || start + 132 > end ||
      u32(start + 16) !== 0x4d4f4249) throw Error('header');
  for (let i=1; i<count; i++) {
    if (record(i) < record(i-1) || record(i) > bytes.length) throw Error('record');
  }
  const check = offset => {
    if (u16(offset + 12)) throw Error('locked');
    if (u32(offset + 4) > 96 * 1024 * 1024 || u16(offset + 8) >= count) throw Error('size');
  };
  check(start);
  if (u32(start + 36) >= 8) return { bytes, kf8:true };
  const exth = start + 16 + u32(start + 20);
  if (exth > end || exth < start + 132) throw Error('length');
  if (u32(start + 128) & 64) {
    // Hybrid MOBI files can have a second, KF8, rendition.
    const entries = u32(exth + 8);
    let at = exth + 12;
    for (let i=0; i<entries; i++) {
      const length = u32(at + 4);
      if (length < 8 || at + length > end) throw Error('EXTH');
      if (u32(at) === 121 && length === 12 && u32(at + 8) < count) {
        const second = record(u32(at + 8));
        if (u32(second + 16) === 0x4d4f4249 && u32(second + 36) >= 8) {
          check(second);
          return { bytes, kf8:true };
        }
      }
      at += length;
    }
    return { bytes };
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

async function parse(input) {
  const { bytes, kf8 } = inspect(input);
  const book = await (kf8 ? initKf8File : initMobiFile)(bytes);
  const { title, author } = book.getMetadata();
  let cover;
  try { cover = book.getCoverImage(); } catch { /* Optional illustration */ }
  const spine = book.getSpine();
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
      const id = pos ? spine.find(ch => ch.start <= +pos[1] && (ch.end ?? Infinity) > +pos[1])?.id
        : book.resolveHref(entry.href)?.id;
      if (id != null && entry.label && !labels.has(id)) labels.set(id, entry.label);
      if (entry.children) visit(entry.children);
    }
  }
  try { visit(book.getToc()); } catch { /* Use headings for incomplete tables of contents. */ }
  for (const chapter of chapters) chapter.label = labels.get(chapter.id);
  return { title, author:author.join(', '), cover, chapters };
}

self.onmessage = async ({ data }) => {
  try { self.postMessage(await parse(data)); }
  catch (error) {
    self.postMessage({ error:error.message === 'locked'
      ? 'Книга MOBI защищена DRM. Откройте копию без защиты.'
      : 'Не удалось прочитать MOBI. Файл повреждён или эта разновидность формата не поддерживается.' });
  }
};
