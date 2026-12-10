const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanBook, cleanBookSettings, cleanSettings, safeCoverDataUrl, safeFileName, safeId } = require('../storage-utils.cjs');

const id = 'a4d5e6f7-1234-4567-8910-abcdefabcdef';

test('settings are whitelisted and clamped', () => {
  assert.deepEqual(cleanSettings({ theme:'bad', fontFamily:'url(javascript:1)', fontSize:999, lineHeight:0, textWidth:1, readingMode:'unknown' }), {
    theme:'dark', fontFamily:'Georgia', fontSize:34, lineHeight:1.2, textWidth:520, readingMode:'continuous'
  });
});

test('file names cannot escape the books folder or use reserved Windows names', () => {
  assert.equal(safeFileName('../../hello.epub'), 'hello.epub');
  assert.match(safeFileName('CON'), /^book-[0-9a-f-]+\.bin$/i);
});

test('cover images only accept bounded base64 raster data URLs', () => {
  assert.equal(safeCoverDataUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(safeCoverDataUrl('data:image/svg+xml,<svg onload=alert(1)>'), '');
  assert.equal(safeCoverDataUrl('https://example.com/image.png'), '');
});

test('book validation rejects unsupported formats and malformed IDs', () => {
  assert.equal(safeId(id), true);
  assert.equal(cleanBook({ id:'bad', file:'x.epub', format:'epub' }), null);
  assert.equal(cleanBook({ id, file:'x.mobi', format:'mobi' }), null);
});

test('null bookmark offsets stay null and numeric data is clamped', () => {
  const book = cleanBook({ id, file:'x.epub', format:'epub', progress:2, readingSeconds:-2,
    bookmarks:[{ quote:'A quote', start:null, end:null, page:null }] });
  assert.equal(book.progress, 1);
  assert.equal(book.readingSeconds, 0);
  assert.equal(book.bookmarks[0].start, null);
  assert.equal(book.bookmarks[0].end, null);
  assert.equal(book.bookmarks[0].page, null);
});

test('per-book settings remain partial and do not overwrite global preferences', () => {
  assert.deepEqual(cleanBookSettings({ fontSize:24 }), { fontSize:24 });
});
