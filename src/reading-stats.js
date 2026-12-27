import { moving, reveal, play } from './motion.js';

const pad = n => String(n).padStart(2,'0');
export function dayKey(date) {
  return [date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-');
}

// Keep sub-second remainders per book in memory. Repeated short sessions
// must not lose nearly a second at every pause or charge another book.
const remainders = new WeakMap();
export function recordReading(book, start, end) {
  if (!Number.isFinite(end-start) || end <= start) return 0;
  const ms = Math.min(60000,end-start) + (remainders.get(book) || 0);
  const seconds = Math.floor(ms/1000);
  const remainder = ms % 1000;
  remainders.set(book,remainder);
  if (!seconds) return 0;
  book.readingSeconds = (book.readingSeconds || 0) + seconds;
  const days = book.readingDays ??= {};
  // Split at local midnight, including days with daylight saving changes.
  // Attribute a carried fraction to the day the second completed, even
  // just after midnight when the preceding day had no reading session.
  const stop = Math.ceil((end-remainder)/1000);
  let cursor = stop-seconds;
  while (cursor < stop) {
    const date = new Date(cursor*1000);
    const key = dayKey(date);
    const next = Math.min(stop,date.setHours(24,0,0,0)/1000);
    days[key] = (days[key] || 0) + next-cursor;
    cursor = next;
  }
  return seconds;
}

// Only the selected date needs book titles. Avoid keeping a second copy
// of the entire reading history while browsing the calendar.
function dailyTotal(books,key) {
  return {
    seconds:0,
    get titles() {
      const rows = [];
      for (const book of books) {
        const time = book.readingDays?.[key];
        if (time) rows.push([book.title || book.name,time]);
      }
      return rows;
    }
  };
}

export function readingSummary(books) {
  const days = new Map(), authors = new Map();
  let total = 0, finished = 0, earliest, best;
  for (const book of books) {
    const time = book.readingSeconds || 0;
    total += time;
    if (book.status === 'finished') finished++;
    const author = book.author?.trim();
    if (author && time) authors.set(author,(authors.get(author)||0)+time);
    for (const key in book.readingDays) {
      if (!Object.hasOwn(book.readingDays,key)) continue;
      let day = days.get(key);
      if (!day) {
        day = dailyTotal(books,key);
        days.set(key,day);
      }
      day.seconds += book.readingDays[key];
    }
  }
  for (const entry of days) {
    if (!best || entry[1].seconds > best[1].seconds) best = entry;
    if (!earliest || entry[0] < earliest) earliest = entry[0];
  }
  return {total, finished, days, earliest, best, authors:[...authors].sort((a,b)=>b[1]-a[1]).slice(0,3)};
}

function duration(seconds) {
  const hours = Math.floor(seconds/3600), mins = Math.floor(seconds/60)%60;
  if (hours) return hours+' ч '+mins+' мин';
  return mins ? mins+' мин' : seconds+' с';
}

// The actual result is always present for selection and assistive technology.
// Only the decorative strip of digits rolls, without changing line width.
function showNumber(node, value) {
  node.textContent = value;
  if (!moving()) return;
  let delay = 0;
  node.replaceChildren(...[...String(value)].map(char=>{
    if (!/[1-9]/.test(char)) return char;
    const digit = document.createElement('span');
    digit.className = 'stat-digit';
    digit.textContent = char;
    const mask = document.createElement('i');
    mask.setAttribute('aria-hidden','true');
    const strip = document.createElement('span');
    mask.append(strip);
    strip.dataset.steps = Array.from({length:Number(char)+1},(_,i)=>i).join('\n');
    digit.append(mask);
    play(strip,[{transform:'translateY(0)'},{transform:'translateY(-'+char+'em)'}],360,{
      delay,cleanup:()=>mask.remove()
    });
    delay += 24;
    return digit;
  }));
}

export function showStats(dialog, books) {
  const {days,total,finished,earliest,best,authors} = readingSummary(books);
  const el = id => dialog.querySelector('#stats-'+id);
  const today = new Date();
  const todayKey = dayKey(today);
  const first = new Date(today.getFullYear(),today.getMonth(),1);
  const current = first.getTime();
  const fullDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric'});
  const month = new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric'});
  const dateLabel = key => fullDate.format(new Date(key+'T12:00:00'));
  const rank = (node,rows,empty) => {
    node.replaceChildren();
    if (!rows.length) node.textContent = empty;
    for (const [name,time] of rows) {
      const row = document.createElement('li');
      const title = document.createElement('span');
      title.textContent = title.title = name;
      const value = document.createElement('b');
      value.textContent = duration(time);
      if (node.id === 'stats-authors') row.style.setProperty('--share',100*time/Math.max(1,rows[0][1])+'%');
      row.append(title,value);
      node.append(row);
    }
  };
  showNumber(el('total'),duration(total));
  showNumber(el('finished'),finished);
  showNumber(el('record'),best ? duration(best[1].seconds) : '—');
  el('date').textContent = best ? dateLabel(best[0]) : '';
  rank(el('authors'),authors,'Пока нет данных об авторах');

  function select(key) {
    reveal(el('titles'),{y:4});
    for (const cell of el('days').children) cell.setAttribute('aria-pressed',String(cell.dataset.day===key));
    const day = days.get(key);
    el('day').textContent = dateLabel(key)+' · '+duration(day?.seconds || 0);
    rank(el('titles'),day?.titles.sort((a,b)=>b[1]-a[1]) || [],'За этот день записей нет');
  }

  function render(direction=0) {
    el('month').textContent = month.format(first);
    const grid = el('days');
    reveal(grid,{x:direction*12});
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
      cell.title = fullDate.format(date)+' · '+duration(time);
      cell.setAttribute('aria-label',cell.title);
      if (key===todayKey) cell.setAttribute('aria-current','date');
      if (time) {
        cell.style.setProperty('--delay',date.getDate()*5+'ms');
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
    el('prev').disabled = !earliest || earliest >= dayKey(first);
    select(first.getTime()===current ? todayKey : latest || dayKey(first));
  }
  el('prev').onclick = () => { first.setMonth(first.getMonth()-1); render(-1); };
  el('next').onclick = () => { first.setMonth(first.getMonth()+1); render(1); };
  el('today').onclick = () => { first.setTime(current); render(1); };
  render();
  dialog.addEventListener('close',()=>{
    if (dialog.open) return;
    el('prev').onclick = el('next').onclick = el('today').onclick = null;
    for (const id of ['days','titles','authors']) el(id).replaceChildren();
  },{once:true});
  dialog.showModal();
}
