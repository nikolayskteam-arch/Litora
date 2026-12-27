import { reveal } from '../motion.js';
import { setIcon } from '../icons.js';
import { createSidebar } from '../sidebar.js';
import { $, escapeHtml, formatLabel } from './dom.js';
import { clearEpubSelection } from './selection.js';
import { state } from './state.js';

const updateSidebar = createSidebar($('book-list'), $('library-filter'), $('library-sort'), () => state.current?.id);

export function renderLibrary() {
  $('library-count').textContent = state.books.length;
  if (state.view !== 'library') updateSidebar(state.books);
}

export function updateHeader() {
  const book = state.current;
  $('book-title').textContent = book ? (book.title || book.name) : 'Добро пожаловать в Litora';
  $('book-author').textContent = book ? (book.author || formatLabel(book.format)) : 'ТВОЯ ЛИЧНАЯ БИБЛИОТЕКА';
  $('footer-format').textContent = book ? formatLabel(book.format) : 'LITORA ' + $('about-version').textContent;
  $('book-search').disabled = !state.ready || !book || book.format === 'cbz';
  $('search-next').disabled = $('book-search').disabled;
  $('font-down').disabled = $('font-up').disabled = !book || ['pdf','cbz'].includes(book.format);
  $('open-settings').disabled = false;
  $('fullscreen').disabled = !book;
  updateAutoScrollButton();
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s/3600), m = Math.floor((s%3600)/60);
  return h ? `${h} ч ${m} мин` : `${m} мин`;
}

export function updateProgress(progress = null) {
  if (!state.current) {
    $('progress-label').textContent = '0%';
    $('progress-value').style.transform = 'scaleX(0)';
    $('progress-time').textContent = '—';
    $('footer-status').textContent = 'Готова к чтению';
    $('progress-track').setAttribute('aria-valuenow', '0');
    $('progress-track').setAttribute('aria-valuetext', '0%');
    $('progress-track').setAttribute('aria-disabled', 'true');
    $('progress-track').tabIndex = -1;
    $('progress-track').classList.add('disabled');
    return;
  }
  const pct = Math.max(0, Math.min(100, Math.round((progress ?? state.current.progress ?? 0)*100)));
  const track = $('progress-track');
  if (track.getAttribute('aria-valuenow') !== String(pct)) {
    $('progress-label').textContent = pct + '%';
    $('progress-value').style.transform = 'scaleX(' + pct / 100 + ')';
    track.setAttribute('aria-valuenow', String(pct));
    track.setAttribute('aria-valuetext', pct + '%');
  }
  const disabled = !state.ready;
  if (track.getAttribute('aria-disabled') !== String(disabled)) {
    track.setAttribute('aria-disabled', String(disabled));
    track.tabIndex = disabled ? -1 : 0;
    track.classList.toggle('disabled', disabled);
  }
  const duration = formatDuration(state.current.readingSeconds);
  if ($('progress-time').textContent !== duration) $('progress-time').textContent = duration;
  if (state.activePanel === 'details') {
    const panel = $('side-panel');
    for (const [key, value] of [['progress',pct + '%'], ['time',duration]]) {
      const field = panel.querySelector(`[data-detail="${key}"]`);
      if (field && field.textContent !== value) field.textContent = value;
    }
  }
  const n = state.current.bookmarks?.length || 0;
  const unit = n%100 >= 11 && n%100 <= 14 ? 'закладок' :
    n%10 === 1 ? 'закладка' : n%10 >= 2 && n%10 <= 4 ? 'закладки' : 'закладок';
  const count = n + ' ' + unit;
  if (!state.searchQuery && $('footer-status').textContent !== count) $('footer-status').textContent = count;
}

export function updateAutoScrollButton() {
  const button = $('auto-scroll-toggle');
  if (!button) return;
  const active = state.autoScrollActive;
  button.disabled = !state.ready || !state.current;
  setIcon(button,active ? 'pause' : 'speed');
  button.title = active ? 'Остановить автопрокрутку' : 'Запустить автопрокрутку';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(active));
  button.classList.toggle('active', active);
}

export function selectChapter(index, force = false) {
  const item = state.currentToc?.[index];
  if (!item || (!force && index === state.currentTocIndex)) return;
  const previousIndex = state.currentTocIndex;
  if (previousIndex >= 0 && index !== previousIndex) clearEpubSelection();
  state.currentTocIndex = index;
  const chapter = $('current-chapter');
  chapter.hidden = state.currentToc.length < 2 && !item.element && !item.href;
  chapter.textContent = chapter.title = item.label.trim();
  if (state.activePanel !== 'toc') return;
  const panel = $('side-panel');
  const previous = panel.children[previousIndex];
  const next = panel.children[index];
  if (next?.dataset.tocIndex !== String(index)) return;
  if (previous !== next) {
    previous?.classList.remove('active');
    previous?.removeAttribute('aria-current');
    next.style.setProperty('--chapter-from',Math.sign(previousIndex-index)*20+'px');
    next.classList.add('active');
  }
  next.setAttribute('aria-current','location');
  const box = panel.getBoundingClientRect(), row = next.getBoundingClientRect();
  if (row.top < box.top || row.bottom > box.bottom) {
    panel.scrollTop += row.top - box.top - (box.height - row.height)/2;
  }
}

export function setActivePanel(panel) {
  const tabs = ['toc','bookmarks','details'];
  const direction = Math.sign(tabs.indexOf(panel) - tabs.indexOf(state.activePanel));
  state.activePanel = panel;
  document.querySelectorAll('.side-tab').forEach(b => b.classList.toggle('active', b.dataset.panel === panel));
  renderSidePanel();
  if (direction) reveal($('side-panel'),{x:direction*10});
}

export function renderSidePanel() {
  const el = $('side-panel');
  const book = state.current;
  if (!book) {
    el.innerHTML = '<div class="side-empty">Открой книгу, чтобы увидеть её содержание и закладки.</div>';
    return;
  }
  if (state.activePanel === 'toc') {
    const toc = state.currentToc || [];
    if (!toc.length) {
      if (state.currentFormat === 'epub' && state.currentTocStatus === 'loading') {
        el.innerHTML = '<div class="side-empty">Загружаем оглавление EPUB…</div>';
        return;
      }
      el.innerHTML = '<div class="side-empty">Оглавление не найдено. Для этой книги доступна непрерывная прокрутка.</div>';
      return;
    }
    el.innerHTML = toc.map((item,i) => `<button type="button" class="toc-item ${state.currentTocIndex === i ? 'active' : ''}" data-toc-index="${i}"><span class="toc-index">${String(i+1).padStart(2,'0')}</span><span class="toc-title">${escapeHtml(item.label)}</span></button>`).join('');
    selectChapter(state.currentTocIndex,true);
    return;
  }
  if (state.activePanel === 'bookmarks') {
    const marks = [...(book.bookmarks || [])].sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    if (!marks.length) { el.innerHTML = '<div class="side-empty">Закладок пока нет. Выдели понравившийся фрагмент текста и сохрани его.</div>'; return; }
    el.innerHTML = marks.map(bm => `
      <div class="bookmark-item">
        <span class="bookmark-swatch" style="background:${escapeHtml(bm.color)}"></span>
        <button class="bookmark-body" data-bookmark-id="${escapeHtml(bm.id)}">
          <span class="bookmark-quote">${escapeHtml(bm.quote)}</span>
          <span class="bookmark-meta">${escapeHtml(bm.tag || bm.chapterTitle || 'Закладка')}${bm.note ? ' · есть заметка' : ''}</span>
        </button>
        ${bm.note ? `<details class="bookmark-note"><summary>Показать заметку</summary><p>${escapeHtml(bm.note)}</p><button type="button" class="bookmark-note-edit" data-edit-bookmark="${escapeHtml(bm.id)}">Изменить заметку</button></details>` : `<button type="button" class="bookmark-note bookmark-note-edit" data-edit-bookmark="${escapeHtml(bm.id)}">Добавить заметку</button>`}
        <button class="bookmark-remove" data-remove-bookmark="${escapeHtml(bm.id)}" title="Удалить"></button>
      </div>`).join('');
    for (const button of el.querySelectorAll('.bookmark-remove')) setIcon(button,'close');
    return;
  }
  const words = state.currentWordCount || 0;
  const wordLabel = book.format === 'epub' ? '<span class="detail-words">Количество слов не подсчитано</span>' :
    `<span class="detail-words">${words.toLocaleString('ru-RU')}</span> слов`;
  const mins = words ? Math.max(1, Math.ceil(words/220)) : 0;
  el.innerHTML = `
    <div class="detail-card"><strong>${escapeHtml(book.title || book.name)}</strong><p>${escapeHtml(book.author || 'Автор не указан')}<br>${formatLabel(book.format)} · ${wordLabel}</p></div>
    <div class="detail-stat"><span>Прогресс</span><b data-detail="progress">${Math.round((book.progress||0)*100)}%</b></div>
    <div class="detail-stat"><span>Время чтения</span><b data-detail="time">${formatDuration(book.readingSeconds)}</b></div>
    <div class="detail-stat"><span>Закладки</span><b>${(book.bookmarks||[]).length}</b></div>
    <div class="detail-stat"><span>Примерное время</span><b class="detail-minutes">${mins ? `${mins} мин` : '—'}</b></div>
    <div class="detail-card">
      <label class="field-label" for="book-status">Статус книги</label>
      <select id="book-status"><option value="unread">В планах</option><option value="reading">Читаю</option><option value="finished">Прочитана</option></select>
      <div style="height:9px"></div>
      <label class="field-label" for="book-collection">Коллекция</label>
      <input id="book-collection" maxlength="80" value="${escapeHtml(book.collection || '')}" placeholder="Например, Фантастика">
    </div>
    <div class="detail-stat"><button class="quiet-button" id="toggle-favorite">${book.favorite ? '★ Убрать из избранного' : '☆ В избранное'}</button><button class="quiet-button" id="delete-book">Удалить книгу</button></div>`;
  $('book-status').value = book.status || 'unread';
}
