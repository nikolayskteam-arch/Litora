import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { fixtures, pdf } from './wheel-books.mjs';
import { mobiFixture } from './reading-place-smoke.mjs';
import { cleanBook } from '../storage-utils.cjs';

export async function checkRegressions(browser) {
  const fx = await fixtures();
  const url = process.env.LITORA_READER_HTML
    ? pathToFileURL(process.env.LITORA_READER_HTML).href
    : new URL('../dist/index.html', import.meta.url).href;
  const pages = [],
    errors = [];
  async function test(id, check) {
    try {
      await check();
      assert.deepEqual(errors, []);
      console.log('PASS', id);
    } finally {
      for (const p of pages.splice(0)) await p.close();
    }
  }
  const sample = Array.from(
    { length: 250 },
    (_, i) => 'Абзац ' + (i + 1) + '. ' + 'Читаем про интересные даты и факты. '.repeat(5),
  ).join('\n\n');
  async function load(data, meta = {}, settings = {}) {
    const p = await browser.newPage({ viewport: { width: 1250, height: 750 } });
    p.setDefaultTimeout(20000);
    pages.push(p);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.addInitScript(
      ({ data, meta, settings }) => {
        if (window !== window.top) return;
        const books = Object.keys(data).map((format, i) => ({
          name: 'text.' + format,
          id: 'book-num-' + i,
          format,
          title: format,
          bookmarks: [],
          status: 'unread',
          ...meta[format],
        }));
        window.writes = {};
        window.litora = {
          getInitialData: async () => ({
            books,
            settings: { smoothScrolling: false, ...settings },
            generation: 0,
          }),
          readBook: async (id) => ({
            bytes: Uint8Array.from(data[books.find((book) => book.id === id).format]),
          }),
          onMenuAction: (cb) => (window.menu = cb),
          rendererReady: async () => {},
          saveState: async (d) => {
            for (const book of d.books) window.writes[book.format] = structuredClone(book);
            return true;
          },
          closeReady: async () => {
            window.closedReady = true;
          },
          pickBooks: async () => ({ added: [books[1]] }),
        };
      },
      {
        data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, [...Buffer.from(v)]])),
        meta,
        settings,
      },
    );
    await p.goto(url);
    await p.waitForSelector('#auto-scroll-toggle:enabled');
    await p.waitForTimeout(460);
    return p;
  }
  const status = (p) =>
    p.evaluate(() => {
      const v = document.querySelector('#reader-viewport'),
        r = v.getBoundingClientRect();
      return [
        v.scrollTop,
        document.elementFromPoint(r.left + r.width / 2, r.top + 55)?.innerText.slice(0, 20),
        document.querySelector('#progress-label').textContent,
        document.activeElement?.dataset.bookId,
        window.writes.txt?.progress,
      ];
    });
  async function seek(p) {
    await p.evaluate(() => {
      const v = document.querySelector('#reader-viewport');
      v.scrollTo({ top: (v.scrollHeight - v.clientHeight) * 0.56, behavior: 'instant' });
    });
    await p.waitForTimeout(500);
  }
  async function select(p, sel = '.chapter-content p') {
    await p.evaluate((sel) => {
      const r = document.createRange(),
        n = document.querySelector(sel);
      r.selectNodeContents(n);
      let s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
    }, sel);
    await p.waitForSelector('#selection-bar.show');
    await p.click('#selection-save');
    await p.waitForSelector('#bookmark-modal[open]');
  }
  async function search(p, s) {
    await p.fill('#book-search', s);
    await p.click('#search-next');
    await p.waitForTimeout(300);
    return await p.innerText('#footer-status');
  }
  const open = async (p, i) => {
    await p.click('[data-book-id="book-num-' + i + '"]');
    await p.waitForSelector('#auto-scroll-toggle:enabled');
    await p.waitForTimeout(500);
  };
  const two = { txt: sample, html: '<p>Другая книга</p>' };
  await test('01. После ошибки записи можно повторить сохранение заметки без нового ввода', async () => {
    const p = await load({ txt: sample });
    await select(p);
    const note = 'Текст новой заметки';
    await p.fill('#bookmark-note', note);
    await p.evaluate(() => {
      window.realSave = window.litora.saveState;
      window.litora.saveState = async () => {
        throw new Error('test disk failure');
      };
    });
    await p.click('#bookmark-confirm');
    await p.waitForFunction(() =>
      document.querySelector('#bookmark-error').textContent.includes('test disk failure'),
    );
    const openModal = await p.isVisible('#bookmark-modal[open]');
    const message = await p.innerText('#footer-status');
    assert.equal(message, '0 закладок');
    assert.ok(
      openModal && (await p.inputValue('#bookmark-note')) === note,
      'Окно закрыто или текст исчез. Внизу «' + message + '»',
    );
    await p.evaluate(() => {
      window.litora.saveState = window.realSave;
    });
    await p.click('#bookmark-confirm');
    await p.waitForTimeout(500);
    assert.deepEqual(await p.evaluate(() => window.writes.txt.bookmarks.map((x) => x.note)), [note]);
  });
  await test('02. End в списке книг сохраняет позицию чтения', async () => {
    const p = await load({ ...two, md: 'Третья' });
    await seek(p);
    const before = await status(p);
    await p.focus('.book-item.active');
    await p.keyboard.press('End');
    await p.waitForTimeout(550);
    const atEnd = await status(p);
    assert.equal(atEnd[3], 'book-num-2');
    assert.equal(atEnd[2], before[2]);
    await p.keyboard.press('Home');
    assert.equal((await status(p))[3], 'book-num-0');
    await open(p, 1);
    await open(p, 0);
    const after = await status(p);
    assert.ok(
      Math.abs(before[0] - after[0]) < 5,
      'Фокус ' + atEnd[3] + ', было ' + before[2] + ', после открытия ' + after[2],
    );
  });
  await test('03. CBZ открывается на той же странице', async () => {
    const gen = await load({ txt: sample });
    const img = await gen.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 650;
      c.height = 1500;
      let ctx = c.getContext('2d');
      ctx.fillStyle = 'red';
      ctx.fillRect(0, 0, 650, 1500);
      return c.toDataURL('image/png').split(',')[1];
    });
    const zip = new JSZip();
    for (let i = 1; i <= 36; i++) zip.file(i + '.png', Buffer.from(img, 'base64'));
    const p = await load({ cbz: await zip.generateAsync({ type: 'nodebuffer' }), txt: sample });
    const place = () =>
      p.evaluate(() => {
        const v = document.querySelector('#reader-viewport'),
          h = v.getBoundingClientRect().top;
        const cur = [...document.querySelectorAll('.comic-page-shell')].find(
          (n) => n.getBoundingClientRect().bottom > h + 110,
        );
        return +cur.dataset.pageIndex + 1;
      });
    for (let i = 1; i <= 21; i += 2) {
      await p.click('[data-toc-index="' + i + '"]');
      await p.waitForTimeout(230);
    }
    await p.waitForTimeout(900);
    const before = await place();
    const progress = await p.innerText('#progress-label');
    if (before !== 22) throw new Error('Не удалось перейти на страницу 22');
    await open(p, 1);
    await open(p, 0);
    await p.waitForTimeout(1200);
    const after = await place();
    assert.equal(await p.innerText('#progress-label'), progress);
    assert.equal(after, before, 'Была стр. ' + before + ', открылась стр. ' + after);
  });
  await test('04. Увеличение шрифта оставляет читателя в том же абзаце', async () => {
    const p = await load(two);
    await seek(p);
    const paragraph = async () => Number((await status(p))[1]?.match(/Абзац (\d+)/u)?.[1]);
    const before = await paragraph();
    await p.click('#font-up');
    await p.waitForTimeout(650);
    await open(p, 1);
    await open(p, 0);
    const after = await paragraph();
    if (!before || !after) throw new Error('Не удалось определить номер абзаца');
    assert.ok(Math.abs(before - after) <= 1, 'Был абзац ' + before + ', стал ' + after);
  });
  await test('05. Закладка на стыке страниц PDF возвращает к цитате', async () => {
    const p = await load({ pdf: pdf(20), txt: sample });
    await p.waitForSelector('.pdf-page:nth-of-type(2) .pdf-text-layer span', { state: 'attached' });
    await p.evaluate(() => {
      const pages = document.querySelectorAll('.pdf-page');
      const [a, z] = [
        pages[0].querySelector('.pdf-text-layer span'),
        pages[1].querySelector('.pdf-text-layer span'),
      ];
      const r = document.createRange();
      r.setStart(a.firstChild, 0);
      r.setEnd(z.firstChild, 5);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
    });
    await p.waitForSelector('#selection-bar.show');
    await p.click('#selection-save');
    await p.click('#bookmark-confirm');
    await p.waitForFunction(() => window.writes.pdf?.bookmarks?.length);
    const mark = await p.evaluate(() => window.writes.pdf.bookmarks[0]);
    assert.deepEqual([mark.page, mark.endPage], [1, 2]);
    await p.click('[data-toc-index="18"]');
    await p.waitForTimeout(850);
    const page = () => p.innerText('#current-chapter');
    if (!(await page()).includes('19')) throw new Error('Переход на стр. 19 не состоялся');
    await p.click('[data-panel=bookmarks]');
    await p.click('.bookmark-body');
    await p.waitForTimeout(1200);
    await p.waitForFunction(() => {
      const ranges = [...(CSS.highlights.get('litora-yellow') || [])];
      return ['1', '2'].every((id) =>
        ranges.some((range) => range.startContainer.parentElement.closest('.pdf-page')?.dataset.page === id),
      );
    });
    const current = await page();
    assert.match(current, /^Страница [12]$/u, current + '. ' + (await p.innerText('#toast')));
  });
  await test('Переход по старой PDF-закладке без номера страницы', async () => {
    const old = {
      id: 'legacy-mark',
      quote: 'Page 1 shared quote\nPage',
      page: null,
      note: 'Мысль',
      color: '#f3d77a',
    };
    const p = await load({ pdf: pdf(20) }, { pdf: { bookmarks: [old], pdfAnchor: { page: 19, fraction: 0 } } });
    await p.waitForFunction(() => document.querySelector('#current-chapter').textContent === 'Страница 19');
    await p.click('[data-panel=bookmarks]');
    await p.click('.bookmark-body');
    await p.waitForFunction(() => document.querySelector('#current-chapter').textContent === 'Страница 1');
    await p.waitForFunction(() => window.writes.pdf?.bookmarks[0]?.endPage === 2);
    const mark = await p.evaluate(() => window.writes.pdf.bookmarks[0]);
    assert.deepEqual([mark.page, mark.note, mark.quote], [1, old.note, old.quote]);
  });
  await test('06. Ссылка MOBI filepos ведёт к пояснению', async () => {
    const m = '<h1>Книга</h1><p><a filepos="0000000000">Сноска</a></p>' + '<p>Длинный текст.</p>'.repeat(200);
    const idx = Buffer.byteLength('<html><body>' + m);
    const p = await load({
      mobi: mobiFixture(m.replace('0000000000', String(idx).padStart(10, '0')) + '<p>Пояснение</p>'),
    });
    await p.getByText('Сноска', { exact: true }).first().click();
    await p.waitForTimeout(900);
    await p.waitForSelector('#jump-back:enabled');
    assert.ok(
      await p.getByText('Пояснение', { exact: true }).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= window.innerHeight;
      }),
    );
    const n = (await status(p))[0];
    assert.ok(n > 0, 'Смещение после щелчка ' + n + ' пикселей');
    await p.click('#jump-back');
    await p.waitForFunction(() => document.querySelector('#reader-viewport').scrollTop < 3);
  });
  await test('07. EPUB убирает снятое выделение при смене главы', async () => {
    const p = await load({ epub: fx.epub, txt: sample });
    await p.click('[data-panel=toc]');
    const frame = p.frameLocator('#reader iframe').first();
    await frame
      .locator('p')
      .first()
      .evaluate((n) => {
        const s = n.ownerDocument.getSelection();
        const r = n.ownerDocument.createRange();
        r.selectNodeContents(n);
        s.removeAllRanges();
        s.addRange(r);
      });
    await p.waitForSelector('#selection-bar.show');
    await frame.locator('h1').first().click();
    await p.waitForTimeout(550);
    await p.click('[data-toc-index="3"]');
    await p.waitForFunction(() => document.querySelector('#current-chapter').textContent.includes('Глава 4'));
    await p.waitForTimeout(600);
    assert.ok(!(await p.isVisible('#selection-bar.show')), 'В главе 4 остаётся панель с прежней цитатой');
  });
  await test('08. Поиск учитывает перенос строки внутри абзаца', async () => {
    const p = await load({ html: '<p>Альфа<br>Бета</p>' });
    const spaced = await search(p, 'Альфа Бета'),
      joined = await search(p, 'АльфаБета');
    assert.ok(
      spaced.includes('1 из 1') && !joined.includes('1 из 1'),
      'С пробелом «' + spaced + '», слитно «' + joined + '»',
    );
  });
  await test('09. Автопрокрутка стоит на паузе в окне «О Litora»', async () => {
    const p = await load({ txt: sample });
    await p.click('#auto-scroll-toggle');
    await p.waitForTimeout(430);
    await p.evaluate(() => window.menu('about'));
    await p.waitForSelector('#about-modal[open]');
    await p.waitForTimeout(140);
    const before = (await status(p))[0];
    await p.waitForTimeout(1300);
    const after = (await status(p))[0];
    assert.ok(Math.abs(before - after) < 2, 'Смещение ' + before + ' → ' + after + ' пикселей');
  });
  await test('10. Команда меню не меняет книгу под открытой заметкой', async () => {
    const p = await load(two);
    await select(p);
    await p.fill('#bookmark-note', 'Крайне важная мысль');
    const before = await p.innerText('#book-title');
    await p.evaluate(() => window.menu('open-books'));
    await p.waitForTimeout(750);
    const after = await p.innerText('#book-title');
    const hasModal = await p.isVisible('#bookmark-modal[open]');
    assert.ok(
      !hasModal || before === after,
      'Окно заметки осталось открытым, книга изменилась с ' + before + ' на ' + after,
    );
  });
  await test('11. Открытая панель информации показывает текущий прогресс', async () => {
    const p = await load({ txt: sample });
    await p.click('[data-panel=details]');
    await seek(p);
    await p.waitForTimeout(750);
    const info = await p.locator('.detail-stat b').first().innerText();
    const reader = (await status(p))[2];
    assert.equal(info, reader, 'В панели ' + info + ', внизу ' + reader);
  });
  await test('12. В непустом EPUB счётчик слов не показывает ложный ноль', async () => {
    const p = await load({ epub: fx.epub });
    await p.click('[data-panel=details]');
    await p.waitForTimeout(800);
    const shown = await p.locator('.detail-words').allTextContents();
    assert.equal(shown.length, 1);
    assert.ok(!shown.includes('0'), 'Книга из четырёх глав, в карточке 0 слов');
  });
  await test('13. Заголовок FB2 с двумя абзацами сохраняет границу слов', async () => {
    const p = await load({
      fb2: '<FictionBook><body><section><title><p>Заголовок</p></title><p>Тело</p><section><title><p>Глава 1</p><p>Второй заголовок</p></title><p>Дальше</p></section></section></body></FictionBook>',
    });
    const titles = await p.locator('.toc-title').allTextContents();
    assert.ok(
      titles.some((t) => /Глава 1\s+Второй заголовок/u.test(t)),
      titles.join(' / '),
    );
  });
  await test('14. Поле коллекции и хранилище принимают одинаковую длину', async () => {
    const p = await load(two);
    await p.click('[data-panel=details]');
    await p.fill('#book-collection', 'А'.repeat(90));
    await p.press('#book-collection', 'Tab');
    await p.waitForTimeout(750);
    const shown = await p.locator('#book-collection').inputValue();
    const name = await p.evaluate(() => window.writes.txt?.collection);
    if (!name) throw new Error('Введённое имя не отправлено хранилищу');
    assert.equal(shown.length, 80);
    assert.equal(cleanBook({ id: 'sample-book', file: 'sample.txt', collection: name }).collection, shown);
    await p.selectOption('#book-status', 'unread');
    await open(p, 1);
    await open(p, 0);
    assert.equal(await p.inputValue('#book-status'), 'unread');
  });
  await test('15. Лимит цитаты виден в окне сохранения, черновик остаётся', async () => {
    const p = await load({ txt: sample });
    await select(p, '#reader');
    await p.fill('#bookmark-note', 'Моя заметка');
    await p.click('#bookmark-confirm');
    assert.match(await p.innerText('#bookmark-modal[open] #bookmark-error'), /12 000/);
    assert.equal(await p.inputValue('#bookmark-note'), 'Моя заметка');
    assert.equal(await p.evaluate(() => window.writes.txt?.bookmarks.length), 0);
  });
  await test('16. При перелистывании с клавиатуры не накапливается смещение колонок', async () => {
    const p = await load({ txt: sample }, {}, { readingMode: 'pages' });
    await p.waitForSelector('#reader.page-mode');
    await p.evaluate(() => document.activeElement?.blur());
    const measure = () => p.locator('#reader').evaluate((reader) => {
      const left = reader.getBoundingClientRect().left;
      const lines = [...reader.querySelectorAll('p')].flatMap((node) => [...node.getClientRects()]);
      const line = lines.find((rect) => rect.right > left && rect.left < left + reader.clientWidth);
      return [reader.scrollLeft / reader.clientWidth, line?.left - left];
    });
    const [start, inset] = await measure();
    assert.equal(start, 0);
    assert.ok(inset > 0);
    let at = 0;
    for (const key of [...Array(8).fill('ArrowRight'), 'PageDown', 'Space', 'Shift+Space', 'PageUp', 'ArrowLeft']) {
      await p.keyboard.press(key);
      at += ['ArrowLeft', 'PageUp', 'Shift+Space'].includes(key) ? -1 : 1;
      assert.deepEqual(await measure(), [at, inset], key);
    }
  });
  await test('17. Последний клик по главе, возврат и отключение эффектов', async () => {
    const p = await load({ txt: [1, 2, 3].map((n) => 'Глава ' + n + '\n\n' + sample).join('\n\n') });
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.waitForSelector('[data-toc-index="2"]');
    const before = await p.evaluate(() => {
      const toc = document.querySelectorAll('.toc-item');
      toc[1].click();
      toc[2].click();
      return document.getElementById('reader-viewport').scrollTop;
    });
    assert.equal(before, 0);
    await p.waitForSelector('[data-toc-index="2"].active');
    await p.waitForFunction(() => !document.documentElement.dataset.chapter);
    await p.click('#jump-back');
    await p.waitForSelector('[data-toc-index="0"].active');
    assert.ok(await p.isDisabled('#jump-back'));
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.waitForSelector('body[data-motion="off"]');
    await p.click('[data-toc-index="1"]');
    await p.waitForSelector('[data-toc-index="1"].active');
    assert.equal(await p.getAttribute('html', 'data-chapter'), null);
  });
  await test('18. На широком экране глава из правой колонки открывается слева', async () => {
    const sections = Array.from({ length: 10 }, (_, i) =>
      '<section><title><p>Глава ' + (i + 1) + '</p></title><p>Текст</p></section>').join('');
    for (const [width, count] of [[1920, 2], [2190, 3]]) {
      const p = await load({ fb2: '<FictionBook><body>' + sections + '</body></FictionBook>' },
        {}, { readingMode: 'pages', textWidth: 520 });
      await p.setViewportSize({ width, height: 820 });
      await p.waitForFunction(() => document.getElementById('reader').clientWidth > 1500);
      await p.click('[data-toc-index="1"]');
      await p.waitForFunction(() => !document.documentElement.dataset.chapter);
      const measure = () => p.locator('#reader').evaluate((reader) => ({
        width: reader.clientWidth,
        left: reader.scrollLeft,
        inset: reader.children[1].getBoundingClientRect().left - reader.getBoundingClientRect().left,
        active: document.querySelector('.toc-item.active')?.dataset.tocIndex,
      }));
      const start = await measure();
      assert.equal(start.active, '1');
      assert.ok(Math.abs(start.left - start.width / count) <= 1);
      assert.ok(Math.abs(start.inset - 55) <= 1);
      await p.evaluate(() => document.activeElement?.blur());
      await p.keyboard.press('PageDown');
      assert.equal((await measure()).left, start.left + start.width);
      await p.keyboard.press('PageUp');
      assert.equal((await measure()).left, start.left);
    }
  });
}
