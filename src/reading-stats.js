const pad = n => String(n).padStart(2,'0');
export function dayKey(date) {
  return [date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-');
}

// Count complete seconds only. Split the capped interval at local midnight,
// including nights where daylight saving changes the length of a day.
export function recordReading(book, start, end) {
  const seconds = Math.min(60, Math.floor((end-start)/1000));
  if (!(seconds > 0)) return 0;
  book.readingSeconds = (book.readingSeconds || 0) + seconds;
  const days = book.readingDays ??= {};
  let cursor = Math.floor(end/1000)-seconds;
  const stop = cursor+seconds;
  while (cursor < stop) {
    const date = new Date(cursor*1000);
    const key = dayKey(date);
    const next = Math.min(stop,date.setHours(24,0,0,0)/1000);
    days[key] = (days[key] || 0) + next-cursor;
    cursor = next;
  }
  return seconds;
}

export function readingSummary(books) {
  const days = new Map(), authors = new Map();
  let total = 0, finished = 0;
  for (const book of books) {
    const time = book.readingSeconds || 0;
    total += time;
    if (book.status === 'finished') finished++;
    const author = book.author?.trim();
    if (author && time) authors.set(author,(authors.get(author)||0)+time);
    for (const [key,seconds] of Object.entries(book.readingDays || {})) {
      if (!days.has(key)) days.set(key,{seconds:0, titles:[]});
      const day = days.get(key);
      day.seconds += seconds;
      day.titles.push([book.title || book.name,seconds]);
    }
  }
  const best = [...days].sort((a,b)=>b[1].seconds-a[1].seconds)[0];
  return {total, finished, days, best, authors:[...authors].sort((a,b)=>b[1]-a[1]).slice(0,3)};
}

function duration(seconds) {
  const hours = Math.floor(seconds/3600), mins = Math.floor(seconds/60)%60;
  if (hours) return hours+' ч '+mins+' мин';
  return mins ? mins+' мин' : seconds+' с';
}

export function showStats(dialog, books) {
  const {days,total,finished,best,authors} = readingSummary(books);
  const el = id => dialog.querySelector('#stats-'+id);
  const today = new Date();
  const first = new Date(today.getFullYear(),today.getMonth(),1);
  const current = first.getTime();
  const dateLabel = key => new Date(key+'T12:00:00').toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'});
  const rank = (node,rows,empty) => {
    node.replaceChildren();
    if (!rows.length) node.textContent = empty;
    for (const [name,time] of rows) {
      const row = document.createElement('li');
      const title = document.createElement('span');
      title.textContent = title.title = name;
      const value = document.createElement('b');
      value.textContent = duration(time);
      row.append(title,value);
      node.append(row);
    }
  };
  el('total').textContent = duration(total);
  el('finished').textContent = finished;
  el('record').textContent = best ? duration(best[1].seconds) : '—';
  el('date').textContent = best ? dateLabel(best[0]) : '';
  rank(el('authors'),authors,'Пока нет данных об авторах');

  function select(key) {
    for (const cell of el('days').children) cell.setAttribute('aria-pressed',String(cell.dataset.day===key));
    const day = days.get(key);
    el('day').textContent = dateLabel(key)+' · '+duration(day?.seconds || 0);
    rank(el('titles'),day?.titles.sort((a,b)=>b[1]-a[1]) || [],'За этот день записей нет');
  }

  function render() {
    el('month').textContent = first.toLocaleDateString('ru-RU',{month:'long',year:'numeric'});
    const grid = el('days');
    grid.replaceChildren();
    let sum = 0, active = 0, latest;
    for (const date=new Date(first);date.getMonth()===first.getMonth();date.setDate(date.getDate()+1)) {
      const key = dayKey(date);
      const time = days.get(key)?.seconds || 0;
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.dataset.day = key;
      cell.textContent = date.getDate();
      if (date.getDate()===1) cell.style.gridColumnStart = (date.getDay()+6)%7+1;
      cell.disabled = date > today;
      cell.title = dateLabel(key)+' · '+duration(time);
      cell.setAttribute('aria-label',cell.title);
      if (key===dayKey(today)) cell.setAttribute('aria-current','date');
      if (time) {
        latest = key;
        sum += time;
        active++;
        cell.dataset.level = time<900 ? 1 : time<1800 ? 2 : time<3600 ? 3 : 4;
      }
      cell.onclick = () => select(key);
      grid.append(cell);
    }
    el('sum').textContent = duration(sum);
    el('active').textContent = 'Дней чтения за месяц — '+active;
    el('next').disabled = first.getTime() >= current;
    el('prev').disabled = ![...days.keys()].some(key=>key<dayKey(first));
    select(first.getTime()===current ? dayKey(today) : latest || dayKey(first));
  }
  el('prev').onclick = () => { first.setMonth(first.getMonth()-1); render(); };
  el('next').onclick = () => { first.setMonth(first.getMonth()+1); render(); };
  el('today').onclick = () => { first.setTime(current); render(); };
  render();
  dialog.showModal();
}
