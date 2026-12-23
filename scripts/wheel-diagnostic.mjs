import { mobiFixture, checkFullscreen } from './reading-place-smoke.mjs';
// Run after npm run build. Input goes through Playwright, never dispatchEvent.
// Compare the measured visual displacement with the requested distance.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { _electron, chromium } from 'playwright-core';
import store from '../library-store.cjs';
import { catalogCost, saveCost } from './wheel-costs.mjs';
import { fixtures, pdf } from './wheel-books.mjs';

const engine = process.argv[2];
assert.ok(['chrome', 'electron'].includes(engine));
const data = await fixtures();
data.mobi = mobiFixture('<h2>Глава 1</h2>'+'<p>Проверка колёсика в MOBI.</p>'.repeat(220));
const dir = await mkdtemp(join(tmpdir(), 'litora-wheel-'));
let app;
const failures = [];

async function largePdf(browser) {
  const page = await browser.newPage({ viewport:{width:1280,height:800} });
  await page.addInitScript(bytes => {
    const book = { id:'large-pdf', name:'large.pdf', title:'large', format:'pdf', bookmarks:[],
      pdfAnchor:{page:350, fraction:.25} };
    window.litora = {
      getInitialData:async () => ({books:[book],generation:0,settings:{}}),
      readBook:async () => ({ bytes:Uint8Array.from(bytes) }),
      saveState:async payload => { window.saved = payload.books[0]; return true; },
      rendererReady:async () => {}, onMenuAction:() => {}
    };
  },[...pdf(500)]);
  await page.goto(new URL('../dist/index.html',import.meta.url).href);
  await page.waitForSelector('#auto-scroll-toggle:enabled');
  await page.waitForFunction(() => window.saved?.pdfAnchor?.page === 350);
  await page.fill('#book-search','Page');
  await page.click('#search-next');
  await page.waitForFunction(() => document.querySelector('#footer-status').textContent === 'Совпадение 1 из 500');
  const mounted = await page.locator('.pdf-text-layer:not(:empty)').count();
  assert.ok(mounted > 0 && mounted < 15, 'excessive PDF text layers: ' + mounted);
  await page.click('#search-next');
  await page.waitForFunction(() => getSelection().anchorNode?.parentElement.closest('.pdf-page')?.dataset.page === '2');
  console.log('PASS PDF resumed on page 350, 500 matches, mounted text layers', mounted);
  await page.close();
}

async function launch() {
  if (engine === 'electron') {
    const library = store.createStore(join(dir, 'LitoraData'));
    await library.init();
    const files = [];
    for (const [format, bytes] of Object.entries(data)) {
      const file = join(dir, format + '.' + format);
      await writeFile(file, bytes);
      files.push(file);
    }
    const { added } = await library.addFiles(files);
    added[0].lastRead = 1;
    // Exercise the same cached image path as an EPUB reopened from a portable library.
    added.find(book => book.format === 'epub').coverDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    assert.ok(await library.save({ generation:(await library.snapshot()).generation, books:added }));
    const env = { ...process.env, PORTABLE_EXECUTABLE_DIR:dir };
    delete env.LITORA_DEV_SERVER_URL;
    app = await _electron.launch({ args:['--user-data-dir=' + join(dir, 'profile'), '.'], env });
    return app.firstWindow();
  }
  app = await chromium.launch({
    executablePath:process.env.LITORA_CHROMIUM, args:['--allow-file-access-from-files']
  });
  const page = await app.newPage({ viewport:{ width:1280, height:800 } });
  await page.addInitScript(bytes => {
    if (window !== window.top) return;
    let books = Object.keys(bytes).map(format => ({
      id:'testbook-' + format, title:format, name:format + '.' + format, format, bookmarks:[]
    }));
    window.litora = {
      getInitialData:async () => ({ books:structuredClone(books), generation:0, settings:{} }),
      rendererReady:async () => {}, onMenuAction:() => {},
      readBook:async id => ({ bytes:Uint8Array.from(bytes[id.slice(9)]) }),
      saveState:async s => { for (const edit of s.books) Object.assign(books.find(b => b.id === edit.id), structuredClone(edit)); return true; }
    };
  }, Object.fromEntries(Object.entries(data).map(([k, v]) => [k, [...v]])));
  await page.goto(new URL('../dist/index.html', import.meta.url).href);
  return page;
}

async function settings(page, speed, smooth = true) {
  await page.click('#open-settings');
  const current = await page.inputValue('#setting-scroll-speed');
  assert.equal(await page.inputValue('#setting-mode'), 'continuous');
  await page.selectOption('#setting-scroll-speed', String(speed));
  await page.locator('#setting-smooth-scroll').setChecked(smooth);
  await page.click('#settings-save');
  await page.waitForSelector('#settings-modal', { state:'hidden' });
  assert.equal(await page.inputValue('#setting-scroll-speed'), String(speed));
  return current;
}

// Track displacement of the same DOM anchor, even inside EPUB. A compositor
// scroll and a script jump can have equal distance but different frame counts.
async function measure(page, format, speed, { edge = false, dy = 120, count = 1, phase = 'normal', wait = 220 } = {}) {
  if (wait) await page.waitForTimeout(wait);
  const point = await page.evaluate(({ edge, format }) => {
    const outer = document.querySelector('#reader-viewport');
    const box = format === 'epub' ? document.querySelector('.epub-container') : outer;
    const rect = box.getBoundingClientRect();
    const x = Math.round(rect.left + (edge ? 5 : rect.width / 2));
    const y = Math.round(rect.top + rect.height / 2);
    const hit = document.elementFromPoint(x, y);
    const frame = hit.closest('iframe');
    const doc = frame?.contentDocument || document;
    const anchor = frame ? doc.querySelector('p') : document.querySelector('#reader');
    const top = () => (frame?.getBoundingClientRect().top || 0) + anchor.getBoundingClientRect().top;
    const start = top(), pos = box.scrollTop, outerPos = outer.scrollTop;
    const events = [];
    let atInput;
    const record = e => { atInput ??= start - top(); events.push(e); };
    doc.addEventListener('wheel', record, { capture:true, passive:true });
    const trace = [], t0 = performance.now();
    const toc = () => document.querySelector('.toc-item.active')?.dataset.tocIndex;
    const before = toc();
    let changes = 0, last = pos, raf;
    function tick() {
      if (last !== box.scrollTop) {
        changes++;
        if (trace.length < 10) trace.push([Math.round(performance.now() - t0), box.scrollTop - pos, toc()]);
      }
      last = box.scrollTop;
      raf = requestAnimationFrame(tick);
    }
    tick();
    window.finishProbe = () => {
      cancelAnimationFrame(raf);
      doc.removeEventListener('wheel', record, true);
      return {
        target:frame ? doc.title : hit.tagName, smooth:document.body.classList.contains('smooth-scroll'),
        n:events.length, raw:events.reduce((sum, e) => sum + e.deltaY, 0), mode:events[0]?.deltaMode,
        trusted:events.every(e => e.isTrusted), prevented:events.filter(e => e.defaultPrevented).length,
        shift:anchor.isConnected ? start - top() : null, scroll:box.scrollTop - pos,
        outer:outer.scrollTop - outerPos, changes, before, after:toc(), trace, atInput
      };
    };
    return { x, y, iframe:!!frame, room:box.scrollHeight - box.clientHeight - pos };
  }, { edge, format });
  if (format === 'epub' && !edge) assert.ok(point.iframe, 'Pointer must be inside EPUB');
  assert.ok(point.room >= dy * count * speed, 'Too close to the end of ' + format);
  await page.mouse.move(point.x, point.y);
  for (let i = 0; i < count; i++) await page.mouse.wheel(0, dy);
  await page.waitForTimeout(phase === 'early' ? 1200 : 450);
  const result = await page.evaluate(() => window.finishProbe());
  if (format !== 'epub') { delete result.before; delete result.after; delete result.trace; }
  console.log('WHEEL', JSON.stringify({ engine, format, speed, edge, dy, count, phase, ...result }));
  const expected = result.raw * speed;
  if (result.shift == null || Math.abs(result.shift - expected) > 1 || result.n !== count) {
    failures.push({format, speed, phase, dy, count, actual:result.shift, expected});
  }
  assert.ok(result.trusted && result.n > 0, 'No trusted wheel event in ' + format);
}

// Distinguish the automatic px/s setting from wheel sensitivity. Measure
// against the same animation timestamps the reader receives, including stalls.
async function autoSpeed(page, format, speed) {
  await page.click('#open-settings');
  const range = page.locator('#setting-auto-scroll-speed');
  await range.press('Home');
  for (let n = 20; n < speed; n += 10) await range.press('ArrowRight');
  assert.equal(await range.inputValue(), String(speed));
  await page.click('#settings-save');
  await page.waitForTimeout(300);
  const values = await page.evaluate(async () => {
    const box = document.querySelector('.epub-container') || document.querySelector('#reader-viewport');
    const toggle = document.querySelector('#auto-scroll-toggle');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const pos = box.scrollTop;
    toggle.click();
    const start = await frame();
    let end = start, frames = 0, effectiveMs = 0;
    while (end - start < 2000) {
      const now = await frame();
      effectiveMs += Math.min(100, now - end);
      end = now;
      frames++;
    }
    const active = toggle.getAttribute('aria-pressed') === 'true';
    if (active) toggle.click();
    return { frames, ms:Math.round(end - start), effectiveMs:Math.round(effectiveMs),
      moved:box.scrollTop - pos, active };
  });
  console.log('AUTO', JSON.stringify({ engine, format, speed, ...values }));
  const expected = values.effectiveMs * speed / 1000;
  if (!values.active || Math.abs(values.moved - expected) > Math.max(2,expected*.05)) {
    failures.push({format, speed, auto:true, actual:values.moved, expected});
  }
}

async function goToChapter(page, chapter) {
  await page.click('[data-toc-index="' + (chapter - 1) + '"]');
  await page.waitForFunction(title => [...document.querySelectorAll('.epub-container iframe')].some(f => {
    const rect = f.getBoundingClientRect();
    const host = document.querySelector('.epub-container').getBoundingClientRect();
    return f.contentDocument?.title === title && rect.top < host.top + host.height / 2 && rect.bottom > host.bottom;
  }), 'Глава ' + chapter);
}

async function run(page) {
  page.setDefaultTimeout(15000);
  page.on('pageerror', err => console.error(err.message));
  await page.bringToFront();
  console.log('ENGINE', await page.evaluate(() => [navigator.userAgent, devicePixelRatio]));
  await page.waitForSelector('#book-list .book-item.active');
  const epubId = await page.getAttribute('#book-list .book-item.active', 'data-book-id');
  const ids = await page.locator('#book-list .book-item').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(el => [el.querySelector('strong').textContent, el.dataset.bookId])));
  for (const format of Object.keys(data)) {
    if (format !== 'epub') await page.click('[data-book-id="' + ids[format] + '"]');
    await page.waitForFunction(() => !document.querySelector('#auto-scroll-toggle').disabled &&
      document.querySelector('#toast').textContent.startsWith('Открыта книга'));
    if (format === 'epub') await page.waitForSelector('.epub-container iframe');
    if (format === 'mobi') {
      await page.waitForSelector('#reader .chapter-content p');
      assert.equal(await page.textContent('#book-title'),'Книга MOBI');
    }
    if (engine === 'electron' && ['epub','mobi'].includes(format)) {
      await page.waitForFunction(() => document.getElementById('toast').textContent.startsWith('Открыта книга:'));
      await checkFullscreen(page,format);
    }
    for (const speed of [0.75, 1, 1.5, 2]) {
      const before = await settings(page, speed);
      if (speed === 0.75) console.log('INITIAL', engine, format, before);
      await measure(page, format, speed);
    }
    if (format === 'epub' || format === 'txt') {
      for (const speed of [0.75, 1, 1.5]) {
        await settings(page, speed, false);
        await measure(page, format, speed, { edge:true });
        await measure(page, format, speed, { dy:1, count:8 });
        await measure(page, format, speed, { dy:-1, count:8 });
        await measure(page, format, speed, { dy:-120 });
      }
      for (const speed of [20, 60]) await autoSpeed(page, format, speed);
    }
    if (format === 'epub') {
      await page.click('[data-panel="toc"]');
      await goToChapter(page, 2);
      for (const speed of [0.75, 1.5]) {
        await settings(page, speed);
        await measure(page, format, speed);
      }
      // Control for speed and theme changes. Send the first tick as soon
      // as the chapter is visible and repeat after the TOC marks it active.
      for (const speed of [1.5, 0.75]) {
        await goToChapter(page, 1);
        await page.waitForSelector('.toc-item.active[data-toc-index="0"]');
        await settings(page, speed);
        await page.waitForTimeout(400);
        await goToChapter(page, 2);
        await measure(page, format, speed, { phase:'early', wait:0 });
        await page.waitForSelector('.toc-item.active[data-toc-index="1"]');
        await measure(page, format, speed, { phase:'settled', wait:700 });
      }
    }
  }
  await page.click('[data-book-id="' + epubId + '"]');
  await page.waitForSelector('.epub-container iframe');
  await page.waitForSelector('#auto-scroll-toggle:enabled');
  await page.click('#open-settings');
  const speed = Number(await page.inputValue('#setting-scroll-speed'));
  console.log('REOPEN', engine, 'epub', speed);
  await page.click('#settings-modal .secondary-button');
  assert.equal(speed, 0.75);
  await measure(page, 'epub', speed);
  if (engine === 'electron') {
    await page.click('#open-library');
    const cover = page.locator('[data-open="' + epubId + '"] .catalog-cover img');
    await cover.evaluate(image => image.decode());
    await page.click('[data-actions="' + epubId + '"]');
    console.log('MENU',await page.evaluate(() => [document.activeElement?.id,document.querySelector('#book-actions').matches(':popover-open')]));
    await page.click('#catalog-delete');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#delete-modal',{state:'hidden'});
    await page.click('[data-actions="' + epubId + '"]');
    await page.click('#catalog-delete');
    await page.click('#delete-confirm');
    await page.waitForSelector('#undo-delete');
    assert.equal(await page.locator('[data-open="' + epubId + '"]').count(), 0);
    assert.equal(await page.innerText('#catalog-return'), 'К началу');
    await page.click('#undo-delete');
    await page.waitForSelector('[data-open="' + epubId + '"]');
    await cover.evaluate(image => image.decode());
    assert.equal(await page.locator('.catalog-card').count(), Object.keys(data).length);
    console.log('PASS Electron remove and undo via IPC with a cached EPUB cover');
  }
}

try {
  const page = await launch();
  try {
    await run(page);
    if (engine === 'chrome') {
      await catalogCost(app);
      await largePdf(app);
      for (const [count, covers] of [[100,0],[1000,0],[1000,100]]) await saveCost(count, covers);
    }
    assert.deepEqual(failures, [], 'Reader distance mismatches: ' + JSON.stringify(failures));
  } catch (error) {
    console.error('PROBE', await page.evaluate(() =>
      ['book-title','footer-status','toast'].map(id => document.getElementById(id)?.textContent)));
    throw error;
  }
} finally {
  await app?.close();
  await rm(dir, { recursive:true, force:true, maxRetries:5 });
}
