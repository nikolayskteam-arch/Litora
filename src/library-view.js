export const PAGE_SIZE = 48;
export const statuses = { unread:'В планах', reading:'Читаю', finished:'Прочитана' };
const compare = new Intl.Collator('ru', { numeric:true }).compare;

export function catalogFormat(format) {
  return ({ markdown:'md', htm:'html' })[format] || format;
}

export function selectBooks(books, {
  query = '', sort = 'recent', format = '', status = '', favorite = false, collection = null
} = {}) {
  const part = query.trim().toLocaleLowerCase('ru');
  const results = books.filter(book => {
    if (favorite && !book.favorite) return false;
    if (format && catalogFormat(book.format) !== format) return false;
    if (status && (book.status || 'unread') !== status) return false;
    if (collection !== null && (book.collection || '').trim() !== collection) return false;
    return !part || [book.title,book.author,book.name].some(value =>
      value?.toLocaleLowerCase('ru').includes(part));
  });
  const title = book => book.title || book.name || '';
  const recent = book => book.lastRead || book.addedAt || 0;
  return results.sort((a,b) => {
    let order = 0;
    if (sort === 'author') order = compare(a.author || '',b.author || '');
    else if (sort === 'added') order = (b.addedAt || 0) - (a.addedAt || 0);
    else if (sort === 'recent') order = recent(b) - recent(a);
    return order || compare(title(a),title(b)) || compare(a.id,b.id);
  });
}

export function facets(books) {
  const counts = { unread:0, reading:0, finished:0, favorite:0 };
  const collections = new Map(), formats = new Set();
  for (const book of books) {
    counts[book.status || 'unread']++;
    if (book.favorite) counts.favorite++;
    const name = (book.collection || '').trim();
    collections.set(name, (collections.get(name) || 0) + 1);
    formats.add(catalogFormat(book.format));
  }
  return {
    counts, formats:[...formats].sort(compare),
    collections:[...collections].sort(([a],[b]) => !a ? 1 : !b ? -1 : compare(a,b))
  };
}

export function catalogPercent(progress) {
  return Number.isFinite(progress) ? Math.round(Math.max(0, Math.min(1,progress)) * 100) : 0;
}
