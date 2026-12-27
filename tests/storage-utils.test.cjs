const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanBook, cleanBookSettings, cleanSettings, safeCoverDataUrl, safeFileName, safeId } = require('../storage-utils.cjs');

const id = 'a4d5e6f7-1234-4567-8910-abcdefabcdef';

test('settings are whitelisted and clamped', () => {
  assert.deepEqual(cleanSettings({ theme:'bad', fontFamily:'url(javascript:1)', fontSize:999, lineHeight:0, textWidth:1, readingMode:'unknown' }), {
    theme:'dark', fontFamily:'Georgia', fontSize:34, lineHeight:1.2, textWidth:520, readingMode:'continuous',
    motion:'standard', immersion:false, scrollSpeed:1, smoothScrolling:true, autoScrollSpeed:60
  });
});

test('motion and immersion are global preferences independent of scrolling', () => {
  for (const motion of ['off','minimal','standard','expressive']) {
    const settings = cleanSettings({motion,immersion:true,smoothScrolling:false});
    assert.equal(settings.motion,motion);
    assert.equal(settings.immersion,true);
    assert.equal(settings.smoothScrolling,false);
    assert.equal(cleanBookSettings({motion,immersion:true}),null);
  }
  assert.equal(cleanSettings({motion:'unknown'}).motion,'standard');
  assert.equal(cleanSettings({immersion:'false'}).immersion,false);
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
  assert.equal(cleanBook({ id, file:'x.mobi', format:'mobi' }).format, 'mobi');
  assert.equal(cleanBook({ id, file:'x.xyz', format:'xyz' }), null);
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

test('reader control preferences are sanitized and retained in global settings', () => {
  assert.deepEqual(cleanSettings({ scrollSpeed:1.5, smoothScrolling:false, autoScrollSpeed:120 }), {
    theme:'dark', fontFamily:'Georgia', fontSize:19, lineHeight:1.8, textWidth:820, readingMode:'continuous',
    motion:'standard', immersion:false, scrollSpeed:1.5, smoothScrolling:false, autoScrollSpeed:120
  });
  assert.deepEqual(cleanSettings({ scrollSpeed:3, smoothScrolling:'false', autoScrollSpeed:999 }), {
    theme:'dark', fontFamily:'Georgia', fontSize:19, lineHeight:1.8, textWidth:820, readingMode:'continuous',
    motion:'standard', immersion:false, scrollSpeed:1, smoothScrolling:true, autoScrollSpeed:240
  });
});

test('per-book reader control preferences remain partial and preserve false values', () => {
  assert.deepEqual(cleanBookSettings({
    fontSize:24, scrollSpeed:1.5, smoothScrolling:false, autoScrollSpeed:120
  }), { fontSize:24, scrollSpeed:1.5, smoothScrolling:false, autoScrollSpeed:120 });
});

test('PDF anchor persists and ignores invalid or non-PDF values', () => {
  const base = {id:'sample-doc',format:'pdf',file:'sample.pdf'};
  assert.deepEqual(cleanBook({...base,pdfAnchor:{page:350,fraction:.3}}).pdfAnchor,{page:350,fraction:.3});
  assert.equal(cleanBook({...base,pdfAnchor:{page:-3,fraction:.3}}).pdfAnchor,undefined);
  assert.equal(cleanBook({...base,format:'txt',pdfAnchor:{page:1,fraction:.3}}).pdfAnchor,undefined);
});

test('CBZ page anchors and explicit unread status survive reload only where valid', () => {
  const b={id,file:'comic.cbz',status:'unread',manualUnread:true,cbzAnchor:{page:22,fraction:-.02}};
  const saved=cleanBook(b);
  assert.deepEqual(saved.cbzAnchor,b.cbzAnchor);
  assert.equal(saved.manualUnread,true);
  assert.equal(cleanBook({...b,status:'reading'}).manualUnread,undefined);
  assert.equal(cleanBook({...b,format:'pdf'}).cbzAnchor,undefined);
  assert.equal(cleanBook({...b,cbzAnchor:{page:-1}}).cbzAnchor,undefined);
  assert.equal(cleanBook({...b,cbzAnchor:{page:2,fraction:30}}).cbzAnchor.fraction,1);
});

test('cross-page PDF bookmark endpoints are independent and ordered', () => {
  const b={id,file:'book.pdf',bookmarks:[{quote:'Test',start:103,end:2,page:7,endPage:8}]};
  const mark=cleanBook(b).bookmarks[0];
  assert.deepEqual([mark.page,mark.start,mark.endPage,mark.end],[7,103,8,2]);
  assert.equal(cleanBook({...b,format:'txt'}).bookmarks[0].endPage,undefined);
  b.bookmarks[0].endPage=5;
  assert.equal(cleanBook(b).bookmarks[0].endPage,undefined);
});
