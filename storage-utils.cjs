const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'dark',
  fontFamily: 'Georgia',
  fontSize: 19,
  lineHeight: 1.8,
  textWidth: 820,
  readingMode: 'continuous',
  scrollSpeed: 1,
  smoothScrolling: true,
  motion: 'standard',
  immersion: false,
  autoScrollSpeed: 60
});
const SUPPORTED_FORMATS = new Set(['epub','fb2','mobi','txt','pdf','cbz','docx','rtf','md','markdown','html','htm']);

function finiteNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}
function cleanSettings(input = {}) {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    theme: ['dark','light','sepia'].includes(value.theme) ? value.theme : DEFAULT_SETTINGS.theme,
    fontFamily: ['Georgia','Arial','Verdana','system-ui','Literata'].includes(value.fontFamily) ? value.fontFamily : DEFAULT_SETTINGS.fontFamily,
    fontSize: finiteNumber(value.fontSize, DEFAULT_SETTINGS.fontSize, 14, 34),
    lineHeight: finiteNumber(value.lineHeight, DEFAULT_SETTINGS.lineHeight, 1.2, 2.4),
    textWidth: finiteNumber(value.textWidth, DEFAULT_SETTINGS.textWidth, 520, 1200),
    readingMode: value.readingMode === 'pages' ? 'pages' : 'continuous',
    scrollSpeed: [0.75, 1, 1.5, 2].includes(Number(value.scrollSpeed)) ? Number(value.scrollSpeed) : DEFAULT_SETTINGS.scrollSpeed,
    smoothScrolling: typeof value.smoothScrolling === 'boolean' ? value.smoothScrolling : DEFAULT_SETTINGS.smoothScrolling,
    motion: ['off','minimal','standard','expressive'].includes(value.motion) ? value.motion : DEFAULT_SETTINGS.motion,
    immersion: value.immersion === true,
    autoScrollSpeed: finiteNumber(value.autoScrollSpeed, DEFAULT_SETTINGS.autoScrollSpeed, 20, 240)
  };
}
function cleanBookSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const normalized = cleanSettings(input);
  const partial = {};
  for (const key of ['theme','fontFamily','fontSize','lineHeight','textWidth','readingMode','scrollSpeed','smoothScrolling','autoScrollSpeed']) {
    if (Object.prototype.hasOwnProperty.call(input, key)) partial[key] = normalized[key];
  }
  return Object.keys(partial).length ? partial : null;
}
function safeId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(value);
}
function safeFileName(value) {
  let name = path.basename(String(value || 'book.bin'))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[ .]+$/g, '')
    .slice(0, 180);
  if (!name || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) {
    name = `book-${crypto.randomUUID()}.bin`;
  }
  return name;
}
function safeCoverDataUrl(value) {
  if (typeof value !== 'string' || value.length > 2_000_000) return '';
  return /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+=*$/i.test(value) ? value : '';
}
function cleanReadingDays(value,validDates) {
  const days = {};
  let total = 0;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {days,total};
  for (const key of Object.keys(value)) {
    const seconds = value[key];
    if (!Number.isSafeInteger(seconds) || seconds <= 0) continue;
    // Validate a shared date once per manifest. Durations remain per book.
    if (!validDates?.has(key)) {
      if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(key)) continue;
      const date = new Date(key+'T00:00:00Z');
      if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(key)) continue;
      validDates?.add(key);
    }
    days[key] = Math.min(seconds,25*3600);
    total += days[key];
  }
  return {days,total};
}

function cleanBook(book,validDates) {
  if (!book || typeof book !== 'object' || !safeId(book.id)) return null;
  const file = safeFileName(book.file);
  const {days:readingDays,total} = cleanReadingDays(book.readingDays,validDates);
  const format = String(book.format || path.extname(file).slice(1)).toLowerCase();
  if (!SUPPORTED_FORMATS.has(format)) return null;
  const bookmarks = Array.isArray(book.bookmarks) ? book.bookmarks.map(b => ({
    id: String(b?.id || crypto.randomUUID()).slice(0, 100),
    quote: String(b?.quote || ''),
    prefix: String(b?.prefix || '').slice(-300),
    suffix: String(b?.suffix || '').slice(0, 300),
    cfi: typeof b?.cfi === 'string' ? b.cfi.slice(0, 4000) : '',
    start: b?.start == null ? null : finiteNumber(b.start, null, 0, 100_000_000),
    end: b?.end == null ? null : finiteNumber(b.end, null, 0, 100_000_000),
    page: b?.page == null ? null : finiteNumber(b.page, null, 1, 10_000_000),
    ...(format === 'pdf' && Number.isSafeInteger(b?.page) && b.page > 0 &&
      Number.isSafeInteger(b.endPage) && b.endPage > b.page && b.endPage <= 10_000_000
      ? {endPage:b.endPage} : {}),
    chapterTitle: String(b?.chapterTitle || '').slice(0, 300),
    note: String(b?.note || ''),
    color: /^#[0-9a-f]{6}$/i.test(b?.color || '') ? b.color : '#f3d77a',
    tag: String(b?.tag || '').slice(0, 80),
    createdAt: finiteNumber(b?.createdAt, Date.now(), 0, Number.MAX_SAFE_INTEGER)
  })) : [];
  return {
    id: book.id,
    file,
    name: String(book.name || 'Без названия').slice(0, 240),
    title: String(book.title || book.name || 'Без названия').slice(0, 240),
    author: String(book.author || '').slice(0, 240),
    format,
    coverDataUrl: safeCoverDataUrl(book.coverDataUrl),
    addedAt: finiteNumber(book.addedAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
    lastRead: finiteNumber(book.lastRead, 0, 0, Number.MAX_SAFE_INTEGER),
    progress: finiteNumber(book.progress, 0, 0, 1),
    cfi: typeof book.cfi === 'string' ? book.cfi.slice(0, 4000) : '',
    position: finiteNumber(book.position, 0, 0, Number.MAX_SAFE_INTEGER),
    ...(format === 'pdf' && Number.isSafeInteger(book.pdfAnchor?.page) && book.pdfAnchor.page > 0
      ? { pdfAnchor:{ page:book.pdfAnchor.page, fraction:finiteNumber(book.pdfAnchor.fraction,0,-1,1) } } : {}),
    ...(format === 'cbz' && Number.isSafeInteger(book.cbzAnchor?.page) && book.cbzAnchor.page > 0
      ? { cbzAnchor:{ page:book.cbzAnchor.page, fraction:finiteNumber(book.cbzAnchor.fraction,0,-1,1) } } : {}),
    status: ['unread','reading','finished'].includes(book.status) ? book.status : 'unread',
    ...(book.status === 'unread' && book.manualUnread === true ? {manualUnread:true} : {}),
    favorite: book.favorite === true,
    collection: String(book.collection || '').slice(0, 80),
    readingDays,
    readingSeconds: Math.max(finiteNumber(book.readingSeconds, 0, 0, Number.MAX_SAFE_INTEGER),total),
    sha256: /^[a-f0-9]{64}$/i.test(book.sha256 || '') ? book.sha256 : '',
    bookmarks,
    settings: cleanBookSettings(book.settings)
  };
}

module.exports = { DEFAULT_SETTINGS, SUPPORTED_FORMATS, finiteNumber, cleanSettings, cleanBookSettings, safeId, safeFileName, safeCoverDataUrl, cleanBook };
