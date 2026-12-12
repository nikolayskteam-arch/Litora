// Run after npm run build. Input goes through Playwright, never dispatchEvent.
// Report measurements even on a mismatch. A broken probe fails the job.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { _electron, chromium } from 'playwright-core';
import store from '../library-store.cjs';
import { fixtures } from './wheel-books.mjs';

const engine = process.argv[2];
assert.ok(['chrome', 'electron'].includes(engine));
const data = await fixtures();
const dir = await mkdtemp(join(tmpdir(), 'litora-wheel-'));
let app;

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
      saveState:async s => { books = structuredClone(s.books); return true; }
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
async function measure(page, format, speed, { edge = false, dy = 120, count = 1 } = {}) {
  await page.waitForTimeout(220);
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
    const record = e => events.push(e);
    doc.addEventListener('wheel', record, { capture:true, passive:true });
    let changes = 0, last = pos, raf;
    function tick() {
      if (last !== box.scrollTop) changes++;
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
        outer:outer.scrollTop - outerPos, changes
      };
    };
    return { x, y, iframe:!!frame, room:box.scrollHeight - box.clientHeight - pos };
  }, { edge, format });
  if (format === 'epub' && !edge) assert.ok(point.iframe, 'Pointer must be inside EPUB');
  assert.ok(point.room >= dy * count * speed, 'Too close to the end of ' + format);
  await page.mouse.move(point.x, point.y);
  for (let i = 0; i < count; i++) await page.mouse.wheel(0, dy);
  await page.waitForTimeout(450);
  const result = await page.evaluate(() => window.finishProbe());
  console.log('WHEEL', JSON.stringify({ engine, format, speed, edge, dy, count, ...result }));
  assert.ok(result.trusted && result.n > 0, 'No trusted wheel event in ' + format);
}

async function run(page) {
  page.setDefaultTimeout(15000);
  page.on('pageerror', err => console.error(err.message));
  await page.bringToFront();
  console.log('ENGINE', await page.evaluate(() => [navigator.userAgent, devicePixelRatio]));
  await page.waitForSelector('#book-list .book-item.active');
  const ids = await page.locator('#book-list .book-item').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(el => [el.querySelector('strong').textContent, el.dataset.bookId])));
  for (const format of Object.keys(data)) {
    if (format !== 'epub') await page.click('[data-book-id="' + ids[format] + '"]');
    await page.waitForFunction(() => !document.querySelector('#auto-scroll-toggle').disabled &&
      document.querySelector('#toast').textContent.startsWith('Открыта книга'));
    if (format === 'epub') await page.waitForSelector('.epub-container iframe');
    for (const speed of [0.75, 1, 1.5, 2]) {
      const before = await settings(page, speed);
      if (speed === 0.75) console.log('INITIAL', engine, format, before);
      await measure(page, format, speed);
    }
    if (format === 'epub' || format === 'txt') {
      for (const speed of [0.75, 1.5]) {
        await settings(page, speed, false);
        await measure(page, format, speed, { edge:true });
        await measure(page, format, speed, { dy:1, count:8 });
        await measure(page, format, speed, { dy:-120 });
      }
    }
    if (format === 'epub') {
      await page.click('[data-panel="toc"]');
      await page.click('[data-toc-index="1"]');
      await page.waitForFunction(() => [...document.querySelectorAll('.epub-container iframe')].some(f => {
        const rect = f.getBoundingClientRect();
        const host = document.querySelector('.epub-container').getBoundingClientRect();
        return f.contentDocument?.title === 'Глава 2' && rect.top < host.top + host.height / 2 && rect.bottom > host.bottom;
      }));
      for (const speed of [0.75, 1.5]) {
        await settings(page, speed);
        await measure(page, format, speed);
      }
    }
  }
}

try {
  const page = await launch();
  try { await run(page); }
  catch (error) {
    console.error('PROBE', await page.evaluate(() =>
      ['book-title','footer-status','toast'].map(id => document.getElementById(id)?.textContent)));
    throw error;
  }
} finally {
  await app?.close();
  await rm(dir, { recursive:true, force:true, maxRetries:5 });
}
