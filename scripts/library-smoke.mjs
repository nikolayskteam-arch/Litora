import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { checkMotion } from './motion-smoke.mjs';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  executablePath:process.env.LITORA_CHROMIUM || undefined,
  args:['--allow-file-access-from-files']
});
const url = new URL('../dist/index.html',import.meta.url).href;
const errors = [], external = [];
async function createPage(size) {
  const page = await browser.newPage({viewport:{width:1440,height:940}});
  page.setDefaultTimeout(12000);
  page.on('pageerror',error => { console.error(error); errors.push(error.message); });
  page.on('request',req => { if (/^https?:/.test(req.url())) external.push(req.url()); });
  // Only the native IPC boundary is mocked. Never read or capture a user profile.
  await page.addInitScript(count => {
    const titles = ['Северный путь','Орбита','После заката','Тихий город','Время ветра','Дальний берег','На краю леса','Маяк','Сад у моря','Эхо долины','Линия света','Под парусом'];
    const authors = ['Ева Ветрова','Марк Белов','Анна Лесина','Илья Полян','Ольга Снежная','Алексей Лист'];
    const initial = Array.from({length:count},(_,i) => ({
      id:'demo-book-'+i, title:titles[i] || 'Книга '+i,
      name:'book-'+i+'.txt', format:count===2 ? 'txt' : ['txt','pdf','fb2','txt','epub','md'][i%6],
      author:authors[i%6], bookmarks:[], collection:['Проза','Фантастика','Путешествия',''][i%4],
      status:['reading','reading','unread','finished'][i%4], favorite:i%3===0,
      progress:[.64,.21,0,1][i%4], addedAt:10000-i, lastRead:i===0 ? 20000 : 0, readingSeconds:0
    }));
    if (count === 2) {
      // Opaque covers exercise the image layer that letter placeholders don't have.
      const canvas = document.createElement('canvas');
      canvas.width = 180;
      canvas.height = 240;
      const ctx = canvas.getContext('2d');
      for (const [i, book] of initial.entries()) {
        const gradient = ctx.createLinearGradient(0,0,180,240);
        gradient.addColorStop(0, i ? '#173259' : '#f6e8cd');
        gradient.addColorStop(1, i ? '#397b8a' : '#a35942');
        ctx.fillStyle = gradient;
        ctx.fillRect(0,0,180,240);
        book.coverDataUrl = canvas.toDataURL();
      }
    }
    if (count > titles.length) initial.at(-1).title = '<em>Последняя</em> ' + 'длинное название '.repeat(16);
    let menu, importCount = 0;
    window.reads = [];
    window.litora = {
      getInitialData:async () => ({books:structuredClone(initial),settings:{},generation:0}),
      rendererReady:async () => {},
      onMenuAction:fn => {menu = fn;},
      closeReady:async error => {window.closeError = error || '';},
      readBook:async id => {
        window.reads.push(id);
        if (window.failRead === id) throw new Error('test missing file');
        if (window.holdRead === id) await new Promise(resolve => {window.completeRead = resolve;});
        const text = ('Текст книги ' + id + '. Длинный абзац для проверки позиции.\n\n').repeat(220);
        return {bytes:new TextEncoder().encode(text)};
      },
      deleteBook:async (id,generation) => {
        if (window.failDelete) return false;
        if (window.diskError) throw new Error('test disk error');
        const index = window.saved.books.findIndex(b => b.id === id);
        if (index < 0 || generation !== window.saved.generation) return false;
        const [book] = window.saved.books.splice(index,1);
        window.undo = {index,book};
        return {token:'undo',title:book.title};
      },
      restoreBook:async token => {
        if (token !== 'undo' || !window.undo) return false;
        const result = window.undo;
        window.saved.books.splice(result.index,0,result.book);
        window.undo = null;
        return structuredClone(result);
      },
      pickBooks:async () => ({
        newCount:2,
        added:[{id:'fresh-001',title:'Новая книга',format:'txt',name:'new.txt',addedAt:Date.now()},
          {id:'fresh-002',title:'Ещё одна',format:'txt',name:'two.txt',addedAt:Date.now()},initial[0]]
      }),
      importBackup:async () => ({
        books:[{...initial[0],file:'replacement.txt',title:'Восстановленная книга'}],
        settings:{theme:'light'},generation:++importCount
      }),
      saveState:async data => {
        if (window.failSave) return false;
        if (!window.saved || window.saved.generation !== data.generation) {
          window.saved = { generation:data.generation, books:data.generation ? [] : structuredClone(initial) };
        }
        window.saved.settings = structuredClone(data.settings);
        for (const edit of data.books) {
          const existing = window.saved.books.find(b => b.id === edit.id);
          if (existing) Object.assign(existing,structuredClone(edit));
          else window.saved.books.push(structuredClone(edit));
        }
        return true;
      }
    };
    window.command = action => menu(action);
  },size);
  await page.goto(url);
  await page.waitForFunction(count => !document.querySelector('#open-library').disabled &&
    (!count || document.querySelector('#toast').textContent.startsWith('Открыта книга')),size);
  return page;
}

try {
  const empty = await createPage(0);
  await empty.click('#open-library');
  await empty.waitForSelector('#empty-add');
  assert.ok(await empty.isVisible('#empty-import'));
  await empty.click('#catalog-return');
  assert.ok(await empty.isVisible('#welcome-screen'));
  await empty.close();
  console.log('PASS empty library and welcome return');

  const small = await createPage(2);
  await small.click('#open-library');
  const covered = small.locator('#catalog-results[data-layout=grid] .catalog-card');
  assert.equal(await covered.count(),2);
  for (const card of await covered.all()) {
    await card.locator('.catalog-cover img').evaluate(image => image.decode());
    for (const selector of ['.catalog-options','.catalog-type']) {
      const front = await card.locator(selector).evaluate(el => {
        const rect = el.getBoundingClientRect();
        return document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2) === el;
      });
      assert.ok(front, selector + ' must be above the decoded cover');
    }
  }
  await small.click('[data-actions="demo-book-1"]');
  await small.waitForSelector('#catalog-delete');
  await mkdir('catalog-previews',{recursive:true});
  await small.locator('#library-view').screenshot({path:'catalog-previews/cover-actions.png',animations:'disabled'});
  await small.click('#catalog-delete');
  assert.equal(await small.innerText('#delete-title'),'Удалить «Орбита»?');
  await small.click('#delete-cancel');
  assert.deepEqual(await small.evaluate(()=>window.reads),['demo-book-0']);
  console.log('PASS grid badges and actions above decoded covers, correct removal target without opening the book');
  await small.click('button[data-layout="list"]');
  await small.fill('#catalog-query','Орбита');
  assert.equal(await small.locator('.catalog-card').count(),1);
  await small.click('.catalog-options');
  await small.click('#catalog-delete');
  assert.equal(await small.evaluate(() => document.activeElement.id),'delete-cancel');
  await small.keyboard.press('Escape');
  await small.waitForSelector('#delete-modal',{state:'hidden'});
  assert.equal(await small.locator('.catalog-card').count(),1);
  await small.click('.catalog-options');
  await small.click('#catalog-delete');
  await small.evaluate(()=>{window.failDelete=true;});
  await small.click('#delete-confirm');
  await small.waitForFunction(()=>document.querySelector('#delete-error').textContent.includes('не подтверждено'));
  await small.evaluate(()=>{window.failDelete=false;window.diskError=true;});
  await small.click('#delete-confirm');
  await small.waitForFunction(()=>document.querySelector('#delete-error').textContent.includes('test disk error'));
  assert.equal(await small.locator('.catalog-card').count(),1);
  await small.evaluate(()=>{window.diskError=false;});
  await small.click('#delete-confirm');
  await small.waitForSelector('#empty-reset');
  assert.equal(await small.inputValue('#catalog-query'),'Орбита');
  assert.equal(await small.innerText('#catalog-return'),'К чтению');
  await small.click('#undo-delete');
  await small.waitForSelector('.catalog-card');
  assert.deepEqual(await small.evaluate(()=>window.reads),['demo-book-0']);
  await small.click('#catalog-return');
  await small.click('[data-panel="details"]');
  await small.click('#delete-book');
  await small.click('#delete-confirm');
  await small.waitForSelector('#welcome-screen');
  await small.click('#undo-delete');
  await small.waitForSelector('[data-book-id="demo-book-0"]');
  await small.click('[data-book-id="demo-book-0"]');
  await small.waitForSelector('#auto-scroll-toggle:enabled');
  await small.click('#open-settings');
  await small.selectOption('#scroll-scope','all');
  await small.selectOption('#setting-scroll-speed','2');
  await small.click('#settings-save');
  await small.click('[data-book-id="demo-book-1"]');
  await small.waitForSelector('#auto-scroll-toggle:enabled');
  await small.click('#open-settings');
  assert.equal(await small.inputValue('#setting-scroll-speed'),'2');
  await small.selectOption('#setting-scroll-speed','0.75');
  await small.click('#settings-save');
  await small.click('[data-book-id="demo-book-0"]');
  await small.waitForSelector('#auto-scroll-toggle:enabled');
  await small.click('#open-settings');
  assert.equal(await small.inputValue('#setting-scroll-speed'),'2');
  await small.click('#settings-modal .secondary-button');
  await small.click('[data-book-id="demo-book-1"]');
  await small.waitForSelector('#auto-scroll-toggle:enabled');
  await small.click('#open-settings');
  assert.equal(await small.inputValue('#setting-scroll-speed'),'0.75');
  await small.selectOption('#scroll-scope','all');
  assert.equal(await small.inputValue('#setting-scroll-speed'),'2');
  await small.click('#settings-save');
  await small.emulateMedia({reducedMotion:'reduce'});
  await small.waitForFunction(()=>!document.body.classList.contains('smooth-scroll'));
  assert.deepEqual(errors,[]);
  await small.close();
  console.log('PASS cancellation, negative result, disk failure, retry, filters, delete other and current, undo');

  const page = await createPage(1000);
  const position = await page.locator('#reader-viewport').evaluate(el=>el.scrollTop);
  assert.ok(position>0);
  await page.evaluate(()=>{window.failSave=true;});
  await page.click('#library-count');
  await page.waitForSelector('#retry-library');
  assert.ok(await page.isHidden('#library-view'));
  await page.evaluate(()=>{window.failSave=false;});
  await page.click('#retry-library');
  await page.waitForSelector('#catalog-query');
  const current = () => page.evaluate(()=>window.saved.books[0]);
  const before = await current();
  const stableCard = await page.locator('.catalog-card').nth(1).elementHandle();
  assert.equal(await page.locator('.catalog-card').count(),48);
  assert.equal(await page.textContent('#catalog-count'),'Найдено 1000 из 1000');
  assert.ok(await page.locator('#reader-view').evaluate(node => node.inert && node.clientWidth>0));
  await page.evaluate(()=>{
    const now = Date.now;
    Date.now = () => now()+90000;
    window.dispatchEvent(new Event('blur'));
    window.command('prepare-close');
  });
  await page.waitForFunction(()=>window.closeError==='');
  assert.deepEqual(await current(),before);
  await page.click('#open-library');
  await page.keyboard.press('End');
  await page.click('#catalog-return');
  await page.waitForSelector('#library-view',{state:'hidden'});
  assert.equal(await page.locator('#reader-viewport').evaluate(el=>el.scrollTop),position);
  assert.deepEqual(await page.evaluate(()=>window.reads),['demo-book-0']);
  console.log('PASS failed save, retry, pause for 90 simulated seconds, resume without a second file read');

  await page.click('#open-library');
  await page.waitForSelector('#catalog-query');
  assert.ok(await stableCard.evaluate(node => node.isConnected), 'catalog discarded an unchanged card on return');
  await page.focus('#catalog-return');
  await page.keyboard.press('Control+f');
  assert.ok(await page.locator('#catalog-query').evaluate(el => el === document.activeElement));
  await page.fill('#catalog-query','Северный');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#catalog-query'),'');
  assert.ok(await page.isVisible('#library-view'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#library-view',{state:'hidden'});
  assert.equal(await page.locator('#reader-viewport').evaluate(el=>el.scrollTop),position);
  assert.deepEqual(await page.evaluate(()=>window.reads),['demo-book-0']);
  console.log('PASS catalog shortcuts clear the query, then return to the same reader position');

  await page.click('#open-library');
  await page.waitForSelector('#catalog-query');
  await page.evaluate(()=>document.querySelector('#toast').classList.remove('show'));
  for (const [theme,width,height,layout] of [
    ['dark',1440,940,'grid'],['light',1050,680,'list'],['sepia',1050,680,'grid']
  ]) {
    await page.setViewportSize({width,height});
    await page.evaluate(t=>{document.body.dataset.theme=t;},theme);
    await page.click('button[data-layout="'+layout+'"]');
    assert.ok(await page.evaluate(()=>['#library-view','#catalog-scroller','.sidebar'].every(id=>{
      const el = document.querySelector(id);
      return el.scrollWidth <= el.clientWidth+1;
    })), 'no horizontal overflow: '+theme);
    await page.screenshot({path:'catalog-previews/'+theme+'-'+layout+'.png',animations:'disabled'});
  }
  const first = await page.locator('.catalog-card').first().elementHandle();
  await page.click('#catalog-more');
  assert.ok(await first.evaluate(el => el.isConnected));
  assert.equal(await page.locator('.catalog-card').count(),96);
  await page.click('button[data-layout="list"]');
  await page.evaluate(()=>window.command('focus-search'));
  assert.ok(await page.locator('#catalog-query').evaluate(el=>el===document.activeElement));
  await page.fill('#catalog-query','  ПОСЛЕДНЯЯ  ');
  assert.equal(await page.locator('.catalog-card').count(),1);
  assert.equal(await page.locator('.catalog-card em').count(),0);
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#catalog-query'),'');
  await page.click('#catalog-status [data-value="reading"]');
  await page.click('#catalog-collections [data-value="Проза"]');
  await page.selectOption('#catalog-format','txt');
  await page.fill('#catalog-query','ЕВА');
  await page.click('#catalog-favorite');
  assert.equal(await page.locator('.catalog-card').count(),48);
  await page.fill('#catalog-query','Северный');
  await page.click('.catalog-star');
  await page.waitForSelector('#empty-reset');
  assert.equal((await current()).favorite,false);
  await page.click('#empty-reset');
  await page.fill('#catalog-query','Тихий город');
  await page.evaluate(()=>{window.failSave=true;});
  await page.click('.catalog-star');
  await page.waitForFunction(()=>!document.querySelector('.catalog-star').disabled);
  assert.equal(await page.getAttribute('.catalog-star','aria-pressed'),'true');
  await page.evaluate(()=>{window.failSave=false;});
  await page.click('.catalog-star');
  await page.waitForFunction(()=>window.saved.books.find(b=>b.id==='demo-book-3').favorite===false);
  assert.deepEqual(await page.evaluate(()=>window.reads),['demo-book-0']);
  console.log('PASS 1,000 books, 48-item paging, literal metadata, filters, keyboard, favorite rollback and three themes');

  await page.evaluate(()=>{window.failRead='demo-book-3';});
  await page.click('.catalog-open');
  await page.waitForSelector('#catalog-retry');
  assert.equal(await page.inputValue('#catalog-query'),'Тихий город');
  await page.evaluate(()=>{window.failRead=null;});
  await page.click('#catalog-retry');
  await page.waitForSelector('#library-view',{state:'hidden'});
  assert.equal(await page.textContent('#book-title'),'Тихий город');
  await page.click('#open-library');
  await page.waitForSelector('#catalog-query');
  assert.equal(await page.inputValue('#catalog-query'),'Тихий город');
  assert.equal(await page.getAttribute('#catalog-results','data-layout'),'list');
  await page.evaluate(()=>window.command('open-books'));
  await page.waitForSelector('#catalog-retry');
  await page.click('#catalog-retry');
  assert.equal(await page.textContent('#library-count'),'1002');
  assert.equal(await page.locator('[data-open="fresh-001"]').count(),1);
  await page.evaluate(()=>{window.holdRead='fresh-001';});
  await page.click('[data-open="fresh-001"]');
  await page.waitForFunction(()=>Boolean(window.completeRead));
  await page.click('[data-open="fresh-002"]');
  await page.waitForSelector('#library-view',{state:'hidden'});
  await page.evaluate(()=>window.completeRead());
  assert.equal(await page.textContent('#book-title'),'Ещё одна');
  await page.click('#open-library');
  await page.waitForSelector('#catalog-query');
  await page.click('#import-backup');
  await page.waitForFunction(()=>document.querySelector('#library-count').textContent==='1');
  assert.ok(await page.isVisible('#library-view'));
  await page.click('#catalog-return');
  await page.waitForSelector('#welcome-screen');
  await page.click('#open-library');
  await page.click('[data-open="demo-book-0"]');
  await page.waitForSelector('#library-view',{state:'hidden'});
  const readsBeforeReplace = await page.evaluate(()=>window.reads.length);
  await page.click('#open-library');
  await page.waitForSelector('#catalog-query');
  await page.click('#import-backup');
  await page.waitForFunction(()=>document.querySelector('#toast').textContent==='Библиотека импортирована');
  assert.equal(await page.textContent('#catalog-return'),'К чтению');
  await page.click('#catalog-return');
  await page.waitForSelector('#library-view',{state:'hidden'});
  assert.equal(await page.evaluate(()=>window.reads.length),readsBeforeReplace+1);
  await page.evaluate(()=>window.command('prepare-close'));
  await page.waitForFunction(()=>window.saved.generation===2);
  assert.equal(await page.evaluate(()=>window.saved.books[0].title),'Восстановленная книга');
  await checkMotion(await createPage(2));
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS failed open, retry, session filters, add, duplicate, stale open, import generation and close');
} finally { await browser.close(); }
