const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { crc32 } = require('node:zlib');
const JSZip = require('jszip');
const { safeCoverDataUrl, cleanBook, cleanSettings, SUPPORTED_FORMATS } = require('./storage-utils.cjs');

const MAX_BOOK = 1_500_000_000;
const MAX_ARCHIVE = 2_000_000_000;
const MAX_EXPANDED = 3_000_000_000;
const MAX_BOOKMARKS = 5000;
const MAX_BOOKMARK_QUOTE = 12000;
const MAX_BOOKMARK_NOTE = 8000;
const empty = () => ({ version: 1, books: [], settings: cleanSettings() });

async function atomicWrite(file, write) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    await write(temp);
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force:true }).catch(() => {});
    throw error;
  }
}

function parseState(parsed, local = false) {
  if (!Array.isArray(parsed?.books)) throw new Error('В library.json отсутствует список книг');
  const ids = new Set(), validDates = new Set();
  const books = parsed.books.map(entry => {
    if (entry?.sha256 != null && entry.sha256 !== '' &&
        (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256))) {
      throw new Error('Некорректная контрольная сумма книги в library.json');
    }
    const book = cleanBook(entry,validDates);
    if (!book || !entry.file || book.file !== entry.file || ids.has(book.id)) {
      throw new Error('Некорректная или повторяющаяся запись книги в library.json');
    }
    if (local && typeof entry.coverKey === 'string' && /^[a-f0-9]{64}$/.test(entry.coverKey)) book.coverKey = entry.coverKey;
    ids.add(book.id);
    book.sha256 = book.sha256.toLowerCase();
    return book;
  });
  const state = { version:1, books, settings:cleanSettings(parsed.settings) };
  // Only local snapshots can reference a removed file. ZIP imports never do.
  if (local && parsed.undo?.book && !ids.has(parsed.undo.book.id)) {
    const [book] = parseState({ books:[parsed.undo.book] }, true).books;
    state.undo = { book, index:Math.max(0, Math.trunc(parsed.undo.index) || 0), token:parsed.undo.token };
  }
  return state;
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

function createStore(root, options = {}) {
  const maxExpanded = Number.isSafeInteger(options.maxExpanded) && options.maxExpanded >= 0
    ? options.maxExpanded : MAX_EXPANDED;
  const booksDir = path.join(root, 'books');
  const file = path.join(root, 'library.json');
  const backup = file + '.bak';
  let queue = Promise.resolve();
  let generation = 0;
  const missingCovers = new Set();

  const coverDir = path.join(root, 'covers');
  const coverFile = key => path.join(coverDir, key + '.cover');
  const digest = data => crypto.createHash('sha256').update(data).digest('hex');
  const records = state => [...(Array.isArray(state?.books) ? state.books : []),
    ...(state?.undo?.book ? [state.undo.book] : [])];

  async function packCover(book) {
    if (!book.coverDataUrl) return book;
    const coverKey = digest(book.coverDataUrl);
    if (book.coverKey !== coverKey) {
      // Write the immutable asset before publishing the new manifest. Retain
      // inline data if this portable drive cannot create its cache directory.
      try {
        await fs.mkdir(coverDir, { recursive:true });
        await atomicWrite(coverFile(coverKey), temp => fs.writeFile(temp, book.coverDataUrl));
        missingCovers.delete(coverKey);
      } catch { return book; }
    }
    return { ...book, coverDataUrl:'', coverKey };
  }

  async function expandCover({ coverKey, ...book }) {
    if (!coverKey || book.coverDataUrl) return book;
    try {
      const data = await fs.readFile(coverFile(coverKey), 'utf8');
      if (digest(data) === coverKey) book.coverDataUrl = safeCoverDataUrl(data);
    } catch { /* Missing cache entries are regenerated when the book opens. */ }
    if (!book.coverDataUrl) missingCovers.add(coverKey);
    return book;
  }

  async function publicState({ books, settings }) {
    const expanded = [];
    for (let i = 0; i < books.length; i += 32) {
      expanded.push(...await Promise.all(books.slice(i, i + 32).map(expandCover)));
    }
    return { version:1, books:expanded, settings };
  }

  // readBook() only reads fields and save() replaces edited records instead
  // of mutating them. Always compare the actual file, including on portable drives
  // where timestamps alone may miss a replacement or a damaged manifest.
  let lastSave;
  async function readManifest(allowReuse = false) {
    try {
      const raw = await fs.readFile(file, 'utf8');
      if (allowReuse && lastSave?.raw === raw) return lastSave;
      return { raw, state:parseState(JSON.parse(raw), true) };
    }
    catch (primary) {
      if (primary.code && primary.code !== 'ENOENT') throw primary;
      try {
        const raw = await fs.readFile(backup, 'utf8');
        const restored = parseState(JSON.parse(raw), true);
        await atomicWrite(file, temp => fs.writeFile(temp, raw));
        return { raw, state:restored };
      } catch (err) {
        if (primary.code === 'ENOENT' && err.code === 'ENOENT') return { raw:null, state:empty() };
        throw new Error('Не удалось прочитать библиотеку. Проверьте файлы ' + file + ' и library.json.bak', { cause: err });
      }
    }
  }

  async function read() {
    return (await readManifest()).state;
  }

  async function write(state, base) {
    const packed = { ...state, books:[] };
    for (const book of state.books) packed.books.push(book.coverDataUrl ? await packCover(book) : book);
    if (state.undo) packed.undo = { ...state.undo, book:await packCover(state.undo.book) };
    const next = JSON.stringify(packed, null, 2);
    const previous = base ? base.raw : await fs.readFile(file, 'utf8').catch(err => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    if (previous === next) return;
    let expired = [], retiredCovers = [];
    // When the previous save only changed metadata, all files in its backup
    // are still referenced by the verified primary manifest. Nothing can
    // expire on this rotation, even if a cover changes in the new edit.
    const sameAssets = base && base === lastSave && base.sameAssets;
    lastSave = null;
    if (previous !== null && !sameAssets) {
      // A replaced book remains available to the previous-state backup until rotation.
      let older;
      try { older = JSON.parse(await fs.readFile(backup, 'utf8')); } catch {}
      const referenced = [...records(packed), ...records(base?.state ?? JSON.parse(previous))];
      const used = new Set(referenced.map(b => b.file.toLowerCase()));
      const covers = new Set(referenced.map(b => b.coverKey));
      retiredCovers = records(older).map(b => b?.coverKey)
        .filter(key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) && !covers.has(key));
      expired = records(older)
        .map(b => b?.file).filter(name => typeof name === 'string' &&
          /^[0-9a-f-]{36}\.[a-z0-9]+$/i.test(name) && !used.has(name.toLowerCase()));
    }
    if (previous !== null) await atomicWrite(backup, temp => fs.writeFile(temp, previous));
    await atomicWrite(file, temp => fs.writeFile(temp, next));
    // Keep at most one normal-sized manifest, never a large inline cover archive.
    if (base && next.length <= 4_000_000) {
      // Only save() supplies a base. It cannot change membership, filenames
      // or the undo entry, but it can replace an existing cover.
      lastSave = { raw:next, state:packed, sameAssets:
        packed.books.every((book,i)=>book.coverKey === base.state.books[i].coverKey) &&
        packed.undo?.book.coverKey === base.state.undo?.book.coverKey };
    }
    for (const key of retiredCovers) await fs.rm(coverFile(key), { force:true }).catch(() => {});
    for (const name of expired) {
      await fs.rm(path.join(booksDir, name), { force: true }).catch(err => console.warn('Очистка старого файла', err));
    }
  }

  async function addFiles(sources) {
    const state = await read(), added = [], created = [];
    const byContent = new Map();
    for (const book of state.books) {
      const key = book.format + ':' + book.sha256;
      if (book.sha256 && !byContent.has(key)) byContent.set(key, book);
    }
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
        const key = format + ':' + sha256;
        let book = byContent.get(key);
        if (!book && state.undo?.book.sha256 === sha256 && state.undo.book.format === format) {
          book = state.undo.book;
          state.books.splice(state.undo.index, 0, book);
          delete state.undo;
          newCount++;
        }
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
        byContent.set(key, book);
        added.push(await expandCover(book));
      }
      if (added.length) await write(state);
      return { added, newCount, undo:undoInfo(state) };
    } catch (err) {
      await Promise.all(created.map(p => fs.rm(p, { force: true })));
      throw err;
    }
  }

  async function exportZip(destination) {
    return writeArchive(destination, await read());
  }

  async function writeArchive(destination, state) {
    const relative = path.relative(root, path.resolve(destination));
    if ([file, backup].some(p => path.relative(p, destination) === '') ||
        ['books','covers'].includes(relative.split(path.sep)[0]?.toLowerCase())) {
      throw new Error('Выберите путь вне рабочих файлов библиотеки');
    }
    const zip = new JSZip();
    const manifest = JSON.stringify(await publicState(state), null, 2);
    let total = Buffer.byteLength(manifest);
    if (total > 256 * 1024 * 1024) throw new Error('Список книг слишком большой для резервной копии');
    // Open each source when JSZip consumes it, even for large libraries.
    for (const book of state.books) {
      const source = path.join(booksDir, book.file);
      if (!await exists(source)) throw new Error('Не найден файл книги: ' + book.name);
      const { size } = await fs.stat(source);
      total += size;
      if (size > MAX_BOOK || total > maxExpanded) throw new Error('Библиотека превышает допустимый размер резервной копии');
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

  async function loadImportArchive(source) {
    if ((await fs.stat(source)).size > MAX_ARCHIVE) throw new Error('Резервная копия слишком большая (лимит 2 ГБ)');
    const zip = await JSZip.loadAsync(await fs.readFile(source));
    let total = 0;
    for (const entry of Object.values(zip.files)) {
      if (entry.dir) continue;
      const size = entry._data.uncompressedSize ?? 0;
      total += size;
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BOOK || total > maxExpanded) {
        throw new Error('Резервная копия превышает допустимый размер распаковки');
      }
    }
    const manifest = zip.file('library.json');
    if (!manifest) throw new Error('В архиве отсутствует library.json');
    const chunks = [];
    const manifestLimit = Math.min(manifest._data.uncompressedSize ?? 0, 256 * 1024 * 1024);
    await pipeline(manifest.nodeStream(), checkedBytes(manifestLimit, null, manifest), async sourceStream => {
      for await (const chunk of sourceStream) chunks.push(chunk);
    });
    const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const incoming = parseState(raw);
    for (const book of incoming.books) {
      if (!zip.file('books/' + book.file)) throw new Error('В резервной копии отсутствует книга: ' + book.name);
    }
    return { zip, raw, incoming };
  }

  // Only match unambiguous pairs from different libraries. Existing IDs
  // always take precedence, even if a different edition has the same ID.
  function importMatches(current, incoming) {
    const local = new Map(current.books.map(b => [b.id,b]));
    const incomingIds = new Set(incoming.books.map(b => b.id));
    const key = b => b.format + ':' + b.sha256;
    const byContent = new Map(), repeated = new Set(), seen = new Set();
    for (const book of current.books) {
      if (!book.sha256) continue;
      const k = key(book);
      if (byContent.has(k)) repeated.add(k);
      byContent.set(k,book);
    }
    for (const book of incoming.books) {
      const k = key(book);
      if (seen.has(k)) repeated.add(k);
      seen.add(k);
    }
    const conflicts = [], copies = new Map();
    let mixedDates = false;
    for (const book of incoming.books) {
      let other = local.get(book.id);
      if (other) conflicts.push(book.name);
      else {
        const k = key(book);
        other = byContent.get(k);
        if (!other || repeated.has(k) || incomingIds.has(other.id)) continue;
        copies.set(book.id,other.id);
      }
      if (book.readingSeconds && other.readingSeconds &&
          hasDates(book) !== hasDates(other)) mixedDates = true;
    }
    return {conflicts,copies,mixedDates};
  }
  function hasDates(book) {
    return Object.keys(book.readingDays || {}).length > 0;
  }
  async function inspectImportZip(source) {
    const { incoming } = await loadImportArchive(source);
    const current = await read();
    const { conflicts,copies,mixedDates } = importMatches(current,incoming);
    return { books:incoming.books.length, conflicts, duplicates:copies.size, mixedDates,
      empty:current.books.length === 0 };
  }

  function mergeImportedBook(local, incoming) {
    // lastRead cannot tell us when a note, collection or favorite was edited.
    const marks = new Map((local.bookmarks || []).map(mark => [mark.id, mark]));
    for (const mark of incoming.bookmarks || []) {
      if (!marks.has(mark.id)) marks.set(mark.id, mark);
    }
    // Importing the same snapshot twice must not double the recorded time.
    const readingDays = { ...local.readingDays };
    const sum = days => Object.values(days || {}).reduce((a,b)=>a+b,0);
    const undated = book => book.readingSeconds - sum(book.readingDays);
    for (const [key,time] of Object.entries(incoming.readingDays || {})) {
      readingDays[key] = Math.max(readingDays[key] || 0,time);
    }
    return {
      ...local,
      bookmarks: [...marks.values()],
      readingDays,
      // A legacy copy may be the very same session without its dates.
      // Keep at least both original totals, but do not add them together.
      readingSeconds: hasDates(local) && hasDates(incoming)
        ? sum(readingDays) + Math.max(undated(local),undated(incoming))
        : Math.max(local.readingSeconds,incoming.readingSeconds)
    };
  }

  async function preImportSnapshot(current, repaired) {
    const snapshotsDir = path.join(root, 'backups');
    await fs.mkdir(snapshotsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const destination = path.join(snapshotsDir, `Litora-pre-import-${stamp}-${crypto.randomUUID().slice(0, 8)}.zip`);
    // For repaired entries use verified bytes with the original metadata.
    // Always check every other file too. An incomplete rollback must abort import.
    const books = current.books.map(book => repaired.get(book.id) || book);
    await writeArchive(destination, { ...current, books });
    return destination;
  }

  async function importZip(source, options = {}) {
    const conflictStrategy = options?.conflictStrategy === 'replace' ? 'replace' : 'merge';
    const { zip, raw, incoming } = await loadImportArchive(source);
    const current = await read();
    const { conflicts,copies } = importMatches(current,incoming);
    const combineCopies = conflictStrategy === 'merge' && !options.keepCopies && copies.size > 0;
    const restoreSettings = options.restoreSettings ?? (current.books.length === 0 || conflictStrategy === 'replace');
    const repaired = new Map();
    const skipped = [];
    const merged = new Map(current.books.map(book => [book.id, book]));
    const created = [];
    let extractedTotal = 0;
    try {
      for (const incomingBook of incoming.books) {
        const book = { ...incomingBook };
        const entry = zip.file('books/' + book.file);
        const entrySize = entry._data.uncompressedSize ?? 0;
        extractedTotal += entrySize;
        if (!Number.isSafeInteger(entrySize) || entrySize < 0 || entrySize > MAX_BOOK || extractedTotal > maxExpanded) {
          throw new Error('Резервная копия превышает допустимый суммарный размер распаковки');
        }
        const newName = crypto.randomUUID() + '.' + book.format;
        const destination = path.join(booksDir, newName);
        const hash = crypto.createHash('sha256');
        created.push(destination);
        await pipeline(entry.nodeStream(), checkedBytes(entrySize, hash, entry), createWriteStream(destination, { flags: 'wx' }));
        const digest = hash.digest('hex');
        if (book.sha256 && book.sha256.toLowerCase() !== digest) throw new Error('Контрольная сумма книги не совпала: ' + book.name);
        book.sha256 = digest;

        // The extracted digest was verified above. Reuse the local ID and
        // run the same on-disk verification and repair as an ordinary merge.
        if (combineCopies && copies.has(book.id)) book.id = copies.get(book.id);
        const old = merged.get(book.id);
        book.file = newName;
        if (!old) {
          merged.set(book.id, book);
          continue;
        }
        const localPath = path.join(booksDir, old.file);
        const localDigest = await exists(localPath) ? await sha256File(localPath) : '';
        const expected = old.sha256 || localDigest;
        const sameContent = expected === digest && old.format === book.format;
        const intact = localDigest && localDigest === expected;
        if (!intact) {
          if (!sameContent) {
            throw new Error('Нельзя восстановить исходный файл для безопасного отката: ' + old.name);
          }
          repaired.set(old.id, { ...old, file: newName, sha256: digest });
        }
        if (conflictStrategy === 'replace') {
          merged.set(book.id, book);
          continue;
        }
        if (intact) await fs.unlink(destination);
        if (!sameContent) {
          // A reused ID is not proof that quotes refer to this document.
          skipped.push(book.name);
          continue;
        }
        const local = repaired.get(old.id) || { ...old, sha256: digest };
        merged.set(book.id, mergeImportedBook(local, book));
      }

      const state = {
        version: 1,
        books: [...merged.values()],
        settings: restoreSettings ? cleanSettings(raw.settings) : current.settings
      };
      const snapshotPath = conflicts.length || combineCopies || (restoreSettings && current.books.length)
        ? await preImportSnapshot(current, repaired) : null;
      await write(state);
      generation++;
      return { ...await publicState(state), generation, conflicts: conflicts.length, snapshotPath, skipped };
    } catch (err) {
      await Promise.all(created.map(p => fs.rm(p, { force: true })));
      throw err;
    }
  }
  function undoInfo(state) {
    const undo = state.undo;
    return undo ? { token:undo.token, title:undo.book.title || undo.book.name } : null;
  }

  const operations = {
    async init() {
      await fs.mkdir(booksDir, { recursive: true });
      const state = await read();
      if (!await exists(file)) await write(state);
    },
    async snapshot() {
      const state = await read();
      return { ...await publicState(state), generation, undo:undoInfo(state) };
    },
    async save(payload) {
      if (payload?.generation !== generation) return false;
      const base = await readManifest(true);
      const state = { ...base.state };
      const edits = new Map((payload.books || []).map(b => [b.id, b]));
      state.books = state.books.map(b => {
        const edit = edits.get(b.id);
        if (!edit) return b;
        const cleaned = cleanBook({ ...edit, id: b.id, file: b.file, name: b.name, format: b.format, sha256: b.sha256 });
        if (!cleaned) throw new Error('Некорректные данные книги');
        if (b.coverKey && (!cleaned.coverDataUrl || (!missingCovers.has(b.coverKey) && digest(cleaned.coverDataUrl) === b.coverKey))) {
          cleaned.coverKey = b.coverKey;
          cleaned.coverDataUrl = '';
        } else if (edit.coverDataUrl === undefined) cleaned.coverDataUrl = b.coverDataUrl;
        const previousBookmarks = new Map((b.bookmarks || []).map(mark => [mark.id, mark]));
        if (cleaned.bookmarks.length > MAX_BOOKMARKS &&
            cleaned.bookmarks.some(mark => !previousBookmarks.has(mark.id))) {
          throw new Error(`Лимит закладок — ${MAX_BOOKMARKS}. Удалите старую закладку перед добавлением новой.`);
        }
        for (const mark of cleaned.bookmarks) {
          const previous = previousBookmarks.get(mark.id);
          if (mark.quote.length > MAX_BOOKMARK_QUOTE && mark.quote !== previous?.quote) {
            throw new Error(`Цитата не может быть длиннее ${MAX_BOOKMARK_QUOTE} символов.`);
          }
          if (mark.note.length > MAX_BOOKMARK_NOTE && mark.note !== previous?.note) {
            throw new Error(`Заметка не может быть длиннее ${MAX_BOOKMARK_NOTE} символов.`);
          }
        }
        return cleaned;
      });
      state.settings = cleanSettings({ ...state.settings, ...payload.settings });
      await write(state, base);
      return true;
    },
    addFiles, exportZip, inspectImportZip, importZip,
    async readBook(id) {
      const { state } = await readManifest(true);
      const book = state.books.find(b => b.id === id);
      if (!book) throw new Error('Книга не найдена в библиотеке');
      const bytes = await fs.readFile(path.join(booksDir, book.file));
      if (book.sha256 && crypto.createHash('sha256').update(bytes).digest('hex') !== book.sha256) {
        throw new Error('Файл книги повреждён: ' + book.name);
      }
      return { name: book.name, format: book.format, bytes };
    },
    async remove(id, expectedGeneration, remember = false) {
      if (expectedGeneration !== undefined && expectedGeneration !== generation) return false;
      const state = await read();
      const index = state.books.findIndex(b => b.id === id);
      if (index < 0) return false;
      const [book] = state.books.splice(index, 1);
      if (remember) state.undo = { book, index, token:crypto.randomUUID() };
      else delete state.undo;
      await write(state);
      return remember ? undoInfo(state) : true;
    },
    async restoreRemoved(token, expectedGeneration) {
      if (generation !== expectedGeneration || typeof token !== 'string') return false;
      const state = await read();
      if (state.undo?.token !== token) return false;
      const { book, index } = state.undo;
      if (state.books.some(b => b.id === book.id)) return false;
      state.books.splice(index, 0, book);
      delete state.undo;
      await write(state);
      return { book:await expandCover(book), index };
    }
  };
  return Object.fromEntries(Object.entries(operations).map(([name, fn]) => [name, (...args) => {
    const result = queue.then(() => fn(...args));
    queue = result.catch(() => {});
    return result;
  }]));
}
module.exports = { createStore, chooseRoot };
