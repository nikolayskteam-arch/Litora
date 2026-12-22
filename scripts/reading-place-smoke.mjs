import assert from 'node:assert/strict';
import JSZip from 'jszip';

// Small original UTF-8 MOBI with a real PDB directory and PalmDOC records.
export function mobiFixture(html, {locked=false, compressed=false}={}) {
  const title = Buffer.from('Книга MOBI');
  const source = Buffer.from('<html><body>' + html + '</body></html>');
  const header = Buffer.alloc(248 + title.length);
  const records = [header];
  header.writeUInt16BE(compressed ? 2 : 1);
  header.writeUInt32BE(source.length,4);
  header.writeUInt16BE(4096,10);
  header.writeUInt16BE(Number(locked),12);
  header.write('MOBI',16);
  header.writeUInt32BE(232,20);
  header.writeUInt32BE(2,24);
  header.writeUInt32BE(65001,28);
  header.writeUInt32BE(6,36);
  header.writeUInt32BE(248,84);
  header.writeUInt32BE(title.length,88);
  header.writeUInt32BE(0xffffffff,244);
  title.copy(header,248);
  for (let i=0; i<source.length; i+=4096) {
    const chunk = source.subarray(i,i+4096);
    if (!compressed) records.push(chunk);
    else {
      const literals = [];
      for (let j=0; j<chunk.length; j+=8) {
        const part = chunk.subarray(j,j+8);
        literals.push(part.length,...part);
      }
      records.push(Buffer.from(literals));
    }
  }
  header.writeUInt16BE(records.length-1,8);
  header.writeUInt32BE(records.length,108);
  const pdb = Buffer.alloc(80 + 8*records.length);
  pdb.write('Litora',0);
  pdb.write('BOOKMOBI',60);
  pdb.writeUInt16BE(records.length,76);
  let offset = pdb.length;
  records.forEach((r,i) => {
    pdb.writeUInt32BE(offset,78+i*8);
    offset+=r.length;
  });
  return Buffer.concat([pdb,...records]);
}

async function makeBooks() {
  const paragraphs = Array.from({length:42},(_,i) =>
    '<p>Строка '+i+'. '+'Небольшой фрагмент для проверки переноса слов в окне. '.repeat(5)+'</p>').join('');
  const body = '<h2 id="one">Первая</h2>'+paragraphs+'<h2 id="two">Вторая</h2><p id="marker">Маяк позиции</p>'+paragraphs;
  const zip = new JSZip();
  zip.file('mimetype','application/epub+zip');
  zip.file('META-INF/container.xml','<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('book.opf','<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">test</dc:identifier><dc:title>Книга EPUB</dc:title><dc:language>ru</dc:language></metadata><manifest><item id="toc" href="toc.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>');
  zip.file('toc.xhtml','<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Главы</title></head><body><nav epub:type="toc" id="toc"><ol><li><a href="c.xhtml#one">Первая</a></li><li><a href="c.xhtml#two">Вторая</a></li></ol></nav></body></html>');
  zip.file('c.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Главы</title></head><body>'+body+'</body></html>');
  return {
    mobi:[...mobiFixture(body.replace('<h2 id="two">','<mbp:pagebreak/><h2 id="two">'),{compressed:true})],
    fb2:[...Buffer.from('<FictionBook><description><title-info><book-title>Книга FB2</book-title></title-info></description><body><section><title>Первая</title>'+paragraphs+'</section><section><title>Вторая</title><p id="marker">Маяк позиции</p>'+paragraphs+'</section></body></FictionBook>')],
    txt:[...Buffer.from('Глава 1\n\n'+('Пробный текст.\n\n').repeat(70)+'Глава 2\n\n'+('Пробный текст.\n\n').repeat(70))],
    epub:[...await zip.generateAsync({type:'uint8array'})],
    locked:[...mobiFixture('test',{locked:true})],
    damaged:[1,2,3]
  };
}

export async function checkReadingPlace(browser) {
  const page = await browser.newPage({viewport:{width:1050,height:690}});
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.addInitScript(data => {
      if (window !== window.top) return;
      const books = Object.keys(data).map(key=>({id:'place-'+key, name:key, title:key,
        format:['locked','damaged'].includes(key)?'mobi':key, bookmarks:[]}));
      window.litora = {
        getInitialData:async()=>({books,settings:{textWidth:1050},generation:0}),
        readBook:async id=>({bytes:Uint8Array.from(data[id.slice(6)])}),
        saveState:async()=>true, rendererReady:async()=>{}, onMenuAction:()=>{}
      };
    },await makeBooks());
    await page.goto(new URL('../dist/index.html',import.meta.url).href);
    const chapter = name => page.waitForFunction(name =>
      document.querySelector('#current-chapter').textContent===name &&
      document.querySelector('.toc-item.active .toc-title')?.textContent.trim()===name,name);
    const offset = (action='measure') => page.evaluate(action => {
      const box = document.querySelector('.epub-container') || document.querySelector('#reader-viewport');
      const frame = [...document.querySelectorAll('#reader iframe')].find(f=>f.contentDocument?.getElementById('marker'));
      const marker = frame?.contentDocument.getElementById('marker') || document.querySelector('#marker,#fb2-marker');
      if (!marker) return null;
      const top = marker.getBoundingClientRect().top + (frame?.getBoundingClientRect().top || 0) - box.getBoundingClientRect().top;
      if (action==='position') box.scrollBy({top:top-28,behavior:'instant'});
      if (action==='back') box.scrollBy({top:-500,behavior:'instant'});
      return top;
    },action);
    for (const format of ['mobi','fb2','epub']) {
      if (format!=='mobi') await page.click('[data-book-id="place-'+format+'"]');
      await page.waitForFunction(title=>document.querySelector('#book-title').textContent===title,'Книга '+format.toUpperCase());
      await chapter('Первая');
      await offset('position');
      await chapter('Вторая');
      await page.waitForTimeout(300);
      const before = await offset();
      assert.ok(before !== null && Math.abs(before-28)<2,format+' start '+before);
      for (const size of [{width:1650,height:960},{width:1050,height:690}]) {
        await page.setViewportSize(size);
        await page.waitForTimeout(850);
        const after = await offset();
        console.log('RESIZE',format,size.width,before,after);
        assert.ok(after !== null && Math.abs(after-before)<3,format+' offset '+after);
        await chapter('Вторая');
      }
      await offset('back');
      await chapter('Первая');
      await page.click('[data-toc-index="1"]');
      await chapter('Вторая');
      if (format !== 'epub') {
        // Resize immediately after a jump over many screens. No intermediate
        // chapter should take over while the paragraphs are reflowing.
        await page.click('[data-toc-index="0"]');
        await page.click('[data-toc-index="1"]');
        await page.setViewportSize({width:1550,height:910});
        await page.waitForTimeout(500);
        await chapter('Вторая');
        const top = await offset();
        assert.ok(top != null && top >= 0 && top < 220,format+' immediate resize '+top);
        await page.setViewportSize({width:1050,height:690});
        await page.waitForTimeout(350);
      }
      console.log('PASS chapter tracking and resize',format);
    }
    await page.click('[data-book-id="place-txt"]');
    await chapter('Глава 1');
    await page.click('[data-toc-index="1"]');
    await chapter('Глава 2');
    await page.waitForTimeout(700);
    await chapter('Глава 2');
    console.log('PASS numbered TXT chapters');
    for (const [key,message] of [['locked','DRM'],['damaged','Не удалось прочитать MOBI']]) {
      await page.click('[data-book-id="place-'+key+'"]');
      await page.waitForFunction(text=>document.querySelector('#reader small')?.textContent.includes(text),message);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS locked and malformed MOBI');
  } finally { await page.close(); }
}

// Exercise HTML fullscreen via the real Electron window in Windows CI.
export async function checkFullscreen(page, format) {
  const measure = () => page.evaluate(() => {
    const box = document.querySelector('.epub-container') || document.querySelector('#reader-viewport');
    const frame = box.querySelector('iframe');
    const p = (frame?.contentDocument || document).querySelectorAll(frame ? 'p' : '#reader p')[14];
    if (!p) return null;
    return (frame?.getBoundingClientRect().top || 0) + p.getBoundingClientRect().top - box.getBoundingClientRect().top;
  });
  const start = await measure();
  assert.ok(Number.isFinite(start));
  await page.evaluate(top => {
    const box = document.querySelector('.epub-container') || document.querySelector('#reader-viewport');
    box.scrollBy({top:top-30,behavior:'instant'});
  },start);
  await page.waitForTimeout(400);
  const before = await measure();
  assert.ok(before !== null && Math.abs(before-30)<3,format+' fullscreen start '+before);
  for (const active of [true,false]) {
    await page.click('#fullscreen');
    await page.waitForFunction(active => Boolean(document.fullscreenElement) === active,active);
    await page.waitForTimeout(900);
    const after = await measure();
    console.log('FULLSCREEN',format,active,before,after);
    assert.ok(after != null && Math.abs(before-after)<3,format+' fullscreen drift '+after);
  }
}
