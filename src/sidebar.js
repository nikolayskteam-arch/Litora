import { icon } from './icons.js';
import { selectBooks } from './library-view.js';

// A fixed 69px row keeps the scrollbar proportional without mounting all
// thumbnails. Reconcile by ID to preserve focus and decoded images.
export function createSidebar(container, query, sort, currentId) {
  let matches = [], first = -1, last = -1;
  const height = 69;
  function paint(force = false) {
    if (!matches.length) return;
    const windowed = matches.length > 100;
    const start = windowed ? Math.max(0, Math.min(matches.length-1, Math.floor(container.scrollTop / height)) - 6) : 0;
    const end = windowed ? Math.min(matches.length, start + Math.ceil(container.clientHeight / height) + 18) : matches.length;
    if (!force && first === start && last === end) return;
    first = start;
    last = end;
    const old = new Map([...container.children].map(node => [node.dataset.bookId, node]));
    const wanted = matches.slice(start,end);
    const keep = new Set(wanted.map(book => book.id));
    for (const [id,node] of old) if (!keep.has(id)) node.remove();
    container.style.setProperty('--before',start * height + 'px');
    container.style.setProperty('--after',(matches.length - end) * height + 'px');
    for (const [i,book] of wanted.entries()) {
      let row = old.get(book.id);
      if (!row) {
        row = document.createElement('div');
        row.className = 'book-item';
        row.tabIndex = 0;
        row.dataset.bookId = book.id;
        row.innerHTML = '<div class="book-cover"></div><div class="book-info"><strong></strong><small></small><div class="book-progress"><span></span></div></div><span class="book-fav" hidden></span>';
        row.lastElementChild.append(icon('star'));
      }
      const title = book.title || book.name || 'L';
      const cover = row.firstElementChild;
      if (row.coverData !== book.coverDataUrl || !cover.firstChild || !book.coverDataUrl) {
        row.coverData = book.coverDataUrl;
        if (row.coverData) {
          const image = new Image();
          image.alt = '';
          image.loading = 'lazy';
          image.decoding = 'async';
          image.src = row.coverData;
          cover.replaceChildren(image);
        } else cover.textContent = [...title.trim()][0]?.toUpperCase() || 'L';
      }
      row.classList.toggle('active',book.id === currentId());
      row.querySelector('strong').textContent = title;
      row.querySelector('small').textContent = book.author || book.format.toUpperCase();
      row.querySelector('.book-progress span').style.width = Math.round((book.progress || 0)*100) + '%';
      row.querySelector('.book-fav').hidden = !book.favorite;
      if (container.children[i] !== row) container.insertBefore(row,container.children[i] || null);
    }
  }
  container.addEventListener('scroll', () => paint(), {passive:true});
  container.addEventListener('keydown', event => {
    const row = event.target.closest('[data-book-id]');
    if (!row || !['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    event.preventDefault();
    let index = matches.findIndex(b => b.id === row.dataset.bookId);
    if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = matches.length - 1;
    else index += event.key === 'ArrowDown' ? 1 : -1;
    if (!matches[index]) return;
    if (index < first || index >= last) {
      container.scrollTop = index * height;
      paint(true);
    }
    container.children[index-first]?.focus();
  });
  return books => {
    matches = selectBooks(books,{ query:query.value, sort:sort.value });
    if (matches.length) {
      if (container.scrollTop > matches.length * height) container.scrollTop = 0;
      paint(true);
    } else {
      container.style.removeProperty('--before');
      container.style.removeProperty('--after');
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = books.length ? 'Ничего не найдено.' : 'Твоя библиотека пока пуста. Добавь первую книгу, чтобы начать.';
      container.replaceChildren(empty);
    }
  };
}
