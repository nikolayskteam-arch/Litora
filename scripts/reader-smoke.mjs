import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { chromium } from 'playwright-core';

const packed = zip => zip.generateAsync({ type: 'nodebuffer' });

async function epub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const chapters = [1,2,3,4];
  zip.file('OPS/book.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">litora-test</dc:identifier><dc:title>Тест EPUB</dc:title><dc:language>ru</dc:language></metadata><manifest><item id="nav" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>${chapters.map(i => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${chapters.map(i => `<itemref idref="c${i}"/>`).join('')}</spine></package>`);
  zip.file('OPS/toc.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>TOC</title></head><body><nav epub:type="toc" id="toc"><ol>${chapters.map(i => `<li><a href="c${i}.xhtml${i === 2 ? '' : '#heading'}">Глава ${i}</a></li>`).join('')}</ol></nav></body></html>`);
  for (const i of chapters) {
    zip.file(`OPS/c${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Глава ${i}</title></head><body><h1 id="heading">Глава ${i}</h1>${'<p>Длинный текст главы.</p>'.repeat(75)}${i === 4 ? '<p>Искомый <em>фрагмент</em> здесь.</p><p>Искомый фрагмент ещё раз.</p>' : ''}</body></html>`);
  }
  return packed(zip);
}

async function epub2Large() {
  const zip = new JSZip();
  const chapterCount = 407;
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OPS/content.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">litora-epub2-large</dc:identifier><dc:title>Тест EPUB 2 — 407 разделов</dc:title><dc:language>ru</dc:language></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${Array.from({length:chapterCount},(_,i)=>`<item id="c${i+1}" href="c${i+1}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine toc="ncx">${Array.from({length:chapterCount},(_,i)=>`<itemref idref="c${i+1}"/>`).join('')}</spine></package>`);
  const nav = [];
  for (let chapter = 1; chapter <= chapterCount; chapter += 1) {
    nav.push({ chapter, anchor:`heading-${chapter}`, label:`Глава ${chapter}` });
    // The real EPUB has 419 NCX links for 407 spine documents: some documents
    // contain more than one navigable heading. Mirror that shape in the fixture.
    if (chapter <= 12) nav.push({ chapter, anchor:`extra-${chapter}`, label:`Дополнительный раздел ${chapter}` });
  }
  zip.file('OPS/toc.ncx', `<?xml version="1.0" encoding="UTF-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="litora-epub2-large"/></head><docTitle><text>Тест EPUB 2 — 407 разделов</text></docTitle><navMap>${nav.map((item,i)=>`<navPoint id="n${i+1}" playOrder="${i+1}"><navLabel><text>${item.label}</text></navLabel><content src="c${item.chapter}.xhtml#${item.anchor}"/></navPoint>`).join('')}</navMap></ncx>`);
  for (let chapter = 1; chapter <= chapterCount; chapter += 1) {
    const extra = chapter <= 12 ? `<p id="extra-${chapter}">Дополнительный раздел ${chapter}</p>` : '';
    const quote = chapter === chapterCount ? '<p>Уникальная цитата для закладки 407. Этот фрагмент должен открываться по сохранённой закладке.</p>' : '';
    const body = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Глава ${chapter}</title></head><body><h1 id="heading-${chapter}">Глава ${chapter}</h1>${extra}${'<p>Длинный текст для проверки непрерывной прокрутки и последовательного перехода между документами EPUB.</p>'.repeat(14)}${quote}</body></html>`;
    zip.file(`OPS/c${chapter}.xhtml`, body);
  }
  return packed(zip);
}

function pdf() {
  const items = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>'];
  for (const index of [1, 2]) {
    const draw = `BT /F1 14 Tf 50 700 Td (Page ${index} shared quote) Tj ET`;
    items.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 7 0 R >> >> /Contents ${index * 2 + 2} 0 R >>`,
      `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  }
  items.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let file = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, item] of items.entries()) {
    offsets.push(file.length);
    file += `${i + 1} 0 obj\n${item}\nendobj\n`;
  }
  return Buffer.from(file + `xref\n0 8\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10,'0') + ' 00000 n \n').join('')}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF`);
}

async function fixtures() {
  const doc = new JSZip();
  doc.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  doc.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Строка DOCX</w:t></w:r></w:p></w:body></w:document>');
  const cbz = new JSZip();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRuQAAAAASUVORK5CYII=', 'base64');
  for (const name of ['10.png','2.png','__MACOSX/._2.png']) cbz.file(name, png);
  const bytes = {
    txt: Buffer.from('Привет читателю\n\n' + 'Ещё один абзац текста.\n\n'.repeat(240)),
    html: Buffer.from('<title>Разметка</title><p>Искомая <b>цитата</b> здесь.</p><p>Искомая цитата снова.</p>'),
    fb2: Buffer.from('<FictionBook xmlns:l="http://www.w3.org/1999/xlink"><description><title-info><book-title>Тест FB2</book-title><author><last-name>Автор</last-name></author></title-info></description><body><title><p>Вступление</p></title><section id="main"><title><p>Глава</p></title><section><title><p>Подглава</p></title><p>Тело <a l:href="#note">сноска</a></p></section></section></body><body name="notes"><section id="note"><title><p>Примечание</p></title><p>Текст примечания</p></section></body></FictionBook>'),
    md: Buffer.from('# Заголовок\n\n**Жирный** текст'),
    rtf: Buffer.from('{\\rtf1\\ansi\\ansicpg1251 ' + "\\'cf\\'f0\\'e8\\'e2\\'e5\\'f2" + '}'),
    docx: await packed(doc), cbz: await packed(cbz), pdf: pdf(), epub: await epub(), epub2large: await epub2Large(), broken: Buffer.from('invalid epub')
  };
  const noNav = await JSZip.loadAsync(bytes.epub);
  noNav.remove('OPS/toc.xhtml');
  bytes.noNav = await packed(noNav);
  return Object.fromEntries(Object.entries(bytes).map(([k, data]) => [k, [...data]]));
}

const browser = await chromium.launch({
  executablePath: process.env.LITORA_CHROMIUM || undefined,
  args: ['--allow-file-access-from-files', ...(process.env.LITORA_HEADLESS_SINGLE_PROCESS ? ['--single-process','--no-zygote','--disable-gpu'] : [])]
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', err => { errors.push(err.message); console.error('Page error:', err.message); });
  page.on('console', msg => { if (msg.type() === 'error') console.error('Renderer:', msg.text().slice(0, 400)); });
  const external = [];
  page.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
  // Only the native file chooser/IPC boundary is substituted. Decoders,
  // layouts, PDF workers, EPUB iframes, DOM events and controls are real.
  await page.addInitScript(data => {
    if (window !== window.top) return;
    let books = Object.keys(data).map(key => ({
      id:'testbook-' + key, name:key, title:key, format:['broken','noNav','epub2large'].includes(key) ? 'epub' : key, bookmarks:[],
      settings:key === 'txt' ? { theme:'sepia', fontSize:26 } : null,
      progress:key === 'txt' ? .5 : 0
    }));
    let menu;
    window.litora = {
      getInitialData: async () => ({ books:structuredClone(books), generation:0, settings:{}, version:'test' }),
      rendererReady: async () => {}, onMenuAction: fn => { menu = fn; },
      readBook: async id => ({ bytes: Uint8Array.from(data[id.slice(9)]) }),
      saveState: async s => { books = structuredClone(s.books); window.savedBooks = books; return true; },
      closeReady: async () => { window.closeSaved = true; }
    };
    window.closeForTest = () => menu('prepare-close');
  }, await fixtures());
  await page.goto(process.env.LITORA_READER_HTML ? pathToFileURL(process.env.LITORA_READER_HTML).href : new URL('../dist/index.html', import.meta.url).href);
  const opened = async (fmt, title = fmt) => {
    await page.click(`[data-book-id="testbook-${fmt}"]`);
    await page.waitForFunction(title => document.getElementById('toast').textContent === 'Открыта книга: ' + title, title);
  };
  const search = async text => { await page.locator('#book-search').fill(text); await page.locator('#book-search').press('Enter'); };
  const footer = async text => page.waitForFunction(text => document.querySelector('#footer-status').textContent === text, text);
  await page.waitForFunction(() => document.getElementById('toast').textContent === 'Открыта книга: txt');
  assert.equal(await page.locator('body').getAttribute('data-theme'), 'sepia');
  assert.ok(await page.locator('#reader-viewport').evaluate(v => Math.abs(v.scrollTop/(v.scrollHeight-v.clientHeight) - .5) < .02));
  await page.click('#open-settings'); await page.selectOption('#setting-theme','light');
  await page.click('#settings-modal .secondary-button'); await page.click('#open-settings');
  assert.equal(await page.locator('#setting-theme').inputValue(), 'sepia');
  await page.click('#settings-modal .secondary-button');
  console.log('PASS TXT, per-book appearance, cancelled changes and restoring progress');

  await opened('html');
  assert.equal(await page.locator('body').getAttribute('data-theme'), 'dark');
  await search('Искомая цитата'); await footer('Совпадение 1 из 2');
  await page.click('#search-next'); await footer('Совпадение 2 из 2');
  await page.click('#selection-save'); await page.fill('#bookmark-note','Заметка');
  await page.click('#bookmark-confirm');
  await page.click('[data-panel="bookmarks"]');
  assert.match(await page.locator('.bookmark-quote').innerText(),/Искомая цитата/);
  await page.click('.bookmark-body');
  await search('здесь'); await footer('Совпадение 1 из 1');
  console.log('PASS HTML, cross-node search, next result and quote bookmark');
  await page.click('[data-panel="toc"]');
  await opened('fb2','Тест FB2');
  assert.match(await page.locator('#side-panel').innerText(),/Подглава/);
  await page.click('a[href="#fb2-note"]');
  assert.match(await page.locator('#fb2-note').innerText(), /Текст примечания/);
  console.log('PASS FB2, nested chapter and footnote');
  for (const [fmt, text] of [['md','Жирный'],['rtf','Привет'],['docx','Строка DOCX']]) {
    await opened(fmt); assert.ok((await page.locator('#reader').innerText()).includes(text));
    console.log('PASS ' + fmt.toUpperCase());
  }
  await opened('cbz'); assert.equal(await page.locator('.comic-page').count(),2);
  assert.equal(await page.locator('.toc-item').count(), 2);
  console.log('PASS CBZ pages');
  await opened('pdf'); assert.equal(await page.locator('.pdf-page').count(),2);
  await search('shared quote'); await footer('Совпадение 1 из 2');
  await page.click('#search-next'); await footer('Совпадение 2 из 2');
  await page.click('#selection-save'); await page.click('#bookmark-confirm');
  await page.click('[data-panel="bookmarks"]'); await page.click('.bookmark-body');
  assert.equal(await page.evaluate(() => getSelection().anchorNode.parentElement.closest('.pdf-page').dataset.page), '2');
  assert.ok(await page.locator('.pdf-page span').first().evaluate(s => parseFloat(getComputedStyle(s).fontSize) > 10));
  console.log('PASS PDF, worker, text layer, page-specific duplicate quote');
  await page.click('[data-panel="toc"]');
  await opened('epub','Тест EPUB');
  assert.equal(await page.locator('.toc-item').count(),4);
  // Search while the only matches are in the unopened fourth section.
  await search('Искомый фрагмент'); await footer('Совпадение 1 из 2');
  await page.click('#search-next'); await footer('Совпадение 2 из 2');
  await page.waitForFunction(() => [...document.querySelectorAll('#reader iframe')].some(f =>
    f.contentDocument?.getSelection()?.toString().toLowerCase() === 'искомый фрагмент'));
  await page.click('#selection-save'); await page.click('#bookmark-confirm');
  await page.click('.toc-item:nth-child(1)');
  await page.waitForFunction(() => [...document.querySelectorAll('#reader iframe')].some(frame => {
    const heading = frame.contentDocument?.getElementById('heading');
    const rect = heading?.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    const host = document.querySelector('.epub-container')?.getBoundingClientRect();
    const top = rect && frameRect.top + rect.top;
    return host && heading?.textContent === 'Глава 1' && top >= host.top - 4 && top < host.bottom;
  }));
  const waitForChapter = async chapter => {
    await page.waitForFunction(chapter => {
      const host = document.querySelector('.epub-container')?.getBoundingClientRect();
      return host && [...document.querySelectorAll('#reader iframe')].some(f => {
        const h = f.contentDocument?.getElementById('heading');
        const y = h && f.getBoundingClientRect().top + h.getBoundingClientRect().top;
        return h?.textContent === `Глава ${chapter}` && y >= host.top - 4 && y < host.bottom;
      });
    }, chapter);
  };
  await page.click('.toc-item:nth-child(4)');
  await waitForChapter(4);
  // Repeatedly jump between already-rendered and not-yet-rendered spine items.
  // Every click must land on the requested chapter without a second click.
  for (const chapter of [2,4,3,4,1,4,2,4,3,2,4,1,4]) {
    await page.click(`.toc-item:nth-child(${chapter})`);
    await waitForChapter(chapter);
  }
  await page.click('[data-panel="bookmarks"]'); await page.click('.bookmark-body');
  await page.click('#open-settings'); await page.selectOption('#setting-mode','pages'); await page.click('#settings-save');
  await page.waitForFunction(() => document.querySelector('#reader iframe')?.contentDocument?.body);
  console.log('PASS EPUB 3, first-click TOC navigation stress, full-book search, pagination');

  await opened('epub2large','Тест EPUB 2 — 407 разделов');
  await page.click('[data-panel="toc"]');
  assert.equal(await page.locator('.toc-item').count(),419);
  const tocIndexForChapter = chapter => chapter - 1 + Math.min(chapter - 1, 12);
  const waitForLargeChapter = async chapter => {
    await page.waitForFunction(chapter => {
      const host = document.querySelector('.epub-container')?.getBoundingClientRect();
      return host && [...document.querySelectorAll('#reader iframe')].some(frame => {
        const heading = frame.contentDocument?.getElementById(`heading-${chapter}`);
        const rect = heading?.getBoundingClientRect();
        const frameRect = frame.getBoundingClientRect();
        const top = rect && frameRect.top + rect.top;
        return rect && rect.height > 0 && top >= host.top - 8 && top < host.bottom;
      });
    }, chapter, { timeout:15000 });
  };
  for (const chapter of [4,407,2,407,13,4,406,1,407,3,200,407]) {
    await page.click(`.toc-item:nth-child(${tocIndexForChapter(chapter) + 1})`);
    await waitForLargeChapter(chapter);
  }
  await search('Уникальная цитата для закладки 407');
  await footer('Совпадение 1 из 1');
  await page.waitForFunction(() => [...document.querySelectorAll('#reader iframe')].some(frame =>
    frame.contentDocument?.getSelection()?.toString().includes('Уникальная цитата для закладки 407')));
  await page.click('#selection-save');
  await page.waitForSelector('#bookmark-modal[open]');
  await page.click('#bookmark-confirm');
  await page.click('[data-panel="bookmarks"]');
  assert.match(await page.locator('.bookmark-quote').first().innerText(),/Уникальная цитата для закладки 407/);
  await page.click('.bookmark-body');
  await page.waitForFunction(() => [...document.querySelectorAll('#reader iframe')].some(frame =>
    frame.contentDocument?.getSelection()?.toString().includes('Уникальная цитата для закладки 407')));
  await page.waitForFunction(() => {
    const host = document.querySelector('.epub-container')?.getBoundingClientRect();
    return host && [...document.querySelectorAll('#reader iframe')].some(frame => {
      const selection = frame.contentDocument?.getSelection();
      if (!selection?.rangeCount || !selection.toString().includes('Уникальная цитата для закладки 407')) return false;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      const frameRect = frame.getBoundingClientRect();
      const top = frameRect.top + rect.top;
      const bottom = frameRect.top + rect.bottom;
      return rect.height > 0 && bottom >= host.top && top < host.bottom;
    });
  }, { timeout: 15000 });
  console.log('PASS EPUB 2, 407 spine sections / 419 NCX links, repeated first-click chapter jumps and CFI bookmark return');

  await opened('html');
  for (const delay of [0, 5, 25]) {
    await page.evaluate(async delay => {
      document.querySelector('[data-book-id="testbook-epub"]').click();
      await new Promise(resolve => setTimeout(resolve, delay));
      document.querySelector('[data-book-id="testbook-txt"]').click();
    }, delay);
    await page.waitForFunction(() => document.getElementById('toast').textContent === 'Открыта книга: txt');
    assert.equal(await page.locator('#reader iframe').count(), 0);
  }
  console.log('PASS switching away during EPUB opening');
  await opened('noNav','Тест EPUB');
  await page.click('[data-panel="toc"]');
  assert.equal(await page.locator('.toc-item').count(),4);
  console.log('PASS missing EPUB navigation document uses spine chapters');
  await page.click('[data-book-id="testbook-broken"]');
  await page.waitForFunction(() => document.getElementById('footer-status').textContent === 'Ошибка открытия');
  assert.ok(await page.locator('#delete-book').isVisible());
  await opened('txt');
  await page.evaluate(() => window.closeForTest());
  await page.waitForFunction(() => window.closeSaved && window.savedBooks);
  assert.equal(await page.evaluate(() => window.savedBooks.find(b => b.format === 'pdf').bookmarks[0].page),2);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log('PASS bad EPUB recovery, final save and offline operation');
} finally { await browser.close(); }
