const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { createStore, chooseRoot } = require('../library-store.cjs');

async function library(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'litora-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'LitoraData'), store = createStore(root);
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
