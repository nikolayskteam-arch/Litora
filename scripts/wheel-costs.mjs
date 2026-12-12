// Cost of recording a single position change. No real files or cover images.
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import storage from '../library-store.cjs';
import utils from '../storage-utils.cjs';

const median = values => +values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2);
export async function saveCost(count, covers) {
  const dir = await mkdtemp(join(tmpdir(), 'litora-cost-'));
  try {
    const store = storage.createStore(dir);
    const books = Array.from({ length:count }, (_, i) => utils.cleanBook({
      id:'book-test-' + i, name:'Book ' + i + '.epub', format:'epub', file:'book-test-' + i + '.epub',
      title:'Книга №' + i, author:'Автор №' + i,
      coverDataUrl:i < covers ? 'data:image/png;base64,' + Buffer.alloc(36 * 1024, i).toString('base64') : ''
    }));
    const file = join(dir, 'library.json');
    await writeFile(file, JSON.stringify({ version:1, books, settings:{} }, null, 2));
    await store.init();
    const { generation, settings } = await store.snapshot();
    const full = { generation, settings, books }, one = { generation, books:[books[0]] };
    const totals = { full:[], one:[] }, clone = { full:[], one:[] };
    for (let i = 0; i < 13; i++) {
      for (const mode of (i % 2 ? ['one','full'] : ['full','one'])) {
        books[0].position++;
        let t = performance.now();
        const payload = structuredClone(mode === 'one' ? one : full);
        const elapsed = performance.now() - t;
        t = performance.now();
        const ok = await store.save(payload);
        const ms = performance.now() - t;
        assert.ok(ok);
        if (i > 1) { totals[mode].push(ms); clone[mode].push(elapsed); }
      }
    }
    const snap = await store.snapshot();
    assert.equal(snap.books.length, count);
    assert.equal(snap.books[0].position, 26);
    assert.equal(snap.books.filter(b => b.coverDataUrl).length, covers);
    console.log('SAVE', JSON.stringify({
      count, covers, bytes:(await stat(file)).size, backup:(await stat(file + '.bak')).size,
      cloneMs:median(clone.full), cloneOneMs:median(clone.one), medianMs:median(totals.full),
      medianOneMs:median(totals.one), n:totals.one.length
    }));
  } finally { await rm(dir, { recursive:true, force:true, maxRetries:5 }); }
}

// Count actual nodes added by the renderer. No screenshot timing assumptions.
export async function catalogCost(browser) {
  const page = await browser.newPage({ viewport:{ width:1440, height:940 } });
  await page.addInitScript(() => {
    window.stats = { sidebar:0, cards:0, batches:0 };
    window.litora = {
      getInitialData:async () => {
        for (const [id, field] of [['book-list','sidebar'],['catalog-results','cards']]) {
          new MutationObserver(records => {
            for (const record of records) {
              window.stats[field] += [...record.addedNodes].filter(n => n.nodeType === 1).length;
            }
          }).observe(document.getElementById(id), { childList:true });
        }
        const books = Array.from({ length:1000 }, (_, i) => ({
          id:'cost-book-' + i, name:i + '.txt', title:'Книга №' + i, format:'txt', bookmarks:[]
        }));
        return { generation:0, settings:{}, books };
      },
      rendererReady:async () => {}, onMenuAction:() => {}, saveState:async () => true,
      readBook:async () => ({ bytes:new TextEncoder().encode('Book text.\n\n'.repeat(220)) })
    };
  });
  await page.goto(new URL('../dist/index.html', import.meta.url).href);
  await page.waitForSelector('#auto-scroll-toggle:enabled');
  await page.click('#open-library');
  await page.waitForSelector('#catalog-more');
  const metrics = await page.evaluate(async () => {
    const more = document.querySelector('#catalog-more');
    const timings = [];
    while (!more.hidden && timings.length < 25) {
      const t = performance.now();
      more.click();
      timings.push(+(performance.now() - t).toFixed(1));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    const visible = document.querySelector('#catalog-results').children.length;
    return { ...window.stats, batches:timings.length, visible, clickMs:timings };
  });
  console.log('CATALOG', JSON.stringify(metrics));
  assert.equal(metrics.visible, 1000);
  assert.equal(metrics.cards, 1000);
  assert.ok(metrics.sidebar < 100);
  await page.close();
}
