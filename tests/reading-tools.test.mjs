import test from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, readingSummary, recordReading } from '../src/reading-stats.js';
import { createJumpHistory } from '../src/jump-history.js';
import { resolveEpubLink } from '../src/epub-navigation.js';
import { cleanBook } from '../storage-utils.cjs';

test('midnight splits the actual session, not the legacy total',()=>{
  const midnight = new Date(2027,0,1).getTime();
  const book = {author:'А',readingSeconds:3600,status:'finished'};
  assert.equal(recordReading(book,midnight-19000,midnight+21000),40);
  assert.deepEqual(book.readingDays,{'2026-12-31':19,'2027-01-01':21});
  const other = {author:'А',title:'Вторая'};
  assert.equal(recordReading(other,midnight,midnight+1200000),60);
  assert.equal(recordReading(other,midnight,midnight-3000),0);
  const summary = readingSummary([book,other]);
  assert.equal(summary.total,3700);
  assert.deepEqual(summary.authors,[['А',3700]]);
  assert.equal(summary.finished,1);
  assert.equal(summary.best[0],dayKey(new Date(midnight)));
  assert.equal(summary.best[1].seconds,81);
  assert.equal(summary.best[1].titles.length,2);
});

test('short reading sessions accumulate per book and skip paused intervals',()=>{
  const start = new Date(2026,1,1,9).getTime();
  const a = {}, b = {};
  assert.equal(recordReading(a,start,start+650),0);
  assert.equal(recordReading(b,start+650,start+1400),0);
  assert.equal(recordReading(a,start+90000,start+90400),1);
  assert.equal(recordReading(b,start+90400,start+90700),1);
  assert.equal(recordReading(a,start+90700,start+90700),0);
  assert.deepEqual(a.readingDays,{'2026-02-01':1});
  assert.deepEqual(b.readingDays,a.readingDays);
  assert.equal(readingSummary([a,b]).total,2);
});

test('a carried fraction cannot create a reading day during a long pause',()=>{
  const book = {};
  const start = new Date(2026,1,1,12).getTime();
  const midnight = new Date(2026,1,5).getTime();
  assert.equal(recordReading(book,start,start+650),0);
  assert.equal(recordReading(book,midnight,midnight+350),1);
  assert.deepEqual(book.readingDays,{'2026-02-05':1});
});

test('capped session crosses local midnight without crediting hours away',()=>{
  const midnight = new Date(2028,2,1).getTime();
  const book = {readingSeconds:65};
  assert.equal(recordReading(book,midnight-7200000,midnight+15000),60);
  assert.deepEqual(book.readingDays,{'2028-02-29':45,'2028-03-01':15});
  assert.equal(book.readingSeconds,125);
});

test('calendar ranks daily totals and reads titles only for a selected day',()=>{
  let lookups = 0;
  const book = (name,readingDays)=>({
    get title() { lookups++; return name; },
    readingDays, readingSeconds:Object.values(readingDays).reduce((a,b)=>a+b,0)
  });
  const s = readingSummary([book('А',{'2026-03-02':60,'2026-01-10':45}),
    book('Б',{'2026-01-10':25}),book('В',{'2025-11-18':30})]);
  assert.equal(s.total,160);
  assert.equal(s.earliest,'2025-11-18');
  assert.equal(s.best[0],'2026-01-10');
  assert.equal(s.best[1].seconds,70);
  assert.equal(lookups,0);
  assert.deepEqual(s.days.get('2026-01-10').titles,[['А',45],['Б',25]]);
  assert.equal(lookups,2);
});

test('reject invalid imported dates, durations and impossible leap days',()=>{
  const book = cleanBook({id:'valid-id',file:'story.txt',readingDays:{
    '2024-02-29':400,'2025-02-29':20,'2025-02-28':-200,'2025-01-01':'300','bad':8
  }});
  assert.deepEqual(book.readingDays,{'2024-02-29':400});
  assert.equal(book.readingSeconds,400);
});

test('jump history tracks departure after scrolling, branches and ignores failed restores',async()=>{
  let location = 'A', flags, allowed=true;
  const history = createJumpHistory(()=>location,p=>{ if (allowed) location=p; return allowed; },(...v)=>flags=v);
  history.record(location);
  location='B+25';
  allowed=false;
  await history.go();
  assert.deepEqual(flags,[true,false]);
  allowed=true;
  await history.go();
  assert.equal(location,'A');
  await history.go(true);
  assert.equal(location,'B+25');
  await history.go();
  history.record(location);
  assert.deepEqual(flags,[true,false]);
  history.clear();
  assert.deepEqual(flags,[false,false]);
});

test('switching books while restoring an EPUB does not leak old history',async()=>{
  let resolve, flags;
  const history = createJumpHistory(()=>({}),()=>new Promise(r=>resolve=r),(...v)=>flags=v);
  history.record({});
  const pending = history.go();
  history.clear();
  resolve(true);
  await pending;
  assert.deepEqual(flags,[false,false]);
});

test('history keeps exactly the last 64 jumps and can replay all of them',async()=>{
  let at, flags;
  const history = createJumpHistory(()=>at,p=>{at=p;return true;},(...v)=>flags=v);
  for (let n=0;n<75;n++) history.record({n});
  at = {n:75};
  for (let n=74;n>=11;n--) {
    await history.go();
    assert.equal(at.n,n);
  }
  assert.deepEqual(flags,[false,true]);
  for (let n=12;n<=75;n++) {
    await history.go(true);
    assert.equal(at.n,n);
  }
  assert.deepEqual(flags,[true,false]);
});

test('resolve nested EPUB notes relative to the source chapter',()=>{
  const section = {href:'text/ch1.xhtml'};
  const book = {spine:{spineItems:[section,{href:'notes/n.xhtml'},{href:'text/notes/n.xhtml'}]},
    resolve:path=>'/OPS/'+path};
  assert.equal(resolveEpubLink(book,section,'../notes/n.xhtml#one'),'notes/n.xhtml#one');
  assert.equal(resolveEpubLink(book,section,'#top'),'text/ch1.xhtml#top');
  assert.equal(resolveEpubLink(book,section,'https://example.org/'),null);
});
