import { catalogMotion } from './catalog-motion.js';
import { moving, play } from './motion.js';
import { setIcon } from './icons.js';
import { PAGE_SIZE, selectBooks, facets, statuses, catalogPercent, catalogFormat } from './library-view.js';

const byId = id => document.getElementById(id);
function element(tag, css, text) {
  const el = document.createElement(tag);
  if (css) el.className = css;
  if (text !== undefined) el.textContent = text;
  return el;
}

function updateStar(button, book, name) {
  const pressed = String(Boolean(book.favorite));
  if (button.getAttribute('aria-pressed') === pressed) return;
  const changed = button.hasAttribute('aria-pressed');
  setIcon(button,'star');
  if (changed && moving()) play(button.firstChild,[
    {transform:'scale(.74)'},{transform:'scale(1.28) rotate(-12deg)'},{transform:'none'}
  ],275);
  button.title = (book.favorite ? 'Убрать из избранного' : 'В избранное') + ' · ' + name;
  button.setAttribute('aria-label',button.title);
  button.setAttribute('aria-pressed',pressed);
}

// Books are edited in place. Compare only the values displayed on a card,
// so a time or last-read update doesn't invalidate its decoded cover.
const displayed = new WeakMap();
function card(book, currentId, previous) {
  const name = book.title || book.name || 'Без названия';
  const author = book.author || 'Автор не указан';
  const percent = catalogPercent(book.progress);
  const fields = [name,author,percent,book.coverDataUrl,book.format,book.status,book.id === currentId];
  const old = displayed.get(previous);
  if (old && fields.every((value,i) => value === old[i])) {
    updateStar(previous.querySelector('.catalog-star'),book,name);
    return previous;
  }
  const item = element('li','catalog-card');
  displayed.set(item,fields);
  item.dataset.id = book.id;
  const open = element('button','catalog-open');
  open.dataset.open = book.id;
  open.title = name + ' · ' + author;
  const cover = element('span','catalog-cover');
  cover.setAttribute('aria-hidden','true');
  cover.dataset.tone = String(name.codePointAt(0) % 5);
  cover.append(element('span','catalog-letter',[...name.trim()][0]?.toLocaleUpperCase('ru') || 'L'));
  if (book.coverDataUrl) {
    const image = element('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => image.remove(), {once:true});
    image.src = book.coverDataUrl;
    cover.append(image);
  }
  const format = element('span','catalog-type',catalogFormat(book.format).toUpperCase());
  const info = element('span','catalog-meta');
  info.append(element('strong','catalog-name',name),element('span','catalog-author',author));
  if (book.id === currentId) {
    item.classList.add('current');
    open.setAttribute('aria-current','true');
    info.append(element('span','catalog-now','Открыта сейчас'));
  }
  const meter = element('span','catalog-meter');
  const bar = element('span');
  bar.style.width = percent + '%';
  meter.append(bar);
  const progress = element('span','catalog-progress');
  progress.append(meter,element('span','',percent + '%'));
  open.append(cover,info,format,element('span','catalog-state',statuses[book.status] || statuses.unread),progress);
  const star = element('button','catalog-star');
  star.dataset.star = book.id;
  updateStar(star,book,name);
  const actions = element('button','catalog-options');
  setIcon(actions,'dots');
  actions.dataset.actions = book.id;
  actions.title = 'Действия с книгой «' + name + '»';
  actions.setAttribute('aria-label',actions.title);
  actions.setAttribute('aria-controls','book-actions');
  actions.setAttribute('aria-expanded','false');
  item.append(open,star,actions);
  return item;
}

function facetButton(name, count, value, active) {
  const button = element('button');
  button.append(element('span','',name), element('span','',count));
  button.title = name;
  button.dataset.value = value;
  button.setAttribute('aria-pressed',String(active));
  return button;
}

// Keep filters, focus and scroll anchors in this window only. No library data
// is duplicated here, and browsing a card never requests the book's bytes.
export function createLibraryView({ books, currentId, open, favorite, remove, add, importZip, back }) {
  const query = byId('catalog-query'), sort = byId('catalog-sort'), format = byId('catalog-format');
  const scroller = byId('catalog-scroller'), list = byId('catalog-results'), more = byId('catalog-more');
  const motion = catalogMotion(list,scroller);
  const statusGroup = byId('catalog-status'), collections = byId('catalog-collections');
  const favorites = byId('catalog-favorite'), retry = byId('catalog-retry');
  const filters = { status:'', collection:null, favorite:false };
  const modes = [...document.querySelectorAll('.catalog-modes button')];
  let limit = PAGE_SIZE, anchor = null, matches = [];
  let trigger;
  const actions = byId('book-actions');
  function closeActions() {
    if (actions.matches(':popover-open')) actions.hidePopover();
    trigger?.setAttribute('aria-expanded','false');
  }
  actions.addEventListener('toggle', () => {
    if (!actions.matches(':popover-open')) trigger?.setAttribute('aria-expanded','false');
  });
  actions.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeActions();
      trigger?.focus({preventScroll:true});
    }
  });
  byId('catalog-delete').onclick = () => {
    closeActions();
    trigger.focus({preventScroll:true});
    remove(trigger.dataset.actions);
  };
  document.addEventListener('pointerdown', event => {
    if (!actions.contains(event.target) && !event.target.closest('[data-actions]')) closeActions();
  }, true);
  document.addEventListener('focusin', event => {
    if (!actions.contains(event.target) && event.target !== trigger) closeActions();
  });
  scroller.addEventListener('wheel', closeActions, { passive:true });
  window.addEventListener('resize',closeActions);
  sort.replaceChildren(...[...byId('library-sort').options].map(option => option.cloneNode(true)));

  function remember(except = null) {
    const top = scroller.getBoundingClientRect().top;
    // Cards in a grid row share the same bottom edge.
    const rows = list.children;
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    const first = rows[lo]?.dataset.id === except ? rows[lo+1] : rows[lo];
    anchor = first && { id:first.dataset.id, offset:first.getBoundingClientRect().top - top };
  }
  function restore() {
    const item = anchor && [...list.children].find(node => node.dataset.id === anchor.id);
    if (item) scroller.scrollTop += item.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
  }
  function renderFacets() {
    const {counts,collections:names,formats} = facets(books());
    if (!names.some(([name]) => name === filters.collection)) filters.collection = null;
    const previous = format.value;
    format.replaceChildren(new Option('Все форматы',''), ...formats.map(name => new Option(name.toUpperCase(),name)));
    if (formats.includes(previous)) format.value = previous;
    statusGroup.replaceChildren(facetButton('Все книги',books().length,'',!filters.status),
      ...['reading','unread','finished'].map(key => facetButton(statuses[key],counts[key],key,key === filters.status)));
    favorites.setAttribute('aria-pressed',String(filters.favorite));
    byId('favorite-count').textContent = counts.favorite;
    const all = facetButton('Все коллекции',books().length,'',filters.collection === null);
    all.dataset.all = 'true';
    collections.replaceChildren(all,...names.map(([name,count]) =>
      facetButton(name || 'Без коллекции',count,name,filters.collection === name)));
  }
  function results() {
    return selectBooks(books(), {...filters,query:query.value,sort:sort.value,format:format.value});
  }
  function render({ reset = false, revealId = null, entering = false } = {}) {
    const previous = entering ? new Map() : motion.before();
    if (reset) {
      limit = PAGE_SIZE;
      scroller.scrollTop = 0;
      anchor = null;
    }
    matches = results();
    const total = books().length;
    const keep = revealId || anchor?.id;
    const index = keep ? matches.findIndex(book => book.id === keep) : -1;
    if (index >= limit) limit = (Math.floor(index / PAGE_SIZE) + 1) * PAGE_SIZE;
    const active = currentId();
    byId('catalog-return').textContent = active ? 'К чтению' : 'К началу';
    byId('catalog-count').textContent = 'Найдено ' + matches.length + ' из ' + total;
    byId('catalog-reset').hidden = !(query.value || filters.status || filters.favorite || filters.collection !== null || format.value);
    const existing = new Map([...list.children].map(node => [node.dataset.id,node]));
    const items = matches.slice(0,limit).map(book => card(book,active,existing.get(book.id)));
    const keepNodes = new Set(items);
    for (const node of existing.values()) if (!keepNodes.has(node)) node.remove();
    let cursor = list.firstElementChild;
    for (const node of items) {
      if (cursor === node) cursor = cursor.nextElementSibling;
      else list.insertBefore(node,cursor);
    }
    more.hidden = limit >= matches.length;
    byId('catalog-empty').hidden = Boolean(matches.length);
    byId('empty-title').textContent = total ? 'Ничего не найдено' : 'Библиотека пока пуста';
    byId('empty-hint').textContent = total ? 'Измените запрос или сбросьте фильтры.' : 'Добавьте первую книгу или восстановите библиотеку из архива.';
    byId('empty-add').hidden = byId('empty-import').hidden = Boolean(total);
    byId('empty-reset').hidden = !total;
    if (revealId && index >= 0) list.children[index].querySelector('button').focus();
    else restore();
    return motion.after(previous,entering,active);
  }
  function message(text = '', action, label = 'Повторить') {
    byId('catalog-message').hidden = !text;
    byId('catalog-feedback').textContent = text;
    retry.textContent = label;
    retry.hidden = !action;
    retry.onclick = action || null;
  }
  function reset(revealId = null) {
    Object.assign(filters,{status:'',favorite:false,collection:null});
    query.value = format.value = '';
    if (revealId) sort.value = 'added';
    message();
    renderFacets();
    render({reset:true,revealId});
    if (!revealId) query.focus();
  }
  function refresh(entering=false) {
    renderFacets();
    return render({entering});
  }
  function added(record) {
    refresh();
    if (record && ![...list.children].some(el => el.dataset.id === record.id)) {
      message('Новые книги вне текущей выборки.', () => reset(record.id), 'Показать добавленные');
    } else message();
  }

  for (const field of [query,sort,format]) {
    field.addEventListener(field === query ? 'input' : 'change', () => render({reset:true}));
  }
  for (const group of [statusGroup,collections]) {
    group.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (group === statusGroup) filters.status = button.dataset.value;
      else filters.collection = button.dataset.all ? null : button.dataset.value;
      for (const other of group.children) other.setAttribute('aria-pressed',String(other === button));
      render({reset:true});
    });
  }
  favorites.onclick = () => {
    filters.favorite = !filters.favorite;
    favorites.setAttribute('aria-pressed',String(filters.favorite));
    render({reset:true});
  };
  for (const mode of modes) mode.onclick = () => {
    if (list.dataset.layout === mode.dataset.layout) return;
    const previous = motion.before();
    remember();
    list.dataset.layout = mode.dataset.layout;
    for (const other of modes) other.setAttribute('aria-pressed',String(other === mode));
    restore();
    motion.after(previous);
  };
  list.addEventListener('click',async event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.actions) {
      const wasOpen = trigger === button && actions.matches(':popover-open');
      closeActions();
      if (wasOpen) return;
      trigger = button;
      actions.showPopover();
      const bounds = button.getBoundingClientRect();
      actions.style.left = Math.max(8, bounds.right - actions.offsetWidth) + 'px';
      actions.style.top = (bounds.bottom + actions.offsetHeight + 8 < innerHeight ?
        bounds.bottom + 5 : bounds.top - actions.offsetHeight - 5) + 'px';
      button.setAttribute('aria-expanded','true');
      byId('catalog-delete').focus({preventScroll:true});
      return;
    }
    if (button.dataset.open) { open(button.dataset.open); return; }
    if (!button.dataset.star) return;
    const index = [...list.children].indexOf(button.closest('li'));
    remember();
    button.disabled = true;
    await favorite(button.dataset.star);
    button.disabled = false;
    if (byId('library-view').hidden) return;
    const book = books().find(b => b.id === button.dataset.star);
    if (!book || !button.isConnected) return;
    if (filters.favorite && !book.favorite) refresh();
    else {
      byId('favorite-count').textContent = books().filter(b => b.favorite).length;
      updateStar(button,book,book.title || book.name || 'Без названия');
    }
    const next = list.children[Math.min(index,list.children.length - 1)];
    (next?.querySelector('[data-star]') || byId('empty-reset')).focus({preventScroll:true});
  });
  more.onclick = () => {
    const start = limit;
    limit += PAGE_SIZE;
    const batch = document.createDocumentFragment();
    for (const book of matches.slice(start, limit)) batch.append(card(book, currentId()));
    list.append(batch);
    more.hidden = limit >= matches.length;
    list.children[start]?.querySelector('button').focus();
  };
  byId('catalog-return').onclick = back;
  byId('catalog-reset').onclick = byId('empty-reset').onclick = () => reset();
  byId('empty-add').onclick = add;
  byId('empty-import').onclick = importZip;
  function removed(id) {
    closeActions();
    const index = matches.findIndex(b => b.id === id);
    remember(id);
    const collection = filters.collection;
    const previousFormat = format.value;
    refresh();
    const cleared = collection !== filters.collection || previousFormat !== format.value;
    message(cleared ? 'Пустой фильтр сброшен.' : '');
    const next = list.children[Math.max(0, Math.min(index, list.children.length - 1))];
    (next?.querySelector('[data-actions]') || byId(books().length ? 'empty-reset' : 'empty-add')).focus({preventScroll:true});
  }
  return { refresh, cancelMotion:motion.cancel, remember, message, added, removed,
    focus:() => query.focus(),
    escape() {
      if (!query.value) return back();
      query.value = '';
      render({reset:true});
      query.focus();
    }
  };
}
