const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { createStore, chooseRoot } = require('../library-store.cjs');

async function library(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'litora-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'LitoraData'), store = createStore(root, options);
  await store.init();
  const add = async (name, data = name) => {
    const source = path.join(dir, name);
    await fs.writeFile(source, data);
    return (await store.addFiles([source])).added[0];
  };
  return { dir, root, store, add };
}

test('simultaneous imports and stale saves preserve membership and deduplicate content', async t => {
  const { store, add } = await library(t);
  const a = await add('А.txt'), snapshot = await store.snapshot();
  snapshot.books[0].progress = 0.62;
  await Promise.all([add('Б.txt'), store.save(snapshot), add('Копия.txt', 'А.txt')]);
  assert.equal((await store.snapshot()).books.length, 2);
  assert.equal((await store.snapshot()).books.find(b => b.id === a.id).progress, 0.62);
  await Promise.all([store.remove(a.id), store.save(snapshot)]);
  assert.deepEqual((await store.snapshot()).books.map(b => b.name), ['Б.txt']);
});

test('failed batch import leaves original manifest and files intact', async t => {
  const { dir, root, store } = await library(t);
  const source = path.join(dir, 'first.txt');
  await fs.writeFile(source, 'sample');
  await assert.rejects(store.addFiles([source, path.join(dir, 'missing.txt')]));
  assert.deepEqual(await fs.readdir(path.join(root, 'books')), []);
  assert.equal((await store.snapshot()).books.length, 0);
});

test('backup round trip restores metadata and exact bytes, including empty books', async t => {
  const { dir, root, store, add } = await library(t);
  const book = await add('А.txt', 'Первая книга'), empty = await add('Пусто.txt', '');
  const state = await store.snapshot();
  const b = state.books.find(x => x.id === book.id);
  Object.assign(state.settings,{motion:'minimal',immersion:true});
  Object.assign(b, { favorite: true, position: 120, progress: .6, settings: { theme:'sepia' }, bookmarks:[{ quote:'Первая', note:'Заметка' }] });
  await store.save(state);
  const dest = path.join(dir, 'backup.zip');
  await store.exportZip(dest);
  await fs.writeFile(path.join(root, 'books', book.file), 'changed');
  await store.remove(empty.id);
  const restored = await store.importZip(dest);
  assert.equal(restored.books.length, 2);
  assert.equal((await store.readBook(book.id)).bytes.toString(), 'Первая книга');
  assert.equal((await store.readBook(empty.id)).bytes.length, 0);
  assert.equal(await store.save(state), false);
  assert.equal(restored.books.find(x => x.id === book.id).bookmarks[0].note, 'Заметка');
  assert.equal(restored.books.find(x => x.id === book.id).settings.theme, 'sepia');
  assert.equal(restored.settings.motion,'minimal');
  assert.equal(restored.settings.immersion,true);
});

test('incomplete backup import rolls back files even after the first book was extracted', async t => {
  const { dir, root, store, add } = await library(t);
  await add('local.txt');
  const before = await store.snapshot(), files = await fs.readdir(path.join(root, 'books'));
  const zip = new JSZip();
  zip.file('library.json', JSON.stringify({books: ['incoming1','incoming2'].map(id => ({ id, file:id+'.txt' }))}));
  zip.file('books/incoming1.txt', 'new');
  const source = path.join(dir, 'incomplete.zip');
  await fs.writeFile(source, await zip.generateAsync({type:'nodebuffer'}));
  await assert.rejects(store.importZip(source), /отсутствует книга/);
  assert.deepEqual(await store.snapshot(), before);
  assert.deepEqual(await fs.readdir(path.join(root, 'books')), files);
});

test('invalid primary JSON structure recovers from backup without blanking the library', async t => {
  const { store, root, add } = await library(t);
  const book = await add('А.txt');
  const state = await store.snapshot();
  await store.save({ ...state, settings:{ theme:'light' } });
  const primary = path.join(root, 'library.json');
  for (const raw of ['null', '{}', 'damaged']) {
    await fs.writeFile(primary, raw);
    assert.equal((await store.snapshot()).books[0].id, book.id);
    assert.deepEqual(JSON.parse(await fs.readFile(primary, 'utf8')).books, state.books);
  }
  await fs.rm(primary + '.bak');
  await fs.writeFile(primary, '{}');
  await assert.rejects(store.snapshot(), /Не удалось прочитать/);
  assert.equal(await fs.readFile(primary, 'utf8'), '{}');
});

test('failed export preserves an existing archive and protects working files', async t => {
  const { store, root, dir, add } = await library(t);
  const a = await add('a.txt');
  await assert.rejects(store.exportZip(path.join(root, 'library.json')));
  const target = path.join(dir, 'archive.zip');
  await fs.writeFile(target, 'previous archive');
  await fs.unlink(path.join(root, 'books', a.file));
  await assert.rejects(store.exportZip(target), /Не найден файл книги/);
  assert.equal(await fs.readFile(target, 'utf8'), 'previous archive');
});

test('portable migration preserves existing backup and migrates into an empty location', async t => {
  const { dir, root, store, add } = await library(t);
  await add('old.txt');
  const portable = path.join(dir, 'portable'), preferred = path.join(portable, 'LitoraData');
  assert.equal(await chooseRoot(portable, root), preferred);
  const local = createStore(preferred);
  assert.deepEqual(await local.snapshot(), await store.snapshot());
  await local.save({ ...(await local.snapshot()), settings:{ theme:'sepia' } });
  await fs.unlink(path.join(preferred, 'library.json'));
  await add('new.txt');
  await chooseRoot(portable, root);
  assert.equal((await local.snapshot()).books.length, 1);
});

test('restoring a damaged archive rejects changed bytes and preserves the local book', async t => {
  const { dir, root, store, add } = await library(t);
  const a = await add('А.txt','ORIGINAL');
  const before = await store.snapshot();
  const zip = new JSZip();
  zip.file('library.json', JSON.stringify(before));
  zip.file('books/' + a.file, 'MODIFIED');
  const source = path.join(dir,'modified.zip');
  await fs.writeFile(source, await zip.generateAsync({type:'nodebuffer'}));
  await assert.rejects(store.importZip(source), /Контрольная сумма/);
  assert.deepEqual(await store.snapshot(), before);
  assert.deepEqual(await fs.readdir(path.join(root,'books')), [a.file]);
  const bytes = await fs.readFile(source);
  const at = bytes.indexOf(Buffer.from('MODIFIED'));
  assert.ok(at >= 0);
  bytes[at] ^= 1;
  await fs.writeFile(source, bytes);
  await assert.rejects(store.importZip(source), /Повреждён файл/);
  assert.equal((await store.readBook(a.id)).bytes.toString(), 'ORIGINAL');
});

test('deleting a book keeps its bytes for the recovery snapshot and retires them on rotation', async t => {
  const { store, root, add } = await library(t);
  const a = await add('А.txt','recoverable');
  await store.remove(a.id);
  const bytes = path.join(root, 'books', a.file);
  assert.equal(await fs.readFile(bytes, 'utf8'), 'recoverable');
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'library.json.bak'))).books[0].id, a.id);
  const state = await store.snapshot();
  await store.save({ ...state, settings: { theme:'light' } });
  await assert.rejects(fs.access(bytes), { code:'ENOENT' });
});

test('detects corrupted stored bytes, refuses a corrupt backup, and repairs on duplicate import', async t => {
  const { dir, root, store, add } = await library(t);
  const book = await add('original.txt', 'trusted contents');
  const storedPath = path.join(root, 'books', book.file);
  await fs.writeFile(storedPath, 'corrupted contents');

  await assert.rejects(store.readBook(book.id), /Файл книги повреждён/);
  const archive = path.join(dir, 'existing-backup.zip');
  await fs.writeFile(archive, 'keep this backup');
  await assert.rejects(store.exportZip(archive), /Файл книги повреждён/);
  assert.equal(await fs.readFile(archive, 'utf8'), 'keep this backup');

  const replacement = path.join(dir, 'replacement.txt');
  await fs.writeFile(replacement, 'trusted contents');
  const result = await store.addFiles([replacement]);
  assert.equal(result.newCount, 0);
  assert.equal((await store.readBook(book.id)).bytes.toString(), 'trusted contents');
  assert.notEqual((await store.snapshot()).books[0].file, book.file);
});


test('import merges an older backup without losing local progress or bookmarks and keeps a durable snapshot', async t => {
  const { dir, store, add } = await library(t);
  const book = await add('reading.txt', 'same book bytes');
  const old = await store.snapshot();
  const oldBook = old.books.find(item => item.id === book.id);
  Object.assign(oldBook, {
    progress:0.25, lastRead:100, readingSeconds:60,
    bookmarks:[{ id:'old-mark', quote:'Imported quote', note:'Imported note', createdAt:100 }]
  });
  await store.save(old);
  const archive = path.join(dir, 'old-copy.zip');
  await store.exportZip(archive);

  const local = await store.snapshot();
  const localBook = local.books.find(item => item.id === book.id);
  Object.assign(localBook, {
    progress:0.78, lastRead:200, readingSeconds:120,
    bookmarks:[{ id:'local-mark', quote:'Local quote', note:'Local note', createdAt:200 }]
  });
  await store.save(local);

  const preview = await store.inspectImportZip(archive);
  assert.equal(preview.books, 1);
  assert.deepEqual(preview.conflicts, ['reading.txt']);
  const imported = await store.importZip(archive);
  const merged = imported.books.find(item => item.id === book.id);
  assert.equal(merged.progress, 0.78);
  assert.equal(merged.lastRead, 200);
  assert.equal(merged.readingSeconds, 120);
  assert.deepEqual(new Set(merged.bookmarks.map(mark => mark.id)), new Set(['old-mark','local-mark']));
  assert.ok(imported.snapshotPath);
  await fs.access(imported.snapshotPath);

  const snapshotZip = await JSZip.loadAsync(await fs.readFile(imported.snapshotPath));
  const snapshotState = JSON.parse(await snapshotZip.file('library.json').async('string'));
  assert.equal(snapshotState.books[0].progress, 0.78);
  assert.equal(snapshotState.books[0].bookmarks.find(mark => mark.id === 'local-mark').note, 'Local note');

  const next = await store.snapshot();
  next.books[0].progress = 0.81;
  await store.save(next);
  await fs.access(imported.snapshotPath);
});

test('explicit replacement restores archive metadata but preserves the pre-import snapshot', async t => {
  const { dir, store, add } = await library(t);
  const book = await add('replace.txt', 'same bytes');
  const old = await store.snapshot();
  Object.assign(old.books[0], { progress:0.2, lastRead:100, bookmarks:[{ id:'archive-mark', quote:'old' }] });
  await store.save(old);
  const archive = path.join(dir, 'replace.zip');
  await store.exportZip(archive);

  const local = await store.snapshot();
  Object.assign(local.books[0], { progress:0.9, lastRead:200, bookmarks:[{ id:'local-mark', quote:'new' }] });
  await store.save(local);

  const imported = await store.importZip(archive, { conflictStrategy:'replace' });
  assert.equal(imported.books[0].progress, 0.2);
  assert.deepEqual(imported.books[0].bookmarks.map(mark => mark.id), ['archive-mark']);
  assert.ok(imported.snapshotPath);
  const backup = await JSZip.loadAsync(await fs.readFile(imported.snapshotPath));
  const before = JSON.parse(await backup.file('library.json').async('string'));
  assert.equal(before.books.find(item => item.id === book.id).progress, 0.9);
});

test('counts repeated archive file references against the total extraction limit and rolls back', async t => {
  const { dir, root, store } = await library(t, { maxExpanded:40 * 1024 });
  const zip = new JSZip();
  const bytes = 'x'.repeat(32 * 1024);
  zip.file('library.json', JSON.stringify({
    books:[
      { id:'duplicate-a', name:'A.txt', file:'shared.txt', format:'txt' },
      { id:'duplicate-b', name:'B.txt', file:'shared.txt', format:'txt' }
    ]
  }));
  zip.file('books/shared.txt', bytes);
  const archive = path.join(dir, 'repeated-reference.zip');
  await fs.writeFile(archive, await zip.generateAsync({ type:'nodebuffer' }));
  await assert.rejects(store.importZip(archive), /суммарный размер распаковки/);
  assert.equal((await store.snapshot()).books.length, 0);
  assert.deepEqual(await fs.readdir(path.join(root, 'books')), []);
});

test('rejects a malformed non-empty SHA-256 field instead of silently disabling verification', async t => {
  const { dir, store } = await library(t);
  const zip = new JSZip();
  zip.file('library.json', JSON.stringify({
    books:[{ id:'bad-hash', name:'bad.txt', file:'bad.txt', format:'txt', sha256:'broken' }]
  }));
  zip.file('books/bad.txt', 'tampered');
  const archive = path.join(dir, 'bad-hash.zip');
  await fs.writeFile(archive, await zip.generateAsync({ type:'nodebuffer' }));
  await assert.rejects(store.importZip(archive), /Некорректная контрольная сумма/);
});

test('deduplicates identical bytes only when their display formats also match', async t => {
  const { store, add } = await library(t);
  const txt = await add('same.txt', 'identical bytes');
  const md = await add('same.md', 'identical bytes');
  assert.notEqual(txt.id, md.id);
  assert.equal(txt.format, 'txt');
  assert.equal(md.format, 'md');
  assert.equal((await store.snapshot()).books.length, 2);
});

test('preserves oversized legacy bookmarks and rejects only newly added over-limit data', async t => {
  const { root, store, add } = await library(t);
  await add('legacy.txt');
  const primary = path.join(root, 'library.json');
  const raw = await store.snapshot();
  raw.books[0].bookmarks = Array.from({ length:5001 }, (_, index) => ({
    id:`legacy-${index}`, quote:index === 0 ? 'q'.repeat(12001) : 'legacy quote',
    note:index === 0 ? 'n'.repeat(8001) : 'legacy note', createdAt:index
  }));
  await fs.writeFile(primary, JSON.stringify(raw));
  const loaded = await store.snapshot();
  assert.equal(loaded.books[0].bookmarks.length, 5001);
  assert.equal(loaded.books[0].bookmarks[0].quote.length, 12001);
  assert.equal(loaded.books[0].bookmarks[0].note.length, 8001);

  loaded.books[0].progress = 0.4;
  await store.save(loaded);
  const saved = await store.snapshot();
  assert.equal(saved.books[0].bookmarks.length, 5001);
  assert.equal(saved.books[0].bookmarks[0].quote.length, 12001);
  assert.equal(saved.books[0].bookmarks[0].note.length, 8001);

  saved.books[0].bookmarks.push({ id:'new-mark', quote:'new quote', note:'' });
  await assert.rejects(store.save(saved), /Лимит закладок/);
  const tooLongQuote = await store.snapshot();
  tooLongQuote.books[0].bookmarks = [{ id:'new-quote', quote:'q'.repeat(12001), note:'' }];
  await assert.rejects(store.save(tooLongQuote), /Цитата не может быть длиннее/);
  const tooLongNote = await store.snapshot();
  tooLongNote.books[0].bookmarks = [{ id:'new-note', quote:'quote', note:'n'.repeat(8001) }];
  await assert.rejects(store.save(tooLongNote), /Заметка не может быть длиннее/);
});

for (const missing of [true, false]) {
  test('merge repairs ' + (missing ? 'missing' : 'corrupt') + ' bytes and preserves a restorable copy of local edits', async t => {
    const {dir, root, add, store} = await library(t);
    const original = await add('novel.txt', 'chapter one');
    const archive = path.join(dir,'archive.zip');
    await store.exportZip(archive);
    const local = await store.snapshot();
    Object.assign(local.books[0], {progress:.78, position:780, lastRead:200,
      bookmarks:[{id:'my-mark',quote:'one',note:'edited after backup'}]});
    await store.save(local);
    const source = path.join(root,'books',original.file);
    if (missing) await fs.unlink(source);
    else await fs.writeFile(source,'broken');
    const result = await store.importZip(archive);
    const next = await store.snapshot();
    next.books[0].progress = .81;
    await store.save(next);
    const rollback = await library(t);
    const restored = await rollback.store.importZip(result.snapshotPath);
    for (const record of [result.books[0], restored.books[0]]) {
      assert.equal(record.progress,.78);
      assert.equal(record.bookmarks[0].note,'edited after backup');
    }
    for (const reader of [store,rollback.store]) {
      assert.equal((await reader.readBook(original.id)).bytes.toString(),'chapter one');
    }
  });
}

test('newer archive cannot undo local progress, cleared notes or collection on merge', async t => {
  const {dir,add,store} = await library(t);
  await add('book.txt');
  const state = await store.snapshot();
  const file = path.join(dir,'archive.zip');
  Object.assign(state.books[0],{lastRead:300,progress:.1,bookmarks:[{id:'mark',quote:'word',note:'old'}]});
  await store.save(state);
  await store.exportZip(file);
  const local = {progress:.78,position:780,lastRead:200,status:'reading',favorite:true,collection:'Poetry'};
  Object.assign(state.books[0],local);
  state.books[0].bookmarks[0].note = '';
  await store.save(state);
  const result = await store.importZip(file);
  for (const [key,value] of Object.entries(local)) assert.equal(result.books[0][key],value);
  assert.equal(result.books[0].bookmarks[0].note,'');
});

test('restore settings by default on a fresh profile and honor explicit opt-out',async t=>{
  const {store,dir,add} = await library(t);
  await add('book.txt');
  await store.save({...await store.snapshot(),settings:{theme:'sepia',fontSize:26}});
  const file = path.join(dir,'archive.zip');
  await store.exportZip(file);
  const first = await library(t), second = await library(t);
  assert.equal((await first.store.inspectImportZip(file)).empty,true);
  assert.equal((await first.store.importZip(file)).settings.fontSize,26);
  assert.equal((await second.store.importZip(file,{restoreSettings:false})).settings.theme,'dark');
  assert.equal((await second.store.importZip(file,{restoreSettings:true})).settings.theme,'sepia');
});

test('a different document with the same id is skipped and cannot supply rollback bytes',async t=>{
  const {store,dir,root,add} = await library(t);
  const book = await add('local.txt');
  const file = path.join(dir,'other.zip');
  const zip = new JSZip();
  zip.file('library.json',JSON.stringify({books:[{id:book.id,file:'other.txt',name:'other.txt',bookmarks:[{quote:'other'}]}]}));
  zip.file('books/other.txt','another edition');
  await fs.writeFile(file,await zip.generateAsync({type:'nodebuffer'}));
  const result = await store.importZip(file);
  assert.deepEqual(result.skipped,['other.txt']);
  assert.deepEqual(result.books[0].bookmarks,[]);
  await fs.unlink(path.join(root,'books',book.file));
  const before = await store.snapshot();
  await assert.rejects(store.importZip(file),/отката/);
  assert.deepEqual(await store.snapshot(),before);
  assert.deepEqual(await fs.readdir(path.join(root,'books')),[]);
});

test('legacy library without a recorded digest merges an identical book',async t=>{
  const {dir,store,root,add}=await library(t);
  const book=await add('old.txt','text');
  const archive=path.join(dir,'archive.zip');
  await store.exportZip(archive);
  const local=await store.snapshot();
  delete local.books[0].sha256;
  local.books[0].progress=.5;
  local.books[0].favorite=true;
  await fs.writeFile(path.join(root,'library.json'),JSON.stringify(local));
  const result=await store.importZip(archive);
  assert.equal(result.books[0].sha256,book.sha256);
  assert.equal(result.books[0].progress,.5);
  assert.equal(result.books[0].favorite,true);
  assert.deepEqual(result.skipped,[]);
});

test('missing unrelated file aborts import and preserves manifest, book bytes and generation',async t=>{
  const {dir,store,root,add}=await library(t);
  const book=await add('one.txt','one');
  const archive=path.join(dir,'archive.zip');
  await store.exportZip(archive);
  const other=await add('two.txt','two');
  await fs.unlink(path.join(root,'books',other.file));
  const before=await store.snapshot();
  await assert.rejects(store.importZip(archive),/Не найден файл книги/);
  assert.deepEqual(await store.snapshot(),before);
  assert.deepEqual(await fs.readdir(path.join(root,'books')),[book.file]);
});

test('undo survives restart and saves, is excluded from ZIP and restores exact metadata and bytes', async t => {
  const { dir, root, store, add } = await library(t);
  const a = await add('novel.txt', 'original');
  const b = await add('other.txt');
  const snapshot = await store.snapshot();
  Object.assign(snapshot.books[1], { progress:.42, favorite:true, settings:{scrollSpeed:.75},
    bookmarks:[{id:'one',quote:'original',note:'keep me'}], coverDataUrl:'data:image/png;base64,QUJD' });
  await store.save(snapshot);
  const expected = (await store.snapshot()).books[1];
  assert.equal(await store.remove(a.id, 123, true), false);
  const undo = await store.remove(a.id, 0, true);
  assert.equal(await store.remove(a.id, 0, true), false);
  for (const theme of ['light','dark','sepia']) await store.save({generation:0, settings:{theme}});
  const restarted = createStore(root);
  await restarted.init();
  assert.deepEqual((await restarted.snapshot()).undo, undo);
  const pathOut = path.join(dir,'removed.zip');
  await restarted.exportZip(pathOut);
  const zip = await JSZip.loadAsync(await fs.readFile(pathOut));
  assert.equal(zip.file('books/' + a.file),null);
  assert.doesNotMatch(await zip.file('library.json').async('string'), /keep me|novel.txt|undo/);
  assert.equal(await restarted.restoreRemoved(undo.token, 1), false);
  assert.equal(await restarted.restoreRemoved('wrong', 0), false);
  const restored = await restarted.restoreRemoved(undo.token,0);
  assert.deepEqual(restored,{book:expected,index:1});
  assert.equal(await restarted.restoreRemoved(undo.token,0), false);
  assert.deepEqual((await restarted.snapshot()).books.map(x=>x.id), [b.id,a.id]);
  assert.equal((await restarted.readBook(a.id)).bytes.toString(),'original');
  assert.equal(await fs.readFile(path.join(dir,'novel.txt'),'utf8'),'original');
});

test('second deletion replaces undo, adding the removed file restores its ID and import expires tokens', async t => {
  const { store, dir, add } = await library(t);
  const a = await add('first.txt'), b = await add('second.txt');
  const backup = path.join(dir,'books.zip');
  await store.exportZip(backup);
  const first = await store.remove(a.id,0,true);
  await store.remove(b.id,0,true);
  assert.equal(await store.restoreRemoved(first.token,0),false);
  assert.equal((await add('second.txt')).id,b.id);
  assert.equal((await store.snapshot()).undo,null);
  const token = (await store.remove(b.id,0,true)).token;
  await store.importZip(backup);
  assert.equal(await store.restoreRemoved(token,1),false);
  assert.equal(await store.remove(b.id,0,true),false);
});

test('inline covers migrate on write, remain in exports and survive previous-manifest recovery', async t => {
  const { store, root, dir, add } = await library(t);
  await add('cover.txt');
  const pathIn = path.join(root,'library.json');
  const old = JSON.parse(await fs.readFile(pathIn,'utf8'));
  const cover = 'data:image/png;base64,QUJD';
  old.books[0].coverDataUrl = cover;
  await fs.writeFile(pathIn,JSON.stringify(old));
  for (const theme of ['sepia','light','dark']) await store.save({generation:0,settings:{theme}});
  assert.doesNotMatch(await fs.readFile(pathIn,'utf8'), /base64/);
  const zipPath = path.join(dir,'covers.zip');
  await store.exportZip(zipPath);
  const zip = await JSZip.loadAsync(await fs.readFile(zipPath));
  const manifest = JSON.parse(await zip.file('library.json').async('string'));
  assert.equal(manifest.books[0].coverDataUrl,cover);
  assert.equal(manifest.books[0].coverKey,undefined);
  await fs.writeFile(pathIn,'invalid');
  assert.equal((await store.snapshot()).books[0].coverDataUrl,cover);
  const other = createStore(path.join(dir,'other'));
  await other.init();
  await other.importZip(zipPath);
  assert.equal((await other.snapshot()).books[0].coverDataUrl,cover);
});

test('cached position updates keep the previous cover for exactly one backup rotation', async t => {
  const { store, root, add } = await library(t);
  const book = await add('cover-change.txt');
  const save = edit => store.save({generation:0,books:[{...book,...edit}]});
  const old = 'data:image/png;base64,QUJD', next = 'data:image/png;base64,REVG';
  const covers = path.join(root,'covers');
  await save({coverDataUrl:old});
  await save({progress:.1});
  await save({progress:.2});
  await save({progress:.3,coverDataUrl:next});
  const prior = JSON.parse(await fs.readFile(path.join(root,'library.json.bak'),'utf8')).books[0];
  assert.equal(prior.progress,.2);
  const oldFile = path.join(covers,prior.coverKey+'.cover');
  assert.equal(await fs.readFile(oldFile,'utf8'),old);
  await save({progress:.4});
  await assert.rejects(fs.access(oldFile),{code:'ENOENT'});
  assert.equal((await store.snapshot()).books[0].coverDataUrl,next);
  await fs.writeFile(path.join(root,'library.json'),'bad');
  const restored = (await store.snapshot()).books[0];
  assert.equal(restored.progress,.3);
  assert.equal(restored.coverDataUrl,next);
});

test('a missing cover can be regenerated and unrelated edits leave it intact', async t => {
  const { store, root, add } = await library(t);
  const title = await add('repair-cover.txt');
  const cover = 'data:image/png;base64,QUJD';
  const save = edits => store.save({generation:0,books:[{...title,...edits}]});
  await save({coverDataUrl:cover});
  const dir = path.join(root,'covers');
  await fs.unlink(path.join(dir,(await fs.readdir(dir))[0]));
  assert.equal((await store.snapshot()).books[0].coverDataUrl,'');
  await save({coverDataUrl:cover});
  const {coverDataUrl, ...edit} = (await store.snapshot()).books[0];
  assert.equal(coverDataUrl,cover);
  await store.save({generation:0,books:[{...edit,position:30}]});
  assert.equal((await store.snapshot()).books[0].coverDataUrl,cover);
});

test('MOBI survives import, a ZIP round trip and reading-state restoration', async t => {
  const {mobiFixture} = await import('../scripts/reading-place-smoke.mjs');
  const bytes = mobiFixture('<h2>Вторая</h2><p>Книга для проверки</p>', {compressed:true});
  const {dir, store, add} = await library(t);
  const book = await add('Проверка.MOBI',bytes);
  assert.equal(book.format, 'mobi');
  const data = await store.snapshot();
  data.books[0].progress = 0.4;
  data.books[0].bookmarks = [{quote:'Книга для проверки', note:'Тест'}];
  await store.save(data);
  const zip = path.join(dir,'library.zip');
  await store.exportZip(zip);
  await store.remove(book.id);
  const restored = await store.importZip(zip);
  assert.equal(restored.books[0].progress,0.4);
  assert.equal(restored.books[0].bookmarks[0].note,'Тест');
  assert.deepEqual((await store.readBook(book.id)).bytes,bytes);
});

test('opening after a cached save rechecks book bytes and a replaced manifest', async t => {
  const {store,root,add} = await library(t);
  const book = await add('open.txt','original');
  await store.save({generation:0,books:[{...book,progress:.1}]});
  assert.equal((await store.readBook(book.id)).bytes.toString(),'original');
  await fs.writeFile(path.join(root,'books',book.file),'changed');
  await assert.rejects(store.readBook(book.id),/Файл книги повреждён/);
  await fs.writeFile(path.join(root,'library.json'),JSON.stringify({books:[]}));
  await assert.rejects(store.readBook(book.id),/Книга не найдена/);
});

test('shared calendar dates still validate each book duration independently',async t=>{
  const {store,root,add} = await library(t);
  await add('one.txt');
  await add('two.txt');
  const data = await store.snapshot();
  data.books[0].readingDays = {'2024-02-29':123,'2026-02-29':15};
  data.books[1].readingDays = {'2024-02-29':-7,'2026-02-29':22,'2024-03-01':86400};
  await fs.writeFile(path.join(root,'library.json'),JSON.stringify(data));
  const { books } = await store.snapshot();
  assert.deepEqual(books[0].readingDays,{'2024-02-29':123});
  assert.deepEqual(books[1].readingDays,{'2024-03-01':86400});
  assert.equal(books[1].readingSeconds,86400);
});

test('a cached position save respects a replaced manifest and preserves its exact recovery copy', async t => {
  const { store, root, add } = await library(t);
  const a = await add('А.txt'), b = await add('Б.txt');
  const save = progress => store.save({generation:0,books:[{...a,progress}]});
  await save(.1);
  await save(.2);
  const file = path.join(root,'library.json');
  const current = JSON.parse(await fs.readFile(file,'utf8'));
  current.books.find(book => book.id === b.id).collection = 'Другая коллекция';
  const changed = JSON.stringify(current);
  await fs.writeFile(file,changed);
  await save(.3);
  assert.equal(await fs.readFile(file + '.bak','utf8'),changed);
  const { books } = await store.snapshot();
  assert.equal(books.find(book => book.id === b.id).collection,'Другая коллекция');
  assert.equal(books.find(book => book.id === a.id).progress,.3);
  await fs.writeFile(file,'broken');
  await store.save({generation:0,books:[],settings:{theme:'light'}});
  assert.equal((await store.snapshot()).books.find(book => book.id === a.id).progress,.2);
});

test('batch deduplication reuses restored books and keeps different formats separate', async t => {
  const { store, dir, add } = await library(t);
  const a = await add('one.txt','same bytes');
  const { generation } = await store.snapshot();
  await store.remove(a.id,generation,true);
  const paths = ['two.txt','three.txt','four.md','five.md'].map(name => path.join(dir,name));
  await Promise.all(paths.map(file => fs.writeFile(file,'same bytes')));
  const { added, newCount, undo } = await store.addFiles(paths);
  assert.equal(newCount,2);
  assert.equal(undo,null);
  assert.equal(added[0].id,a.id);
  assert.equal(added[1].id,a.id);
  assert.notEqual(added[2].id,a.id);
  assert.equal(added[2].id,added[3].id);
  assert.equal((await store.snapshot()).books.length,2);
});

test('reading calendar survives saves and repeated ZIP merge without counting the same day twice',async t=>{
  const { dir,store,add } = await library(t);
  await add('days.txt');
  const snapshot = await store.snapshot();
  Object.assign(snapshot.books[0],{readingSeconds:240,readingDays:{'2026-12-01':90,'2026-12-03':50}});
  await store.save(snapshot);
  const zip = path.join(dir,'days.zip');
  await store.exportZip(zip);
  const local = await store.snapshot();
  Object.assign(local.books[0],{readingSeconds:260,readingDays:{'2026-12-02':100,'2026-12-03':60}});
  await store.save(local);
  await store.importZip(zip);
  await store.importZip(zip);
  const [book] = (await store.snapshot()).books;
  assert.deepEqual(book.readingDays,{'2026-12-01':90,'2026-12-02':100,'2026-12-03':60});
  assert.equal(book.readingSeconds,350);
});

test('ZIP recognises identical files across profiles, combines notes once and supports separate copies', async t=>{
  const a=await library(t), b=await library(t);
  await a.add('source.txt','Same text');
  const local=await b.add('local.txt','Same text');
  const archive=path.join(a.dir,'copy.zip');
  const remote=await a.store.snapshot(), here=await b.store.snapshot();
  remote.books[0].bookmarks=[{id:'one',quote:'Same',note:'From archive'}];
  Object.assign(here.books[0],{progress:.72,collection:'Local',bookmarks:[{id:'two',quote:'text',note:'Local'}]});
  await a.store.save(remote);
  await b.store.save(here);
  await a.store.exportZip(archive);
  assert.equal((await b.store.inspectImportZip(archive)).duplicates,1);
  const merged=await b.store.importZip(archive);
  assert.ok(merged.snapshotPath);
  const again=await b.store.importZip(archive);
  assert.equal(again.books.length,1);
  const [book]=again.books;
  assert.equal(book.id,local.id);
  assert.equal(book.progress,.72);
  assert.equal(book.collection,'Local');
  assert.deepEqual(book.bookmarks.map(mark=>mark.note),['Local','From archive']);
  assert.equal((await b.store.readBook(book.id)).bytes.toString(),'Same text');
  const undo=await b.store.importZip(merged.snapshotPath,{conflictStrategy:'replace'});
  assert.equal(undo.books[0].bookmarks.length,1);
  const separate=await b.store.importZip(archive,{keepCopies:true});
  assert.equal(separate.books.length,2);
  assert.equal((await b.store.importZip(archive)).books.length,2);
});

test('ZIP does not double a reading session when one snapshot has lost calendar dates',async t=>{
  const {dir,store,add}=await library(t);
  await add('same.txt');
  const zip=path.join(dir,'archive.zip');
  const copy=await store.snapshot();
  Object.assign(copy.books[0],{readingSeconds:600,readingDays:{'2026-12-01':600}});
  await store.save(copy);
  await store.exportZip(zip);
  delete copy.books[0].readingDays;
  await store.save(copy);
  assert.equal((await store.inspectImportZip(zip)).mixedDates,true);
  const merged=await store.importZip(zip);
  assert.equal(merged.books[0].readingSeconds,600);
  assert.deepEqual(merged.books[0].readingDays,{'2026-12-01':600});
  assert.equal((await store.importZip(merged.snapshotPath)).books[0].readingSeconds,600);
});

test('manual reading status, page anchors and spans survive a backup round trip',async t=>{
  const {dir,store,add}=await library(t);
  await add('comic.cbz');
  await add('reader.pdf');
  const data=await store.snapshot();
  const comic=data.books.find(b=>b.format==='cbz');
  const pdf=data.books.find(b=>b.format==='pdf');
  Object.assign(comic,{manualUnread:true,status:'unread',cbzAnchor:{page:22,fraction:.4}});
  pdf.bookmarks=[{id:'pages',quote:'Test',page:1,endPage:2,start:120,end:5}];
  await store.save(data);
  const zip=path.join(dir,'reader.zip');
  await store.exportZip(zip);
  const dest=await library(t);
  const {books}=await dest.store.importZip(zip);
  const restored=books.find(b=>b.id===comic.id);
  assert.deepEqual(restored.cbzAnchor,comic.cbzAnchor);
  assert.equal(restored.manualUnread,true);
  assert.equal(books.find(b=>b.id===pdf.id).bookmarks[0].endPage,2);
});
