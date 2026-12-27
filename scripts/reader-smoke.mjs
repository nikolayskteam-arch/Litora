import { checkRegressions } from './regression-smoke.mjs';
import { checkReadingPlace } from './reading-place-smoke.mjs';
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
  // Match the supplied EPUB's NCX shape: 12 volume-level entries with 407
  // nested chapter entries, 407 spine documents, and 404 linked XHTML files.
  const volumeSizes = [37,30,33,27,34,38,34,37,32,37,35,33];
  const chapterFileIndex = chapter => chapter <= 6 ? Math.ceil(chapter / 2) : chapter - 3;
  const volumes = [];
  let nextChapter = 1;
  for (let volume = 1; volume <= volumeSizes.length; volume += 1) {
    const firstChapter = nextChapter;
    const chapters = Array.from({ length: volumeSizes[volume - 1] }, (_, index) => firstChapter + index);
    volumes.push({ volume, firstChapter, chapters });
    nextChapter += volumeSizes[volume - 1];
  }
  assert.equal(nextChapter, chapterCount + 1);
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OPS/content.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">litora-epub2-large</dc:identifier><dc:title>Тест EPUB 2 — 407 разделов</dc:title><dc:language>ru</dc:language></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${Array.from({length:chapterCount},(_,i)=>`<item id="c${i+1}" href="c${i+1}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine toc="ncx">${Array.from({length:chapterCount},(_,i)=>`<itemref idref="c${i+1}"/>`).join('')}</spine></package>`);

  const targetsByFile = Array.from({ length: chapterCount }, () => []);
  for (const volume of volumes) {
    targetsByFile[chapterFileIndex(volume.firstChapter) - 1].push({
      id: `volume-${volume.volume}`, label: `Том ${volume.volume}`
    });
    for (const chapter of volume.chapters) {
      targetsByFile[chapterFileIndex(chapter) - 1].push({
        id: `chapter-${chapter}`, label: `Глава ${chapter}`
      });
    }
  }

  zip.file('OPS/toc.ncx', `<?xml version="1.0" encoding="UTF-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="litora-epub2-large"/></head><docTitle><text>Тест EPUB 2 — 407 разделов</text></docTitle><navMap>${(() => {
    let order = 0;
    return volumes.map(volume => {
      const root = `<navPoint id="v${volume.volume}" playOrder="${++order}"><navLabel><text>Том ${volume.volume}</text></navLabel><content src="c${chapterFileIndex(volume.firstChapter)}.xhtml#volume-${volume.volume}"/>`;
      const children = volume.chapters.map(chapter => {
        order += 1;
        return `<navPoint id="n${chapter}" playOrder="${order}"><navLabel><text>Глава ${chapter}</text></navLabel><content src="c${chapterFileIndex(chapter)}.xhtml#chapter-${chapter}"/></navPoint>`;
      }).join('');
      return `${root}${children}</navPoint>`;
    }).join('');
  })()}</navMap></ncx>`);

  for (let fileIndex = 1; fileIndex <= chapterCount; fileIndex += 1) {
    const targets = targetsByFile[fileIndex - 1]
      .map((target, index) => `${index ? '<p>Текст между логическими главами в одном XHTML-файле.</p>'.repeat(14) : ''}<div id="${target.id}" class="toc-target"><p class="target-title">${target.label}</p></div>`)
      .join('');
    const quote = fileIndex === chapterFileIndex(chapterCount)
      ? '<p>Уникальная цитата для закладки 407. Этот фрагмент должен открываться по сохранённой закладке.</p>'
      : '';
    const preamble = targetsByFile[fileIndex - 1].length > 1
      ? '<p>Вступительный текст перед первой логической главой в этом XHTML-файле.</p>'.repeat(14)
      : '';
    const body = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Раздел ${fileIndex}</title></head><body>${preamble}<div class="toc-targets">${targets}</div>${'<p>Длинный текст для проверки непрерывной прокрутки и последовательного перехода между документами EPUB.</p>'.repeat(14)}${quote}</body></html>`;
    zip.file(`OPS/c${fileIndex}.xhtml`, body);
  }
  return packed(zip);
}

function pdf() {
  const items = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 5 /Kids [3 0 R 5 0 R 7 0 R 9 0 R 11 0 R] >>'];
  for (const index of [1, 2, 3, 4, 5]) {
    const draw = `BT /F1 14 Tf 50 700 Td (Page ${index} ${index === 1 || index === 5 ? 'shared quote' : 'other'}) Tj ET`;
    items.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 13 0 R >> >> /Contents ${index * 2 + 2} 0 R >>`,
      `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  }
  items.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let file = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, item] of items.entries()) {
    offsets.push(file.length);
    file += `${i + 1} 0 obj\n${item}\nendobj\n`;
  }
  return Buffer.from(file + `xref\n0 14\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10,'0') + ' 00000 n \n').join('')}trailer\n<< /Size 14 /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF`);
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
  page.on('console', msg => {
    if (msg.type() === 'error') console.error('Renderer:', msg.text().slice(0, 400));
    else if (msg.text().startsWith('Litora: EPUB') || msg.text().startsWith('Litora: TOC')) console.log('Renderer:', msg.text().slice(0, 1200));
  });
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
      saveState: async s => { for (const edit of s.books) Object.assign(books.find(b => b.id === edit.id), structuredClone(edit)); window.savedBooks = books; return true; },
      closeReady: async () => { window.closeSaved = true; }
    };
    window.closeForTest = () => menu('prepare-close');
  }, await fixtures());
  await page.goto(process.env.LITORA_READER_HTML ? pathToFileURL(process.env.LITORA_READER_HTML).href : new URL('../dist/index.html', import.meta.url).href);
  const visitCatalog = async () => {
    await page.click('#open-library');
    await page.waitForSelector('#library-view');
    await page.click('#catalog-return');
    await page.waitForSelector('#library-view',{state:'hidden'});
  };
  const opened = async (fmt, title = fmt) => {
    await page.click(`[data-book-id="testbook-${fmt}"]`);
    try {
      await page.waitForFunction(
        title => document.getElementById('toast').textContent === 'Открыта книга: ' + title,
        title,
        { timeout:fmt.startsWith('epub') ? 30000 : 10000 }
      );
    } catch (error) {
      const snapshot = await page.evaluate(() => ({
        toast:document.getElementById('toast')?.textContent,
        footer:document.getElementById('footer-status')?.textContent,
        tocCount:document.querySelectorAll('.toc-item').length,
        tocText:document.querySelector('#side-panel')?.innerText?.slice(0,300),
        readerText:document.querySelector('#reader')?.innerText?.slice(0,300),
        hasEpubContainer:Boolean(document.querySelector('#reader .epub-container'))
      }));
      console.error('OPEN DIAGNOSTIC', fmt, JSON.stringify(snapshot));
      throw error;
    }
  };
  const search = async text => { await page.locator('#book-search').fill(text); await page.locator('#book-search').press('Enter'); };
  const footer = async (text, timeout = 30000) => {
    try {
      await page.waitForFunction(
        expected => document.querySelector('#footer-status').textContent === expected,
        text,
        { timeout }
      );
    } catch (error) {
      const snapshot = await page.evaluate(() => ({
        footer:document.querySelector('#footer-status')?.textContent,
        toast:document.querySelector('#toast')?.textContent,
        query:document.querySelector('#book-search')?.value,
        tocActive:document.querySelector('.toc-item.active')?.dataset.tocIndex,
        frames:[...document.querySelectorAll('#reader iframe')].map(frame => ({
          title:frame.contentDocument?.title,
          textLength:frame.contentDocument?.body?.innerText?.length || 0,
          selection:frame.contentDocument?.getSelection()?.toString()?.slice(0,120) || ''
        }))
      }));
      console.error('FOOTER DIAGNOSTIC', text, JSON.stringify(snapshot));
      throw error;
    }
  };
  await page.waitForFunction(() => document.getElementById('toast').textContent === 'Открыта книга: txt');
  assert.equal(await page.locator('#progress-label').count(), 1, 'the footer must keep a single visible progress counter');
  assert.equal(await page.locator('#auto-scroll-toggle').isDisabled(), false);
  assert.equal(await page.locator('body').getAttribute('data-theme'), 'sepia');
  assert.ok(await page.locator('#reader-viewport').evaluate(v => Math.abs(v.scrollTop/(v.scrollHeight-v.clientHeight) - .5) < .02));
  await page.locator('#open-settings').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.querySelector('#settings-modal')?.open === true);
  await page.locator('#settings-modal .secondary-button').click();
  console.log('PASS native Space activation on focused buttons');
  await page.click('#open-settings'); await page.selectOption('#setting-theme','light');
  await page.click('#settings-modal .secondary-button'); await page.click('#open-settings');
  assert.equal(await page.locator('#setting-theme').inputValue(), 'sepia');
  await page.click('#settings-modal .secondary-button');
  await page.click('#open-settings');
  await page.selectOption('#setting-scroll-speed', '1.5');
  await page.uncheck('#setting-smooth-scroll');
  await page.locator('#setting-auto-scroll-speed').evaluate(el => { el.value = '120'; el.dispatchEvent(new Event('input', { bubbles:true })); });
  await page.click('#settings-save');
  await page.click('#open-settings');
  assert.equal(await page.locator('#setting-scroll-speed').inputValue(), '1.5');
  assert.equal(await page.locator('#setting-smooth-scroll').isChecked(), false);
  assert.equal(await page.locator('#setting-auto-scroll-speed').inputValue(), '120');
  await page.click('#settings-modal .secondary-button');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => document.querySelector('#reader-viewport').scrollTop > 0);
  await page.keyboard.press('Home');
  await page.waitForFunction(() => {
    const viewport = document.querySelector('#reader-viewport');
    const maximum = viewport.scrollHeight - viewport.clientHeight;
    return maximum <= 0 || viewport.scrollTop / maximum < .02;
  });
  const seekBox = await page.locator('#progress-track').boundingBox();
  await page.locator('#progress-track').click({ position:{ x:seekBox.width - 1, y:seekBox.height / 2 } });
  await page.waitForFunction(() => {
    const viewport = document.querySelector('#reader-viewport');
    const maximum = viewport.scrollHeight - viewport.clientHeight;
    return maximum > 0 && viewport.scrollTop / maximum > .98;
  });
  await page.locator('#progress-track').click({ position:{ x:1, y:seekBox.height / 2 } });
  await page.waitForFunction(() => {
    const viewport = document.querySelector('#reader-viewport');
    const maximum = viewport.scrollHeight - viewport.clientHeight;
    return maximum <= 0 || viewport.scrollTop / maximum < .02;
  });
  const autoStart = await page.locator('#reader-viewport').evaluate(element => element.scrollTop);
  await page.click('#auto-scroll-toggle');
  await page.waitForFunction(before => document.querySelector('#reader-viewport').scrollTop > before + 1, autoStart);
  await page.click('#auto-scroll-toggle');
  console.log('PASS TXT, keyboard navigation, scroll settings and auto-scroll');

  await opened('html');
  assert.equal(await page.locator('body').getAttribute('data-theme'), 'dark');
  await search('Искомая цитата'); await footer('Совпадение 1 из 2');
  await page.click('#search-next'); await footer('Совпадение 2 из 2');
  await page.click('#selection-save'); await page.fill('#bookmark-note','Заметка');
  await page.click('#bookmark-confirm');
  await page.click('[data-panel="bookmarks"]');
  assert.match(await page.locator('.bookmark-quote').innerText(),/Искомая цитата/);
  await page.click('.bookmark-note summary');
  await page.click('[data-edit-bookmark]');
  assert.equal(await page.inputValue('#bookmark-note'), 'Заметка');
  await page.fill('#bookmark-note','отменить');
  await page.keyboard.press('Escape');
  assert.equal(await page.textContent('.bookmark-note p'), 'Заметка');
  for (const note of ['Строка 1\\nСтрока 2', '', 'Повторная заметка']) {
    const details = page.locator('.bookmark-note summary');
    if (await details.count() && !(await page.locator('[data-edit-bookmark]').isVisible())) await details.click();
    await page.click('[data-edit-bookmark]');
    await page.fill('#bookmark-note', note);
    await page.click('#bookmark-confirm');
    await page.waitForFunction(value => {
      const marks = window.savedBooks.find(b => b.format === 'html').bookmarks;
      return marks.length === 1 && marks[0].note === value && !document.querySelector('#bookmark-modal').open;
    },note);
  }
  console.log('PASS note editor, cancel, multiline, clear and re-add');
  await page.click('.bookmark-body');
  await search('здесь'); await footer('Совпадение 1 из 1');
  console.log('PASS HTML, cross-node search, next result and quote bookmark');
  await page.click('[data-panel="toc"]');
  await opened('fb2','Тест FB2');
  assert.match(await page.locator('#side-panel').innerText(),/Подглава/);
  await page.click('a[href="#fb2-note"]');
  assert.match(await page.locator('#fb2-note').innerText(), /Текст примечания/);
  await page.evaluate(() => {
    window.__litoraTocSnapshots = [];
    const panel = document.querySelector('#side-panel');
    window.__litoraTocSnapshots.push(panel.innerText);
    window.__litoraTocObserver = new MutationObserver(() => {
      window.__litoraTocSnapshots.push(panel.innerText);
    });
    window.__litoraTocObserver.observe(panel, { subtree:true, childList:true, characterData:true });
  });
  await page.click('[data-book-id="testbook-epub2large"]');
  await page.waitForFunction(
    () => document.getElementById('toast').textContent === 'Открыта книга: Тест EPUB 2 — 407 разделов',
    null,
    { timeout:30000 }
  );
  await page.waitForFunction(() => document.querySelectorAll('.toc-item').length === 419);
  await page.click('.toc-item:nth-child(5)');
  await page.waitForFunction(() => document.querySelector('.toc-item.active')?.dataset.tocIndex === '4');
  // Chapter 4 shares the second spine document: its whole-book progress is
  // positive but below 0.5%, so the integer percentage label correctly rounds
  // it to 0%. Navigate deeper before asserting a visible non-zero percentage.
  await page.click('.toc-item:nth-child(40)');
  await page.waitForFunction(() => document.querySelector('.toc-item.active')?.dataset.tocIndex === '39');
  await page.waitForFunction(() => Number.parseInt(document.querySelector('#progress-label').textContent, 10) > 0, null, { timeout:5000 });
  const tocSnapshots = await page.evaluate(() => {
    window.__litoraTocObserver?.disconnect();
    return window.__litoraTocSnapshots;
  });
  assert.ok(tocSnapshots.some(text => text.includes('Загружаем оглавление EPUB')), 'EPUB opening should show a loading state instead of a false empty-TOC message');
  assert.ok(tocSnapshots.every(text => !text.includes('Оглавление не найдено')), 'switching FB2 -> EPUB must not report that its TOC is missing while it is loading');
  console.log('PASS FB2 -> EPUB, TOC loading state and navigation refresh');
  await opened('fb2','Тест FB2');
  console.log('PASS FB2, nested chapter and footnote');
  for (const [fmt, text] of [['md','Жирный'],['rtf','Привет'],['docx','Строка DOCX']]) {
    await opened(fmt); assert.ok((await page.locator('#reader').innerText()).includes(text));
    console.log('PASS ' + fmt.toUpperCase());
  }
  await opened('cbz'); assert.equal(await page.locator('.comic-page').count(),2);
  assert.equal(await page.locator('.toc-item').count(), 2);
  await visitCatalog();
  assert.equal(await page.locator('.comic-page').count(),2);
  console.log('PASS CBZ pages and catalog return');
  await opened('pdf'); assert.equal(await page.locator('.pdf-page').count(),5);
  await search('shared quote'); await footer('Совпадение 1 из 2');
  await page.click('#search-next'); await footer('Совпадение 2 из 2');
  await page.click('#selection-save'); await page.click('#bookmark-confirm');
  await page.fill('#book-search', '');
  await page.evaluate(() => document.querySelector('#reader-viewport').scrollTo({top:0,behavior:'instant'}));
  await page.waitForFunction(() => !document.querySelector('.pdf-page[data-page="5"] .pdf-text-layer span'));
  await page.click('[data-panel="bookmarks"]');
  await page.click('.bookmark-body');
  await page.waitForFunction(() => getSelection().anchorNode?.parentElement?.closest('.pdf-page')?.dataset.page === '5');
  assert.ok(await page.locator('.pdf-page[data-page="5"] span').first().evaluate(s => parseFloat(getComputedStyle(s).fontSize) > 10));
  await visitCatalog();
  assert.equal(await page.locator('.pdf-page').count(),5);
  console.log('PASS PDF, worker, text layer, page-specific duplicate quote');
  await page.click('[data-panel="toc"]');
  await opened('epub','Тест EPUB');
  assert.equal(await page.locator('.toc-item').count(),4);
  await page.waitForFunction(()=>document.querySelector('#reader iframe')?.contentDocument?.body);
  await page.evaluate(()=>{
    const doc = document.querySelector('#reader iframe').contentDocument;
    const toggle = () => doc.dispatchEvent(new KeyboardEvent('keydown',{key:'F9',bubbles:true,cancelable:true}));
    toggle();
    if (document.getElementById('immersion').getAttribute('aria-pressed')!=='true') throw Error('EPUB F9');
    toggle();
  });
  // Search while the only matches are in the unopened fourth section.
  const host = await page.locator('.epub-host').elementHandle();
  await visitCatalog();
  assert.ok(await host.evaluate(node => node.isConnected), 'Returning from library must preserve EPUB host');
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
  await page.waitForFunction(() => document.querySelector('.toc-item.active')?.dataset.tocIndex === '0');
  const waitForChapter = async chapter => {
    try {
      await page.waitForFunction(chapter => {
        const host = document.querySelector('.epub-container')?.getBoundingClientRect();
        return host && [...document.querySelectorAll('#reader iframe')].some(f => {
          const h = f.contentDocument?.getElementById('heading');
          const y = h && f.getBoundingClientRect().top + h.getBoundingClientRect().top;
          return h?.textContent === `Глава ${chapter}` && y >= host.top - 4 && y < host.bottom;
        });
      }, chapter);
      await page.waitForFunction(chapter =>
        document.querySelector('.toc-item.active')?.dataset.tocIndex === String(chapter - 1),
        chapter
      );
    } catch (error) {
      const snapshot = await page.evaluate(chapter => ({
        chapter,
        toast:document.getElementById('toast')?.textContent,
        footer:document.getElementById('footer-status')?.textContent,
        active:document.querySelector('.toc-item.active')?.dataset.tocIndex,
        tocCount:document.querySelectorAll('.toc-item').length,
        scrollTop:document.querySelector('.epub-container')?.scrollTop,
        frames:[...document.querySelectorAll('#reader iframe')].map(frame => {
          const heading = frame.contentDocument?.getElementById('heading');
          const rect = heading?.getBoundingClientRect();
          return {
            href:frame.contentWindow?.location?.href,
            connected:frame.isConnected,
            heading:heading?.textContent,
            top:rect && frame.getBoundingClientRect().top + rect.top
          };
        })
      }), chapter);
      console.error('CHAPTER DIAGNOSTIC', JSON.stringify(snapshot));
      throw error;
    }
  };
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.waitForFunction(() => !document.documentElement.dataset.chapter);
  // Inspect the first painted frame in which the fourth chapter replaces
  // the first. Waiting only for the final TOC selection misses a visible jump.
  await page.evaluate(() => {
    const root = document.documentElement;
    const viewport = document.getElementById('reader-viewport');
    function inspect() {
      const box = viewport.getBoundingClientRect();
      const fourth = [...viewport.querySelectorAll('iframe')].some(frame => {
        const rect = frame.getBoundingClientRect();
        return frame.contentDocument?.title === 'Глава 4' && rect.top < box.bottom && rect.bottom > box.top;
      });
      if (!fourth) return requestAnimationFrame(inspect);
      window.firstChapterFrame = {
        phase:root.dataset.chapter,
        opacity:getComputedStyle(viewport).opacity,
        old:getComputedStyle(root,'::view-transition-old(litora-page)').animationName,
        interactive:viewport.contains(document.elementFromPoint(box.left+80,box.top+80))
      };
    }
    document.querySelectorAll('.toc-item')[3].click();
    requestAnimationFrame(inspect);
  });
  await waitForChapter(4);
  await page.waitForFunction(() => window.firstChapterFrame && !document.documentElement.dataset.chapter);
  assert.deepEqual(await page.evaluate(() => window.firstChapterFrame),
    {phase:'hold',opacity:'0',old:'litora-hold',interactive:true});
  assert.equal(await page.locator('#reader-viewport').evaluate(el=>getComputedStyle(el).opacity),'1');
  console.log('PASS EPUB keeps the old chapter visible until the destination is ready');
  // Repeatedly jump between already-rendered and not-yet-rendered spine items.
  // Every click must land on the requested chapter without a second click.
  for (const chapter of [2,4,3,4,1,4,2,4,3,2,4,1,4]) {
    await page.click(`.toc-item:nth-child(${chapter})`);
    await waitForChapter(chapter);
  }
  await page.click('[data-panel="bookmarks"]'); await page.click('.bookmark-body');
  await page.click('#open-settings'); await page.selectOption('#setting-mode','pages'); await page.click('#settings-save');
  await page.waitForFunction(() => document.querySelector('#reader iframe')?.contentDocument?.body);
  const pageModeAutoStart = await page.locator('.epub-container').evaluate(element => element.scrollLeft);
  await page.click('#auto-scroll-toggle');
  await page.waitForFunction(before => {
    const container = document.querySelector('.epub-container');
    return container && container.scrollLeft > before + 1;
  }, pageModeAutoStart, { timeout:5000 });
  await page.click('#auto-scroll-toggle');
  assert.equal(await page.locator('#auto-scroll-toggle').getAttribute('aria-pressed'), 'false');
  console.log('PASS EPUB paginated auto-scroll');
  console.log('PASS EPUB 3, first-click TOC navigation stress, full-book search, pagination');

  await page.click('[data-panel="toc"]');
  const volumeSizes = [37,30,33,27,34,38,34,37,32,37,35,33];
  const tocIndexForVolume = volume => volumeSizes.slice(0, volume - 1).reduce((sum, size) => sum + size + 1, 0);
  const tocIndexForChapter = chapter => {
    let firstChapter = 1;
    let index = 0;
    for (const size of volumeSizes) {
      if (chapter >= firstChapter && chapter < firstChapter + size) {
        return index + 1 + chapter - firstChapter;
      }
      index += size + 1;
      firstChapter += size;
    }
    throw new Error(`Unknown EPUB 2 test chapter: ${chapter}`);
  };
  const waitForLargeTarget = async (anchorId, expectedText) => {
    try {
      await page.waitForFunction(({ anchorId, expectedText }) => {
        const host = document.querySelector('.epub-container')?.getBoundingClientRect();
        return host && [...document.querySelectorAll('#reader iframe')].some(frame => {
          const anchor = frame.contentDocument?.getElementById(anchorId);
          const title = anchor?.querySelector('.target-title');
          const rect = title?.getBoundingClientRect();
          const frameRect = frame.getBoundingClientRect();
          const top = rect && frameRect.top + rect.top;
          return title?.textContent?.trim() === expectedText && rect?.height > 0
            && top >= host.top - 8 && top < host.bottom;
        });
      }, { anchorId, expectedText }, { timeout:15000 });
    } catch (error) {
      const snapshot = await page.evaluate(({ anchorId }) => ({
        toast:document.getElementById('toast')?.textContent,
        footer:document.getElementById('footer-status')?.textContent,
        active:document.querySelector('.toc-item.active')?.dataset.tocIndex,
        scrollTop:document.querySelector('.epub-container')?.scrollTop,
        frames:[...document.querySelectorAll('#reader iframe')].map(frame => {
          const anchor = frame.contentDocument?.getElementById(anchorId);
          const title = anchor?.querySelector('.target-title');
          const rect = title?.getBoundingClientRect();
          return {
            href:frame.contentWindow?.location?.href,
            connected:frame.isConnected,
            anchorFound:Boolean(anchor),
            title:title?.textContent?.trim(),
            titleHeight:rect?.height,
            top:rect && frame.getBoundingClientRect().top + rect.top
          };
        })
      }), { anchorId });
      console.error('LARGE TARGET DIAGNOSTIC', JSON.stringify(snapshot));
      throw error;
    }
  };
  await page.evaluate(() => {
    window.__litoraOpenTimeline = [];
    window.__litoraOpenStarted = false;
    window.__litoraEarlyClickQueued = false;
    const record = () => {
      if (!window.__litoraOpenStarted) return;
      const hasToc = document.querySelectorAll('#side-panel .toc-item').length > 0;
      const hasRendition = Boolean(document.querySelector('#reader .epub-container'));
      if (hasToc && !window.__litoraOpenTimeline.includes('toc')) {
        window.__litoraOpenTimeline.push('toc');
      }
      // Click chapter 4 as soon as the TOC appears, before epub.js has created
      // the rendition. Litora must retain this click and execute it after open.
      if (hasToc && !hasRendition && !window.__litoraEarlyClickQueued) {
        const chapter4 = document.querySelectorAll('#side-panel .toc-item')[4];
        if (chapter4) {
          window.__litoraEarlyClickQueued = true;
          window.__litoraOpenTimeline.push('early-click');
          chapter4.click();
        }
      }
      if (hasRendition && !window.__litoraOpenTimeline.includes('rendition')) {
        window.__litoraOpenTimeline.push('rendition');
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(document.querySelector('#side-panel'), { subtree:true, childList:true, characterData:true });
    observer.observe(document.querySelector('#reader'), { subtree:true, childList:true });
    window.__litoraOpenObserver = observer;
    document.querySelector('[data-book-id="testbook-epub2large"]').addEventListener('click', () => {
      window.__litoraOpenStarted = true;
      window.__litoraOpenTimeline = [];
    }, { capture:true, once:true });
  });
  await page.click('[data-book-id="testbook-epub2large"]');
  await page.waitForFunction(
    () => document.getElementById('toast').textContent === 'Открыта книга: Тест EPUB 2 — 407 разделов',
    null,
    { timeout:30000 }
  );
  await waitForLargeTarget('chapter-4', 'Глава 4');
  await page.waitForFunction(() => document.querySelector('.toc-item.active')?.dataset.tocIndex === '4');
  const openTimeline = await page.evaluate(() => {
    window.__litoraOpenObserver?.disconnect();
    return window.__litoraOpenTimeline;
  });
  assert.ok(openTimeline.indexOf('toc') >= 0 && openTimeline.indexOf('rendition') >= 0, `EPUB TOC and rendition should both appear during opening: ${openTimeline.join(' -> ')}`);
  assert.ok(openTimeline.indexOf('toc') < openTimeline.indexOf('rendition'), `EPUB TOC must be rendered before the reader waits for full resource preparation: ${openTimeline.join(' -> ')}`);
  assert.ok(openTimeline.indexOf('early-click') > openTimeline.indexOf('toc') && openTimeline.indexOf('early-click') < openTimeline.indexOf('rendition'), `A TOC click made during opening must be queued before rendition creation: ${openTimeline.join(' -> ')}`);
  await page.click('[data-panel="toc"]');
  assert.equal(await page.locator('.toc-item').count(),419);
  // Each jump is a single click. The first volume and its first chapters share
  // XHTML files; the test verifies the exact nested NCX anchor, not just that
  // some heading from the same spine document became visible.
  const chapterJumps = [
    { index:tocIndexForVolume(1), anchor:'volume-1', label:'Том 1' },
    { index:tocIndexForChapter(1), anchor:'chapter-1', label:'Глава 1' },
    { index:tocIndexForChapter(2), anchor:'chapter-2', label:'Глава 2' },
    { index:tocIndexForChapter(3), anchor:'chapter-3', label:'Глава 3' },
    { index:tocIndexForChapter(4), anchor:'chapter-4', label:'Глава 4' },
    { index:tocIndexForVolume(2), anchor:'volume-2', label:'Том 2' },
    { index:tocIndexForChapter(38), anchor:'chapter-38', label:'Глава 38' },
    { index:tocIndexForChapter(407), anchor:'chapter-407', label:'Глава 407' },
    { index:tocIndexForVolume(12), anchor:'volume-12', label:'Том 12' },
    { index:tocIndexForChapter(374), anchor:'chapter-374', label:'Глава 374' },
    { index:tocIndexForChapter(407), anchor:'chapter-407', label:'Глава 407' },
    { index:tocIndexForChapter(3), anchor:'chapter-3', label:'Глава 3' },
    { index:tocIndexForChapter(4), anchor:'chapter-4', label:'Глава 4' },
    { index:tocIndexForVolume(1), anchor:'volume-1', label:'Том 1' },
    { index:tocIndexForChapter(2), anchor:'chapter-2', label:'Глава 2' }
  ];
  for (const jump of chapterJumps) {
    let previousActiveIndex = -1;
    let sectionStartTop = null;
    if (jump.label === 'Глава 4') {
      // Chapter 3 and chapter 4 share one XHTML file. epub.js first reports
      // the resource-level relocation; the TOC must not briefly select chapter 3.
      previousActiveIndex = await page.locator('.toc-item.active')
        .evaluate(element => Number(element.dataset.tocIndex)).catch(() => -1);
      const before = await page.evaluate(() => {
        const container = document.querySelector('.epub-container');
        const frame = [...document.querySelectorAll('#reader iframe')]
          .find(item => item.contentDocument?.getElementById('chapter-4'));
        if (!container || !frame) return null;
        const containerRect = container.getBoundingClientRect();
        const frameRect = frame.getBoundingClientRect();
        return {
          current: container.scrollTop,
          sectionStart: container.scrollTop + frameRect.top - containerRect.top
        };
      });
      assert.ok(before, 'same-XHTML test view should already be rendered');
      sectionStartTop = before.sectionStart;
      assert.ok(
        Math.abs(before.current - sectionStartTop) > 80,
        'same-XHTML fixture must place chapter 3 well below the start of its document'
      );
      await page.evaluate(() => {
        window.__litoraScrollHistory = [];
        const container = document.querySelector('.epub-container');
        window.__litoraScrollObserver = () => window.__litoraScrollHistory.push(container.scrollTop);
        container.addEventListener('scroll', window.__litoraScrollObserver, { passive:true });
        window.__litoraScrollHistory.push(container.scrollTop);
        window.__litoraTocActiveHistory = [];
        const panel = document.querySelector('#side-panel');
        window.__litoraTocActiveObserver = new MutationObserver(() => {
          const active = [...document.querySelectorAll('.toc-item')]
            .find(button => button.classList.contains('active'));
          if (active) window.__litoraTocActiveHistory.push(Number(active.dataset.tocIndex));
        });
        window.__litoraTocActiveObserver.observe(panel, {
          subtree: true, attributes: true, attributeFilter: ['class']
        });
      });
    }

    await page.click(`.toc-item:nth-child(${jump.index + 1})`);
    await waitForLargeTarget(jump.anchor, jump.label);
    // The target can become visible before epub.js finishes its manager queue
    // and Litora commits the active TOC index on very large books.
    await page.waitForFunction(index =>
      document.querySelector('.toc-item.active')?.dataset.tocIndex === String(index),
      jump.index,
      { timeout:30000 }
    );

    if (jump.label === 'Глава 4') {
      await page.waitForTimeout(100);
      const observed = await page.evaluate(() => {
        const container = document.querySelector('.epub-container');
        container?.removeEventListener('scroll', window.__litoraScrollObserver);
        window.__litoraTocActiveObserver?.disconnect();
        return {
          scrollHistory: window.__litoraScrollHistory,
          activeHistory: window.__litoraTocActiveHistory
        };
      });
      assert.ok(
        observed.activeHistory.every(index => index === previousActiveIndex || index === jump.index),
        `TOC briefly highlighted an unrelated chapter while navigating to chapter 4: ${observed.activeHistory.join(', ')}`
      );
      assert.ok(
        !observed.scrollHistory.some(top => Math.abs(top - sectionStartTop) < 12),
        `Text jumped to the start of the shared XHTML before chapter 4: ${observed.scrollHistory.join(', ')} (section start ${sectionStartTop})`
      );
    }
  }
  const epubAutoStart = await page.locator('.epub-container').evaluate(element => element.scrollTop);
  await page.click('#auto-scroll-toggle');
  await page.waitForFunction(before => {
    const container = document.querySelector('.epub-container');
    return container && container.scrollTop > before + 1;
  }, epubAutoStart, { timeout:5000 });
  await page.click(`.toc-item:nth-child(${tocIndexForChapter(374) + 1})`);
  await waitForLargeTarget('chapter-374', 'Глава 374');
  await page.waitForFunction(() =>
    document.querySelector('#auto-scroll-toggle')?.getAttribute('aria-pressed') === 'false'
  );
  console.log('PASS EPUB auto-scroll advances and stops before TOC navigation');

  await search('Уникальная цитата для закладки 407');
  // The EPUB 2 stress fixture has 407 spine sections; full-book indexing is intentionally exhaustive.
  await footer('Совпадение 1 из 1', 60000);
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
  assert.equal(await page.evaluate(() => window.savedBooks.find(b => b.format === 'pdf').bookmarks[0].page),5);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log('PASS bad EPUB recovery, final save and offline operation');
  await checkReadingPlace(browser);
  await checkRegressions(browser);
} finally { await browser.close(); }
