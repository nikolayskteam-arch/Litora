const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { crc32 } = require('node:zlib');
const JSZip = require('jszip');
const { cleanBook, cleanSettings, SUPPORTED_FORMATS } = require('./storage-utils.cjs');

const MAX_BOOK = 1_500_000_000;
const MAX_ARCHIVE = 2_000_000_000;
const MAX_EXPANDED = 3_000_000_000;
const empty = () => ({ version: 1, books: [], settings: cleanSettings() });

async function atomicWrite(file, write) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    await write(temp);
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

function parseState(parsed) {
  if (!Array.isArray(parsed?.books)) throw new Error('В library.json отсутствует список книг');
  const ids = new Set();
  const books = parsed.books.map(entry => {
    const book = cleanBook(entry);
    if (!book || !entry.file || book.file !== entry.file || ids.has(book.id)) {
      throw new Error('Некорректная или повторяющаяся запись книги в library.json');
    }
    ids.add(book.id);
    return book;
  });
  return { version: 1, books, settings: cleanSettings(parsed.settings) };
}

async function exists(file) {
  try { await fs.access(file); return true; }
  catch (err) { if (err.code === 'ENOENT') return false; throw err; }
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function chooseRoot(portableDir, userDataRoot) {
  if (!portableDir) return userDataRoot;
  const preferred = path.join(portableDir, 'LitoraData');
  if (path.resolve(preferred) === path.resolve(userDataRoot)) return userDataRoot;
  try {
    await fs.mkdir(preferred, { recursive: true });
    const probe = await fs.mkdtemp(path.join(preferred, '.write-'));
    await fs.rmdir(probe);
  } catch { return userDataRoot; }
  // An existing backup or books directory belongs to this portable library.
  if ((await fs.readdir(preferred)).length) return preferred;
  if (!await exists(path.join(userDataRoot, 'library.json')) &&
      !await exists(path.join(userDataRoot, 'library.json.bak'))) return preferred;
  let stage;
  try {
    stage = await fs.mkdtemp(path.join(portableDir, '.litora-migrate-'));
    await fs.cp(userDataRoot, stage, { recursive: true });
    await fs.rmdir(preferred); // Only replace an empty destination.
    await fs.rename(stage, preferred);
    return preferred;
  } catch (err) {
    console.warn('Не удалось перенести библиотеку. Используется AppData.', err);
    return userDataRoot;
  } finally {
    if (stage) await fs.rm(stage, { recursive: true, force: true });
  }
}

function checkedBytes(limit, hash, entry) {
  let total = 0, checksum = 0;
  return new Transform({
    transform(chunk, _encoding, done) {
      total += chunk.length;
      if (total > limit) return done(new Error('Превышен допустимый размер файла'));
      hash?.update(chunk);
      if (entry) checksum = crc32(chunk, checksum);
      done(null, chunk);
    },
    flush(done) {
      if (entry && (checksum !== (entry._data.crc32 >>> 0) || total !== (entry._data.uncompressedSize ?? 0))) {
        return done(new Error('Повреждён файл резервной копии: ' + entry.name));
      }
      done();
    }
  });
}

function createStore(root) {
  const booksDir = path.join(root, 'books');
  const file = path.join(root, 'library.json');
  const backup = file + '.bak';
  let queue = Promise.resolve();
  let generation = 0;

  async function read() {
    try { return parseState(JSON.parse(await fs.readFile(file, 'utf8'))); }
    catch (primary) {
      if (primary.code && primary.code !== 'ENOENT') throw primary;
      try {
        const raw = await fs.readFile(backup, 'utf8');
        const restored = parseState(JSON.parse(raw));
        await atomicWrite(file, temp => fs.writeFile(temp, raw));
        return restored;
      } catch (err) {
        if (primary.code === 'ENOENT' && err.code === 'ENOENT') return empty();
        throw new Error('Не удалось прочитать библиотеку. Проверьте файлы ' + file + ' и library.json.bak', { cause: err });
      }
    }
  }

  async function write(state) {
    const next = JSON.stringify(state, null, 2);
    const previous = await fs.readFile(file, 'utf8').catch(err => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    if (previous === next) return;
    let expired = [];
    if (previous !== null) {
      // A replaced book remains available to the previous-state backup until rotation.
      let older;
      try { older = JSON.parse(await fs.readFile(backup, 'utf8')); } catch {}
      const used = new Set([...state.books, ...JSON.parse(previous).books].map(b => b.file.toLowerCase()));
      expired = (Array.isArray(older?.books) ? older.books : [])
        .map(b => b?.file).filter(name => typeof name === 'string' &&
          /^[0-9a-f-]{36}\.[a-z0-9]+$/i.test(name) && !used.has(name.toLowerCase()));
      await atomicWrite(backup, temp => fs.writeFile(temp, previous));
    }
    await atomicWrite(file, temp => fs.writeFile(temp, next));
    for (const name of expired) {
      await fs.rm(path.join(booksDir, name), { force: true }).catch(err => console.warn('Очистка старого файла', err));
    }
  }

  async function addFiles(sources) {
    const state = await read(), added = [], created = [];
    let newCount = 0;
    try {
      for (const source of sources) {
        const stat = await fs.stat(source);
        const name = path.basename(source);
        const suffix = path.extname(name);
        const format = suffix.slice(1).toLowerCase();
        if (!stat.isFile() || !SUPPORTED_FORMATS.has(format)) continue;
        if (stat.size > MAX_BOOK) throw new Error('Файл слишком большой: ' + name);
        const id = crypto.randomUUID(), fileName = id + '.' + format;
        const dest = path.join(booksDir, fileName);
        const hash = crypto.createHash('sha256');
        created.push(dest);
        await pipeline(createReadStream(source), checkedBytes(MAX_BOOK, hash), createWriteStream(dest, { flags: 'wx' }));
        const sha256 = hash.digest('hex');
        let book = state.books.find(b => b.sha256 === sha256);
        if (book) {
          const existing = path.join(booksDir, book.file);
          const existingIsValid = await exists(existing) && await sha256File(existing) === sha256;
          if (existingIsValid) await fs.unlink(dest);
          else book.file = fileName;
        } else {
          book = cleanBook({ id, name, file: fileName, format, title: path.basename(name, suffix), sha256 });
          state.books.unshift(book);
          newCount++;
        }
        added.push(book);
      }
      if (added.length) await write(state);
      return { added, newCount };
    } catch (err) {
      await Promise.all(created.map(p => fs.rm(p, { force: true })));
      throw err;
    }
  }

  async function exportZip(destination) {
    const relative = path.relative(root, path.resolve(destination));
    if ([file, backup].some(p => path.relative(p, destination) === '') ||
        relative.split(path.sep)[0]?.toLowerCase() === 'books') {
      throw new Error('Выберите путь вне рабочих файлов библиотеки');
    }
    const state = await read(), zip = new JSZip();
    const manifest = JSON.stringify(state, null, 2);
    let total = Buffer.byteLength(manifest);
    if (total > 256 * 1024 * 1024) throw new Error('Список книг слишком большой для резервной копии');
    // Open each source when JSZip consumes it, even for large libraries.
    for (const book of state.books) {
      const source = path.join(booksDir, book.file);
      if (!await exists(source)) throw new Error('Не найден файл книги: ' + book.name);
      const { size } = await fs.stat(source);
      total += size;
      if (size > MAX_BOOK || total > MAX_EXPANDED) throw new Error('Библиотека превышает допустимый размер резервной копии');
      const data = Readable.from((async function* () {
        const hash = crypto.createHash('sha256');
        for await (const chunk of createReadStream(source)) {
          hash.update(chunk);
          yield chunk;
        }
        if (book.sha256 && hash.digest('hex') !== book.sha256) {
          throw new Error('Файл книги повреждён: ' + book.name);
        }
      })());
      zip.file('books/' + book.file, data);
    }
    zip.file('library.json', manifest);
    await atomicWrite(destination, temp => pipeline(
      zip.generateNodeStream({ streamFiles: true, compression: 'DEFLATE' }), checkedBytes(MAX_ARCHIVE), createWriteStream(temp)
    ));
    return true;
  }

  async function importZip(source) {
    if ((await fs.stat(source)).size > MAX_ARCHIVE) throw new Error('Резервная копия слишком большая (лимит 2 ГБ)');
    const zip = await JSZip.loadAsync(await fs.readFile(source));
    let total = 0;
    for (const entry of Object.values(zip.files)) {
      if (entry.dir) continue;
      const size = entry._data.uncompressedSize ?? 0;
      total += size;
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BOOK || total > MAX_EXPANDED) {
        throw new Error('Резервная копия превышает допустимый размер распаковки');
      }
    }
    const manifest = zip.file('library.json');
    if (!manifest) throw new Error('В архиве отсутствует library.json');
    const chunks = [];
    const manifestLimit = Math.min(manifest._data.uncompressedSize ?? 0, 256 * 1024 * 1024);
    await pipeline(manifest.nodeStream(), checkedBytes(manifestLimit, null, manifest), async source => {
      for await (const chunk of source) chunks.push(chunk);
    });
    const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const incoming = parseState(raw);
    const current = await read();
    const merged = new Map(current.books.map(b => [b.id, b]));
    const created = [];
    try {
      for (const book of incoming.books) {
        const entry = zip.file('books/' + book.file);
        if (!entry) throw new Error('В резервной копии отсутствует книга: ' + book.name);
        // Keep old bytes intact until the new manifest has committed.
        const newName = crypto.randomUUID() + '.' + book.format;
        const destination = path.join(booksDir, newName);
        const hash = crypto.createHash('sha256');
        created.push(destination);
        await pipeline(entry.nodeStream(), checkedBytes(entry._data.uncompressedSize ?? 0, hash, entry), createWriteStream(destination, { flags: 'wx' }));
        const digest = hash.digest('hex');
        if (book.sha256 && book.sha256.toLowerCase() !== digest) throw new Error('Контрольная сумма книги не совпала: ' + book.name);
        book.sha256 = digest;
        const old = merged.get(book.id);
        // Verify local bytes as well: restoring a backup must repair damaged books.
        let same = false;
        if (old?.sha256 === digest && await exists(path.join(booksDir, old.file))) {
          const localHash = crypto.createHash('sha256');
          for await (const chunk of createReadStream(path.join(booksDir, old.file))) localHash.update(chunk);
          same = localHash.digest('hex') === digest;
        }
        if (same) await fs.unlink(destination);
        book.file = same ? old.file : newName;
        merged.set(book.id, book);
      }
      const state = { version: 1, books: [...merged.values()], settings: cleanSettings({ ...current.settings, ...raw.settings }) };
      await write(state);
      generation++;
      return { ...state, generation };
    } catch (err) {
      await Promise.all(created.map(p => fs.rm(p, { force: true })));
      throw err;
    }
  }

  const operations = {
    async init() {
      await fs.mkdir(booksDir, { recursive: true });
      const state = await read();
      if (!await exists(file)) await write(state);
    },
    async snapshot() { return { ...(await read()), generation }; },
    async save(payload) {
      if (payload?.generation !== generation) return false;
      const state = await read();
      const edits = new Map((payload.books || []).map(b => [b.id, b]));
      state.books = state.books.map(b => {
        const edit = edits.get(b.id);
        return edit ? cleanBook({ ...edit, id: b.id, file: b.file, name: b.name, format: b.format, sha256: b.sha256 }) : b;
      });
      state.settings = cleanSettings({ ...state.settings, ...payload.settings });
      await write(state);
      return true;
    },
    addFiles, exportZip, importZip,
    async readBook(id) {
      const book = (await read()).books.find(b => b.id === id);
      if (!book) throw new Error('Книга не найдена в библиотеке');
      const bytes = await fs.readFile(path.join(booksDir, book.file));
      if (book.sha256 && crypto.createHash('sha256').update(bytes).digest('hex') !== book.sha256) {
        throw new Error('Файл книги повреждён: ' + book.name);
      }
      return { name: book.name, format: book.format, bytes };
    },
    async remove(id) {
      const state = await read();
      const book = state.books.find(b => b.id === id);
      if (!book) return false;
      state.books = state.books.filter(b => b.id !== id);
      await write(state);
      // write() retains bytes referenced by .bak until that snapshot rotates.
      return true;
    }
  };
  return Object.fromEntries(Object.entries(operations).map(([name, fn]) => [name, (...args) => {
    const result = queue.then(() => fn(...args));
    queue = result.catch(() => {});
    return result;
  }]));
}
module.exports = { createStore, chooseRoot };
