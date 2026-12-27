import assert from 'node:assert/strict';
import JSZip from 'jszip';

// Small original UTF-8 MOBI with a real PDB directory and PalmDOC records.
export function mobiFixture(html, {locked=false, compressed=false, image=false}={}) {
  const title = Buffer.from('Книга MOBI');
  const source = Buffer.from('<html><body>' + html + '</body></html>');
  const titleOffset = image ? 272 : 248;
  const header = Buffer.alloc(titleOffset + title.length);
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
  header.writeUInt32BE(titleOffset,84);
  header.writeUInt32BE(title.length,88);
  header.writeUInt32BE(0xffffffff,244);
  if (image) {
    // EXTH 201 = 0 points to the very first image resource.
    header.writeUInt32BE(64,128);
    header.write('EXTH',248);
    header.writeUInt32BE(24,252);
    header.writeUInt32BE(1,256);
    header.writeUInt32BE(201,260);
    header.writeUInt32BE(12,264);
  }
  title.copy(header,titleOffset);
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
  if (image) records.push(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64'));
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
  const body = '<h2 id="one">Первая</h2><a href="#two">К примечанию</a>'+paragraphs+'<h2 id="two">Вторая</h2><p id="marker">Маяк позиции</p>'+paragraphs;
  const zip = new JSZip();
  zip.file('mimetype','application/epub+zip');
  zip.file('META-INF/container.xml','<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('book.opf','<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">test</dc:identifier><dc:title>Книга EPUB</dc:title><dc:language>ru</dc:language></metadata><manifest><item id="toc" href="toc.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>');
  zip.file('toc.xhtml','<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Главы</title></head><body><nav epub:type="toc" id="toc"><ol><li><a href="c.xhtml#one">Первая</a></li><li><a href="c.xhtml#two">Вторая</a></li></ol></nav></body></html>');
  zip.file('c.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Главы</title></head><body>'+body+'</body></html>');
  return {
    mobi:[...mobiFixture(body.replace('<h2 id="two">','<mbp:pagebreak/><h2 id="two">'),{compressed:true})],
    illustrated:[...mobiFixture('<h2>Рисунки</h2><p>Текст</p><img recindex="1"><img recindex="1">',{image:true})],
    html:[...Buffer.from('<h1>Начало</h1><a href="#note">К примечанию</a>'+('<p>Рыба <em>текст</em> '+'поиск '.repeat(10)+'</p>').repeat(500)+'<h2 id="end">Финал</h2><p><a name="note">Конец.</a></p>')],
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
        format:['locked','damaged','illustrated'].includes(key)?'mobi':key, bookmarks:[]}));
      window.litora = {
        getInitialData:async()=>({books,settings:{textWidth:1050},generation:0}),
        readBook:async id=>({bytes:Uint8Array.from(data[id.slice(6)])}),
        saveState:async data=>{
          const txt = data.books.find(b=>b.format==='txt');
          if (txt) window.savedTxt = structuredClone(txt);
          return true;
        },
        exportBackup:async()=>{ window.exportedTxt = window.savedTxt; return true; },
        rendererReady:async()=>{}, onMenuAction:()=>{}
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
      assert.equal(await page.isDisabled('#jump-back'),true);
      if (format==='epub') {
        await page.frameLocator('#reader iframe').locator('a[href="#two"]').click();
        await page.waitForSelector('#jump-back:enabled');
        await chapter('Вторая');
        await page.click('#jump-back');
        await page.waitForSelector('#jump-forward:enabled');
        await chapter('Первая');
      }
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
      const origin = await offset();
      await page.click('[data-toc-index="1"]');
      await page.waitForSelector('#jump-back:enabled');
      await chapter('Вторая');
      await page.waitForTimeout(500);
      await page.keyboard.press('Alt+ArrowLeft');
      await page.waitForSelector('#jump-forward:enabled');
      await chapter('Первая');
      const restored = await offset();
      assert.ok(Math.abs(origin-restored)<3,format+' history '+origin+' -> '+restored);
      await page.evaluate(()=>document.dispatchEvent(new MouseEvent('mouseup',{button:4,bubbles:true})));
      await page.waitForSelector('#jump-back:enabled');
      await chapter('Вторая');
      await page.click('#jump-back');
      await page.waitForSelector('#jump-forward:enabled');
      await chapter('Первая');
      console.log('PASS history',format,origin,restored);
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
    await page.evaluate(()=>{
      const RealDate = Date;
      window.simulated = new Date(2030,0,31,23,59,48).getTime();
      window.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [Date.now()])); }
        static now() { return window.simulated; }
      };
    });
    await page.click('[data-book-id="place-txt"]');
    await chapter('Глава 1');
    await page.click('[data-toc-index="1"]');
    await chapter('Глава 2');
    await page.waitForTimeout(700);
    await chapter('Глава 2');
    console.log('PASS numbered TXT chapters');
    await page.evaluate(()=>window.simulated+=12600);
    await page.click('#export-backup');
    await page.waitForFunction(()=>window.exportedTxt);
    assert.deepEqual(await page.evaluate(()=>window.exportedTxt.readingDays),{'2030-01-31':12});
    await page.click('#open-settings');
    await page.evaluate(()=>window.simulated+=90000);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings-modal',{state:'hidden'});
    await page.evaluate(()=>{
      Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false});
      window.dispatchEvent(new Event('blur'));
      window.simulated += 90000;
      delete document.hasFocus;
      window.dispatchEvent(new Event('focus'));
    });
    await page.evaluate(()=>window.simulated+=22400);
    await page.click('#open-stats');
    await page.waitForSelector('#stats-modal[open]');
    const txtTime = () => page.locator('#stats-titles li').filter({hasText:'txt'}).locator('b').innerText();
    assert.equal(await txtTime(),'23 с');
    assert.ok(await page.locator('#stats-days [data-level]').count()>0);
    await page.click('#stats-prev');
    assert.equal(await txtTime(),'12 с');
    await page.click('#stats-today');
    assert.equal(await txtTime(),'23 с');
    const total = await page.innerText('#stats-total');
    assert.equal(total,await page.textContent('#stats-total'));
    await page.evaluate(()=>{
      const now = Date.now();
      Date.now = () => now+90000;
    });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#stats-modal',{state:'hidden'});
    await page.click('#open-stats');
    assert.equal(await page.innerText('#stats-total'),total);
    await page.locator('#stats-total').evaluate(el=>{
      for (const effect of el.getAnimations({subtree:true})) effect.finish();
    });
    assert.equal(await page.innerText('#stats-total'),total);
    await page.keyboard.press('Escape');
    console.log('PASS backup before timer tick, month rollover, settings, focus and calendar pauses');
    await page.click('[data-book-id="place-illustrated"]');
    await chapter('Рисунки');
    await page.waitForFunction(() => {
      const images = [...document.querySelectorAll('#reader img')];
      const cover = document.querySelector('[data-book-id="place-illustrated"] img');
      return images.length === 2 && images.every(img => img.naturalWidth === 1) &&
        images[0].src === images[1].src && cover?.naturalWidth === 1;
    });
    assert.equal(page.workers().length,0,'MOBI worker should be released after parsing');
    console.log('PASS MOBI cover at offset zero and repeated illustration after worker shutdown');
    await page.click('[data-book-id="place-html"]');
    await chapter('Начало');
    await page.click('#reader a[href="#note"]');
    await chapter('Финал');
    assert.ok(await page.locator('#reader a[name="note"]').evaluate(node =>
      node.getBoundingClientRect().bottom <= document.querySelector('#reader-viewport').getBoundingClientRect().bottom));
    await page.click('#jump-back');
    await chapter('Начало');
    await page.click('[data-toc-index="1"]');
    await page.waitForFunction(() => {
      const reader = document.querySelector('#reader-viewport');
      const end = document.querySelector('#reader h2#end').getBoundingClientRect();
      return end.bottom <= reader.getBoundingClientRect().bottom &&
        reader.scrollTop >= reader.scrollHeight - reader.clientHeight - 1;
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await chapter('Финал');
    await page.click('[data-toc-index="1"]');
    await page.click('#jump-back');
    await chapter('Начало');
    assert.equal(await page.isDisabled('#jump-back'),true);
    await page.click('#jump-forward');
    await chapter('Финал');
    console.log('PASS named anchor and no empty history step at book end');
    await page.fill('#book-search','поиск');
    await page.evaluate(() => {
      const makeRange = document.createRange.bind(document);
      window.createdRanges = 0;
      document.createRange = () => { window.createdRanges++; return makeRange(); };
    });
    await page.click('#search-next');
    await page.waitForFunction(() => document.querySelector('#footer-status').textContent === 'Совпадение 1 из 5000');
    await page.waitForFunction(() => getSelection().toString() === 'поиск');
    assert.ok(await page.evaluate(() => window.createdRanges < 10), 'search created live ranges for offscreen results');
    await page.click('#search-next');
    await page.waitForFunction(() => document.querySelector('#footer-status').textContent === 'Совпадение 2 из 5000');
    assert.ok(await page.evaluate(() => getSelection().anchorOffset > 0));
    console.log('PASS short final chapter and lazy search with 5000 matches');
    await page.click('#open-settings');
    await page.selectOption('#setting-mode','pages');
    await page.uncheck('#setting-smooth-scroll');
    await page.click('#settings-save');
    await page.waitForSelector('#reader.page-mode');
    const column = await page.locator('#reader').evaluate(r=>{
      r.scrollTo({left:8*r.clientWidth+35,behavior:'instant'});
      return r.scrollLeft;
    });
    assert.ok(column>0);
    await page.click('[data-toc-index="1"]');
    await page.waitForFunction(left=>document.querySelector('#reader').scrollLeft>left,column);
    await page.focus('#progress-track');
    await page.keyboard.press('Alt+ArrowLeft');
    await page.waitForSelector('#jump-forward:enabled');
    assert.equal(await page.locator('#reader').evaluate(r=>r.scrollLeft),column);
    console.log('PASS paginated history restores horizontal offset with focused slider');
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
